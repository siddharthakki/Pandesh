/**
 * Context accounting for local models.
 *
 * Why this exists (production, 2026-11-28): Pandesh estimated prompts as characters / 4. JSON tool definitions and
 * tool results tokenize at about 3 characters per token, so a prompt estimated at 25K tokens was really 32.4K in a
 * 32,768-token window, the model had ~350 tokens left, answered "The", and the turn was recorded as completed.
 *
 * Three small pieces, all pure and deterministic:
 *  - a per-model characters-per-token ratio calibrated from the engine's real prompt token count,
 *  - the largest prompt a window may carry (contextKeeper.ts brings every call under it),
 *  - a bound for one tool result (what the model sees; the full result stays in the journal).
 */

import { cutKeepingBlock } from './untrustedBlock';

/** Conservative until a model has been measured: JSON-heavy prompts measured 2.9–3.2 chars per token. */
export const DEFAULT_CHARS_PER_TOKEN = 3.0;
const MIN_CHARS_PER_TOKEN = 2.0;
const MAX_CHARS_PER_TOKEN = 4.2;
/** What one picture is counted as when the engine has not said (Pi counts 1,371; vision models take 256 to about 1,400). */
export const IMAGE_TOKENS = 1_400;

const ratios = new Map<string, number>();

/**
 * The size of a text in the two kinds of characters that cost differently. Digits and non-Latin scripts cost about one token
 * each whatever the model's ratio is: a turn that added 24,000 characters of figures went from 12,600 to 24,900 tokens
 * (2026-12-22), while its prose measured 3.9 characters per token.
 */
export interface TextSize { chars: number; dense: number }
export function textSize(text: string): TextSize {
  let dense = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if ((c >= 48 && c <= 57) || (c >= 0x590 && !(c >= 0x2000 && c <= 0x206f))) dense += 1;
  }
  return { chars: text.length, dense };
}
export const addSize = (a: TextSize, b: TextSize): TextSize => ({ chars: a.chars + b.chars, dense: a.dense + b.dense });

/** Records one real measurement (characters sent, tokens the engine counted). Smoothed so one odd prompt cannot swing it. */
export function recordPromptCalibration(model: string, totalChars: number, promptTokens: number, dense = 0): void {
  if (!model || !(totalChars > 2_000) || !(promptTokens > 500)) return;
  // Mostly figures: the few other characters say nothing about the ratio.
  if (dense * 2 > totalChars || promptTokens - dense < 300) return;
  const observed = Math.min(MAX_CHARS_PER_TOKEN, Math.max(MIN_CHARS_PER_TOKEN, (totalChars - dense) / (promptTokens - dense)));
  const previous = ratios.get(model);
  // Lean low (more tokens per char): under-estimating a prompt is the expensive mistake.
  const next = previous == null ? observed : Math.min(observed, previous * 0.7 + observed * 0.3);
  ratios.set(model, Number(next.toFixed(3)));
}

export function charsPerToken(model: string | undefined): number {
  return (model && ratios.get(model)) || DEFAULT_CHARS_PER_TOKEN;
}

export function estimatePromptTokens(totalChars: number, model: string | undefined, dense = 0): number {
  return Math.ceil((totalChars - dense) / charsPerToken(model) + dense);
}

/** Room every call keeps for the template around the messages and for the smallest useful answer. */
const CALL_MARGIN_TOKENS = 3_072;
/** The window a call needs for a prompt of this many estimated tokens. */
export function windowNeeded(promptTokens: number): number {
  return Math.ceil(promptTokens * 1.05) + CALL_MARGIN_TOKENS;
}
/** The largest prompt Core sends in a window: about a fifth stays free for the answer, and the call never asks for a larger window. */
export function promptCeilingTokens(windowTokens: number): number {
  const answer = Math.min(12_288, Math.max(4_096, Math.floor(windowTokens * 0.1875)));
  return Math.max(1_024, Math.min(windowTokens - answer, Math.floor((windowTokens - CALL_MARGIN_TOKENS) / 1.05) - 1));
}

/** Test hook. */
export function resetPromptCalibration(): void {
  ratios.clear();
}

/** The most a single tool result may add to the model's context. The complete result is kept in the tool journal. */
export const TOOL_RESULT_MODEL_CAP_CHARS = 12_000;
const TOOL_RESULT_MODEL_CAP_MAX_CHARS = 24_000;

/**
 * The cap for a model whose window is known: about 12 percent of it, so a large window shows more of a file or a test
 * run. Never below the fixed cap, never above twice that; contextKeeper.ts holds it to the room the turn has left.
 */
export function toolResultCapChars(windowTokens: number | undefined, model: string | undefined): number {
  if (!windowTokens) return TOOL_RESULT_MODEL_CAP_CHARS;
  const share = Math.floor(windowTokens * charsPerToken(model) * 0.12);
  return Math.min(TOOL_RESULT_MODEL_CAP_MAX_CHARS, Math.max(TOOL_RESULT_MODEL_CAP_CHARS, share));
}

/**
 * How many characters of earlier conversation turns a request may carry: half of the context window, minus the fixed
 * parts (system prompt, turn state, tool definitions), never below 4,000.
 */
export function historyBudgetChars(input: { windowTokens: number; model: string | undefined; fixedChars: number }): number {
  return Math.max(4_000, Math.floor(input.windowTokens * charsPerToken(input.model) * 0.5) - input.fixedChars);
}

/**
 * Bounds one tool result for the model. Keeps the start (structure, first items) and the end, and says exactly what
 * was left out and how to get it, so the model never mistakes a partial result for a complete one.
 */
export function boundToolResultText(text: string, maxChars = TOOL_RESULT_MODEL_CAP_CHARS, recordId?: string | null): { text: string; omitted: number } {
  if (text.length <= maxChars) return { text, omitted: 0 };
  const tail = Math.floor(maxChars * 0.2);
  const head = maxChars - tail;
  const omitted = text.length - head - tail;
  const note = `\n[… ${omitted} characters of this result were left out to keep the conversation within the model's window. `
    + `This is NOT the complete result: ${recordId ? `read the rest with recall_execution {"ref":"${recordId}","from":${head}}, or ` : ''}narrow the request (a more specific query, one item, one page) to see the rest, and do not claim coverage you have not seen.]\n`;
  return { text: `${cutKeepingBlock(text, 0, head)}${note}${cutKeepingBlock(text, text.length - tail, text.length)}`, omitted };
}

/** Words a finished sentence cannot end on: a reply that stops here was cut off (context full, token limit, crash). */
const DANGLING_LAST_WORD = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'their', 'its', 'our',
  'of', 'to', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'about', 'into', 'than', 'as',
  'and', 'or', 'but', 'so', 'because', 'if', 'while', 'which', 'who', 'whose', 'where', 'when',
  'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'will', 'would', 'can', 'could', 'should',
  'based', 'according', 'here', 'there', 'i', 'we', 'you', 'it', 'they',
  'der', 'die', 'das', 'ein', 'eine', 'und', 'oder', 'von', 'mit', 'für', 'zu', 'im', 'in', 'ist',
]);

/**
 * True when text is evidently cut off mid-sentence: ends on a determiner, preposition, conjunction or auxiliary, on a
 * comma/colon/opening bracket, or inside an open code fence. Deliberately NOT a length rule: "Yes", "No", "€250" and
 * "Done." are complete answers.
 */
export function endsMidSentence(text: string | null | undefined): boolean {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return false;
  if ((trimmed.match(/```/g)?.length ?? 0) % 2 === 1) return true;
  if (/[,:;(\[{\-–—]$/.test(trimmed)) return true;
  if (/[.!?…)"'»”\]}`*]$/.test(trimmed)) return false;
  // Only a fragment of a few words is judged by its last word; anything longer relies on how the generation ended
  // (token limit, full window), which is a fact and not a guess about language.
  const words = trimmed.split(/\s+/);
  if (words.length > 4) return false;
  return DANGLING_LAST_WORD.has(words[words.length - 1].toLowerCase().replace(/[^\p{L}]/gu, ''));
}

/** The call used (almost) the whole window: whatever came back was limited by the context, not finished by the model. */
export function contextExhausted(promptTokens: number, outputTokens: number, numCtx: number): boolean {
  return numCtx > 0 && promptTokens + outputTokens >= numCtx - 512;
}
