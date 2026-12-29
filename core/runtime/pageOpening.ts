/**
 * How a page looks to the visitor who has just opened it: measured, not judged.
 *
 * Match of 29 December 2026: the first step of a booking took the focus while the page was loading, so the page opened at that step and nobody
 * saw its top. Two programs built it that way with the same model, and both had checked the booking and never the opening. The same page left
 * the right half of its first screen empty on a desk.
 */

/** { scrolled: pixels the page has already gone down by itself, empty: "right" | "left" | "" } — goes back to the top, as every picture of the page is taken from there. */
export const READ_OPENING = `(() => {
  const H = innerHeight, W = innerWidth, scrolled = location.hash ? 0 : Math.round(scrollY);
  if (scrolled) scrollTo({ top: 0, left: 0, behavior: 'instant' });
  const out = { scrolled: scrolled > H * 0.2 ? scrolled : 0, empty: '' };
  if (!document.body || W < 1000 || document.documentElement.scrollHeight < H * 1.4) return out;
  let left = W, right = 0, found = 0;
  const take = (r) => { const y = r.top + r.height / 2; if (r.width < 4 || r.height < 4 || y < 0 || y > H * 0.75) return; found++; left = Math.min(left, r.left); right = Math.max(right, r.right); };
  const seen = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !e.closest('header,nav,[role=banner],[aria-hidden=true]:not(svg)');
  for (const e of document.body.querySelectorAll('*')) {
    if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(e.tagName) || (e.parentElement && e.parentElement.closest('svg'))) continue;
    const media = /^(?:img|svg|canvas|video|picture|iframe|input|textarea|select|button|table)$/i.test(e.tagName);
    const words = !media && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    const cs = media || words ? null : getComputedStyle(e), r0 = cs ? e.getBoundingClientRect() : null;
    // A picture in the background fills its place; a colour or a soft gradient does not. So does a box that is drawn there.
    const drawn = cs && (/url\\(/.test(cs.backgroundImage) || (r0.width < W * 0.7 && (parseFloat(cs.borderTopWidth) > 0 || cs.boxShadow !== 'none')));
    if (!(media || words || drawn) || !seen(e)) continue;
    if (words) { const range = document.createRange(); range.selectNodeContents(e); for (const r of range.getClientRects()) take(r); } else take(e.getBoundingClientRect());
  }
  if (found >= 3) { if (left < W * 0.25 && right < W * 0.6) out.empty = 'right'; else if (left > W * 0.4 && right > W * 0.75) out.empty = 'left'; }
  return out;
})()`;

/** What the model reads about it; nothing for a page that opens as it should. */
export function openingLines(value: unknown): string[] {
  const v = (value ?? {}) as { scrolled?: unknown; empty?: unknown }; const out: string[] = [];
  if (Number(v.scrolled) > 0) out.push(`the page does not open at its top: by itself it has already gone ${Math.round(Number(v.scrolled))} pixels down, so a visitor never sees its beginning. Something calls focus() or scrollIntoView() while the page loads; do that only after a step the visitor took`);
  if (v.empty === 'right' || v.empty === 'left') out.push(`on a wide screen the ${v.empty} half of the first view is empty. Put something there that shows what this is about (a drawing in SVG needs no internet), or put the words in the middle`);
  return out;
}
