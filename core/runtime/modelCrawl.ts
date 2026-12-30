/**
 * A model that crawls. When the graphics card is full to the last bit, Windows moves part of the model to the PC's slow memory, back and forth: the
 * same model that writes 100 words a second then needs 12 minutes to read one page (30 December 2026: the last bit was Pandesh's own open window).
 * To the person this looks like a model that thinks for a quarter of an hour. So a call that took far longer than any model that sits on a card, or even
 * on a processor, is told apart by its own numbers, and the answer says what was measured and what helps.
 */
export interface CallNumbers { totalMs: number; status?: string | number; promptTokens?: number | null; outputTokens?: number | null }
export interface CardNumbers { totalVramMb: number; freeVramMb: number }

/** Below this nobody minds; above it the numbers decide. */
const PATIENCE_MS = 120_000;
/** Slower than this in reading and writing is not a slow PC, it is a model that does not fit. */
const READS_PER_S = 40; const WRITES_PER_S = 3; const START_S = 60;
/** With less than this left the card is full: the driver keeps some for itself. */
const FULL_MB = 1_200;

/** How long this call took, when it crawled. Null when it did not, or when its numbers are not known. */
export function crawled(c: CallNumbers): number | null {
  if (c.totalMs < PATIENCE_MS || !c.promptTokens || c.outputTokens == null || c.status === 'error' || (typeof c.status === 'number' && c.status >= 400)) return null;
  const enough = START_S + c.promptTokens / READS_PER_S + c.outputTokens / WRITES_PER_S;
  return c.totalMs / 1000 > enough * 1.5 ? c.totalMs : null;
}

const gb = (mb: number): string => `${(mb / 1024).toFixed(1)} GB`;

/** What the person is told, once, under the answer. */
export function crawlNote(ms: number, card: CardNumbers | null): string {
  const took = `The model was very slow here: ${Math.round(ms / 60_000)} minutes for one step.`;
  if (card && card.totalVramMb >= 2_048 && card.freeVramMb < FULL_MB) {
    return `${took} The graphics card is full (${gb(card.freeVramMb)} of ${gb(card.totalVramMb)} free), so part of the model works from the PC's slow memory. Closing windows that use the card helps at once (a browser, a game, 3D, also the Pandesh window: the work goes on without it), and so does a smaller model.`;
  }
  return `${took} It does not seem to run on the graphics card, or something else keeps the PC busy. A smaller model answers faster.`;
}
