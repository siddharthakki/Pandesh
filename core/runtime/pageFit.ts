/**
 * What of a page does not fit in the window, measured. Match of 24 December 2026: the pop-up book had its "Next" button half below the
 * window, the page could not be scrolled, and every drawing filled only the lower half of its card. The checks clicked the button by its
 * name, so all of them passed. Pure facts: named in the report, never a reason to call a working page broken.
 */

export const READ_FIT = `(() => {
  const H = innerHeight, W = innerWidth, st = (e) => getComputedStyle(e);
  const root = document.documentElement, body = document.body; if (!body) return [];
  const o = (v) => (st(root).overflowY !== 'visible' ? st(root).overflowY : st(body).overflowY) === v;
  const pageScrolls = !(o('hidden') || o('clip')) && (document.scrollingElement || root).scrollHeight > H + 2;
  const up = (el) => { const c = []; for (let e = el; e && e !== root; e = e.parentElement) c.push(e); return c; };
  const say = (t) => t.replace(/\\s+/g, ' ').trim().slice(0, 40);
  const out = [], names = new Set();
  const seen = (chain) => chain.every((e) => { const s = st(e); return s.visibility === 'visible' && s.display !== 'none' && +s.opacity > 0.05; });
  if (!pageScrolls) for (const el of [...body.querySelectorAll('*')].slice(0, 3000)) {
    if (out.length >= 6) break;
    if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION)$/.test(el.tagName) || el instanceof SVGElement) continue;
    const control = el.matches('button, input:not([type=hidden]), select, textarea, a[href], [role=button]');
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ');
    if (!control && !/[\\p{L}\\p{N}]{2}/u.test(own)) continue;
    const r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4) continue;
    const chain = up(el); if (chain.some((e) => e.getAttribute('aria-hidden') === 'true') || !seen(chain)) continue;
    // A part that scrolls by itself brings it into view.
    if (chain.slice(1).some((e) => e !== body && /auto|scroll/.test(st(e).overflowY + st(e).overflowX) && (e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2))) continue;
    const wholly = r.top >= H || r.left >= W || r.bottom <= 0 || r.right <= 0;
    // Something slid out of the window on purpose waits there for its turn.
    if (wholly && (r.top < H || r.top > 2 * H || chain.some((e) => e !== body && (st(e).transform !== 'none' || /fixed|absolute/.test(st(e).position))))) continue;
    const over = Math.max(3, r.height * 0.15);
    const side = wholly ? 'below the window' : r.bottom > H + over ? 'cut off at the bottom' : r.top < -over ? 'cut off at the top' : r.right > W + Math.max(3, r.width * 0.1) ? 'cut off at the right' : r.left < -Math.max(3, r.width * 0.1) ? 'cut off at the left' : '';
    const name = say(control ? (el.innerText || el.value || el.getAttribute('aria-label') || el.tagName.toLowerCase()) : own);
    if (!side || !name || names.has(name)) continue;
    names.add(name); out.push('"' + name + '" is ' + side);
  }
  // A drawing that keeps its shape in a place of another shape leaves the rest of that place empty.
  let small = 0;
  for (const svg of [...document.querySelectorAll('svg[viewBox]')].slice(0, 60)) {
    const r = svg.getBoundingClientRect(), v = svg.viewBox.baseVal, keep = svg.getAttribute('preserveAspectRatio') || '';
    if (r.width < 160 || r.height < 160 || !v || !v.width || !v.height || /none|slice/.test(keep) || svg.closest('[aria-hidden="true"]')) continue;
    const w = svg.clientWidth || r.width, h = svg.clientHeight || r.height, k = Math.min(w / v.width, h / v.height), part = (v.width * k * v.height * k) / (w * h);
    if (part < 0.66) { small++; if (small === 1) out.push('a drawing fills only ' + Math.round(part * 100) + ' % of its place (viewBox ' + v.width + ' x ' + v.height + ' in ' + Math.round(w) + ' x ' + Math.round(h) + '), the rest of it stays empty'); }
  }
  if (small > 1) out[out.length - 1] += ' (' + small + ' drawings)';
  return out;
})()`;

const HEAD = '- Does not fit in a window of ';

/** One line for the report; '' when everything fits. */
export function fitLine(misfits: readonly string[], width: number, height: number): string {
  return misfits.length ? `${HEAD}${width} x ${height}: ${misfits.join('; ')}. The person cannot scroll there: make the layout fit smaller windows, and let a drawing fill its place.` : '';
}

/** The same facts, read back from a report that is only there as text. */
export function misfitsIn(report: string): string[] {
  const line = report.split('\n').find((l) => l.startsWith(HEAD)); if (!line) return [];
  return line.slice(line.indexOf(': ') + 2).replace(/\. The person cannot scroll there:.*$/, '').split('; ').filter(Boolean);
}
