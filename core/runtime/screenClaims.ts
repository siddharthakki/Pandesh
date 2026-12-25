/**
 * A reply may say a screenshot was taken only if a capture succeeded this turn, and may say what a screenshot shows
 * only if a local vision model read it this turn. Code-enforced and additive: it only ever returns a correction.
 */

/** Forms that can only mean the window in front. */
const IN_FRONT = /\bwhat(?:'s|’s|\s+is)?\s+(?:(?:kind\s+of\s+)?(?:video|movie|page|site|website|app|window|tab|document|program)\s+)?(?:am\s+i|i(?:'m|’m|\s+am)|are\s+we)\s+(?:currently\s+|now\s+)?(?:looking\s+at|seeing|viewing|watching)\b|\b(?:this|current|active|front(?:most)?)\s+window\b|\b(?:what|which)\s+(?:window|app|page|tab)\b[^.?!]{0,30}\b(?:in\s+front|open\s+(?:now|here))\b|\bin\s+front\s+of\s+me\b/i;
/** "What do you see" alone is about the screen; "what do you see as the biggest risk" is not. */
const SEE = /^\W*(?:(?:hey|hi|ok(?:ay)?)\s+)?(?:pandesh\W+)?what\s+(?:do|can)\s+(?:you|i)\s+see(?:\s+(?:here|now|right\s+now|there|on\s+(?:my|the)\s+(?:screen|monitor|desktop)))*\W*$/i;
/** It points at a thing in the chat (a picture, a log, an attached file), not at the desktop. */
const IN_AN_ARTIFACT = /\b(?:in|on|from|inside|of)\s+(?:this|that|the|these|those|my|your|an?)\s+(?:\w+\s+){0,2}(?:images?|pictures?|photos?|screenshots?|pdf|documents?|files?|charts?|graphs?|drawings?|videos?|logs?|reports?|code|table|spreadsheets?|emails?|messages?|contract)\b|\battach(?:ed|ments?)\b/i;
/**
 * "What am I looking at?": a question about the window in front of the person right now. It names no screen, so it used to get
 * the previous turn's tools: after a browser task, the answer described Pandesh's own browser page (owner, 2026-12-20).
 */
export function asksWhatIsInFront(text: string): boolean {
  const t = String(text ?? '');
  return (IN_FRONT.test(t) || SEE.test(t)) && !IN_AN_ARTIFACT.test(t);
}
/** What a reply to that question asserts about the person's window. */
const YOU_LOOK_AT = /\byou(?:'re|’re|\s+are)\s+(?:currently\s+|now\s+)?(?:looking\s+at|viewing|on|in|seeing)\b|\b(?:the|your)\s+(?:window|page|browser|screen|tab)\s+(?:in\s+front\s+)?(?:is|shows?|displays?|has)\b/gi;

export interface ScreenCall { tool: string; status: string; isError: boolean; text: string }

const TOOK = /\b(?:i(?:'ve|\s+have)?\s+(?:just\s+|now\s+)?(?:taken|took|captured|grabbed)\s+(?:a\s+|the\s+|your\s+)?screenshot|(?:the\s+|your\s+)?screenshot\s+(?:was|has\s+been|is)\s+(?:taken|captured|saved))\b/gi;
const ANALYZED = /\b(?:(?:the|your)\s+screenshot\s+(?:shows|reveals|contains|displays)|in\s+(?:the|your)\s+screenshot|i\s+(?:can\s+)?see\s+(?:in|on)\s+(?:the|your)\s+(?:screenshot|screen)|(?:analy[sz]ed|inspected|looked\s+at|examined)\s+(?:the|your)\s+(?:screenshot|image)|from\s+(?:the|your)\s+screenshot)\b/gi;
/**
 * A statement about what is on the user's screen RIGHT NOW (which window is in front, what the screen currently shows).
 * It describes one moment, so only a read made this turn backs it; an earlier turn's observation is stale by now.
 */
const SCREEN_NOW = /\b(?:(?:your|the)\s+(?:screen|desktop)\s+(?:currently|right\s+now|at\s+the\s+moment)\s+(?:shows?|has|displays?|is\s+showing)|(?:is|are)\s+(?:currently|right\s+now)\s+in\s+(?:the\s+)?(?:front|foreground)|(?:in\s+the\s+foreground|in\s+front)\s+(?:right\s+now|at\s+the\s+moment)|on\s+(?:your|the)\s+screen\s+(?:right\s+now|at\s+the\s+moment|currently))\b/gi;
const NEGATED_BEFORE = /(?:\bnot\b|n't|\bnever\b|\bcannot\b|\bunable\b|\bno\b|\bwithout\b|\bif\b)[^.!?\n]{0,40}$/i;

function claimed(re: RegExp, reply: string): boolean {
  for (const m of reply.matchAll(re)) {
    const before = reply.slice(Math.max(0, (m.index ?? 0) - 45), m.index ?? 0);
    if (!NEGATED_BEFORE.test(before)) return true;
  }
  return false;
}

/** The correction to append, or null when every claim in the reply is backed by a receipt from this turn. */
export function unbackedScreenClaims(reply: string, calls: readonly ScreenCall[], requestText = '', /** The model that wrote the reply was shown pictures of its work in this turn. */ sawItself = false): string | null {
  const shots = calls.filter((c) => c.tool === 'desktop_screenshot' && c.status === 'completed' && !c.isError);
  // A page that was opened here leaves a picture as well.
  const captured = shots.length > 0 || calls.some((c) => c.status !== 'running' && /^- Screenshot: \S/m.test(c.text));
  const readTheScreen = shots.some((c) => /Read on this PC by the local vision model/.test(c.text));
  const inspected = readTheScreen || sawItself || calls.some((c) => c.tool === 'media_inspect' && c.status === 'completed' && !c.isError);
  const problems: string[] = [];
  if (!captured && claimed(TOOK, reply)) problems.push('no screenshot was captured in this turn (there is no successful capture receipt), so the statement that one was taken is not backed');
  if (!inspected && claimed(ANALYZED, reply)) problems.push('no vision model read a screenshot in this turn, so what the reply says the screenshot shows was not observed and must not be trusted');
  // A "right now" claim needs a read from this turn: an inspected screenshot, or a window list / window read that succeeded now.
  const windowRead = calls.some((c) => (c.tool === 'desktop_windows_list' || c.tool === 'desktop_act') && c.status === 'completed' && !c.isError);
  if (!readTheScreen && !windowRead && (claimed(SCREEN_NOW, reply) || (asksWhatIsInFront(requestText) && claimed(YOU_LOOK_AT, reply)))) problems.push('the reply says what is on the screen or in front right now, but nothing read the screen in this turn (no vision-read screenshot and no window list), so that is from an earlier moment and may be out of date');
  return problems.length ? `Correction: ${problems.join('. Also, ')}.` : null;
}
