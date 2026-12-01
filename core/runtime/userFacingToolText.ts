/**
 * Tool results are written for the model. On a blocked or declined path they carry instructions such as "NOTHING was
 * written. Do not claim it was remembered; offer to try again." Those instructions steer the model; they are not chat
 * text. When Core shows a tool result as (part of) the reply itself, or the model copies one into its draft, the person
 * read them verbatim (installed check 2026-12-01). This module is the one place that turns a tool result into words for
 * the person. The tool results themselves are unchanged: the model, the outcome judgement (REFUSED_PATTERN) and the
 * journal still see the full text.
 */

/** A sentence that tells the model what to do or say, not what happened. */
const DIRECTIVE_LEAD = /^(?:do\s+not|don['’]t|never|tell\s+the\s+user|offer\s+to|answer\s+only|based\s+only|store\s+the\s+user['’]s\s+own\s+words|call\s+[a-z]+_[a-z_]+)\b/i;
/** "… the user will be asked again: call web_research once more": a sentence that names a tool call to make. */
const NAMES_A_TOOL_CALL = /\bcall\s+[a-z]+_[a-z_]+\b/i;

function sentences(text: string): string[] {
  return String(text ?? '').split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

function isDirective(sentence: string): boolean {
  return DIRECTIVE_LEAD.test(sentence) || NAMES_A_TOOL_CALL.test(sentence);
}

/** The model-directed sentences of a tool result, in order. */
export function modelDirectiveSentences(toolText: string): string[] {
  return sentences(toolText).filter(isDirective);
}

/** Pandesh's own memory write was not carried out: what the person reads (the memory card decides, not the model). */
export const MEMORY_NOT_SAVED = {
  /** The card is still open. */
  pending: "I haven't saved that yet. It needs your OK: click Allow on the card, or ask me again.",
  /** Nobody answered before the request stopped waiting; the card was retired with the request. */
  unanswered: "I haven't saved that yet: the Allow card wasn't answered in time, so nothing was stored. Ask me again and click Allow on the new card.",
  /** The person said no. */
  declined: "I didn't save that: you declined the memory card, so nothing was stored.",
} as const;

/**
 * Any tool result made fit for the chat: what happened stays; the instructions meant for the model, the "NOT DONE:" style
 * markers and the shouted "NOTHING" go, and "the user" is the person reading ("you").
 */
export function withoutModelDirectives(toolText: string): string {
  const kept = sentences(String(toolText ?? '').trim())
    .filter((s) => !isDirective(s))
    .map((s) => s
      .replace(/^NOT (?:DONE|VERIFIED|AVAILABLE|SEARCHED)(?:\s*\([^)]*\))?:\s*/, '')
      .replace(/^NOTHING\b/, 'Nothing').replace(/\bNOTHING\b/g, 'nothing')
      .replace(/^the user\b/i, 'You').replace(/\bthe user\b/gi, 'you'))
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1));
  return kept.join(' ').trim();
}

/**
 * A failed or refused memory write (or any other failed tool result) made fit for the chat: the memory card's outcomes get
 * a plain sentence that says what to do next; anything else goes through withoutModelDirectives.
 */
export function userFacingToolFailure(toolText: string): string {
  const text = String(toolText ?? '').trim();
  if (/memory change is still awaiting approval/i.test(text)) return MEMORY_NOT_SAVED.pending;
  if (/did not respond to the memory approval|memory approval (?:request )?was not answered/i.test(text)) return MEMORY_NOT_SAVED.unanswered;
  if (/declined this memory change/i.test(text)) return MEMORY_NOT_SAVED.declined;
  return withoutModelDirectives(text);
}

/**
 * The model copied an instruction from a tool result into its reply ("Do not claim it was remembered; offer to try
 * again."). Every such sentence that appears verbatim in the reply is removed; nothing else in the reply changes.
 */
export function withoutEchoedToolDirectives(reply: string, toolTexts: readonly string[]): { text: string; removed: string[] } {
  let text = String(reply ?? '');
  const removed: string[] = [];
  const directives = [...new Set(toolTexts.flatMap((t) => modelDirectiveSentences(t)))].filter((d) => d.length >= 12);
  for (const d of directives) {
    const lower = text.toLowerCase();
    const at = lower.indexOf(d.toLowerCase());
    if (at < 0) continue;
    text = text.slice(0, at) + text.slice(at + d.length);
    removed.push(d);
  }
  if (!removed.length) return { text: reply, removed };
  text = text.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, removed };
}
