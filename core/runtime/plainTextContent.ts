/**
 * Tools whose arguments carry a long text: a document, a file, a note. A local model writes such a text well, but not inside JSON, where
 * every quote and line break needs a sign before it. "Make a presentation, five slides" failed six times in a row that way (23 December
 * 2026: `invalid character ',' after object key`), and being told again did not help. The cure is the one of workshopDesignWriter.ts:
 * a page is not JSON, so it is not asked for as JSON.
 *
 * After the second call in a row that nobody could read, the same model is asked once, without tools and with everything it has read
 * in this turn, for the bare text. Core builds the arguments from it and puts them into that very call, before the agent loop sees it.
 * From there it is an ordinary call of the model: form, check, policies, the tool's own card, and its result comes back to the model.
 *
 * Only the tools named here. Nothing that sends, deletes or moves, and nothing that names a receiver.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

type Kind = 'docx' | 'xlsx' | 'pptx';
type Args = Record<string, unknown>;
interface Block { type?: string; id?: string; name?: string; text?: string; arguments?: unknown }
export interface PlainMessage { role?: string; content?: string | Block[]; toolCallId?: string; [more: string]: unknown }
export interface PlainAnswer { text: string; cutOff: boolean; message: PlainMessage }
export interface PlainContentHost {
  requestText: string;
  workspace: string | null;
  /** What was built, with what the model is told about it beside the result. */
  built?: (args: Args, remarks: string[]) => void;
  note?: (metadata: Args) => void;
}

const TOOLS = new Set(['create_office_document', 'write_file', 'create_note']);
/** Calls in a row that could not be read before the text is asked for, and how often that is done in one turn. */
const AFTER = 2; const MOST = 3;

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, zwölf: 12, fünfzehn: 15, zwanzig: 20 };
/** "five slides", "a 5-slide deck", "fünf Folien"; null when the request says no number, or several. */
export function slidesAsked(request: string): number | null {
  const said = [...request.matchAll(new RegExp(`(?<![\\p{L}\\d])(\\d{1,2}|${Object.keys(NUMBERS).join('|')})[\\s-]+(?:\\p{L}+\\s+)?(?:slides?|Folien)(?![\\p{L}])`, 'giu'))].map((m) => NUMBERS[m[1].toLowerCase()] ?? Number(m[1]));
  return new Set(said).size === 1 && said[0] > 0 ? said[0] : null;
}
function kindAsked(request: string): Kind | null {
  const kinds = new Set<Kind>();
  if (/\.pptx\b|\b(?:presentation|slides?|slide ?deck|powerpoint|Präsentation|Folien)\b/i.test(request)) kinds.add('pptx');
  if (/\.xlsx\b|\b(?:spreadsheet|workbook|excel|Tabellenblatt|Arbeitsmappe)\b/i.test(request)) kinds.add('xlsx');
  if (/\.docx\b|\b(?:word (?:document|file)|letter|Word-?Dokument|Brief)\b/i.test(request)) kinds.add('docx');
  return kinds.size === 1 ? [...kinds][0] : null;
}
/** The new file the request names, when it names exactly one of that kind that is not there yet. */
function fileAsked(host: PlainContentHost, ending: RegExp): string | null {
  const names = [...new Set([...host.requestText.matchAll(/["“„`]([^"“”„`\n]+\.[A-Za-z0-9]{1,5})["”“`]|((?:[A-Za-z]:[\\/])?[\p{L}\w./\\-]*[\p{L}\w-]\.[A-Za-z0-9]{1,5})(?![\p{L}\w])/gu)].map((m) => m[1] ?? m[2]))].filter((n) => ending.test(n) && !fs.existsSync(path.resolve(host.workspace ?? '.', n)));
  return names.length === 1 ? names[0] : null;
}

const FORM: Record<Kind, (slides: number | null) => string> = {
  pptx: (n) => `${n ? `Then exactly ${n} slides, the title slide is the first of them. ` : ''}Each slide begins with a line "## " and its title; below it its points, each on its own line with "- ".`,
  xlsx: () => 'For each sheet a line "## " and its name, then one table with | between the cells, the column titles in the first row. Numbers without unit and without thousands separators. Every quantity and every price has a column of its own, and what is worked out from them is a formula that reads those cells: =B2*C2 in the row, =SUM(D2:D6) below the column.',
  docx: () => '"# " and the title, "## " for each heading, plain paragraphs, "- " or "1. " for lists, tables with | between the cells.',
};
/** What the model is asked, in place of the call. */
export function plainQuestion(tool: string, host: PlainContentHost): string {
  const start = `Your last ${AFTER} calls of ${tool} could not be read: a long text with quotes does not come through in a call. Do not call a tool now. Write the content itself as plain text, complete, and nothing else: no introduction, no code block, no JSON. Pandesh makes the call from it.`;
  if (tool === 'create_note') return `${start}\nFirst line: "TITLE: " and the title of the note. Then the text of the note.`;
  if (tool === 'write_file') return `${start}\nFirst line: "FILE: " and ${fileAsked(host, /./) ? `the file (${fileAsked(host, /./)})` : 'the file to write'}. From the second line on the whole text of that file, exactly as it shall be saved.`;
  const kind = kindAsked(host.requestText);
  const name = fileAsked(host, kind ? new RegExp(`\\.${kind}$`, 'i') : /\.(?:docx|xlsx|pptx)$/i);
  const forms = kind ? FORM[kind](slidesAsked(host.requestText)) : (['docx', 'pptx', 'xlsx'] as const).map((k) => `For a .${k} file: ${FORM[k](null)}`).join('\n');
  return `${start}\nFirst line: "FILE: " and ${name ?? `the name of the new file, ending in ${kind ? `.${kind}` : '.docx, .pptx or .xlsx'}`}.\n${forms}`;
}

// ------------------------------------------------------------------ the text, read

const bare = (s: string): string => s.replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '$1').replace(/__(\S(?:.*?\S)?)__/g, '$1').replace(/`([^`]+)`/g, '$1').trim();
const POINT = /^\s*(?:[-*•+]|(\d{1,3})[.)])\s+(.*\S)\s*$/;
const isRow = (l: string): boolean => /^\s*\|.*\|\s*$/.test(l);
const cellsOf = (l: string): string[] => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => bare(c.replace(/\\\|/g, '|')));
const isRule = (l: string): boolean => cellsOf(l).every((c) => /^:?-{2,}:?$/.test(c));

type Part = { type: 'heading'; level: number; text: string } | { type: 'paragraph'; text: string } | { type: 'bullets' | 'numbered'; items: string[] } | { type: 'table'; rows: string[][] };
/** Markdown as the blocks of a document. Every line of it stands in one of them. */
export function markdownBlocks(markdown: string): Part[] {
  const out: Part[] = []; let gap = true;
  for (const line of markdown.split(/\r?\n/)) {
    const last = out[out.length - 1];
    if (!line.trim()) { gap = true; continue; }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    const point = POINT.exec(line);
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { gap = true; continue; } // a rule between two parts
    if (heading && heading[2]) out.push({ type: 'heading', level: heading[1].length, text: bare(heading[2]) });
    else if (isRow(line)) { if (last?.type === 'table' && !gap) { if (!isRule(line)) last.rows.push(cellsOf(line)); } else out.push({ type: 'table', rows: [cellsOf(line)] }); }
    else if (point) { const type = point[1] ? 'numbered' as const : 'bullets' as const; if (last?.type === type) last.items.push(bare(point[2])); else out.push({ type, items: [bare(point[2])] }); }
    else if (last?.type === 'paragraph' && !gap) last.text += ` ${bare(line)}`;
    else out.push({ type: 'paragraph', text: bare(line) });
    gap = false;
  }
  return out;
}
const number = (c: string): string | number => (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(c) && c.length < 16 ? Number(c) : c);

function slidesFrom(parts: Part[], wanted: number | null): { slides: Args[]; remarks: string[] } | null {
  const headings = parts.filter((p) => p.type === 'heading');
  if (!headings.length) return null;
  const slideLevel = headings.some((h) => h.level === 2) ? 2 : Math.min(...headings.map((h) => h.level));
  const slides: Array<{ title: string; bullets: string[] }> = [];
  for (const p of parts) {
    if (p.type === 'heading' && p.level <= slideLevel) { slides.push({ title: p.text, bullets: [] }); continue; }
    if (!slides.length) slides.push({ title: '', bullets: [] });
    slides[slides.length - 1].bullets.push(...(p.type === 'table' ? p.rows.map((r) => r.join(' | ')) : p.type === 'heading' || p.type === 'paragraph' ? [p.text] : p.items));
  }
  // "# Title" above the slides that were asked for: it belongs to the first of them, and is no slide more.
  if (wanted && slides.length === wanted + 1 && !slides[0].bullets.length && slideLevel === 2 && headings[0].level === 1) {
    const [title] = slides.splice(0, 1);
    if (title.title.toLowerCase() !== slides[0].title.toLowerCase()) slides[0].bullets.unshift(title.title);
  }
  if (!slides[0].title) { const first = slides[0].bullets.shift(); if (!first) return null; slides[0].title = first; }
  return { slides: slides.map((s) => (s.bullets.length ? s : { title: s.title })), remarks: wanted && wanted !== slides.length ? [`the presentation has ${slides.length} slides, and the user asked for ${wanted}`] : [] };
}
function sheetsFrom(parts: Part[]): Args[] | null {
  const sheets: Array<{ name: string; rows: Array<Array<string | number>> }> = [];
  for (const p of parts) {
    if (p.type === 'heading') { const open = sheets[sheets.length - 1]; if (open && !open.rows.length) open.rows.push([open.name]); sheets.push({ name: p.text.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).trim() || `Sheet${sheets.length + 1}`, rows: [] }); continue; }
    if (!sheets.length) sheets.push({ name: 'Sheet1', rows: [] });
    sheets[sheets.length - 1].rows.push(...(p.type === 'table' ? p.rows.map((r) => r.map(number)) : p.type === 'paragraph' ? [[p.text]] : p.items.map((i) => [i])));
  }
  // "# Budget" above "## Costs" is no sheet of its own.
  const filled = sheets.filter((s) => s.rows.length > 1 || (s.rows.length === 1 && s.rows[0].length > 1));
  return parts.some((p) => p.type === 'table') && filled.length ? filled : null;
}

/** The arguments that the plain text stands for, or null when it holds none. */
export function argumentsFrom(tool: string, answer: string, host: PlainContentHost): { args: Args; remarks: string[] } | null {
  const lines = answer.replace(/^\uFEFF/, '').split(/\r?\n/);
  const word = tool === 'create_note' ? 'TITLE' : 'FILE';
  const head = new RegExp(`^[\\s*#>\`]*${word}\\s*:\\s*[*\`"“„\\s]*(.+?)[*\`"”“\\s]*$`, 'i');
  const at = lines.slice(0, 12).findIndex((l) => head.test(l));
  const named = at >= 0 ? head.exec(lines[at])![1].trim() : '';
  let body = lines.slice(at + 1).join('\n');
  // The whole text in one code block: the fence is not part of it.
  const fenced = /^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(body);
  if (fenced && !new RegExp(`^${fenced[1]}`, 'm').test(fenced[2])) body = `${fenced[2]}\n`;
  if (!body.trim() || /^\s*\{\s*"(?:name|tool|output|filePath|slides|blocks|sheets)"/.test(body)) return null;
  if (tool === 'create_note') return { args: { ...(named ? { title: named } : {}), body: body.trim() }, remarks: [] };
  if (tool === 'write_file') {
    const file = named || fileAsked(host, /./);
    return file ? { args: { filePath: file, content: body.replace(/^(?:[ \t]*\n)+/, '') }, remarks: [] } : null;
  }
  const parts = markdownBlocks(at < 0 && /^\s{0,3}#/m.test(body) ? body.slice(body.search(/^\s{0,3}#/m)) : body);
  const ending = /\.(docx|xlsx|pptx)$/i.exec(named); const kind = (ending?.[1].toLowerCase() as Kind | undefined) ?? kindAsked(host.requestText) ?? 'docx';
  const title = parts.find((p) => p.type === 'heading') as { text: string } | undefined;
  const base = named || fileAsked(host, new RegExp(`\\.${kind}$`, 'i')) || (title?.text ?? '').replace(/[^\p{L}\d]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase();
  if (!base) return null;
  const output = new RegExp(`\\.${kind}$`, 'i').test(base) ? base : `${base}.${kind}`;
  if (kind === 'pptx') { const made = slidesFrom(parts, slidesAsked(host.requestText)); return made && { args: { output, slides: made.slides }, remarks: made.remarks }; }
  if (kind === 'xlsx') { const sheets = sheetsFrom(parts); return sheets && { args: { output, sheets }, remarks: [] }; }
  return parts.length ? { args: { output, blocks: parts }, remarks: [] } : null;
}

// ------------------------------------------------------------------ the conversation with the model

/** The two pieces of an answer that was cut off; words the second one says again stand there once. */
export function joined(first: string, second: string): string {
  for (let n = Math.min(400, first.length, second.length); n >= 8; n -= 1) if (first.endsWith(second.slice(0, n))) return first + second.slice(n);
  return first + second;
}
const says = (m: PlainMessage): string => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((b) => b.text ?? '').join(''));
/** The conversation without the calls nobody could read: they hold nothing, and a model repeats what it sees. */
export function withoutUnreadable(messages: readonly PlainMessage[]): PlainMessage[] {
  const lost = new Set(messages.filter((m) => m.role === 'toolResult' && /^Validation failed for tool "[^"]+":\s+- arguments: they could not be read as JSON/.test(says(m))).map((m) => String(m.toolCallId)));
  return messages.flatMap((m) => {
    if (m.role === 'toolResult') return lost.has(String(m.toolCallId)) ? [] : [m];
    if (m.role !== 'assistant' || !Array.isArray(m.content) || !m.content.some((b) => b.type === 'toolCall' && lost.has(String(b.id)))) return [m];
    const content = m.content.filter((b) => !(b.type === 'toolCall' && lost.has(String(b.id))));
    return content.some((b) => b.type !== 'thinking') ? [{ ...m, content }] : [];
  });
}

/** The fields that carry the text; without any of them the call came through with its name and its file only, and the text was lost. */
const CARRIES: Record<string, RegExp> = { create_office_document: /^(?:blocks|sheets|slides|markdown|content|text|body|rows|data)$/i, write_file: /^(?:content|find|replace|text|body)$/i, create_note: /^(?:body|content|text)$/i };
function lostItsText(message: PlainMessage): string | null {
  const calls = Array.isArray(message.content) ? message.content.filter((b) => b.type === 'toolCall') : [];
  const [call] = calls; const carries = calls.length === 1 && call.name ? CARRIES[call.name] : undefined;
  const args = call?.arguments;
  return carries && args && typeof args === 'object' && Object.keys(args).length > 0 && !Object.keys(args).some((k) => carries.test(k)) ? call.name! : null;
}

/** One for each turn. */
export class PlainTextContent {
  private last: string | null = null; private inARow = 0; private times = 0;
  constructor(private readonly host: PlainContentHost) {}

  /**
   * Looks at every finished answer of the model. When its one unreadable call is the second in a row of a tool with a long text, the
   * content is asked for as plain text (`ask` is the same model without tools) and the call gets its arguments. True when it did.
   */
  async mend(message: PlainMessage, unreadable: readonly string[], context: readonly PlainMessage[], ask: (messages: PlainMessage[]) => Promise<PlainAnswer | null>): Promise<boolean> {
    const tool = unreadable.length === 1 ? unreadable[0] : unreadable.length ? null : lostItsText(message);
    this.inARow = tool !== null && tool === this.last ? this.inARow + 1 : tool ? 1 : 0; this.last = tool;
    if (!tool || !TOOLS.has(tool) || this.inARow < AFTER || this.times >= MOST) return false;
    const call = Array.isArray(message.content) ? message.content.filter((b) => b.type === 'toolCall' && b.name === tool).pop() : undefined;
    if (!call) return false;
    this.times += 1; this.inARow = 0; this.last = null;
    const messages: PlainMessage[] = [...withoutUnreadable(context), { role: 'user', content: [{ type: 'text', text: plainQuestion(tool, this.host) }], timestamp: Date.now() }];
    const first = await ask(messages);
    let text = first?.text ?? ''; let cutOff = first?.cutOff ?? false; let continued = false;
    if (first && cutOff && text.trim()) {
      const more = await ask([...messages, first.message, { role: 'user', content: [{ type: 'text', text: 'Your answer was cut off. Go on exactly where it stopped, in the middle of the line if need be. Repeat nothing and add no other words.' }], timestamp: Date.now() }]);
      if (more) { text = joined(text, more.text); cutOff = more.cutOff; continued = true; }
    }
    // Half a document is not a document.
    const made = text.trim() && !cutOff ? argumentsFrom(tool, text, this.host) : null;
    this.host.note?.({ tool, chars: text.length, continued, cutOff, built: Boolean(made) });
    if (!made) return false;
    call.arguments = made.args;
    this.host.built?.(made.args, made.remarks);
    return true;
  }
}
