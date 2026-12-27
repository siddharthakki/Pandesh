/**
 * An offer the person passed over is not made again. "Want me to make the final checklist?" stood under five answers in a row while the person went
 * on with the next point (a talk of twelve messages, 27 Dec 2026). The offer goes, the answer stays; a new offer is left alone.
 */
const OFFER = /^[\s*_>-]*(?:(?:do you )?want me to|would you like me to|shall i|should i|soll ich|(?:möchtest|willst) du,? dass ich)(?!\p{L})/iu;
const EMPTY = new Set('want would like shall should also with including incl that this from then them your what have make write create draft into right away möchtest willst dass soll auch dazu noch eine einen dich dafür machen schreiben gleich bitte oder with'.split(' '));
const telling = (text: string): Set<string> => new Set((text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !EMPTY.has(w)).map((w) => w.slice(0, 7)));

/** The closing offer of a reply: its last sentence, when that is one. A bracket or an abbreviation in it does not end it. */
export function closingOffer(reply: string): { before: string; offer: string } | null {
  const text = reply.trimEnd(); if (!text.endsWith('?')) return null;
  const from = text.lastIndexOf('\n') + 1; const line = text.slice(from); let cut = 0;
  for (const m of line.matchAll(/[.!?:](?:\*\*)?\s+(?=\S)/g)) if (OFFER.test(line.slice(m.index + m[0].length))) { cut = m.index + m[0].length; break; }
  const offer = line.slice(cut); return OFFER.test(offer) ? { before: text.slice(0, from + cut).trimEnd(), offer } : null;
}

/** `earlier`: what Pandesh said before in this conversation, newest last. */
export function withoutRepeatedOffer(reply: string, earlier: readonly string[]): string {
  const now = closingOffer(reply); if (!now || now.before.length < 40) return reply;
  const mine = telling(now.offer); if (mine.size < 2) return reply;
  const again = earlier.slice(-4).some((e) => { const was = closingOffer(e); if (!was) return false; const its = telling(was.offer); const both = [...mine].filter((w) => its.has(w)).length; return both >= 2 && both >= Math.min(mine.size, its.size) * 0.4; });
  return again ? now.before : reply;
}
