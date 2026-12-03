/**
 * Desktop interaction routing: no-repo chat vs Local Core / mission.
 * Pure helpers — unit-tested; used by desktopSession.submitTask and renderer.
 */

import { hasSoftwareBuildIntent } from '../../../../core/domain/softwareIntent';

/** Host-side stand-in id used before Core has created a conversation (image/video turns). It is never a Core conversation. */
export const PLACEHOLDER_CONVERSATION_PREFIX = 'image_';
export function isPlaceholderConversationId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(PLACEHOLDER_CONVERSATION_PREFIX);
}

export type DesktopInteractionMode = 'chat' | 'local_core' | 'mission';
export type DesktopTurnOutcome = 'completed' | 'failed' | 'cancelled';
export type DesktopRequestedMode = 'baat_kar' | 'saath_kar';

/**
 * Truthful "what actually happened" label, independent of the coarser
 * completed/failed/cancelled state machine above. `artifact_created` is
 * reserved for the future Core-owned artifact capability (deferred — see
 * AI_OS_ROADMAP.md "Shared artifact subsystem") and is never produced today.
 */
export type DesktopTurnOutcomeKind = 'answered' | 'artifact_created' | 'workspace_changed' | 'blocked_needs_workspace' | 'failed';

export interface DesktopInteractionPlan {
  mode: DesktopInteractionMode;
  requestedMode: DesktopRequestedMode;
  /** When set, refuse submit and show this to the operator (do not call Core). */
  blockReason?: string;
  /** True when `blockReason` specifically means "select a repository", so the
   * caller can surface a Select-folder action rather than a bare error. */
  needsWorkspace?: boolean;
  /** True when `blockReason` means "the folder is read-only for Pandesh". */
  needsWorkspaceWrite?: boolean;
}

/** Why a worker that changes files is not started in a read-only folder, and how the person changes that. */
export const READ_ONLY_FOLDER_BLOCK = 'This folder is read-only for Pandesh, so this worker was not started. To let Pandesh change files there, open the folder menu next to the message box and choose Allow writing.';

/** A request phrased as "write/create/save/generate a file" — deliberately
 * narrow (create-shaped verbs + a file/script noun or a filename-looking
 * token) so an ordinary question about existing code is never misclassified.
 * Editing/fixing an existing file is a separate, already-governed path
 * (`propose_text_edit`) and is not this heuristic's concern. */
const FILE_CREATION_VERB = /\b(write|create|save|generate|make)\b/i;
const FILE_CREATION_NOUN = /\b(file|script|program|module|app|application)\b|\.\w{1,6}(?=[\s,.!?;:]|$)/i;

/** A slideshow or promo video made from pictures is a Workshop video (create_video), not a file in a repository: the
 * file names in such a message ("stall-1.png") are its inputs, not something to write. */
const WORKSHOP_VIDEO_REQUEST = /\b(?:slide ?shows?|promo(?:tional)? (?:video|clip|reel)s?)\b/i;

export function detectFileCreationIntent(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (WORKSHOP_VIDEO_REQUEST.test(trimmed)) return false;
  // Task 15 (2026-12-03): "Open Notepad and write ... save it as a new file" was stopped here with "Select a repository":
  // the app writes that file (into Pandesh's operator folder, under the operator rules), not a coding worker.
  if (OPERATE_APP_REQUEST.test(trimmed)) return false;
  return FILE_CREATION_VERB.test(trimmed) && FILE_CREATION_NOUN.test(trimmed);
}

/** A request to do the work in a Windows app ("open Notepad and ...", "in Paint", "with Excel"). */
const OPERATE_APP_REQUEST = /\b(?:open|use|using|in|with|start|launch|öffne|mit)\s+(?:the\s+|my\s+)?(?:notepad|editor|paint|calculator|rechner|wordpad|microsoft\s+word|word|excel|powerpoint|outlook|onenote|file\s+explorer|explorer|snipping\s+tool)\b/i;

/** A request phrased as "generate/draw/make/paint/render ... an image/photo/
 * picture/artwork/illustration ..." — deliberately narrow, mirroring
 * `detectFileCreationIntent` above, so an ordinary question is never
 * misclassified as a request to run the governed Image Studio capability. */
const IMAGE_GENERATION_VERB = /\b(generate|create|draw|make|paint|render)\b/i;
const IMAGE_GENERATION_NOUN = /\b(image|photo|picture|artwork|illustration|painting|sketch|portrait|landscape|wallpaper|poster|logo|icon|avatar|scene)\b/i;
const IMAGE_GENERATION_LEADING_PHRASE =
  /^\s*(?:please\s+)?(?:generate|create|draw|make|paint|render)\s+(?:me\s+|us\s+)?(?:an?\s+)?((?:[\w-]+\s+){0,3}?)(?:image|photo|picture|artwork|illustration|painting|sketch|portrait|landscape|wallpaper|poster|logo|icon|avatar|scene)s?\s+(?:of|showing|depicting)?\s*/i;
/** "Imagine <a described scene> ... generate/draw/paint/render that" — a
 * visually-described subject followed by a referential ask to produce it.
 * Deliberately excludes "make"/"create" here (unlike the noun-based check
 * above): "make it work"/"create that file" are common, unrelated coding
 * requests, and requiring the earlier "imagine" keeps this pattern narrow. */
const IMAGE_GENERATION_IMAGINE_REFERENT = /\bimagine\b[\s\S]*?\b(generate|draw|paint|render)\s+(?:that|this|it)\b/i;

/**
 * A brief for development work is never a picture request, whatever nouns it contains. Live run 2026-11-23: a brief that
 * began "Investigate the poor 3D house result in Pandesh Workshop. The current scene is technically valid ..." and went on
 * to ask for a Three.js project with tests was sent straight to the Image Studio ("create" + "scene"), and a picture of a
 * house came back. Saying outright that it is not an image task settles it too.
 */
const DEVELOPER_WORK = /\b(?:investigate|implement(?:ation)?|reproduce|worktree|three\.?js|blender|babylon(?:\.?js)?|coding agent|end-to-end|tool (?:interface|schema)|unit tests?|regression tests?|pull request)\b/i;
const SAYS_NOT_AN_IMAGE = /\bnot an? (?:image|picture)(?:[- ]generation)? (?:task|request|job)\b|\bdo not (?:call|use|run)\b[^.\n]{0,40}\bimage[- ]generation\b/i;
export function isDeveloperBrief(text: string): boolean {
  return DEVELOPER_WORK.test(text) || SAYS_NOT_AN_IMAGE.test(text);
}

export function detectImageGenerationIntent(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (isDeveloperBrief(trimmed)) return false;
  // "Build an app that generates images" is software work: the build intent always wins over media keywords.
  if (hasSoftwareBuildIntent(trimmed)) return false;
  if (IMAGE_GENERATION_IMAGINE_REFERENT.test(trimmed)) return true;
  return IMAGE_GENERATION_VERB.test(trimmed) && IMAGE_GENERATION_NOUN.test(trimmed);
}

const ANIME_STYLE = /\b(anime|manga|chibi|cel[- ]shaded|cartoon|illustration|kawaii|waifu)\b/i;

const VIDEO_REQUEST = /\b(generate|create|make|render|produce)\b[\s\S]{0,40}\b(video|clip|animation|movie)\b/i;
const ANIMATE_REQUEST = /\banimate\b|\bmake (?:it|this|the image) move\b|\bbring (?:it|this) to life\b/i;
const VARIATIONS_REQUEST = /\b(variations?|versions|alternatives|variants)\b/i;
const EDIT_REQUEST = /\b(change|replace|swap|make|turn|edit|add|remove|put)\b[\s\S]{0,60}\b(background|sky|it|this|image|picture|photo|colou?r|style|scene|lighting|weather|season)\b/i;
const COUNT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, a: 1, couple: 2 };

export type MediaFollowUp =
  | { kind: 'variations'; count: number }
  | { kind: 'edit' }
  | { kind: 'animate' };

/** Requests that act on the conversation's most recent image (only
 * meaningful when such an image exists). */
export function detectImageFollowUp(text: string): MediaFollowUp | null {
  const t = text.trim();
  if (!t) return null;
  if (hasSoftwareBuildIntent(t)) return null;
  if (isDeveloperBrief(t)) return null;
  if (ANIMATE_REQUEST.test(t)) return { kind: 'animate' };
  if (VARIATIONS_REQUEST.test(t)) {
    const m = /\b(\d+|one|two|three|four|couple)\b\s+(?:more\s+)?(?:variations?|versions|alternatives|variants)/i.exec(t);
    const raw = m?.[1]?.toLowerCase();
    const count = raw ? (COUNT_WORDS[raw] ?? Number(raw)) : 4;
    return { kind: 'variations', count: Math.min(4, Math.max(1, count || 4)) };
  }
  if (EDIT_REQUEST.test(t) && !/\b(file|code|function|repo|folder)\b/i.test(t)) return { kind: 'edit' };
  return null;
}

/**
 * A video that has to be produced (written, narrated, subtitled, scored, packaged for a platform, or longer than a
 * short clip) is not one text-to-video render. Found on the Jarvis pass: "create a 60-90 second faceless bedtime story
 * video ... narrate it, add subtitles and music, prepare everything for YouTube" was taken here and answered with a
 * four-second silent clip. Such a request goes to the lead, which plans it with its specialists.
 */
const VIDEO_PRODUCTION = /\b(?:narrat\w*|voice-?over|subtitles?|captions?|music|soundtrack|script|stor(?:y|ies)|faceless|youtube|tiktok|instagram|thumbnail|upload|publish\w*|episode|tutorial|explainer|documentary|scenes?)\b|\b(?:[2-9]\d|\d{3,})\s*(?:-|–|to)?\s*(?:\d+\s*)?(?:s|sec|secs|seconds?)\b|\b\d+(?:[.,]\d+)?\s*(?:-|–|to)?\s*(?:\d+\s*)?(?:min|mins|minutes?)\b/i;

export function isVideoProductionRequest(text: string): boolean {
  return VIDEO_PRODUCTION.test(text);
}

export function detectVideoGenerationIntent(text: string): boolean {
  const t = text.trim();
  return !hasSoftwareBuildIntent(t) && VIDEO_REQUEST.test(t) && !isVideoProductionRequest(t);
}

/** "Generate a short cinematic clip of X" → "cinematic, X". */
export function extractVideoPrompt(text: string): string {
  const m = /^\s*(?:please\s+)?(?:generate|create|make|render|produce)\s+(?:me\s+)?(?:an?\s+)?((?:[\w-]+\s+){0,3}?)(?:video|clip|animation|movie)\s+(?:of|showing|about)?\s*/i.exec(text.trim());
  if (!m) return text.trim();
  const style = (m[1] ?? '').replace(/\b(short|quick|small|brief|\d+[- ]?(?:s|sec|second)s?)\b/gi, '').trim();
  const subject = text.trim().slice(m[0].length).trim();
  if (!subject) return text.trim();
  return style ? `${style}, ${subject}` : subject;
}

/** Turns an edit instruction into a prompt for image-to-image on top of the
 * original prompt ("change the background to a snowy mountain landscape"). */
export function composeEditPrompt(originalPrompt: string, instruction: string): string {
  const base = originalPrompt.replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
  const bg = /\b(?:change|replace|swap|make|turn)\s+(?:the\s+)?background\s+(?:to|into|with|for)\s+(.+)/i.exec(instruction);
  if (bg) {
    const scene = bg[1].replace(/[.!]+$/, '');
    const subject = base.replace(/\bin (?:the )?[\w\s]+? at [\w\s]+$/i, '').replace(/\b(?:at )?(?:sunset|sunrise|dusk|dawn|night)\b/gi, '').replace(/[,\s]+$/, '').trim();
    const winter = /\b(snow|snowy|winter|ice|icy)\b/i.test(scene) ? ', winter, snow-covered ground and trees' : '';
    return `${subject}, ${scene} in the background${winter}`;
  }
  return `${base}, ${instruction.replace(/[.!]+$/, '')}`;
}

/** Picks the installed checkpoint that fits the request's style: anime-style
 * prompts use an anime checkpoint; everything else prefers an SDXL photoreal
 * one (far better than the SD 1.5 "general" fallback on a 24 GB GPU). Models
 * that need a special workflow (e.g. Qwen-Image turbo + LoRA) are skipped. */
export function selectImageCheckpoint(prompt: string, checkpoints: Array<{ name: string; category: string }>): string | undefined {
  const usable = checkpoints.filter((c) => /\.(safetensors|ckpt)$/i.test(c.name));
  const byCategory = (category: string) => usable.filter((c) => c.category.toLowerCase() === category);
  const preferXl = (list: Array<{ name: string }>) => list.find((c) => /xl/i.test(c.name)) ?? list[0];
  const wanted = ANIME_STYLE.test(prompt) ? ['anime', 'photoreal', 'general'] : ['photoreal', 'general', 'anime'];
  for (const category of wanted) {
    const pick = preferXl(byCategory(category));
    if (pick) return pick.name;
  }
  return usable[0]?.name ?? checkpoints[0]?.name;
}

/** Strips the instructional lead-in ("generate an image of ...") so the
 * remainder reads as a plain image-generation prompt. Falls back to the
 * original text when stripping would leave nothing. */
export function extractImageGenerationPrompt(text: string): string {
  const trimmed = text.trim();
  const match = IMAGE_GENERATION_LEADING_PHRASE.exec(trimmed);
  if (!match) return stripImageInstructions(trimmed) || trimmed;
  // Keep style words that sat before the noun ("photorealistic image of …").
  const style = (match[1] ?? '').trim();
  const subject = stripImageInstructions(trimmed.slice(match[0].length).trim());
  if (!subject) return trimmed;
  return style ? `${style}, ${subject}` : subject;
}

/** "using my local image-generation tools", "with ComfyUI", … — how to make it, not what to draw. */
const IMAGE_TOOL_PHRASE = /\s*,?\s*\b(?:using|with|via|through|on)\s+(?:my|the|your|a|our)?\s*(?:local\s+|own\s+)?(?:image[- ]generation|image|comfy\s*ui|comfyui|stable\s+diffusion|sdxl|flux|ai|diffusion)\s*(?:tools?|models?|setup|studio|generator|pipeline)?\b/gi;
/** A following sentence that tells Pandesh what to do with the result (save, name, show, open…). */
const IMAGE_FOLLOW_UP_SENTENCE = /(?:[.;!]\s+|\s+(?:and|then)\s+)(?:then\s+|also\s+|please\s+|and\s+)?(?:save|store|put|name|call|show|tell|open|send|keep|write|place|export|copy|move|give|let)\b[\s\S]*$/i;

/** D14: instruction text ("using my local image-generation tools. Save the resulting image…") is not part of the picture. */
function stripImageInstructions(subject: string): string {
  const stripped = subject.replace(IMAGE_FOLLOW_UP_SENTENCE, '').replace(IMAGE_TOOL_PHRASE, '');
  if (stripped === subject) return subject;
  return stripped.replace(/\s{2,}/g, ' ').replace(/[\s,;:.]+$/, '').trim();
}

/** A request asking about weather/temperature/forecast conditions. Plain
 * chat has no tool access at all (see `image_generate`'s identical
 * constraint), so this is routed the same way image-generation requests
 * are: detected here, dispatched directly through the governed
 * `get_weather` capability, never left to the model's own tool-calling. */
const WEATHER_NOUN = /\b(weather|temperature|forecast|rain(?:ing|y)?|snow(?:ing|y)?|humidity)\b/i;
const MAKES_SOMETHING = /\b(?:create|set up|add|make|build|write|draft|organi[sz]e|plan)\b[^.?!]{0,80}\b(?:projects?|tasks?|checklist|list|dashboard|report|file|document|app|script|page|notes?)\b|\b(?:projects?|tasks?|checklist)\s*:/i;
const ASKS_ABOUT_WEATHER = /\b(?:what(?:'s| is| will)|how(?:'s| is)|will it|is it (?:going to )?|tell me|check|show me)\b[^.?!]{0,25}\b(?:the )?(?:weather|temperature|forecast|rain|snow)\b[^.?!]{0,40}\b(?:in|for|at|today|tomorrow|tonight|now)\b/i;
const WEATHER_LOCATION_PHRASE =
  /\b(?:weather|temperature|forecast|rain(?:ing|y)?|snow(?:ing|y)?)\b(?:\s+\w+)*?\s+(?:in|for|at)\s+([a-z\u00C0-\u024F][a-z\u00C0-\u024F\s.',-]*?)(?=\s+(?:right now|today|tonight|tomorrow|currently|now|this (?:week|morning|afternoon|evening|weekend)|for (?:today|tonight|tomorrow|now|this)|please)\b|[?.!]|$)/i;

/** A temperature that is not the weather: a room sensor, a device, food, a body (micro-test DEV-018). */
const NOT_WEATHER_TEMPERATURE = /\b(?:room|indoor|inside|sensor|thermostat|cpu|gpu|processor|graphics card|drive|disk|ssd|battery|laptop|pc|computer|device|oven|fridge|freezer|water|body|fever|engine|coffee|tea|milk|oil)\b[^.?!]{0,30}\btemperature\b|\btemperature\b[^.?!]{0,30}\b(?:sensor|reading|room|cpu|gpu|pc|computer|device|oven|fridge|freezer|body|water|engine|coffee|tea|milk|oil|bake|baking|cook|cooking)\b/i;
/**
 * Another request in the same message (micro-test RES-025: "Check my free disk space and also look up today's weather
 * in Ulm" — the shortcut answered only the weather and the disk part was lost). Such a message goes to Core, whose
 * model has the weather tool too and can do both.
 */
// Lookups only: an instruction to create or organise something next to a weather question keeps the earlier design
// (weatherRoutingChallenge: "Create a packing list and tell me the weather in Rome tomorrow" stays a weather question).
const OTHER_REQUEST = /^\s*(?:(?:please|can you|could you)\s+)?(?:check|show|list|find|open|read|calculate|count|search|look for|summari[sz]e)\b/i;
function hasOtherRequest(text: string): boolean {
  const clauses = text.split(/\s*(?:[,;]|\band also\b|\band then\b|\balso\b|\bthen\b|\band\b|\bplus\b)\s*/i).filter((c) => c.trim());
  if (clauses.length < 2) return false;
  return clauses.some((c) => !WEATHER_NOUN.test(c) && OTHER_REQUEST.test(c));
}

export function detectWeatherIntent(text: string, lastLocation?: string | null): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (detectImageGenerationIntent(trimmed)) return false;
  // Real-world challenge: "Set up a new project … with three tasks: buy timber, check the weather forecast, build the
  // frame" was answered "Which location?" and never reached Core. A weather word inside an instruction to create or
  // organise something is part of that work, unless the message also asks about the weather itself.
  if (MAKES_SOMETHING.test(trimmed) && !ASKS_ABOUT_WEATHER.test(trimmed)) return false;
  if (NOT_WEATHER_TEMPERATURE.test(trimmed)) return false;
  if (hasOtherRequest(trimmed)) return false;
  if (WEATHER_NOUN.test(trimmed)) return true;
  // If a weather location is already established in context, relative time follow-ups are weather queries
  if (lastLocation && /\b(?:tomorrow|evening|morning|tonight|this afternoon|weekend)\b/i.test(trimmed)) {
    return true;
  }
  return false;
}

/** Extracts the place name from a weather question ("what's the weather in
 * Ulm?" -> "Ulm"). Returns null when no location phrase is found — the
 * caller must ask the user rather than guess a location. */
export function extractWeatherLocation(text: string): string | null {
  const match = WEATHER_LOCATION_PHRASE.exec(text.trim());
  let location = match?.[1]?.trim();
  if (location) {
    location = location.replace(/,\s*$/, '').trim();
    return location.length <= 200 ? location : null;
  }
  return null;
}

export function extractWeatherComparison(text: string): { locationA: string; locationB: string } | null {
  const match = text.match(/\bcompare\s+(?:the\s+)?(?:today'?s\s+)?weather\s+(?:between|in|for)?\s+([A-Za-z\u00C0-\u024F\s.,-]+?)\s+(?:and|vs\.?|versus)\s+([A-Za-z\u00C0-\u024F\s.,-]+?)(?=[.?!\n]|$)/i)
    || text.match(/\bweather\s+in\s+([A-Za-z\u00C0-\u024F\s.,-]+?)\s+(?:and|vs\.?|versus)\s+(?:in\s+)?([A-Za-z\u00C0-\u024F\s.,-]+?)(?=[.?!\n]|$)/i);
  if (match) {
    const a = match[1].trim().replace(/,\s*$/, '');
    const b = match[2].trim().replace(/,\s*$/, '');
    if (a && b && a.toLowerCase() !== b.toLowerCase()) {
      return { locationA: a, locationB: b };
    }
  }
  return null;
}

/**
 * A direct answer to "Which location?" — "Ulm", "in Ulm", "it's Ulm" — has
 * no weather noun of its own, so it never matches `WEATHER_LOCATION_PHRASE`
 * or even routes through weather-intent detection. Callers use this only
 * when a clarification is specifically pending, so a short reply is treated
 * as the place name rather than guessed at from arbitrary chat text.
 */
export function extractBareLocationAnswer(text: string): string | null {
  const stripped = text
    .trim()
    .replace(/^(?:it'?s|it\s+is|in|at|for|near)\s+/i, '')
    .replace(/[?.!]+$/, '')
    .trim();
  if (!stripped || stripped.length > 80) return null;
  // Reject anything that still reads as a full sentence/question rather
  // than a bare place name (a real follow-up question, not an answer).
  if (/[?]/.test(text) || stripped.split(/\s+/).length > 5) return null;
  return stripped;
}

/**
 * Ordinary conversation works without a repository (Core baat_kar chat).
 * Local Core and autonomous mission require a selected folder. A
 * file-creation-shaped request is routed through the existing governed
 * autonomous-mission path whenever a repository is selected — that loop
 * already refuses to report completion without a real, validated,
 * committed mutation (see `missionObservations.ts` `completionRefusal`) —
 * rather than the read-only Local Core path or plain chat, neither of which
 * can create a file, so as not to let either one report false success.
 */
export function planDesktopInteraction(input: {
  hasFolder: boolean;
  workerId: string;
  goalText?: string;
  /** False when the person let Pandesh read the folder but not change it (host/workspaceAccess.ts). Default true. */
  workspaceWritable?: boolean;
}): DesktopInteractionPlan {
  const worker = (input.workerId || 'local-core').trim();
  const wantsFileCreation = Boolean(input.goalText) && detectFileCreationIntent(input.goalText!);
  if (input.hasFolder && input.workspaceWritable === false) {
    // A read-only folder: a worker that exists to change files is refused before anything is sent. Anything else,
    // a request that sounds like making a file included, goes the read-only way: Core refuses every write there and
    // the answer says so, instead of this window guessing from words ("make a list of the files" changes nothing).
    if (worker === 'autonomous-mission' || worker === 'opencode' || worker === 'hermes') {
      return { mode: 'mission', requestedMode: 'saath_kar', blockReason: READ_ONLY_FOLDER_BLOCK, needsWorkspaceWrite: true };
    }
    return { mode: 'local_core', requestedMode: 'saath_kar' };
  }
  if (!input.hasFolder) {
    if (worker === 'autonomous-mission' || worker === 'opencode') {
      return {
        mode: 'mission',
        requestedMode: 'saath_kar',
        blockReason: worker === 'opencode'
          ? 'Select a repository before running OpenCode.'
          : 'Select a repository before starting an autonomous mission.',
        needsWorkspace: true,
      };
    }
    if (wantsFileCreation) {
      return {
        mode: 'chat',
        requestedMode: 'baat_kar',
        blockReason: 'Select a repository to create this file — Jarvis cannot write files without one.',
        needsWorkspace: true,
      };
    }
    // Default worker is local-core; without a folder that path cannot run.
    // Route to ordinary chat instead of submitting a Local Core attempt that
    // immediately fails and historically rendered as "Completed".
    return { mode: 'chat', requestedMode: 'baat_kar' };
  }
  if (worker === 'autonomous-mission' || wantsFileCreation) {
    return { mode: 'mission', requestedMode: 'saath_kar' };
  }
  if (worker === 'local-core') {
    return { mode: 'local_core', requestedMode: 'saath_kar' };
  }
  return { mode: 'mission', requestedMode: 'saath_kar' };
}

/** Maps a terminal turn to the truthful "what happened" label. `mission`
 * mode only ever reports `completed` once a real mutation was approved,
 * validated, and delivered (see `completionRefusal`), so a completed
 * mission turn is safely `workspace_changed`; chat/local_core turns can
 * never mutate anything, so a completed one is always `answered` — never a
 * false claim that a file was written. */
export function classifyTurnOutcomeKind(input: {
  outcome: DesktopTurnOutcome;
  mode: DesktopInteractionMode;
}): DesktopTurnOutcomeKind | null {
  if (input.outcome === 'failed') return 'failed';
  if (input.outcome === 'cancelled') return null;
  if (input.outcome === 'completed') {
    return input.mode === 'mission' ? 'workspace_changed' : 'answered';
  }
  return null;
}

/**
 * Terminal UI state from explicit outcome / event kinds — never from “attempt
 * ended” alone. Failure reasons that omit the word “fail” must still show Failed.
 */
export function deriveTerminalJarvisState(input: {
  lastTurnOutcome?: DesktopTurnOutcome | null;
  terminal: boolean;
  diagnostics?: ReadonlyArray<{ kind?: string; eventType?: string }>;
  finalOutcome?: string | null;
}): 'completed' | 'failed' | 'cancelled' | null {
  if (input.lastTurnOutcome === 'completed') return 'completed';
  if (input.lastTurnOutcome === 'failed') return 'failed';
  if (input.lastTurnOutcome === 'cancelled') return 'cancelled';
  if (!input.terminal) return null;

  const diags = input.diagnostics ?? [];
  if (diags.some((e) => e.kind === 'cancelled' || e.eventType === 'attempt_cancelled')) {
    return 'cancelled';
  }
  if (diags.some((e) => e.kind === 'error' || e.eventType === 'attempt_failed')) {
    return 'failed';
  }
  if (diags.some((e) => e.kind === 'result')) {
    return 'completed';
  }
  // Terminal without a successful result event → failed (do not infer success).
  if (input.finalOutcome) return 'failed';
  return 'failed';
}

/**
 * A send that only asks to stop the running work ("stop", "cancel that", "please halt"). It is routed
 * to cancellation immediately instead of waiting behind the work it is meant to end. Anything that
 * carries more content ("stop using tabs and use spaces") is an instruction, not a Stop.
 */
// Micro-tests RES-003 ("Cancel the active test task now.") and REC-006 ("No, cancel that."): the earlier pattern
// missed both, so the cancel waited in the queue behind the very work it was meant to stop.
const STOP_OBJECT = String.raw`(?:it|that|this|everything|all|now|working|coding|please|immediately|right\s+now|(?:the|this|that|my|your)\s+(?:(?:active|current|running|test|background|whole|last)\s+){0,3}(?:task|job|work|request|run|search|download|command|process|one|thing))`;
const STOP_INTENT = new RegExp(String.raw`^\s*(?:(?:no|nope|wait|ok|okay|hey)[,.!]?\s+)*(?:(?:please|pls)\s+)?(?:stop|cancel|halt|abort|kill)(?:\s+${STOP_OBJECT})*\s*[.!]*\s*$`, 'i');

export function isStopIntent(text: string): boolean {
  return STOP_INTENT.test(text);
}
