/**
 * What of a drawn page lies behind its own boxes of text, measured in the page.
 *
 * Match of 25 December 2026: a picture book whose white text box stood on top of the little dragon on all eight pages. Three of four programs
 * built it that way, and the eye, shown the pages, praised the landscape. Where the figure is and where the box is, the page knows: points are
 * laid over every drawn figure, and it is counted at how many of them a box with words lies on top. Pure facts, no judgement of the page.
 * Only for drawings made of parts (SVG); a canvas does not know its figures.
 */

/** More of a figure than this is behind a box: it is named. */
const COVERED_ENOUGH = 0.35;

/** [{ what: "dragon", by: "the box with the words "Alone he sat…"", part: 78 }] */
export const READ_COVER = `(() => {
  const W = innerWidth, H = innerHeight, until = performance.now() + 1200, out = [];
  if (!document.body || !document.querySelector('svg')) return out;
  const all = document.createElement('style'); all.textContent = '*{pointer-events:auto !important}'; document.head.appendChild(all);
  try {
    const seen = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const PART = 'path,circle,ellipse,rect,polygon,polyline,line,use';
    const boxOf = (e) => { const r = e.getBoundingClientRect(); const l = Math.max(0, r.left), t = Math.max(0, r.top), w = Math.min(W, r.right) - l, h = Math.min(H, r.bottom) - t; return { l, t, w, h, share: w > 0 && h > 0 ? w * h / (W * H) : 0 }; };
    const nameOf = (e) => (e.getAttribute('data-name') || e.getAttribute('aria-label') || (/[a-z]{3}/i.test(e.id) ? e.id : '') || e.getAttribute('class') || '').replace(/[-_\\s]+/g, ' ').trim().slice(0, 40);
    // A figure: a named group of several parts that is a good deal smaller than the page. The outermost one, not each of its eyes.
    const figures = [];
    const walk = (e) => { for (const c of e.children) { if (!(c instanceof SVGElement) || /^(?:defs|style|title|desc|symbol|clipPath|mask|pattern|filter|linearGradient|radialGradient|text)$/.test(c.tagName) || !seen(c)) continue;
      const parts = c.tagName === 'use' ? 9 : c.querySelectorAll(PART).length, b = boxOf(c);
      if (/^(?:g|svg|use)$/.test(c.tagName) && parts >= (nameOf(c) ? 5 : 9) && b.share >= 0.012 && b.share <= 0.4) { if (figures.length < 24) figures.push({ e: c, b, parts }); } else walk(c); } };
    for (const s of document.querySelectorAll('svg')) { if (s.parentElement && s.parentElement.closest('svg') || !seen(s) || s.closest('button,a')) continue;
      const b = boxOf(s); if (nameOf(s) && b.share >= 0.012 && b.share <= 0.4 && s.querySelectorAll(PART).length >= 5) figures.push({ e: s, b }); else walk(s); }
    const solid = (e) => { for (let x = e; x && x !== document.body; x = x.parentElement) { if (x instanceof SVGElement) return null; const c = getComputedStyle(x), a = /rgba\\([^)]*[,/]\\s*([\\d.]+)\\s*\\)$/.exec(c.backgroundColor), alpha = c.backgroundColor === 'transparent' ? 0 : a ? Number(a[1]) : 1;
      if ((alpha >= 0.5 || c.backgroundImage !== 'none') && (x.innerText || '').trim().length > 12 && !x.querySelector('svg')) return x; } return null; };
    const kept = new Map(); const lit = new Map(); const shown = (e) => { if (!lit.has(e)) lit.set(e, seen(e)); return lit.get(e); };
    const boxAt = (e) => { if (!kept.has(e)) kept.set(e, solid(e)); return kept.get(e); };
    for (const f of figures) { if (performance.now() > until) break;
      let hits = 0; const by = new Map();
      for (let i = 0; i < 14; i++) for (let j = 0; j < 14; j++) { const x = f.b.l + (i + 0.5) * f.b.w / 14, y = f.b.t + (j + 0.5) * f.b.h / 14, stack = document.elementsFromPoint(x, y).filter(shown);
        const at = stack.findIndex((e) => f.e.contains(e)); if (at < 0) continue; hits++;
        for (let k = 0; k < at; k++) { const box = stack[k] instanceof HTMLElement ? boxAt(stack[k]) : null; if (box) { by.set(box, (by.get(box) || 0) + 1); break; } } }
      const most = [...by.entries()].sort((a, b) => b[1] - a[1])[0], covered = [...by.values()].reduce((a, b) => a + b, 0);
      if (hits >= 12 && covered / hits >= ${COVERED_ENOUGH}) out.push({ what: nameOf(f.e) || 'a figure of ' + f.parts + ' parts', by: (most[0].innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 30), part: Math.round(100 * covered / hits) }); }
  } catch { /* a page like no other: nothing is said */ } finally { all.remove(); }
  return out.slice(0, 6);
})()`;

export interface Cover { what: string; by: string; part: number }
export const coversIn = (value: unknown): Cover[] => (Array.isArray(value) ? value : []).flatMap((c: any) => (c && typeof c.what === 'string' && c.what && Number(c.part) > 0 ? [{ what: c.what.slice(0, 40), by: String(c.by ?? '').slice(0, 30), part: Number(c.part) }] : []));

/** One line per figure for all the moments looked at: a figure behind the box on every page is one fault, not eight. */
export function coverLines(moments: ReadonlyArray<{ when: string; covers: readonly Cover[] }>): string[] {
  const found = new Map<string, Array<{ when: string; part: number; by: string }>>();
  for (const m of moments) for (const c of m.covers) found.set(c.what, [...(found.get(c.what) ?? []), { when: m.when, part: c.part, by: c.by }]);
  return [...found.entries()].sort((a, b) => b[1].length - a[1].length || b[1][0].part - a[1][0].part).slice(0, 4).map(([what, at]) => {
    const parts = at.map((x) => x.part); const low = Math.min(...parts); const high = Math.max(...parts);
    return `"${what}" is drawn, but ${low === high ? low : `${low} to ${high}`} % of it is behind the box with the words "${at[0].by}…"${moments.length > 1 ? ` (in ${at.length} of the ${moments.length} moments looked at)` : ''}. Give the words a place of their own, below or beside what is drawn, and let the figure stand free and large`;
  });
}
