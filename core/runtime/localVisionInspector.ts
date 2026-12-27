/**
 * Reads a picture with a vision model that runs on THIS PC, and nowhere else.
 *
 * Which model: the model running the current turn when it can see. A local engine model (Qwen4 on Strata behind
 * llama-swap) is asked through that engine's OpenAI-compatible endpoint with the image inline, so no second model is
 * loaded. Otherwise an Ollama vision model is chosen from the live facts (selected, loaded, fits). The model that
 * actually read the picture is returned with every answer. Owner review 2026-12-14 (q12-s2): with Qwen4 running, the
 * check loaded Gemma 12B on Ollama, timed out once, then described a desktop for a generated picture.
 *
 * The boundary is code, not a prompt: every endpoint must be a loopback address, no cloud provider is ever consulted,
 * the image is sent only in the body of one request to that local endpoint, and nothing here records the image or its
 * description. A failure is returned as a reason, never as a description. A description that does not fit the kind of
 * picture (a desktop described for a render) is a failure, not evidence.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { activeModel, chooseModel, snapshotModels, type ModelChoice, type ModelSnapshot } from './modelAwareness';
import { defaultOllamaUrl } from './inference/gatewayConfig';
import { getActiveEngineConfig, isNonOllamaLocalRef, parseLocalModelRef } from './inference/engineRegistry';

export type InspectResult =
  | { ok: true; model: string; text: string }
  | { ok: false; reason: string };

/** What the picture is; it decides the instruction the model gets and what counts as a relevant answer. */
export type VisionKind = 'screenshot' | 'generated' | 'render' | 'document' | 'video_frame' | 'image' | 'ui_target' | 'own_work' | 'own_work_check' | 'own_work_blind';
/** `signal`: the user's Stop. Aborting it ends the request to the local model at once; it is joined with the request's own timeout. */
/** `not`: models that have looked at it already; another one is asked, or none (`model` of their answers). */
export interface InspectArgs { path: string; question: string; kind?: VisionKind; signal?: AbortSignal; not?: readonly string[]; /** Only the model that runs the turn: no second model is loaded for this look. */ onlyActive?: boolean; /** Room for the answer; a page of text needs more than a description. */ maxTokens?: number }
export type ImageInspector = (args: InspectArgs) => Promise<InspectResult>;

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_DESCRIPTION_CHARS = 6_000;

const ONLY_VISIBLE = 'Say only what is actually visible. If something is unreadable or unclear, say so. Never guess or invent.';
export const VISION_INSTRUCTIONS: Record<VisionKind, string> = {
  screenshot: `You read a screenshot of a Windows desktop for its owner: the application windows, their titles and the text you can read. ${ONLY_VISIBLE}`,
  generated: `You check a picture an image generator made for the user. It is a finished picture, not a screenshot and not a desktop: judge its content (subject, setting, season, light, colours, any text in it) against what was asked. ${ONLY_VISIBLE}`,
  render: `You check a render of a 3D scene made in Blender. Describe the objects, their shapes, colours and materials, and how they are placed; it is not a photograph and not a screenshot. ${ONLY_VISIBLE}`,
  document: `You read a page of a document (a scan, a photo or a rendered page). Copy names, numbers, dates and amounts exactly as printed. ${ONLY_VISIBLE}`,
  video_frame: `You look at one frame taken from a video file. Describe what the frame shows (people, objects, setting, any text on screen). ${ONLY_VISIBLE}`,
  image: `You look at a picture file on this PC. Describe what it shows. ${ONLY_VISIBLE}`,
  own_work: `You are the strict eye of a maker. You get an order and a picture of what was made for it. Compare them. Look for: things from the order that cannot be seen; parts that float, are cut off, stick out, overlap or stand in the wrong place; things that do not look like what they should be; a picture that is too dark, empty or plain. Judge the thing that was made, not the viewing angle. What an order asks for beyond this one view (movement, buttons, another time of day) cannot be judged here: leave it out. Name only what you really see. One fault per line, the worst first, at most 6 lines, each written as "- what is wrong -> what it should be". If nothing important is wrong, answer only: GOOD.`,
  own_work_blind: `You see a drawn or rendered picture and are not told what it is for. Look at it like a child that points at everything that is odd.
First 2 to 4 lines "I see: ...": what is in the upper part, the middle and the lower part, and what is inside or on top of what.
Then the oddities, one per line, the worst first, at most 5, each written as "- ...". Odd is: something upside down or mirrored where it does not belong, the same thing twice, a part that does not touch what it belongs to (a head apart from its body, a sign without a post), something in the air that should stand, something cut off, an empty or dark area that takes much of the picture, letters nobody can read. A simple drawing style is not odd. If nothing is odd write "- nothing".`,
  own_work_check: 'You get a picture and numbered remarks about it. For each remark write one line: "<number>. <what is really at that spot, at most 12 words> | <agrees or contradicts>". Write contradicts only when what you see makes the remark impossible.',
  ui_target: `You look at a screenshot of ONE application window (or a part of one) to find a control, an icon, a shape or a message in it, or to check what it shows, for the program that operates that window. Answer only with the JSON asked for. ${ONLY_VISIBLE} When the thing asked for is not visible, say so (found false) instead of pointing somewhere else.`,
};

/** Words that only fit a desktop screenshot: an answer about a generated picture or a render that uses them read the wrong thing. */
const DESKTOP_WORDS = /\b(?:taskbar|start menu|desktop (?:icons?|background|wallpaper)|system tray|(?:browser|application|explorer) windows?|title bar|windows desktop|screenshot of (?:a|the) (?:desktop|screen))\b/i;

/** A reason the description is not about the picture it was asked about, or null when it fits. */
export function irrelevantDescription(kind: VisionKind, text: string): string | null {
  if (kind === 'screenshot' || kind === 'image' || kind === 'ui_target' || kind === 'own_work' || kind === 'own_work_check' || kind === 'own_work_blind') return null;
  if (DESKTOP_WORDS.test(text)) return `the description talks about a desktop or windows, which does not fit a ${kind === 'video_frame' ? 'video frame' : kind === 'document' ? 'document page' : kind === 'render' ? '3D render' : 'generated picture'}, so it is not used as evidence`;
  return null;
}

/** True only for an address that cannot leave this machine. */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch { return false; }
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' };
/** An engine answer that means "this model takes no images" (fall back to an Ollama vision model). */
const NO_VISION = /image|vision|mmproj|multimodal|modalit/i;

export interface VisionInspectorOptions {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  snapshot?: () => Promise<ModelSnapshot>;
  /** The model running the current turn (default: what the chat engine noted at turn start). */
  active?: () => { name: string; kind: 'local' | 'cloud' } | null;
  /** Base URL of a local engine by id (default: the active engine configuration). */
  engineUrl?: (engineId: string) => string | null;
}

export function createLocalVisionInspector(options: VisionInspectorOptions = {}): ImageInspector {
  const fetchFn = options.fetchFn ?? fetch;
  const timeout = options.timeoutMs ?? 180_000;
  const engineUrl = options.engineUrl ?? ((id: string) => getActiveEngineConfig().entries.find((e) => e.id === id)?.baseUrl ?? null);
  return async ({ path: imagePath, question, kind = 'screenshot', signal: stopSignal, not, onlyActive, maxTokens }) => {
    if (stopSignal?.aborted) return { ok: false, reason: 'stopped by the user before the picture was sent to the local model' };
    const abortable = (ms: number): AbortSignal => (stopSignal ? AbortSignal.any([AbortSignal.timeout(ms), stopSignal]) : AbortSignal.timeout(ms));
    let bytes: Buffer;
    try {
      const stat = fs.statSync(imagePath);
      if (stat.size > MAX_IMAGE_BYTES) return { ok: false, reason: `the picture is ${stat.size} bytes, over the ${MAX_IMAGE_BYTES}-byte limit for local analysis` };
      bytes = fs.readFileSync(imagePath);
    } catch (err) { return { ok: false, reason: `the picture could not be read: ${err instanceof Error ? err.message : String(err)}` }; }
    const system = VISION_INSTRUCTIONS[kind];
    const accept = (model: string, raw: string): InspectResult => {
      const text = raw.trim();
      if (!text) return { ok: false, reason: `the local vision model ${model} returned no description` };
      const off = irrelevantDescription(kind, text);
      if (off) return { ok: false, reason: `${model}: ${off}` };
      return { ok: true, model, text: text.slice(0, MAX_DESCRIPTION_CHARS) };
    };

    // 1. The turn's own model, when it runs on a local engine other than Ollama (no second model is loaded).
    const active = (options.active ?? activeModel)();
    let engineNote = '';
    if (active && active.kind === 'local' && isNonOllamaLocalRef(active.name) && !not?.includes(active.name)) {
      const { engine, model } = parseLocalModelRef(active.name);
      const base = engineUrl(engine)?.replace(/\/+$/, '').replace(/\/v1$/, '');
      if (base && isLoopbackUrl(base)) {
        try {
          const mime = MIME[path.extname(imagePath).toLowerCase()] ?? 'image/png';
          const res = await fetchFn(`${base}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model, stream: false, max_tokens: maxTokens ?? 700, temperature: 0.1,
              // Pointing at a control is a quick look: with thinking on, Qwen4 took over a minute per answer and sometimes spent
              // its whole budget thinking (empty answer); without it, 1-2 s and closer points (measured 2026-12-14).
              // The same for every other look (23 December 2026: "low" changes nothing on Strata; 1,300 of 700 allowed tokens were thought).
              reasoning_effort: 'none',
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: [{ type: 'text', text: question }, { type: 'image_url', image_url: { url: `data:${mime};base64,${bytes.toString('base64')}` } }] },
              ],
            }),
            signal: abortable(timeout),
          });
          const body = await res.text();
          if (res.ok) {
            const j = JSON.parse(body) as { choices?: Array<{ message?: { content?: string } }> };
            return accept(active.name, String(j.choices?.[0]?.message?.content ?? ''));
          }
          if (!NO_VISION.test(body)) return { ok: false, reason: `the local vision model ${active.name} returned HTTP ${res.status}: ${body.slice(0, 200)}` };
          engineNote = `${active.name} takes no images (${body.slice(0, 120)}); `;
        } catch (err) {
          return { ok: false, reason: `the local vision model ${active.name} failed: ${err instanceof Error ? err.message : String(err)}` };
        }
      }
    }

    // 2. An Ollama vision model, chosen from the live facts.
    const root = (options.baseUrl ?? defaultOllamaUrl()).replace(/\/v1\/?$/, '').replace(/\/$/, '');
    if (!isLoopbackUrl(root)) return { ok: false, reason: `the model endpoint ${root} is not on this PC, and a private picture is never sent off this PC without separate consent` };
    let choice: ModelChoice;
    try { choice = chooseModel(await (options.snapshot ? options.snapshot() : snapshotModels({ baseUrl: root })), { vision: true, ...(not?.length ? { not } : {}) }); } catch (err) { return { ok: false, reason: `${engineNote}the local model server did not answer: ${err instanceof Error ? err.message : String(err)}` }; }
    if (choice.model === null) return { ok: false, reason: `${engineNote}${choice.why}; install or select one that can, for example a vision model in Ollama, to analyze pictures on this PC` };
    const model = choice.model;
    if (onlyActive && (engineNote || active?.kind !== 'local' || active.name !== model)) return { ok: false, reason: `${engineNote}the model of this turn does not see pictures` };
    try {
      const res = await fetchFn(`${root}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: question, images: [bytes.toString('base64')] }] }),
        signal: abortable(timeout),
      });
      if (!res.ok) return { ok: false, reason: `the local vision model ${model} returned HTTP ${res.status}` };
      return accept(model, String(((await res.json()) as { message?: { content?: string } }).message?.content ?? ''));
    } catch (err) { return { ok: false, reason: `the local vision model ${model} failed: ${err instanceof Error ? err.message : String(err)}` }; }
  };
}
