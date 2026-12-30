/**
 * Core's own check of a file the assistant just wrote (real-world challenge, items 2–3).
 *
 *  - Syntax: the file must parse. Python is parsed with `ast` (nothing is executed), JavaScript with `node --check`,
 *    JSON with JSON.parse, HTML for basic structure. A corrupt file is reported back to the model immediately.
 *  - Grounding: every decimal number or version string a report/page/text shows must appear in something this turn
 *    actually read or computed (tool results, the request, a hand-off brief). T13 wrote "Tuxedo 4.0 → 5.0.1" into a
 *    dashboard although no tool ever returned it; R16 wrote a total no tool computed.
 *
 * Pure apart from the parse subprocesses, which only read the file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { NUMBER, readings } from './amountsInAnswer';

/** Runs a parser synchronously; injected by the engine (process spawning stays in allowlisted modules). */
export type SyncRunner = (command: string, args: string[]) => { status: number | null; stdout: string; stderr: string; error?: unknown };

export interface OutputCheck {
  /** Human sentence for the tool result; empty when there is nothing to say. */
  summary: string;
  syntaxOk: boolean | null;
  syntaxProblem: string | null;
  ungrounded: string[];
  /** Packages a written Python file needs that do not import on this PC (gap 5). */
  importProblems?: string[];
}

const PY_PARSE = 'import ast,sys\nsrc=open(sys.argv[1],encoding="utf-8").read()\ntry:\n    ast.parse(src)\nexcept SyntaxError as e:\n    print(f"line {e.lineno}: {e.msg}"); sys.exit(1)';

function parseProblem(file: string, content: string, run?: SyncRunner): { ok: boolean | null; problem: string | null } {
  const ext = path.extname(file).toLowerCase();
  try {
    if (ext === '.py' && run) {
      const r = run('python', ['-I', '-S', '-c', PY_PARSE, file]);
      if (r.error) return { ok: null, problem: null }; // no Python here: not checked
      return r.status === 0 ? { ok: true, problem: null } : { ok: false, problem: `Python syntax error ${String(r.stdout || r.stderr).trim().slice(0, 200)}` };
    }
    if ((ext === '.js' || ext === '.mjs' || ext === '.cjs') && run) {
      const r = run(process.execPath, ['--check', file]);
      return r.status === 0 ? { ok: true, problem: null } : { ok: false, problem: `JavaScript syntax error: ${String(r.stderr).split('\n').slice(0, 4).join(' ').slice(0, 240)}` };
    }
    if (ext === '.json') {
      try { JSON.parse(content); return { ok: true, problem: null }; } catch (err) { return { ok: false, problem: `invalid JSON: ${(err as Error).message.slice(0, 160)}` }; }
    }
    if (ext === '.html' || ext === '.htm') {
      const lower = content.toLowerCase();
      if (!/<(?:html|body|div|table|h1|main|section|p)\b/.test(lower)) return { ok: false, problem: 'the HTML has no page content (no html/body/div/table/heading elements)' };
      const opens = (lower.match(/<script\b/g) ?? []).length;
      const closes = (lower.match(/<\/script>/g) ?? []).length;
      if (opens !== closes) return { ok: false, problem: `the HTML has ${opens} <script> tags but ${closes} </script> closings` };
      if (lower.includes('<html') && !lower.includes('</html>')) return { ok: false, problem: 'the HTML is cut off (no </html>)' };
      const script = scriptProblem(content);
      return script ? { ok: false, problem: script } : { ok: true, problem: null };
    }
  } catch { /* not checked */ }
  return { ok: null, problem: null };
}

/** Names a page has already and that no script may declare anew with let, const or class. */
const TAKEN = ['top', 'window', 'document', 'location'];
/**
 * The first script inside a page that cannot start, with its line in the file; null when all can. Nothing is run here.
 *
 * Fireworks page of another program, 24 December 2026: "let top" was the whole mistake. The browser has a "top" already, so not one line of
 * the script ran, the page stayed black, and it was called done. Only counting the script tags sees nothing of that.
 */
export function scriptProblem(html: string): string | null {
  const scripts: Array<{ code: string; line: number }> = [];
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (m[2] === undefined || !m[2].trim() || /\bsrc\s*=/i.test(m[1])) continue;
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(m[1])?.[1]?.toLowerCase();
    if (type && !/^(?:text|application)\/(?:java|ecma)script$/.test(type)) continue; // modules, JSX, data: the browser check sees those
    scripts.push({ code: m[2], line: html.slice(0, m.index + m[0].indexOf('>') + 1).split('\n').length });
  }
  const parse = (code: string, line: number): string | null => {
    try { new vm.Script(code, { filename: 'page', lineOffset: line - 1 }); return null; } catch (err) {
      const e = err as Error; const at = /^page:(\d+)/.exec(String(e.stack ?? ''))?.[1];
      return `JavaScript in the page cannot start, so nothing of that script runs: ${e.message.slice(0, 160)}${at ? ` (line ${at})` : ''}`;
    }
  };
  for (const s of scripts) { const p = parse(s.code, s.line); if (p) return p; }
  // Scripts of one page share their names.
  const all = scripts.map((s) => s.code).join('\n;\n');
  if (scripts.length > 1) { const p = /'([^']+)' has already been declared/.exec(parse(all, 1) ?? ''); if (p) return `JavaScript in the page cannot start: "${p[1]}" is declared in two scripts of the page, so the second one does not run`; }
  for (const name of TAKEN) {
    if (!new RegExp(`\\b(?:let|const|class)\\b[^;(){}]*\\b${name}\\b`).test(all)) continue;
    if (/has already been declared/.test(parse(`let ${name};\n${all}`, 1) ?? '')) return `JavaScript in the page cannot start, so nothing of that script runs: the browser already has "${name}"; give the variable another name`;
  }
  return null;
}

/** The text a person sees in the file (HTML without tags, scripts and styles; other text as is). */
export function visibleText(file: string, content: string): string {
  // A piece of code in a note ("price: 12.90, // euro") shows how to write something; it claims no value.
  if (/\.md$/i.test(file)) return content.replace(/^( *)(```|~~~)[\s\S]*?^ *\2 *$/gm, ' ');
  if (!/\.html?$/i.test(file)) return content;
  return content
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ');
}

/** What a person reads in a written report, from the disk; empty when it is gone or too big to look through again. */
export function readReport(file: string): string {
  try { return fs.statSync(file).size > 2_000_000 ? '' : visibleText(file, fs.readFileSync(file, 'utf8')); } catch { return ''; }
}

const DECIMAL_OR_VERSION = /(?<![\w.])v?\d{1,3}(?:,\d{3})*(?:\.\d+)+(?![\w.]*\d)/g;
const norm = (v: string): string[] => {
  const plain = v.replace(/,/g, '').replace(/^v/, '');
  const variants = new Set([plain]);
  if (/^\d+\.\d+$/.test(plain)) {
    variants.add(String(Number(plain)));          // 82.50 -> 82.5
    variants.add(Number(plain).toFixed(2));        // 20.5 -> 20.50
  }
  return [...variants];
};

/** Decimal values / versions in `text` that appear nowhere in `corpus` (in any common spelling). */
export function ungroundedValues(text: string, corpus: string): string[] {
  const hay = corpus.replace(/,(?=\d{3}\b)/g, '');
  // Plain numbers in the corpus, so a value shown rounded (21.2 from 21750 / 1024 = 21.2402…) counts as grounded.
  const corpusNumbers = [...hay.matchAll(/(?<![\d.])\d+(?:\.\d+)?(?![\d.]*\d)/g)].map((m) => Number(m[0])).filter(Number.isFinite);
  const roundsTo = (value: string) => {
    const plain = value.replace(/,/g, '').replace(/^v/, '');
    if (!/^\d+\.\d+$/.test(plain)) return false; // versions must match exactly
    const decimals = plain.split('.')[1].length;
    const target = Number(plain);
    return corpusNumbers.some((n) => Math.abs(Number(n.toFixed(decimals)) - target) < 1e-9);
  };
  // "about 4.2 s" under a run that took 4211 ms.
  const inSeconds = (value: string, next: string) => /^\s*(?:s|sec\w*|sek\w*)\b/i.test(next) && [...hay.matchAll(/(?:duration_ms\s+|(?<![\d.]))(\d+(?:\.\d+)?)(?:\s*ms\b)?/g)].some((m) => /ms/.test(m[0]) && Number((Number(m[1]) / 1000).toFixed(value.split('.')[1]?.length ?? 0)) === Number(value));
  // 11.250,00 in a German letter is 11,250.00 in its translation (packaged app, 27 Dec 2026: called unverified).
  const written = new Set([...corpus.matchAll(NUMBER)].flatMap((m) => readings(m[0])));
  const out = new Set<string>();
  for (const m of text.matchAll(DECIMAL_OR_VERSION)) {
    const value = m[0];
    if (/^\d{1,3}(?:,\d{3})*\.\d{1,3}$/.test(value) && readings(value).some((n) => written.has(n))) continue;
    // "29.12.–02.01." are days of a calendar, no decimals: a plan with dates was called unverified (packaged app, 27 Dec 2026).
    if (/^(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])(?:\.(?:19|20)\d\d)?$/.test(value) && (value.split('.').length === 3 || /^\.(?!\d)/.test(text.slice(m.index + value.length)))) continue;
    const around = text.slice(Math.max(0, m.index - 14), m.index); const next = text.slice(m.index + value.length, m.index + value.length + 14);
    // "Open 8.30 to 17.15" is the clock.
    if (/^(?:[01]?\d|2[0-3])\.[0-5]\d$/.test(value) && (/^\s*(?:uhr|a\.?m|p\.?m|o'clock|h\b)/i.test(next) || (/\b(?:open\w*|from|to|till|until|at|von|bis|um|ab)\s*$/i.test(around) && !/^\s*(?:€|\$|£|eur|usd|%|percent|prozent|k[gm]|m\b|cm)/i.test(next) && /\b(?:open\w*|hours?|clos\w*|uhr|öffn\w*|geöffnet|starts?|begins?|beginn\w*)\b/i.test(text.slice(Math.max(0, m.index - 60), m.index + 60))))) continue;
    // A share of two figures that were read: 346 of 406 is 85.2 percent.
    if (/^\s*(?:%|percent|per cent|prozent)/i.test(next) && corpusNumbers.length <= 400 && corpusNumbers.some((a) => corpusNumbers.some((b) => b !== 0 && [a / b, (a - b) / b].some((q) => Math.abs(Number((q * 100).toFixed(value.split('.')[1]?.length ?? 0)) - Number(value)) < 1e-9)))) continue;
    if (norm(value).some((v) => new RegExp(`(?<![\\d.])${v.replace(/\./g, '\\.')}(?![\\d])`).test(hay))) continue;
    if (roundsTo(value) || inSeconds(value, next)) continue;
    out.add(value);
  }
  workedOut(text, out, (n) => readings(n).some((r) => written.has(r)));
  return [...out].slice(0, 12);
}

const SUM_SHOWN = /(?<![\d.,])(\d[\d,]*(?:\.\d+)?)\s*([+\u2212\u2013-])\s*(\d[\d,]*(?:\.\d+)?)\s*=\s*(\d[\d,]*(?:\.\d+)?)(?![\d]|[.,]\d)/g;
/**
 * A value that the text itself works out is not taken from nowhere: "6,088.67 - 13.80 = 6,074.87" names 13.80 when the other two figures are known
 * and the sum holds (packaged app, 29 Dec 2026: twice the postage, called unverified under a right report).
 */
function workedOut(text: string, flagged: Set<string>, isKnown: (value: string) => boolean): void {
  if (!flagged.size || !text.includes('=')) return;
  const plain = text.replace(/[*_`\u20ac$\u00a3]|\b(?:euros?|eur|usd|gbp)\b/gi, '');
  const known = [...plain.matchAll(SUM_SHOWN)].filter((m) => {
    const [a, b, c] = [m[1], m[3], m[4]].map((n) => Number(n.replace(/,/g, '')));
    return Math.abs((m[2] === '+' ? a + b : a - b) - c) < 0.005 && [m[1], m[3], m[4]].filter((n) => !isKnown(n)).length === 1;
  });
  for (const m of known) for (const n of [m[1], m[3], m[4]]) flagged.delete(n);
}

/** Things whose amounts are made up by whoever writes them: "1.5 cups" in a recipe is not a value that somebody could have read. */
const OWN_AMOUNTS = /\b(?:recipes?|cook\s?book|meal\s+(?:plan|prep)\w*|menu|shopping\s+list|work-?outs?|training\s+plan|exercise\s+plan|packing\s+list|stor(?:y|ies)|poem|quiz|worksheet|lesson|game|template|(?:sample|example|dummy|demo|invented|made[- ]up|fictional|placeholder)\s+\w+|rezepte?|kochbuch|essensplan|speiseplan|einkaufsliste|trainingsplan|packliste|geschichte|gedicht|arbeitsblatt|vorlage|(?:beispiel|muster)\w*|erfundene\w*)\b/i;
/** Results that say nothing about amounts: places, plans, the clock, skills. */
const NO_FIGURES = /^(?:list_directory|find_files|create_folder|update_plan|declare_execution_plan|request_tools|resolve_time|get_city_time|find_skill|read_skill|memory_\w+|recall_\w+|ask_user)$/;
/** Whether the values of a file made for this request can be held against anything: not for a recipe that nobody read a source for. */
export function valuesHaveASource(request: string, completedTools: readonly string[]): boolean {
  return !OWN_AMOUNTS.test(request) || completedTools.some((t) => !NO_FIGURES.test(t));
}

const REPORT_LIKE = /\.(?:html?|md|txt|csv)$/i;

/** Whether the file, as it is on disk now, parses. False too when that cannot be told. */
export function parsesNow(file: string, run?: SyncRunner): boolean {
  try { return parseProblem(file, fs.readFileSync(file, 'utf8'), run).ok === true; } catch { return false; }
}

/** A reset of all margins, and a dialog nobody gave its place back: two of two pages with a detail window had it (30 December 2026). */
export function dialogInTheCorner(file: string, content: string): boolean {
  if (!/\.(?:html?|css|[cm]?[jt]sx?|vue|svelte|py|php)$/i.test(file) || !/<dialog\b/i.test(content) || !/\.showModal\s*\(/.test(content)) return false;
  const rules = [...content.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  if (!rules.some((r) => /(?:^|[\s,>;])\*\s*(?:,|$)/.test(r[1].trim()) && /(?:^|[\s;])margin\s*:\s*0/.test(r[2]))) return false;
  const names = [...content.matchAll(/<dialog\b([^>]*)>/gi)].flatMap((m) => [...m[1].matchAll(/\b(id|class)\s*=\s*["']([^"']+)["']/gi)].flatMap((a) => a[2].split(/\s+/).map((n) => (a[1].toLowerCase() === 'id' ? '#' : '.') + n)));
  return !rules.some((r) => (/(?:^|[\s,>])dialog(?![\w-])/i.test(r[1]) || names.some((n) => r[1].includes(n))) && !/::backdrop/.test(r[1]) && /(?:^|[\s;])(?:margin(?:-\w+)?|inset|top|left|bottom|right|transform|translate|place-self)\s*:/.test(r[2]));
}

export function checkWrittenOutput(file: string, content: string, corpus: string, run?: SyncRunner): OutputCheck {
  const { ok, problem } = parseProblem(file, content, run);
  const ungrounded = REPORT_LIKE.test(file) && corpus.trim() ? ungroundedValues(visibleText(file, content), corpus) : [];
  const parts: string[] = [];
  if (ok === true) parts.push(`it parses (${path.extname(file).slice(1)})`);
  if (ok === false) parts.push(`PROBLEM — ${problem}. Fix it and write the file again`);
  if (ungrounded.length) parts.push(`these values are not in anything read or computed this turn, so they are unverified: ${ungrounded.join(', ')}. Replace them with values from a tool result (use calculate for totals), or remove them`);
  if (dialogInTheCorner(file, content)) parts.push('its <dialog> opens in the top left corner: the rule * { margin: 0 } takes away what keeps it in the middle. Give the dialog margin: auto');
  return { summary: parts.length ? `Pandesh checked ${path.basename(file)}: ${parts.join('; ')}.` : '', syntaxOk: ok, syntaxProblem: problem, ungrounded };
}
