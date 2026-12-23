/**
 * Two things a look into the open folder answers, so that nobody has to be asked or find out later (23 Dec 2026):
 * - A value was replaced in one file ("our phone number is wrong") and stands unchanged in another one: replacedValues, findLeftovers.
 * - "Which page do you mean?" in a folder with exactly one page: onlyOneThatFits.
 * Bounded: a few hundred text files, no hidden or generated folders. Reads only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const SKIP_DIR = /^(?:\..*|node_modules|dist|out|build|coverage|vendor|__pycache__|venv|target|bin|obj)$/i;
/** A copy kept on purpose holds the old value on purpose. */
const KEPT_COPY = /(?:^|[-_. (])(?:old|alt|backup|bak|orig|copy|kopie|archiv\w*)(?=[-_. )]|$)/i;
const MAX_FILES = 400; const MAX_DEPTH = 4; const MAX_BYTES = 512 * 1024;

function filesIn(root: string): string[] {
  const out: string[] = []; const todo: Array<[string, number]> = [[root, 0]];
  while (todo.length && out.length < MAX_FILES) {
    const [dir, depth] = todo.shift()!; let entries: fs.Dirent[]; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory()) { if (depth < MAX_DEPTH && !SKIP_DIR.test(e.name)) todo.push([path.join(dir, e.name), depth + 1]); } else if (e.isFile() && !e.name.startsWith('.') && out.length < MAX_FILES) out.push(path.join(dir, e.name));
    }
  }
  return out;
}

// ---- a value replaced in one place and left in another

type Kind = 'number' | 'address' | 'name' | 'weak';
export interface OldValue { text: string; kind: Kind; /** The words around it, for a price or a date: only the same matter counts. */ about: readonly string[]; file: string }
export interface Leftover { file: string; line: number; value: OldValue }

const DATE = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\.\s?\d{1,2}\.\s?\d{2,4}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;
const ENTITIES: ReadonlyArray<[Kind, RegExp]> = [
  ['address', /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b|\bhttps?:\/\/[^\s"'<>)]+|\bwww\.[^\s"'<>)]+/g],
  ['weak', DATE], ['weak', /(?:€|\$|£)\s?\d+(?:[.,]\d+)?|\b\d+(?:[.,]\d+)?\s?(?:€|£|euros?\b|eur\b|usd\b|dollars?\b)/gi], ['weak', /\b\d{1,2}[:.]\d{2}\s?(?:[-–]|to|bis)\s?\d{1,2}[:.]\d{2}\b|\b\d{1,2}:\d{2}\b/g],
  ['number', /\+?\d[\d \t/().-]{5,}\d/g],
  // "Elm Lane 3", "Anna Berger": two or more words with a capital, or such a word with a house number.
  ['name', /(?<!\p{L})\p{Lu}\p{Ll}+(?:[ -]\p{Lu}\p{Ll}+)+(?:\s\d{1,4}[a-z]?)?(?![\p{L}\d])|(?<!\p{L})\p{Lu}\p{Ll}{4,}\s\d{1,4}[a-z]?(?![\p{L}\d])/gu],
];
const digits = (s: string): string => s.replace(/\D/g, '').replace(/^0+/, '').slice(-9);
const joined = (s: string): string => s.replace(/(?<=\d)[ \t/().-]+(?=\d)/g, '');
const words = (s: string): string[] => [...new Set((s.replace(/<[^>]*>/g, ' ').toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !/^(?:euro|euros|from|with|that|this|have|uhr|class|href|span|strong|und|oder|eine?[rnms]?|für)$/.test(w)))];

function entitiesIn(text: string): Array<{ kind: Kind; text: string }> {
  const out: Array<{ kind: Kind; text: string }> = []; let rest = text;
  for (const [kind, re] of ENTITIES) {
    rest = rest.replace(re, (m) => { const value = m.trim(); if (kind !== 'number' || digits(value).length >= 6) out.push({ kind, text: value }); return ' '.repeat(m.length); });
  }
  return out;
}
const holds = (text: string, v: Pick<OldValue, 'kind' | 'text'>): boolean => (v.kind === 'number' ? joined(text).includes(digits(v.text)) : text.includes(v.text));

/** The values that a change took out of a file and put another one of the same kind in for, from the diffs of this turn's writes. */
export function replacedValues(edits: ReadonlyArray<{ file: string; diff: string }>): OldValue[] {
  const out: OldValue[] = [];
  for (const { file, diff } of edits) {
    const lines = diff.split('\n').filter((l) => !/^(?:---|\+\+\+)/.test(l)); let i = 0;
    while (i < lines.length) {
      const removed: string[] = []; const added: string[] = [];
      while (i < lines.length && lines[i].startsWith('-')) removed.push(lines[i++].slice(1));
      while (i < lines.length && lines[i].startsWith('+')) added.push(lines[i++].slice(1));
      if (!removed.length) { if (!added.length) i += 1; continue; }
      const now = added.join('\n'); const fresh = entitiesIn(now);
      for (const line of removed) for (const e of entitiesIn(line)) {
        if (holds(now, e) || !fresh.some((n) => n.kind === e.kind) || out.some((o) => o.text === e.text && o.file === file)) continue;
        out.push({ ...e, about: words(line.replace(e.text, ' ')), file });
      }
    }
  }
  return out.slice(0, 20);
}

const WEB = /\.(?:html?|php|css|m?js|jsx?|tsx?|vue|svelte|json|xml|svg)$/i; const TEXT = /\.(?:txt|md|csv|ya?ml|ini|toml|tex|rst|py|ps1|sh|rb|java|cs|go|rs|c|cpp|h|sql)$/i;
const sameKind = (a: string, b: string): boolean => (WEB.test(a) ? WEB.test(b) : TEXT.test(a) && path.extname(a).toLowerCase() === path.extname(b).toLowerCase());
/** "Only in index.html", "nur auf der Startseite": the others are to stay. */
const ONLY_THERE = /\b(?:only|just)\s+(?:in|on|for|the|there|here|this)\b|\b(?:nur|bloß|lediglich)\s+(?:in|im|auf|bei|für|die|das|den|der|dort|hier)\b/i;

export function findLeftovers(root: string, values: readonly OldValue[], requestText = ''): Leftover[] {
  if (!values.length || ONLY_THERE.test(requestText)) return [];
  const out: Leftover[] = [];
  for (const file of filesIn(root)) {
    const mine = values.filter((v) => sameKind(v.file, file)); if (!mine.length || KEPT_COPY.test(path.basename(file).replace(/\.[^.]+$/, ''))) continue;
    let text: string; try { if (fs.statSync(file).size > MAX_BYTES) continue; text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const seen = new Set<string>();
    text.split(/\r?\n/).forEach((line, i) => {
      for (const v of mine) {
        if (seen.has(`${v.text}|${i}`) || !holds(line, v) || (v.kind === 'weak' && !words(line).some((w) => v.about.includes(w)))) continue;
        seen.add(`${v.text}|${i}`); out.push({ file: path.relative(root, file).replace(/\\/g, '/'), line: i + 1, value: v });
      }
    });
  }
  return out.slice(0, 20);
}
/** "preise.html (lines 12, 30: 0731 555 0142)" */
export function namePlaces(left: readonly Leftover[]): string {
  const by = new Map<string, Leftover[]>(); for (const l of left) by.set(l.file, [...(by.get(l.file) ?? []), l]);
  return [...by].map(([file, l]) => { const n = [...new Set(l.map((x) => x.line))]; return `${file} (line${n.length > 1 ? 's' : ''} ${n.join(', ')}: ${[...new Set(l.map((x) => x.value.text))].join(', ')})`; }).join('; ');
}

// ---- "which file?" with one that fits

const KINDS: ReadonlyArray<[RegExp, RegExp, string]> = [
  [/\b(?:web\s*|home\s*)?(?:pages?|sites?)\b|\bwebsite\b|(?<!\p{L})\p{L}*(?:seite|homepage)n?(?!\p{L})/iu, /\.html?$/i, 'page'], [/\bgames?\b|(?<!\p{L})spiele?(?!\p{L})/iu, /\.html?$/i, 'game page'],
  [/\b(?:tables?|sheets?|spreadsheets?|excel)\b|(?<!\p{L})tabellen?(?!\p{L})/iu, /\.(?:xlsx|csv)$/i, 'table'], [/\b(?:slides?|deck|presentation)\b|(?<!\p{L})(?:präsentation|folien)(?!\p{L})/iu, /\.pptx$/i, 'presentation'],
  [/\b(?:photos?|pictures?|images?)\b|(?<!\p{L})(?:fotos?|bild(?:er)?)(?!\p{L})/iu, /\.(?:png|jpe?g|webp|gif|bmp)$/i, 'picture'], [/\b(?:letters?|documents?|word)\b|(?<!\p{L})(?:briefe?|dokumente?)(?!\p{L})/iu, /\.(?:docx|pdf|md|txt)$/i, 'document'],
  [/\b(?:scripts?|programs?|code)\b|(?<!\p{L})(?:skripte?|programme?)(?!\p{L})/iu, /\.(?:py|m?js|ts|ps1|sh|bat|rb)$/i, 'program'],
];
const ASKS_WHICH = /\b(?:which|what)\s+(?:\w+\s+)?(?:file|page|site|website|game|table|sheet|spreadsheet|document|letter|picture|photo|image|script|program|presentation|one)\b[^.!\n]{0,80}(?:\?|\bmean\b|\breferring\b)|\b(?:name|path|location|link|url|code|contents?)\s+(?:of|to|for)\s+(?:the|your|this|that)\s+(?:\w+\s+)?(?:file|page|site|website|game|table|sheet|document|letter|picture|photo|image|script|program)\b|\b(?:share|upload|paste|attach|provide|send)\s+(?:me\s+)?(?:the|your|its)\s+(?:\w+\s+){0,2}(?:file|page|code|html|document|picture|photo|script)\b|(?<!\p{L})welche[rsnm]?\s+(?:\p{L}+\s+)?(?:datei|seite|webseite|homepage|tabelle|spiel|brief|bild|foto|dokument|skript)(?!\p{L})|(?<!\p{L})(?:name|pfad|link|code)\s+(?:der|des|deiner|zur|zum)\s+\p{L}*(?:datei|seite|tabelle|bildes|fotos|dokuments)/iu;

/** The one file the question can only mean, or null: nothing of the kind, more than one, or no such question. */
export function onlyOneThatFits(root: string, requestText: string, reply: string): { file: string; what: string } | null {
  if (!ASKS_WHICH.test(reply)) return null;
  const kind = KINDS.find(([said]) => said.test(requestText)) ?? KINDS.find(([said]) => said.test((ASKS_WHICH.exec(reply) ?? [''])[0]));
  const files = filesIn(root); const fits = kind ? files.filter((f) => kind[1].test(f)) : files;
  return fits.length === 1 ? { file: path.relative(root, fits[0]).replace(/\\/g, '/'), what: kind?.[2] ?? 'file' } : null;
}

const ASKS_WHERE = /\b(?:which|what)\s+(?:\w+\s+){0,2}(?:folder|directory|location)\b[^.!\n]{0,80}\?|\bwhere\s+(?:should|shall|do|would|can|could|is|are)\b[^.!\n]{0,80}\b(?:save|put|store|create|place|write|keep|find|located)\b[^.!\n]{0,40}\?|\b(?:path|name|location)\s+(?:of|to|for)\s+(?:the|your|this|that)\s+(?:\w+\s+)?(?:folder|directory)\b|(?<!\p{L})(?:welche[rsnm]?|in\s+welche[nm]?)\s+(?:\p{L}+\s+)?(?:ordner|verzeichnis)(?!\p{L})[^.!\n]{0,80}\?|(?<!\p{L})wo(?:hin)?\s+(?:soll|möchtest|willst|kann|darf|liegt|liegen|finde)(?!\p{L})[^.!\n]{0,100}\?/iu;
/** "In which folder?" while one is open: that is the one. */
export function asksWhichFolder(reply: string): boolean { return ASKS_WHERE.test(reply); }
