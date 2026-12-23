/**
 * An attribute whose closing quote is missing.
 *
 * `<meta content="width=device-width>` looks harmless, but a browser reads on to the next quote, wherever it is: the title and
 * the whole <style> become part of the value and the page is shown without its look. The parser of a browser forgives this
 * without a word, so it has to be looked for. The tags are read here the way a browser reads them.
 */

export interface OpenQuote { tag: string; attribute: string; /** Where the value begins, right after its opening quote. */ from: number; quote: string }

/** Elements whose content is text to the browser: a "<" in them opens no tag. */
const TEXT_ONLY = new Set(['script', 'style', 'title', 'textarea']);
const IN_HEAD = new Set(['html', 'head', 'meta', 'link', 'base', 'title', 'style', 'script', 'noscript']);

/** Whether this value ran past the end of its own tag. A value may hold markup (srcdoc, a template); then it holds whole tags. */
function ranOn(value: string, next: string, attribute: string, inHead: boolean): boolean {
  if (attribute === 'srcdoc') return false;
  // Something right behind the closing quote: that quote was meant to open the next value.
  const glued = next !== '' && !/[\s/>]/.test(next);
  if (glued && /\s[\w:-]+\s*=\s*$/.test(value)) return true;
  // A ">" before any "<" is the end of the own tag.
  if (!/^[^<]*>/.test(value)) return false;
  return /<\/?(?:style|head|body|script|html)\b/i.test(value) || (/^[^<]*>\s*</.test(value) && (inHead || glued));
}

/** The first attribute whose quote is never closed, or null. */
export function openQuote(html: string): OpenQuote | null {
  let inHead = true;
  let at = html.indexOf('<');
  while (at >= 0) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end < 0) return null;
      at = html.indexOf('<', end + 3);
      continue;
    }
    const open = /^<(\/?)([A-Za-z][^\s/>]*)/.exec(html.slice(at, at + 100));
    if (!open) { at = html.indexOf('<', at + 1); continue; }
    const tag = open[2].toLowerCase();
    if (!IN_HEAD.has(tag)) inHead = false;
    let i = at + open[0].length;
    for (;;) {
      while (i < html.length && /[\s/]/.test(html[i])) i += 1;
      if (i >= html.length || html[i] === '>') break;
      const nameFrom = i;
      i += 1;
      while (i < html.length && !/[\s/>=]/.test(html[i])) i += 1;
      const attribute = html.slice(nameFrom, i).toLowerCase();
      let v = i;
      while (v < html.length && /\s/.test(html[v])) v += 1;
      if (html[v] !== '=') continue;
      v += 1;
      while (v < html.length && /\s/.test(html[v])) v += 1;
      const quote = html[v];
      if (quote !== '"' && quote !== "'") {
        i = v;
        while (i < html.length && !/[\s>]/.test(html[i])) i += 1;
        continue;
      }
      const end = html.indexOf(quote, v + 1);
      if (end < 0 || ranOn(html.slice(v + 1, end), html[end + 1] ?? '', attribute, inHead)) return { tag, attribute, from: v + 1, quote };
      i = end + 1;
    }
    if (!open[1] && TEXT_ONLY.has(tag)) {
      const close = html.toLowerCase().indexOf(`</${tag}`, i);
      if (close < 0) return null;
      i = close;
    }
    at = html.indexOf('<', i);
  }
  return null;
}

/**
 * The page with the missing quotes set, or null when there is a quote that could belong in more than one place. The one sure
 * place is the end of the tag: nothing in the value looks like another attribute, and no second ">" could be the end instead.
 */
export function closeQuotes(html: string): string | null {
  let page = html;
  for (let n = 0; n < 20; n += 1) {
    const open = openQuote(page);
    if (!open) return page;
    const tagEnd = page.indexOf('>', open.from);
    if (tagEnd < 0) return null;
    let put = page[tagEnd - 1] === '/' ? tagEnd - 1 : tagEnd;
    while (put > open.from && /\s/.test(page[put - 1])) put -= 1;
    const value = page.slice(open.from, put);
    // "a, b=1" is one value (a list, as in a viewport); "a b=1" may be a value and the next attribute.
    if (!value || value.includes('<') || /[^,;\s]\s+[\w:-]+\s*=/.test(value)) return null;
    if (/^[^<]*>/.test(page.slice(tagEnd + 1))) return null;
    page = page.slice(0, put) + open.quote + page.slice(put);
  }
  return null;
}
