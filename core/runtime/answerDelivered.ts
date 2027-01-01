import { keepAliveFor } from './ollamaResidency';
import { engineAwareChat } from './inference/engineChat';
import { isNonOllamaLocalRef } from './inference/engineRegistry';
/**
 * Build 318: an answer turn whose reply only acknowledges the message is asked once for the answer itself.
 *
 * Eval 2026-12-10 (fixab-and-holdout-c-clean-report.md, persona A/B): the most common Pandesh-caused failure, with the butler
 * persona on and off, was a reply that only acknowledged a change and gave nothing: "Ab sirf Hindi mein batao" ->
 * "ठीक है, अब मैं केवल हिंदी में बात करूँगा।", "For this answer only, use a bullet list of three points" -> "I shall provide my
 * response in a bulleted list of three points.", "Don't apologize" -> "Understood, sir.", and planning questions answered
 * with "I shall require the file ... I await your instructions". Gemma answering directly did not do this. A prompt clause
 * alone did not stop it (the A/B of 34eb8d3 regressed on exactly these turns).
 *
 * No phrase list decides it: the same local model is asked one short question, in any language, whether the reply gives
 * what the message asks for. Only answer turns (not requests to do something), with no tool call, with a short reply, on a
 * local model are checked, so a normal answer costs nothing and a short one about half a second. Any error leaves the
 * reply as it is.
 */

/** Replies longer than this are not checked: an acknowledgement-only reply is short. */
export const ANSWER_CHECK_MAX_CHARS = 700;

export interface AnswerCheckGate {
  requestKind: 'action' | 'answer';
  toolCalls: number;
  reply: string;
  cloud: boolean;
  aborted: boolean;
}

export function answerCheckApplies(g: AnswerCheckGate): boolean {
  const reply = g.reply.trim();
  return !g.aborted && !g.cloud && g.requestKind === 'answer' && g.toolCalls === 0 && reply.length > 0 && reply.length <= ANSWER_CHECK_MAX_CHARS;
}

const CHECK_SYSTEM = 'You check one reply of an assistant to the user. Answer with exactly one word: DELIVERS or ACKNOWLEDGES_ONLY.';

export function answerCheckMessages(request: string, reply: string, previousReply?: string): Array<{ role: 'system' | 'user'; content: string }> {
  const previous = previousReply?.trim() ? `The assistant's previous reply, for context:\n<<<\n${previousReply.trim().slice(0, 1500)}\n>>>\n\n` : '';
  return [
    { role: 'system', content: CHECK_SYSTEM },
    {
      role: 'user',
      content: `${previous}The user's latest message:\n<<<\n${request.trim().slice(0, 1500)}\n>>>\n\nThe assistant's reply to it:\n<<<\n${reply.trim()}\n>>>\n\n`
        + 'Does this reply itself give the user what the latest message asks for (the information, text, list, plan, steps, translation, or the previous answer changed as asked)? '
        + 'Or does it only acknowledge the message, say what it will do, or wait for instructions or a file instead of giving it? '
        + 'A short reply that answers is DELIVERS. A reply that asks a question the message really leaves open is DELIVERS. '
        + 'Answer DELIVERS or ACKNOWLEDGES_ONLY.',
    },
  ];
}

export function parseAnswerCheck(text: string): 'delivers' | 'acknowledges' | null {
  const t = String(text ?? '').toUpperCase();
  if (t.includes('ACKNOWLEDGES_ONLY') || /\bACKNOWLEDGES\b/.test(t)) return 'acknowledges';
  if (t.includes('DELIVERS')) return 'delivers';
  return null;
}

/** The one continuation an acknowledgement-only answer gets. */
export const ANSWER_CONTINUATION_PROMPT = 'Continue now: your reply only acknowledged the latest message or said what you will do, and nothing runs after your reply ends. '
  + 'Write the answer itself now, complete, in the form the latest message asks for. If it changes your previous answer (another language, format, length, tone, platform or limit), give that answer again, changed. '
  + 'Answer in the reply: do not ask for a file, declare a plan or offer to carry anything out unless the latest message asks you to do it.';

export interface AnswerCheckDeps {
  baseUrl: string;
  model: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * One short closed question to the local model (native Ollama /api/chat, thinking off). It must not make Ollama reload the model: it uses
 * exactly the window the loaded model has (/api/ps context_length), and is skipped when that is unknown or the model is
 * not loaded. null = no answer.
 */
export async function askLoadedModel(deps: AnswerCheckDeps, messages: Array<{ role: 'system' | 'user'; content: string }>, how: { maxTokens?: number; format?: object } = {}): Promise<string | null> {
  const root = deps.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
  const doFetch = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 20_000);
  try {
    // A model on another local engine (llama-swap#…, the primary Qwen4) has no Ollama /api/ps entry: it is asked through
    // that engine (engineChat.ts) instead of the check being skipped for it.
    const otherEngine = isNonOllamaLocalRef(deps.model);
    let numCtx: number | undefined;
    if (!otherEngine) {
      const ps = await doFetch(`${root}/api/ps`, { signal: controller.signal });
      if (!ps.ok) return null;
      const loaded = ((await ps.json()) as { models?: Array<{ name?: string; model?: string; context_length?: number }> })?.models ?? [];
      numCtx = loaded.find((m) => m.name === deps.model || m.model === deps.model)?.context_length;
      if (!numCtx || !Number.isFinite(numCtx)) return null;
    }
    const res = await engineAwareChat(doFetch, `${root}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: deps.model,
        messages,
        stream: false,
        think: false,
        ...(otherEngine ? {} : { keep_alive: keepAliveFor(deps.model) }),
        ...(how.format ? { format: how.format } : {}),
        options: { temperature: 0, num_predict: how.maxTokens ?? 8, ...(numCtx ? { num_ctx: numCtx } : {}) },
      }),
    });
    if (!res.ok) return null;
    const body = await res.json() as { message?: { content?: string } };
    return body?.message?.content ?? '';
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** null = no verdict, the reply stays as it is. */
export async function checkAnswerDelivered(deps: AnswerCheckDeps, request: string, reply: string, previousReply?: string): Promise<'delivers' | 'acknowledges' | null> {
  return parseAnswerCheck(await askLoadedModel(deps, answerCheckMessages(request, reply, previousReply)) ?? '');
}
