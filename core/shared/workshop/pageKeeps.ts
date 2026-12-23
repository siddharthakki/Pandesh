/**
 * What an old page has and its new version lacks: sentences, numbers, links, pictures, inputs, buttons and what the scripts do.
 *
 * "Make it look nicer, keep the text and the calculator" is a promise that can be checked, so it is checked here and not left to
 * the model that rewrote the page. The layout may change freely: what is compared is the words in their order, not the markup.
 */

/** Words, numbers and money signs. "19,50 €" and "19,50 £" differ, "minutes:" and "minutes" do not. */
const TOKEN = /\p{N}+(?:[.,:]\p{N}+)*|\p{L}[\p{L}\p{M}\p{N}]*|\p{Sc}|%/gu;
const tokens = (text: string): string[] => text.toLowerCase().match(TOKEN) ?? [];
/** A run of tokens as text with an edge on both sides, so that "9" is not found in "19". */
const run = (list: string[]): string => ` ${list.join(' ')} `;
/** In code a comma separates: [5,3] are two numbers. */
const codeTokens = (code: string): string[] => code.toLowerCase().match(/\p{N}+(?:\.\p{N}+)?|\p{L}[\p{L}\p{M}\p{N}]*|\p{Sc}|%/gu) ?? [];

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', pound: '£', yen: '¥', cent: '¢', shy: '', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç' };
const decode = (text: string): string => text
  .replace(/&#(x[0-9a-f]+|\d+);/gi, (all, n: string) => { const code = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all; })
  .replace(/&([a-z]+);/gi, (all, name: string) => ENTITIES[name] ?? all);

/** Tags that sit inside a sentence. Every other tag ends one. */
const INLINE = /<\/?(?:a|abbr|b|bdi|bdo|cite|code|data|del|dfn|em|font|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|wbr)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const TAG = /<(?:"[^"]*"|'[^']*'|[^'">])*>/g;

const withoutComments = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, ' ');
const bodyOf = (html: string): string => withoutComments(html)
  .replace(/<(script|style|template|noscript|title)\b[\s\S]*?<\/\1\s*>/gi, '\n')
  .replace(/<head\b[\s\S]*?<\/head\s*>/i, '\n');

/** The sentences a reader sees, in the order of the page. */
function sentencesOf(html: string): string[] {
  return decode(bodyOf(html).replace(INLINE, ' ').replace(TAG, '\u0001'))
    .split('\u0001')
    .flatMap((block) => block.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=\p{Lu})/u))
    .map((s) => s.trim())
    .filter((s) => tokens(s).length > 0);
}

interface Element { tag: string; attributes: Map<string, string>; text: string }

function elementsOf(html: string, names: string): Element[] {
  const out: Element[] = [];
  const page = withoutComments(html).replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  for (const m of page.matchAll(new RegExp(String.raw`<(${names})\b((?:"[^"]*"|'[^']*'|[^'">])*)>`, 'gi'))) {
    const attributes = new Map<string, string>();
    for (const a of m[2].matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attributes.set(a[1].toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? ''));
    const tag = m[1].toLowerCase();
    const rest = page.slice(m.index + m[0].length);
    const close = tag === 'button' || tag === 'option' || tag === 'textarea' ? rest.search(new RegExp(`</${tag}`, 'i')) : -1;
    out.push({ tag, attributes, text: close < 0 ? '' : decode(rest.slice(0, close).replace(TAG, ' ')).replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** What a control does depends on these; its class and style are the designer's. */
const BINDING = ['id', 'name', 'type', 'value', 'min', 'max', 'step', 'pattern', 'action', 'onclick', 'oninput', 'onchange', 'onsubmit', 'onkeydown'];

function sameControl(old: Element, now: Element): boolean {
  if (old.tag !== now.tag) return false;
  // A button's words are its face and may move into an icon label; the sentences check looks at them.
  return BINDING.every((name) => !old.attributes.has(name) || (now.attributes.get(name) ?? '').replace(/\s+/g, '') === old.attributes.get(name)!.replace(/\s+/g, ''))
    && (old.attributes.has('id') || old.attributes.has('name') || run(tokens(now.text)).includes(run(tokens(old.text))));
}

function nameOf(e: Element): string {
  const called = e.text || e.attributes.get('value') || e.attributes.get('placeholder') || e.attributes.get('aria-label') || '';
  const id = e.attributes.get('id') ?? e.attributes.get('name');
  return `${e.tag === 'button' ? 'button' : `${e.tag}${e.attributes.get('type') ? ` (${e.attributes.get('type')})` : ''}`}${called ? ` "${called.slice(0, 60)}"` : ''}${id ? ` with id or name "${id}"` : ''}`;
}

const scriptsOf = (html: string): string => [...withoutComments(html).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((m) => m[1]).join('\n');

/** The parts of a script that must survive any rewriting of it: its functions, the texts and ids it uses, its numbers. */
function scriptParts(code: string): Array<{ part: string; words: string[] }> {
  const plain = code.replace(/\/\*[\s\S]*?\*\/|(?<![:"'`\\])\/\/[^\n]*/g, ' ');
  const parts = new Map<string, string[]>();
  for (const m of plain.matchAll(/\bfunction\s+([\w$]+)|\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/g)) {
    const name = m[1] ?? m[2];
    parts.set(`function ${name}`, codeTokens(name));
  }
  const literal = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
  for (const m of plain.matchAll(literal)) {
    const text = m[1] ?? m[2] ?? m[3] ?? '';
    if (codeTokens(text).length) parts.set(`"${text.trim().slice(0, 80)}"`, codeTokens(text));
  }
  for (const m of plain.replace(literal, ' ').matchAll(/(?<![\w$.])\d+(?:\.\d+)?/g)) parts.set(`the number ${m[0]}`, [m[0]]);
  return [...parts].map(([part, words]) => ({ part, words }));
}

/** What of the old page is missing in the new one, in words for the writer and for the person. Empty: everything is there. */
export function missingFromPage(before: string, after: string): string[] {
  const missing: string[] = [];
  const text = run(sentencesOf(after).flatMap(tokens));
  const shown = new Set(text.split(' '));
  for (const sentence of new Set(sentencesOf(before))) {
    const words = tokens(sentence);
    if (text.includes(run(words))) continue;
    const numbers = words.filter((w) => /\p{N}|\p{Sc}/u.test(w) && !shown.has(w));
    missing.push(`the text "${sentence.length > 160 ? `${sentence.slice(0, 160)}…` : sentence}"${numbers.length ? ` (${numbers.join(', ')} is nowhere on the new page)` : ''}`);
  }
  const CONTROLS = 'form|input|select|option|textarea|button';
  const left = elementsOf(after, CONTROLS);
  for (const old of elementsOf(before, CONTROLS)) {
    // Each new control stands for one old one: two buttons do not become one.
    const at = left.findIndex((now) => sameControl(old, now));
    if (at < 0) missing.push(`the ${nameOf(old)}`); else left.splice(at, 1);
  }
  for (const [names, attribute, what] of [['a', 'href', 'link to'], ['img', 'src', 'picture']] as const) {
    const now = new Set(elementsOf(after, names).map((e) => e.attributes.get(attribute)));
    // A link inside the page ("#prices") belongs to the layout.
    for (const target of new Set(elementsOf(before, names).map((e) => e.attributes.get(attribute)))) if (target && !target.startsWith('#') && !now.has(target)) missing.push(`the ${what} ${target}`);
  }
  const code = run(codeTokens(scriptsOf(after)));
  for (const { part, words } of scriptParts(scriptsOf(before))) if (!code.includes(run(words))) missing.push(`in the script: ${part}`);
  return missing;
}

/**
 * Numbers a reader sees on the new page that the old one has nowhere, not even in a script: a made-up price or phone number.
 * One digit alone is left out, a design may count its steps.
 */
export function addedToPage(before: string, after: string): string[] {
  const known = new Set([...tokens(decode(before)), ...codeTokens(before)]);
  return [...new Set(sentencesOf(after).flatMap(tokens))].filter((w) => /\p{N}{2}|\p{Sc}/u.test(w) && !known.has(w));
}
