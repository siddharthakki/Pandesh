/**
 * Writes or changes a Design workshop page with the conversation's own LOCAL model (never a cloud model). The chat
 * model only passes the user's words ("a landing page with a heading and a contact button", "make the heading
 * larger"); this call has one job, and Core checks the result (core/shared/workshop/design.ts) before anything is saved.
 *
 * A whole page is asked for as plain text, small edits as JSON. Until 2026-12-23 the page too was a string in a JSON
 * schema, and three pages of three had `<meta name="viewport" content="width=device-width, initial-scale=1.0>` in them, while
 * the same model writes that line correctly when it is not held to a schema. In a JSON string the quote before ">" has to be
 * written \"; the plain `">` that the model knows by heart is forbidden there, and ">" alone is the next best (read from the
 * pages, not measured in the model). A page is not JSON, so it is no longer asked for as JSON.
 */
import { engineAwareChat } from './inference/engineChat';
import { applyDesignEdits, checkDesignHtml, deadForm, designTitle } from '../shared/workshop/design';
import { closeQuotes } from '../shared/workshop/htmlQuotes';
import { addedToPage, missingFromPage } from '../shared/workshop/pageKeeps';
import { hardToReadLine, type UnreadableText } from './pageContrast';
import { DEFAULT_OLLAMA_URL } from './modelBackend';
import { defaultOllamaUrl } from './inference/gatewayConfig';

export interface WriterOptions {
  model: string;
  ollamaUrl?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  numCtx?: number;
  onStage?: (stage: string) => void;
  /** Opens the page and says which texts cannot be read (pageContrast.ts); null when it could not be looked at. */
  look?: (html: string) => Promise<UnreadableText[] | null>;
}

type Turn = { role: string; content: string };

/** One question to the model. `format` (a JSON schema) only for answers that are data. */
async function ask(system: string, user: string, format: unknown, options: WriterOptions, history: Turn[]): Promise<{ ok: true; raw: string } | { ok: false; error: string }> {
  const url = `${(options.ollamaUrl ?? defaultOllamaUrl()).replace(/\/$/, '')}/api/chat`;
  try {
    const res = await engineAwareChat(options.fetchImpl ?? fetch, url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: options.signal ?? AbortSignal.timeout(240_000),
      body: JSON.stringify({ model: options.model, stream: false, think: false, ...(format ? { format } : {}), options: { temperature: 0.3, num_ctx: options.numCtx ?? 32_768 }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }, ...history] }),
    });
    if (!res.ok) return { ok: false, error: `the local model answered ${res.status}` };
    return { ok: true, raw: ((await res.json()) as { message?: { content?: string } }).message?.content ?? '' };
  } catch (err) {
    return { ok: false, error: options.signal?.aborted ? 'cancelled' : `the local model did not answer: ${err instanceof Error ? err.message : String(err)}` };
  }
}

const PAGE_RULES = 'You write one self-contained HTML5 page: all CSS inline in a <style> element, no external URLs (no CDN, no web fonts, no remote images; use system fonts and CSS shapes or inline SVG), responsive (a mobile-first layout with a max-width container), accessible (semantic headings, labelled buttons, good contrast). No script unless the request needs behaviour. Fields that people fill in are behaviour: a script takes what they enter, shows it on the page, and keeps it for the next time the page is opened (localStorage, inside try and catch). A list that people fill begins empty.';

/** A guest list or a price list is part of the page; cut at 1,000 characters it was half missing. About 2,000 tokens. */
export const MAX_PAGE_WORDS = 8_000;

/**
 * The longest page that is rewritten, about 7,000 tokens: the page, the new page and a second try have to fit in the context
 * together, and a page cut in the middle would come back without its end.
 */
export const MAX_SOURCE_CHARS = 24_000;

/** The page in a plain answer: a model may put it in a code block or say a sentence first. */
export function pageInAnswer(answer: string): { html: string; cutOff: boolean } {
  const from = answer.search(/<!doctype\s+html|<html\b/i);
  if (from >= 0) {
    const end = answer.toLowerCase().lastIndexOf('</html>');
    return end > from ? { html: answer.slice(from, end + '</html>'.length), cutOff: false } : { html: answer.slice(from), cutOff: true };
  }
  return { html: (/```[a-z]*\s*\n([\s\S]*?)\n```/i.exec(answer)?.[1] ?? answer).trim(), cutOff: false };
}

export type WrittenDesign = { ok: true; html: string; title: string; warnings: string[]; /** Numbers the old page does not have. */ added?: string[] } | { ok: false; error: string; /** What of the old page the new one lacks. */ missing?: string[] };

const KEEP_RULES = `You give a page that exists a new look. Its content is not yours to change: every sentence, name, price and number stays word for word and in the same order; every link, input, button and form stays with the same id, name and values; every script is copied unchanged. Leave nothing out and make nothing up. You may change the CSS, the layout, the elements around the text, and add decoration.`;

const WORKING_FORM = 'The fields of that page do nothing: there is no script that takes what people enter. Add one, so that the page works by itself, without a server: what somebody enters appears at once in the place the page has for it, an empty entry is not taken, and what was entered is still there after the page is loaded again (localStorage, inside try and catch, because it is not there in every place). Take out made-up entries such as example names: the list begins empty and says so.';

/** A new page from a description, or, with `source`, that page in a new look with all it has. */
export async function writeDesign(description: string, options: WriterOptions & { source?: string }): Promise<WrittenDesign> {
  const source = options.source;
  if (source && source.length > MAX_SOURCE_CHARS) return { ok: false, error: `the page has ${source.length} characters; up to ${MAX_SOURCE_CHARS} can be rewritten at once` };
  options.onStage?.(`Writing the page with ${options.model} on this PC`);
  const system = `${PAGE_RULES}${source ? `\n${KEEP_RULES}` : ''}\nAnswer only with the page itself, from <!DOCTYPE html> to </html>. No other words, no code block.`;
  const wish = description.slice(0, MAX_PAGE_WORDS);
  const user = source ? `The page as it is now:\n${source}\n\nWhat is wanted: ${wish}` : `Page: ${wish}`;
  let history: Turn[] = [];
  // One second try for a page that cannot be shown and one for a page that lost something: the first must not use up the other.
  let mayShow = 1;
  let mayKeep = 1;
  let mayWork = 1;
  for (;;) {
    const r = await ask(system, user, undefined, options, history);
    if (!r.ok) return r;
    const answer = pageInAnswer(r.raw);
    const html = closeQuotes(answer.html) ?? answer.html;
    const check = checkDesignHtml(html);
    const errors = answer.cutOff ? ['it stops before </html>', ...check.errors] : check.errors;
    const missing = source && !errors.length ? missingFromPage(source, html) : [];
    const added = source && !errors.length ? addedToPage(`${source} ${wish}`, html) : [];
    const lost = missing.length > 0 || added.length > 0;
    // A form of the old page may be sent by something this page does not know; a new one has to work by itself.
    const dead = !source && !errors.length && deadForm(html) && mayWork-- > 0;
    if (!dead && (errors.length ? mayShow-- <= 0 : !lost || mayKeep-- <= 0)) {
      if (errors.length) return { ok: false, error: errors.join('; ') };
      if (missing.length) return { ok: false, error: 'the new page lacks parts of the old one', missing };
      const readable = await readableColours(html, source, options);
      return { ok: true, html: readable.html, title: designTitle(readable.html), warnings: [...check.warnings, ...readable.warnings], ...(added.length ? { added } : {}) };
    }
    if (lost) options.onStage?.('Putting back what the new page lost');
    if (dead) options.onStage?.('Making the form work');
    const correction = dead ? WORKING_FORM : errors.length ? `That page cannot be shown: ${errors.join('; ')}.` : [
      ...(missing.length ? ['The new page lacks these parts of the old one. Put them in exactly as they are in the old page:', ...missing.slice(0, 40).map((m) => `- ${m}`)] : []),
      ...(added.length ? [`These numbers are not in the old page; take them out: ${added.slice(0, 20).join(', ')}.`] : []),
    ].join('\n');
    history = [{ role: 'assistant', content: r.raw.slice(0, 40_000) }, { role: 'user', content: `${correction}\nAnswer again with the whole page.` }];
  }
}

/** Colours that cannot be read go back once, as small edits: the page is written, and only its colours are wrong. */
async function readableColours(html: string, source: string | undefined, options: WriterOptions): Promise<{ html: string; warnings: string[] }> {
  const dim = await options.look?.(html) ?? [];
  if (!dim.length || options.signal?.aborted) return { html, warnings: [] };
  options.onStage?.('Changing colours that cannot be read');
  const line = hardToReadLine(dim);
  const revised = await reviseDesign(html, `Change only colours, so that these texts can be read.\n${line}`, options);
  // A repair that loses a part of the page is worse than a pale button.
  const kept = revised.ok && !missingFromPage(source ?? html, revised.html).length;
  const left = kept ? await options.look?.(revised.html) : null;
  if (kept && left && left.length < dim.length) return { html: revised.html, warnings: left.length ? [hardToReadLine(left).slice(2)] : [] };
  return { html, warnings: [line.slice(2)] };
}

export async function reviseDesign(html: string, instruction: string, options: WriterOptions): Promise<{ ok: true; html: string; summary: string } | { ok: false; error: string }> {
  const schema = { type: 'object', properties: { replacements: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] } } }, required: ['replacements'] };
  const system = `${PAGE_RULES}\nYou change an existing page as asked, with the smallest exact edits: each "find" is text copied exactly from the page (unique, a whole line or CSS rule is best) and "replace" is its new text. If what you change is also set inside an @media rule (for example a smaller heading size for phones), change it there too, in proportion, so the change shows at every screen size. Answer only with JSON matching the schema.`;
  options.onStage?.(`Changing the page with ${options.model} on this PC`);
  let history: Turn[] = [];
  let last = 'no answer';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const r = await ask(system, `Page:\n${html.slice(0, 60_000)}\n\nChange: ${instruction.slice(0, 1_500)}`, schema, options, history);
    if (!r.ok) return r;
    let replacements: unknown;
    try { replacements = (JSON.parse(r.raw) as Record<string, unknown>).replacements; } catch { return { ok: false, error: 'the answer was not JSON' }; }
    const applied = applyDesignEdits(html, { replacements });
    if (applied.ok) return { ok: true, html: applied.html, summary: applied.summary };
    last = applied.errors.join('; ');
    history = [{ role: 'assistant', content: r.raw.slice(0, 6_000) }, { role: 'user', content: `Pandesh could not apply that: ${last}. Answer again.` }];
  }
  return { ok: false, error: last };
}
