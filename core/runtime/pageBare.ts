/**
 * Which parts of a page still have the look the browser gives by itself: measured, not judged.
 *
 * "It must look good" ended as a page with a bare grey button, a bare field and a row of blue links; it worked, so every check passed and nobody
 * said a word (30 December 2026). Whether something is beautiful no program can tell. Whether anybody gave it a look at all, it can: the same
 * part is put into an empty frame, and what comes out the same was never touched.
 */

/** [{ kind, name, n }]: the parts one can see that look as in an empty page. */
export const READ_BARE = `(() => {
  const body = document.body; if (!body) return [];
  const frame = document.createElement('iframe'); frame.setAttribute('aria-hidden', 'true'); frame.style.cssText = 'position:absolute;width:300px;height:100px;left:-9999px;top:0;border:0;visibility:hidden';
  document.documentElement.appendChild(frame);
  try {
    const doc = frame.contentDocument; if (!doc || !doc.body) return [];
    doc.documentElement.style.colorScheme = getComputedStyle(document.documentElement).colorScheme;
    const read = (e, view) => { const s = view.getComputedStyle(e); return [s.backgroundColor, s.backgroundImage, s.borderTopStyle, s.borderTopWidth, s.borderTopColor, s.borderTopLeftRadius, s.boxShadow].join('|'); };
    const plain = {}; const usual = (e) => { const tag = e.tagName.toLowerCase(), type = tag === 'input' ? e.type : tag === 'button' ? 'button' : ''; const key = tag + type + e.disabled + (tag === 'select' ? e.multiple : ''); if (!(key in plain)) { const x = doc.createElement(tag); if (type) x.type = type; if (e.disabled) x.disabled = true; if (e.multiple) x.multiple = true; doc.body.appendChild(x); plain[key] = read(x, frame.contentWindow); } return plain[key]; };
    const link = doc.createElement('a'); link.href = '#'; link.textContent = 'x'; doc.body.appendChild(link); const blue = frame.contentWindow.getComputedStyle(link).color;
    const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 3 && r.height > 3 && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); };
    const say = (e) => (e.innerText || e.getAttribute('aria-label') || e.placeholder || e.name || '').replace(/\\s+/g, ' ').trim().slice(0, 30);
    const out = {}; const note = (kind, e) => { const o = out[kind] || (out[kind] = { kind, name: say(e), n: 0 }); o.n++; };
    for (const e of [...document.querySelectorAll('button, input, textarea, select')].slice(0, 400)) {
      if (e.tagName === 'INPUT' && !/^(?:text|search|email|tel|url|number|password|date|time|datetime-local|month|week|button|submit|reset)$/.test(e.type)) continue;
      if (seen(e) && read(e, window) === usual(e)) note(e.tagName === 'BUTTON' || /^(?:button|submit|reset)$/.test(e.type) ? 'button' : e.tagName === 'SELECT' ? 'choice' : 'field', e);
    }
    for (const e of [...document.querySelectorAll('a[href]')].slice(0, 400)) if (e.innerText.trim() && seen(e) && getComputedStyle(e).color === blue && /underline/.test(getComputedStyle(e).textDecorationLine)) note('link', e);
    const long = body.innerText.trim().length > 40; const b = doc.createElement('p'); b.textContent = 'x'; doc.body.appendChild(b);
    if (long && getComputedStyle(body).fontFamily === frame.contentWindow.getComputedStyle(b).fontFamily) out.font = { kind: 'font', name: '', n: 1 };
    return Object.values(out);
  } finally { frame.remove(); }
})()`;

interface Bare { kind: string; name: string; n: number }
const WORDS: Record<string, [string, string]> = { button: ['button', 'buttons'], field: ['field', 'fields'], choice: ['choice list', 'choice lists'], link: ['link in the browser\'s blue', 'links in the browser\'s blue'] };

/** What the model reads about it. One bare link in a text is no unfinished page; nothing is said about it. */
export function bareLines(value: unknown): string[] {
  const all = (Array.isArray(value) ? value : []).filter((b): b is Bare => Boolean(b) && typeof (b as Bare).kind === 'string' && Number((b as Bare).n) > 0);
  const parts = all.filter((b) => WORDS[b.kind]); const font = all.some((b) => b.kind === 'font');
  if (!font && parts.every((b) => b.kind === 'link') && parts.reduce((n, b) => n + b.n, 0) < 3) return [];
  const named = parts.map((b) => `${b.n} ${WORDS[b.kind]![b.n > 1 ? 1 : 0]}${b.name ? ` ("${b.name}"${b.n > 1 ? ' and others' : ''})` : ''}`); if (font) named.push('the letters of the whole page');
  return [`nobody gave these a look, they are as the browser draws them by itself: ${named.join(', ')}. Give each one, to match the rest of the page, also under the mouse, with the keyboard and switched off; a row of links between which one chooses becomes tabs or a list with the chosen one marked`];
}
