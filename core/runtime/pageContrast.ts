/**
 * Whether the words on a page can be read. Of six pages and games made on 2026-12-23, three had a button with text of nearly the
 * colour of the button (contrast 1.9 to 2.1). Nothing failed: the page opened, the button worked.
 *
 * The page says what lies behind each text (`READ_TEXTS`, runs in the page); the sums are done here. What cannot be measured is not
 * judged, because a wrong complaint costs a rewrite of a good page: text over a picture or a gradient, text with an outline or a
 * shadow of its own, something that is just fading in, what is switched off, and what is covered.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { browserOutputDir, withInspectedPage } from './browserInspection';
import { resolveHostBrowserBin } from './hostBrowserBin';

/** Below this the text of a page cannot be read by many people, whatever its size. */
export const LEAST_CONTRAST = 3;

type Rgba = [number, number, number, number];
type Rgb = [number, number, number];

/** One text as the page reports it. The layers go from the bottom to the top; `opacity` holds for the layer and all after it. */
export interface TextOnPage {
  selector: string;
  text: string;
  fill: Rgba;
  /** What is under everything: the window's own white, or near black on a page that asks for the dark scheme. */
  base: Rgb;
  layers: Array<{ color: Rgba; opacity: number }>;
}

export interface UnreadableText { selector: string; text: string; color: string; background: string; contrast: number }

const over = (top: Rgba, under: Rgb): Rgb => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])) as Rgb;
const mix = (under: Rgb, top: Rgb, share: number): Rgb => [0, 1, 2].map((i) => under[i] * (1 - share) + top[i] * share) as Rgb;
const hex = (c: Rgb): string => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

const light = (c: Rgb): number => {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG 2 contrast ratio, 1 (the same) to 21 (black on white). */
export function contrastOf(a: Rgb, b: Rgb): number {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The two colours that reach the eye, with every half-transparent layer added up. */
export function seenColours(t: Pick<TextOnPage, 'fill' | 'base' | 'layers'>): { text: Rgb; background: Rgb } {
  const from = (i: number, under: Rgb): { text: Rgb; background: Rgb } => {
    const layer = t.layers[i];
    if (!layer) return { text: over(t.fill, under), background: under };
    const inside = from(i + 1, over(layer.color, under));
    return { text: mix(under, inside.text, layer.opacity), background: mix(under, inside.background, layer.opacity) };
  };
  return from(0, t.base);
}

/** The texts below the limit, each kind once: twenty equal buttons are one thing to repair. */
export function unreadableTexts(texts: TextOnPage[]): UnreadableText[] {
  const found = new Map<string, UnreadableText>();
  for (const t of texts) {
    const seen = seenColours(t);
    const contrast = contrastOf(seen.text, seen.background);
    if (contrast >= LEAST_CONTRAST) continue;
    const one = { selector: t.selector, text: t.text, color: hex(seen.text), background: hex(seen.background), contrast: Math.floor(contrast * 100) / 100 };
    const key = `${one.selector}|${one.color}|${one.background}`;
    if (!found.has(key)) found.set(key, one);
  }
  return [...found.values()];
}

const SAYS = '- Hard to read';

/** One line for the model and the user, or '' when everything can be read. */
export function hardToReadLine(texts: UnreadableText[]): string {
  if (!texts.length) return '';
  const named = texts.slice(0, 6).map((t) => `${t.selector} "${t.text}" is ${t.color} on ${t.background}, contrast ${t.contrast.toFixed(2)}`);
  return `${SAYS} (text needs a contrast of at least ${LEAST_CONTRAST} to what is behind it): ${named.join('; ')}${texts.length > 6 ? `; and ${texts.length - 6} more` : ''}`;
}

/** That line in a report that is there as text only. */
export function hardToReadIn(report: string): string {
  return report.split('\n').find((l) => l.startsWith(SAYS)) ?? '';
}

/** What the model is asked once about pages that otherwise need nothing. */
export function readablePrompt(pages: Array<{ file: string; line: string }>): string {
  return `Pandesh opened what you built and measured its colours:\n${pages.map((p) => `${p.file}\n${p.line}`).join('\n')}\n\nChange only these colours in the file (edit_file), so that the text can be read; leave everything else as it is. If the user asked for exactly these colours, or a text is hidden on purpose until it is uncovered, leave it. Then give the final answer again.`;
}

/** Runs in the page, in one go: it scrolls to what is out of view and back before anything is drawn or told. */
export const READ_TEXTS = `(() => {
  const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const known = new Map();
  const colour = (value) => {
    if (known.has(value)) return known.get(value);
    const m = /^rgba?\\(([\\d.]+), ([\\d.]+), ([\\d.]+)(?:, ([\\d.]+))?\\)$/.exec(value);
    let c;
    if (m) c = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
    else { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = value; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; c = [d[0], d[1], d[2], d[3] / 255]; }
    known.set(value, c);
    return c;
  };
  const NONE = [0, 0, 0, 0];
  const html = document.documentElement, body = document.body;
  if (!body) return [];
  const styles = new Map();
  const st = (el) => { let s = styles.get(el); if (!s) { s = getComputedStyle(el); styles.set(el, s); } return s; };
  const parent = (el) => el.parentElement;
  const chain = (el) => { const all = []; for (let e = el; e; e = parent(e)) all.push(e); return all; };
  const plain = (s) => s.backgroundImage === 'none' && colour(s.backgroundColor)[3] === 0;
  // The colour of <body> fills the whole window when <html> has none of its own.
  const lent = plain(st(html));
  const paint = (el) => (el === html && lent ? st(body) : el === body && lent ? null : st(el));
  const base = /dark/.test(st(html).colorScheme) && !/light/.test(st(html).colorScheme) ? [18, 18, 18] : [255, 255, 255];
  const PICTURE = /^(?:IMG|PICTURE|CANVAS|VIDEO|IFRAME|OBJECT|EMBED)$/;
  const picture = (el) => PICTURE.test(el.tagName) || el instanceof SVGElement;
  const through = new Set([...document.querySelectorAll('canvas, svg')].filter((el) => st(el).pointerEvents === 'none'));
  // Colours that are just changing say nothing yet.
  const moving = new Set();
  for (const a of document.getAnimations()) {
    const el = a.effect && a.effect.target;
    if (el && a.playState === 'running' && a.effect.getKeyframes().some((k) => Object.keys(k).some((p) => /color|background|opacity|filter|fill/i.test(p)))) moving.add(el);
  }
  const words = (s) => /[\\p{L}\\p{N}\\p{Sm}]/u.test(s.replace(/\\p{Extended_Pictographic}/gu, ''));
  const strange = (s) => (s.filter !== 'none' && !/^drop-shadow/.test(s.filter)) || s.mixBlendMode !== 'normal';
  const name = (el) => {
    if (el.id) return '#' + CSS.escape(el.id);
    const cls = [...el.classList].find((c) => !c.startsWith('kdk'));
    const own = el.tagName.toLowerCase() + (cls ? '.' + CSS.escape(cls) : '');
    const up = cls ? null : chain(el).slice(1).find((e) => e.id || e.classList.length);
    return up && up !== body && up !== html ? (up.id ? '#' + CSS.escape(up.id) : '.' + CSS.escape(up.classList[0])) + ' ' + own : own;
  };
  /** The layers behind the point, bottom first, or null when it cannot be judged. */
  const layersAt = (el, box) => {
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    const hit = document.elementsFromPoint(x, y);
    const at = hit.indexOf(el);
    if (at < 0) return null;
    for (const top of hit.slice(0, at)) if (!through.has(top) && (picture(top) || !plain(st(top)))) return null;
    const mine = new Set(chain(el));
    const behind = hit.slice(at);
    for (const e of [...mine].reverse()) if (!behind.includes(e)) {
      // The text runs out of this box: its colour is not there, but its opacity counts.
      const outer = behind.findIndex((b) => b === parent(e) || b.faded === parent(e));
      behind.splice(outer < 0 ? behind.length : outer, 0, { faded: e });
    }
    const layers = [];
    for (const item of behind) {
      if (item.faded) {
        if (strange(st(item.faded)) || moving.has(item.faded)) return null;
        layers.unshift({ color: NONE, opacity: +st(item.faded).opacity });
        continue;
      }
      if (picture(item) || strange(st(item)) || moving.has(item)) return null;
      for (const part of ['::before', '::after']) {
        const p = getComputedStyle(item, part);
        if (p.content !== 'none' && p.content !== 'normal' && p.display !== 'none' && !plain(p) && !(parseFloat(p.width) < box.width || parseFloat(p.height) < box.height)) return null;
      }
      const s = paint(item);
      if (s && s.backgroundImage !== 'none') return null;
      const c = s ? colour(s.backgroundColor) : NONE;
      if (mine.has(item)) layers.unshift({ color: c, opacity: +st(item).opacity });
      else {
        const own = chain(item).filter((e) => !mine.has(e)).reduce((o, e) => o * +st(e).opacity, 1);
        layers.unshift({ color: [c[0], c[1], c[2], c[3] * own], opacity: 1 });
      }
      // Nothing under a solid layer can be seen.
      if (c[3] > 0.999 && chain(item).every((e) => +st(e).opacity === 1)) break;
    }
    return layers;
  };
  const out = [];
  const moved = [];
  const winX = scrollX, winY = scrollY;
  const all = new CSSStyleSheet();
  all.replaceSync('* { pointer-events: auto !important; scroll-behavior: auto !important; }');
  const sheets = document.adoptedStyleSheets;
  document.adoptedStyleSheets = [...sheets, all];
  try {
    for (const el of [...body.querySelectorAll('*')].slice(0, 3000)) {
      if (out.length >= 400) break;
      if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION|OPTGROUP)$/.test(el.tagName) || el instanceof SVGElement) continue;
      const field = /^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/^(?:hidden|checkbox|radio|range|color|file|image|password)$/.test(el.type);
      const node = field ? null : [...el.childNodes].filter((n) => n.nodeType === 3 && words(n.data)).sort((a, b) => b.data.trim().length - a.data.trim().length)[0];
      const shown = field ? (el.tagName === 'SELECT' ? (el.selectedOptions[0] || {}).text : el.value) || '' : node ? node.data : '';
      if (!words(shown)) continue;
      if (el.closest(':disabled, [aria-disabled="true"], [aria-hidden="true"], [inert]')) continue;
      const s = st(el);
      if (s.visibility !== 'visible' || parseFloat(s.fontSize) < 1) continue;
      const up = chain(el);
      if (up.reduce((o, e) => o * +st(e).opacity, 1) < 0.05) continue;
      const fill = colour(s.webkitTextFillColor || s.color);
      if (fill[3] < 0.05 || s.textShadow !== 'none' || parseFloat(s.webkitTextStrokeWidth) > 0 || /text/.test(s.backgroundClip)) continue;
      const boxOf = () => {
        if (field) return el.getBoundingClientRect();
        const r = document.createRange(); r.selectNodeContents(node);
        return [...r.getClientRects()].find((b) => b.width >= 3 && b.height >= 3);
      };
      let box = boxOf();
      if (!box || box.width < 3 || box.height < 3) continue;
      if (box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth) {
        for (const e of up) if ((e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth) && !moved.some((m) => m[0] === e)) moved.push([e, e.scrollLeft, e.scrollTop]);
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        box = boxOf();
      }
      const layers = box ? layersAt(el, box) : null;
      if (layers) out.push({ selector: name(el), text: shown.replace(/\\s+/g, ' ').trim().slice(0, 40), fill, base, layers });
    }
  } finally {
    for (const [e, left, top] of moved) { e.scrollLeft = left; e.scrollTop = top; }
    scrollTo({ left: winX, top: winY, behavior: 'instant' });
    document.adoptedStyleSheets = sheets;
  }
  return out;
})()`;

/** What on a page that is only there as text cannot be read. null when it could not be opened: then nothing is said about it. */
export async function unreadableOnPage(html: string, signal?: AbortSignal, browserBin: string | null = resolveHostBrowserBin()): Promise<UnreadableText[] | null> {
  if (!browserBin || signal?.aborted) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-look-'));
  try {
    fs.writeFileSync(path.join(dir, 'page.html'), html, 'utf8');
    return await withInspectedPage({
      workspaceRoot: dir, relativePath: 'page.html', viewportWidth: 1280, viewportHeight: 800, steps: [],
      outputDir: browserOutputDir(dir), screenshotName: 'page.png', browserBin,
    }, signal, async (cdp, sessionId) => {
      await new Promise((r) => setTimeout(r, 700));
      const r = await Promise.race([
        cdp.send('Runtime.evaluate', { expression: READ_TEXTS, returnByValue: true }, sessionId),
        new Promise<Record<string, unknown>>((done) => { setTimeout(() => done({}), 8_000).unref(); }),
      ]);
      const texts = (r.result as { value?: unknown } | undefined)?.value;
      return Array.isArray(texts) ? unreadableTexts(texts as TextOnPage[]) : null;
    }, async (cdp, sessionId) => {
      // The page is the model's: it is looked at offline, as the preview shows it.
      cdp.on('Fetch.requestPaused', (p, sid) => {
        if (sid !== sessionId) return;
        const url = String((p.request as { url?: string } | undefined)?.url ?? '');
        const local = /^(?:data|blob|about):/i.test(url) || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url);
        void cdp.send(local ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId: p.requestId, ...(local ? {} : { errorReason: 'BlockedByClient' }) }, sessionId).catch(() => undefined);
      });
      // A message box would wait for a click.
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.alert = () => undefined; window.confirm = () => true; window.prompt = () => ""; window.print = () => undefined;' }, sessionId);
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
    });
  } catch {
    return null;
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the system clears its temp folder */ }
  }
}
