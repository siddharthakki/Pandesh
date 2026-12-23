/**
 * "Green tea NaN.NaN CHF": the page opened, its buttons worked, and the turn ended with "successfully" (live 2026-12-23). A value that
 * could not be worked out is looked for in what the page shows, not in its code. The words themselves are no fault: "null" is a German
 * number, and a page may explain what NaN means. So the word has to stand where a value belongs: alone, after a colon or a currency
 * sign, before a unit, or at the end of a short label. Text in <code> and <pre> is never looked at.
 */
export interface BrokenValue { selector: string; text: string }

const VALUE = String.raw`(?:NaN|undefined|null|-?Infinity|\[object \w+\])`;
const UNIT = String.raw`(?:[€$£¥%°]|[A-Z]{3}\b|(?:kg|g|km|m|cm|mm|l|ml|h|min|s|pts?|px|points?|Punkte|Euro|Franken)\b)`;
const ALONE = new RegExp(`^\\W*${VALUE}\\W*$`);
const IN_A_VALUE_PLACE = new RegExp(`(?:[:=€$£¥#]\\s*${VALUE}(?![\\w-])|(?<![\\w-])${VALUE}(?:[.,]${VALUE})?\\s*${UNIT}|(?<!\\w)NaN[.,:/]NaN)`);
const ENDS_A_LABEL = /^[^.!?]{1,40}\s(?:NaN|undefined|\[object \w+\])$/;

/** Whether this text shows a value that could not be worked out. */
export function brokenValue(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 0 && t.length <= 300 && (/\[object \w+\]/.test(t) || ALONE.test(t) || IN_A_VALUE_PLACE.test(t) || ENDS_A_LABEL.test(t));
}

/** Every visible text of its own with one of the words in it. Runs in the page; brokenValue() decides. */
export const READ_VALUES = `(() => {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (out.length >= 40) break;
    if (el.closest('code, pre, kbd, samp, script, style, noscript, template, textarea')) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    const text = el.tagName === 'INPUT' ? el.value : own ? el.textContent : '';
    if (!/NaN|undefined|null|Infinity|\\[object /.test(text || '')) continue;
    const r = el.getBoundingClientRect(); const st = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || st.visibility !== 'visible' || el.closest('[aria-hidden="true"]')) continue;
    const cls = [...el.classList].find((c) => !c.startsWith('kdk'));
    out.push({ selector: el.id ? '#' + CSS.escape(el.id) : el.tagName.toLowerCase() + (cls ? '.' + CSS.escape(cls) : ''), text: text.replace(/\\s+/g, ' ').trim().slice(0, 300) });
  }
  return out;
})()`;

/** The broken ones, each once. */
export function brokenValues(seen: readonly BrokenValue[]): BrokenValue[] {
  const by = new Map<string, BrokenValue>();
  for (const v of seen) if (brokenValue(v.text)) by.set(`${v.selector}|${v.text}`, { selector: v.selector, text: v.text.slice(0, 80) });
  return [...by.values()].slice(0, 6);
}
