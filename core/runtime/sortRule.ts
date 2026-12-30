/**
 * "Sort the 12 files in the folder inbox into images (png, jpg), documents (txt)": did that happen, as asked, to the whole folder?
 *
 * Moving a file is not enough to say so. Live 2026-12-22 twelve files were moved exactly as asked, and the list said "Done, but not
 * checked: went beyond the item". But a wrong "checked" is far worse than a missing one, so this is an allow-list for the plain case only:
 *  - the request is understood word for word: one source folder, folders with their file types, and nothing else. Any word that is not
 *    known here (but, copy, keep, only, except, a single file, a second folder) means: no rule, and the work stays "not checked";
 *  - in a list the person's own line says the same as the brief: an exception that the planner dropped is not lost;
 *  - Core saw the folder at the start of the turn, every move of the turn started there and followed the rule, and afterwards every file of
 *    before is found again, unchanged, in its place, with nothing left over.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { personsWordsFor } from './personsLines';
import type { CallVerification } from './turnOutcome';

export interface PlainSort {
  /** The source folder's name (lower case), or null for the selected folder itself. */
  source: string | null;
  /** Folder name (lower case) -> its file types, without the dot. */
  folders: ReadonlyMap<string, ReadonlySet<string>>;
  /** How many files the request says there are. */
  count: number | null;
}

const TYPES = new Set(('png jpg jpeg gif bmp webp tif tiff svg heic raw ico psd mp3 wav flac ogg m4a aac wma mp4 mkv mov avi wmv webm txt md rtf pdf doc docx odt xls xlsx xlsm ods csv tsv '
  + 'ppt pptx odp json xml yaml yml html htm css js ts mjs py java log zip rar 7z tar gz exe msi iso epub eml msg ics vcf sql db').split(' '));
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12 };
/** Every other word of a plain sorting request. A word that is missing here costs a "checked"; a wrong one would give a false one. */
const PLAIN = new Set(('sort sorted move moved put organize organise organized the all every each of in into to from by and or with are is its their respective corresponding type types '
  + 'extension extensions based on according file files folder folders subfolder subfolders directory directories them please inside '
  + 'sortiere sortieren verschiebe verschieben lege ordne die der das den dem im in nach und oder alle aus von mit ihrem ihrer dateityp typ endung datei dateien ordner ordnern unterordner unterordnern verzeichnis bitte sie sind').split(' '));
/** Words that may stand after "folder" or "into" without being the name of a folder. Any other plain word there ("the folder sorted", "into all") could be one. */
const NO_NAME_AFTER_FOLDER = new Set('in into to from by and or with are is inside im nach und oder aus von mit sind the a der die das den dem'.split(' '));
const NO_NAME_BEFORE_FOLDER = new Set('the a each its their respective corresponding inside in into of'.split(' '));
const NO_NAME_AFTER_INTO = new Set('the a each its their them respective corresponding folder folders subfolder subfolders directory directories type types extension extensions and or der die das den dem ihrem ihrer ordner ordnern unterordner unterordnern verzeichnis dateityp typ endung und oder'.split(' '));
/** Where a target folder with its types, and the source folder, stood in the text. */
const TARGET = ' ■ '; const SOURCE = ' ▲ ';
const UNCHANGED = /\bwithout\s+(?:changing|altering|modifying)\s+(?:them|the files|their contents?|anything(?: in them)?)|\b(?:and\s+)?change nothing(?: in them)?|\bdo not change (?:them|the files|their contents?)|\bohne sie zu (?:ver)?ändern|\bändere nichts(?: daran| darin)?/giu;

const N = String.raw`(?:["'“„‘\x60]([^"'“”„‘’\x60\n\\/]{1,60})["'“”’\x60]|([\p{L}\p{N}_-]{2,40}))`;
const T = String.raw`\*?\.?[a-z0-9]{2,5}`; const F = String.raw`(?:[\s-]*(?:files?|dateien))?`; const AND = String.raw`\s*(?:,|/|&|and|und|or|oder)\s*`;
const LIST = `${T}${F}(?:${AND}${T}${F})*`;
const IN_BRACKETS = new RegExp(`${N}\\s*\\(\\s*(${LIST})\\s*\\)`, 'giu');
const AFTER_COLON = new RegExp(`${N}\\s*:\\s*(${LIST})(?=\\s*(?:[;.\\n]|$))`, 'giu');
const INTO = new RegExp(`(?<![\\p{L}\\p{N}])(${LIST})\\s+(?:into|to|nach|in(?=\\s+den\\b)|->|→)\\s+(?:(?:the|den)\\s+)?(?:(?:folder|ordner)\\s+)?${N}`, 'giu');
const SOURCE_AFTER = new RegExp(`\\b(?:folder|directory|ordner|verzeichnis)\\s+${N}`, 'giu');
const SOURCE_BEFORE = new RegExp(`${N}\\s+(?:folder|directory)\\b`, 'giu');

/** Folder names that say by themselves which files belong there, when the request sorts "by type" and lists no endings (2026-12-23: "into folders by type: Pictures, Music, Videos and Texts"). */
const KINDS: ReadonlyArray<[RegExp, string]> = [
  [/^(?:pictures?|images?|photos?|bilder|fotos?)$/, 'png, jpg, jpeg, gif, bmp, webp, tif, tiff, svg, heic'],
  [/^(?:music|audio|songs?|sounds?|musik)$/, 'mp3, wav, flac, ogg, m4a, aac, wma'],
  [/^(?:videos?|movies?|films?|filme)$/, 'mp4, mkv, mov, avi, wmv, webm'],
  [/^(?:texts?|text files|texte|textdateien)$/, 'txt, md'],
  [/^(?:spreadsheets?|tables?|tabellen)$/, 'xls, xlsx, xlsm, ods, csv'],
  [/^(?:presentations?|slides|präsentationen)$/, 'ppt, pptx, odp'],
  [/^(?:archives?|archive|zips?)$/, 'zip, rar, 7z, tar, gz'],
];
const BY_TYPE = /(?<!\p{L})(?:(?:into|in|nach)\s+(?:sub)?(?:folders|ordnern?|unterordnern?)\s+)?(?:by|nach)\s+(?:file\s*|datei)?typ(?:e|en)?\s*[:,(]?\s*(?:into\s+|in\s+)?((?:["'`]?[\p{L}-]+(?:\s+files)?["'`]?)(?:\s*(?:,\s*(?:and|und)?|\s(?:and|und|&))\s+["'`]?[\p{L}-]+(?:\s+files)?["'`]?)+)\)?(?=\s*(?:[.!;\n]|$))/iu;
/** The same request with the endings written out, so that the one rule below reads it. A name that is not plain leaves the request as it is. */
function withEndings(text: string): string {
  const m = BY_TYPE.exec(text); if (!m) return text;
  const names = m[1].split(/\s*,\s*(?:and\s+|und\s+)?|\s+(?:and|und|&)\s+/iu).map((n) => n.replace(/["'`]/g, '').trim()).filter(Boolean);
  const kinds = names.map((n) => KINDS.find(([re]) => re.test(n.toLowerCase()))?.[1]);
  if (names.length < 2 || kinds.some((k) => !k)) return text;
  const listed = `${text.slice(0, m.index)}into ${names.map((n, i) => `"${n}" (${kinds[i]})`).join(', ')}${text.slice(m.index + m[0].length)}`;
  // "the files in Messy": the one place named before is the source.
  return listed.replace(/(\b(?:files|dateien)\s+(?:in|from|aus|im|von)\s+)(?!(?:the|this|my|dem|der|den|diesem)\b|(?:folder|directory|ordner|verzeichnis)\b)(["'`]?[\p{L}\p{N}_-]+["'`]?)(?=\s+into\s+")/iu, '$1folder $2');
}

/** What Core itself wraps around an item's text is not the request. */
const asked = (text: string) => text.replace(/^(?:List item|Mission step) \d+ of \d+ \(run \w+\)\.\s*/, '').split('\nDo only this item.')[0];
const typesOf = (list: string) => list.replace(/\b(?:files?|dateien)\b/gi, ' ').split(/[,/&\s]+|\b(?:and|und|or|oder)\b/i).map((w) => w.trim().replace(/^\*?\./, '').toLowerCase()).filter(Boolean);

/** The sorting rule of a plain request, or null for everything that is not understood completely. */
export function plainSortOf(request: string | null | undefined): PlainSort | null {
  let text = withEndings(asked(String(request ?? ''))).replace(UNCHANGED, ' ').replace(/\bdone when:/gi, '. ');
  const folders = new Map<string, Set<string>>(); let bad = false;
  const take = (re: RegExp, name: (m: RegExpMatchArray) => string | undefined, list: (m: RegExpMatchArray) => string) => {
    text = text.replace(re, (...a) => {
      const m = a as unknown as RegExpMatchArray; const key = name(m)?.trim().toLowerCase(); const types = typesOf(list(m));
      if (!key || !types.length || !types.every((t) => TYPES.has(t))) return m[0];
      if (PLAIN.has(key)) bad = true;
      const set = folders.get(key) ?? new Set<string>(); types.forEach((t) => set.add(t)); folders.set(key, set);
      return TARGET;
    });
  };
  take(IN_BRACKETS, (m) => m[1] ?? m[2], (m) => m[3]);
  take(AFTER_COLON, (m) => m[1] ?? m[2], (m) => m[3]);
  take(INTO, (m) => m[2] ?? m[3], (m) => m[1]);
  if (bad || !folders.size) return null;
  // One type in two folders is no rule.
  const all = [...folders.values()].flatMap((s) => [...s]);
  if (new Set(all).size !== all.length) return null;

  const sources = new Set<string>();
  const source = (quoted: string | undefined, bare: string | undefined): boolean => {
    const name = (quoted ?? bare ?? '').trim().toLowerCase();
    if (!name || folders.has(name)) return false;
    if (!quoted && (PLAIN.has(name) || name in NUMBERS)) { if (!glue.has(name)) bad = true; return false; }
    sources.add(name); return true;
  };
  let glue = NO_NAME_AFTER_FOLDER;
  text = text.replace(SOURCE_AFTER, (...a) => (source(a[1] as string, a[2] as string) ? SOURCE : a[0] as string));
  glue = NO_NAME_BEFORE_FOLDER;
  text = text.replace(SOURCE_BEFORE, (...a) => (source(a[1] as string, a[2] as string) ? SOURCE : a[0] as string));
  if (bad || sources.size > 1) return null;
  // "inbox and its subfolders": only the folder itself is looked at, so files further down would be overlooked.
  if (/(?<!\p{L})(?:and|with|und|mit)\s+(?:(?:all|its|their|the|of|allen?|ihren|den|die)\s+)*(?:subfolders?|unterordnern?)(?!\p{L})/iu.test(text)) return null;
  const ARTICLES = String.raw`(?:(?:the|a|den|der|die|das|dem|folder|directory|ordner|verzeichnis)\s+)*`;
  // The wrong way round: "from images (png) into the folder inbox".
  if (new RegExp(`(?<!\\p{L})(?:from|aus|von|(?:files?|dateien)\\s+in)\\s+${ARTICLES}■|(?<!\\p{L})(?:into|to|nach|in\\s+den|in\\s+das)\\s+${ARTICLES}▲`, 'iu').test(text)) return null;
  for (const m of text.matchAll(/(?<!\p{L})(?:into|to|nach|in)\s+(\p{L}+)/giu)) { const w = m[1].toLowerCase(); if ((PLAIN.has(w) || w in NUMBERS) && !NO_NAME_AFTER_INTO.has(w) && !new RegExp(`^\\s+(?:sub)?(?:folders|unterordnern?)`, 'i').test(text.slice(m.index! + m[0].length))) return null; }
  const [only] = sources;

  const counts = new Set<number>();
  text = text.replace(/(?<![\p{L}\p{N}.])(\d{1,5}|\p{L}+)\s+(?=(?:files?|datei(?:en)?)\b)/giu, (whole, n: string) => {
    const value = /^\d/.test(n) ? Number(n) : NUMBERS[n.toLowerCase()];
    if (value === undefined) return whole; counts.add(value); return ' ';
  });
  if (counts.size > 1) return null;
  text = text.replace(/(?<![\p{L}\p{N}.])(\d{1,3}|\p{L}+)\s+(?=(?:sub)?folders\b|unterordner\b)/giu, (whole, n: string) => (Number(n) === folders.size || NUMBERS[n.toLowerCase()] === folders.size ? ' ' : whole));

  // Whatever is left must be plain: known words, and the folders already named.
  const known = (w: string) => w === '■' || w === '▲' || PLAIN.has(w) || folders.has(w) || w === only;
  for (const q of text.matchAll(/["'“„‘\x60]([^"'“”„‘’\x60\n]{1,60})["'“”’\x60]/gu)) if (!known(q[1].trim().toLowerCase())) return null;
  for (const name of [...folders.keys(), ...(only ? [only] : [])].filter((k) => /[^\p{L}\p{N}_-]/u.test(k))) text = text.toLowerCase().split(name).join(' ');
  if (!text.split(/[\s,.;:"'“”„‘’\x60]+/).filter(Boolean).every((w) => known(w.toLowerCase()))) return null;
  return { source: only ?? null, folders, count: [...counts][0] ?? null };
}

const typeOf = (file: string) => path.extname(file).slice(1).toLowerCase();
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const folderOf = (sort: PlainSort, selected: string) => (sort.source ? path.join(selected, sort.source) : selected);

/** The rule for this attempt: from its request, and in a list only when the person's own line orders the same. */
export function sortFor(db: CoreDatabase, attemptId: string, request: string | null | undefined): PlainSort | null {
  const sort = plainSortOf(request);
  if (!sort) return null;
  const person = personsWordsFor(db, attemptId);
  if (person.own) return sort;
  const line = person.line ? plainSortOf(person.line) : null;
  const written = (s: PlainSort) => JSON.stringify([s.source, [...s.folders].map(([k, v]) => [k, [...v].sort()]).sort()]);
  if (!line || written(line) !== written(sort) || (line.count !== null && sort.count !== null && line.count !== sort.count)) return null;
  return { ...sort, count: line.count ?? sort.count };
}

/** This move is one the plain request spells out: out of its one source folder, under the same name, into the subfolder for its type. */
export function moveFollowsRule(from: string, to: string, sort: PlainSort | null, selectedFolder: string | null | undefined): boolean {
  if (!sort || !selectedFolder || !path.isAbsolute(from) || !path.isAbsolute(to)) return false;
  const source = folderOf(sort, selectedFolder);
  return same(path.dirname(from), source) && same(path.dirname(path.dirname(to)), source) && path.basename(from) === path.basename(to)
    && (sort.folders.get(path.basename(path.dirname(to)).toLowerCase())?.has(typeOf(from)) ?? false);
}

/** Watches the moves of one turn: the folder as it was when the turn began, and what became of it. */
export class SortWatch {
  private before: Map<string, { size: number; time: number }> | null = null;
  private broken = false;
  constructor(private readonly sort: PlainSort | null, private readonly selected: string | null) {
    if (!sort || !selected) { this.sort = null; return; }
    try {
      const folder = folderOf(sort, selected); const found = new Map<string, { size: number; time: number }>();
      for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
        if (e.isFile()) { const s = fs.statSync(path.join(folder, e.name)); found.set(e.name, { size: s.size, time: s.mtimeMs }); }
        // A folder that is there already may hold files the request also means, or files of an earlier try: Core cannot count those.
        else if (e.isDirectory() && fs.readdirSync(path.join(folder, e.name)).length) this.broken = true;
        else if (!e.isDirectory()) this.broken = true;
      }
      this.before = found;
    } catch { this.broken = true; }
  }

  /** The move's own check, with what this adds: it follows the rule, and (after the last one) the whole folder does. */
  done(v: CallVerification, plan: { from: string; to: string }): CallVerification {
    if (!this.sort) return v;
    if (!v.ok || !this.before || !moveFollowsRule(plan.from, plan.to, this.sort, this.selected)) { this.broken = true; return v; }
    const sorted = this.broken ? null : this.complete();
    return { ...v, checks: [...v.checks, { name: 'place_as_requested', ok: true }, ...(sorted ? [{ name: 'folder_sorted_as_requested', ok: true, detail: sorted }] : [])] };
  }

  private complete(): string | null {
    const sort = this.sort!; const folder = folderOf(sort, this.selected!); const before = this.before!;
    if (!before.size || (sort.count !== null && sort.count !== before.size)) return null;
    try {
      const per = new Map<string, number>(); const inside = fs.readdirSync(folder, { withFileTypes: true });
      if (inside.some((e) => !e.isDirectory() || !sort.folders.has(e.name.toLowerCase()))) return null; // something is left, or a folder nobody asked for
      const held = inside.flatMap((d) => fs.readdirSync(path.join(folder, d.name), { withFileTypes: true }).map((e) => ({ sub: d.name, e })));
      if (held.length !== before.size) return null;
      for (const { sub, e } of held) {
        const was = before.get(e.name); const now = e.isFile() ? fs.statSync(path.join(folder, sub, e.name)) : null;
        if (!was || !now || now.size !== was.size || now.mtimeMs !== was.time || !sort.folders.get(sub.toLowerCase())!.has(typeOf(e.name))) return null;
        per.set(sub, (per.get(sub) ?? 0) + 1);
      }
      return `${before.size} files sorted: ${[...per].map(([k, n]) => `${k} ${n}`).join(', ')}`;
    } catch { return null; }
  }
}

/** A sorting order that also names the app, the selected folder, the folders to make and files that stay where they are. */
export interface OrderedSort { sort: PlainSort; stays: string[]; start: ReadonlyMap<string, string> }
const FILE_NAME = String.raw`[\w()-][\w .()-]*\.[a-z0-9]{1,8}`;
const STAYS = new RegExp(String.raw`(?:^|(?<=[.!?,;]\s))(?:please\s+|bitte\s+)?(?:and\s+|but\s+|und\s+|aber\s+)?(?:leave|keep|lass|lasse|behalte)\s+(?:the\s+(?:file\s+)?|die\s+(?:datei\s+)?)?["'\x60]?(${FILE_NAME})["'\x60]?\s+(?:where (?:it|they) (?:is|are)|as (?:it|they) (?:is|are)|alone|untouched|there|in place|liegen|stehen|unverändert|wo sie ist|dort|da)\s*(?=[.!?,;]|$)`, 'giu');
const IN_THE_APP = /(?<!\p{L})(?:(?:in|with|using|use|im|mit dem|benutze den)\s+)(?:the\s+)?(?:(?:file|windows)\s+explorer|(?:windows-|datei-|dateien-)?explorer)\s*[,:]?\s*/giu;
const MAKE_FOLDERS = /(?<!\p{L})(?:make|create|add|erstelle|lege|mache)\s+(?:the\s+|a\s+|die\s+|den\s+)?(?:new\s+|neuen?\s+)?(?:folders?|ordner)\s+((?:["'`]?[\p{L}\p{N}_-]+["'`]?\s*(?:,\s*|\s(?:and|und)\s+)?)+?)(?:\s+an)?\s*(?:,?\s*(?:and|und|then|dann)\s+(?=(?:then\s+|dann\s+)?(?:move|put|sort|verschiebe|lege|sortiere))|[.;:]\s*|,\s*(?=(?:move|put|sort|verschiebe|lege|sortiere)))/giu;

const stamp = (file: string): string | null => { try { const s = fs.statSync(file); return s.isFile() ? `${s.size}|${s.mtimeMs}` : null; } catch { return null; } };

/** Read before the turn does anything: the rule, and the files as they are. Null for everything that is not understood completely. */
export function orderedSort(request: string, selected: string | null | undefined): OrderedSort | null {
  if (!selected) return null;
  let text = request; const stays: string[] = []; const made: string[] = [];
  for (const form of [selected, selected.replace(/\\/g, '/')]) for (let at = text.toLowerCase().indexOf(form.toLowerCase()); at >= 0; at = text.toLowerCase().indexOf(form.toLowerCase())) {
    if (/^[\\/][\w.-]/.test(text.slice(at + form.length))) return null; // a folder further down
    text = `${text.slice(0, at).replace(/(?<!\p{L})(?:in|of|from|aus|von)\s+(?:the\s+folder\s+|dem\s+ordner\s+)?["'`]?$/iu, '')}${text.slice(at + form.length).replace(/^["'`]/, '')}`;
  }
  text = text.replace(STAYS, (_m, name: string) => { stays.push(name.toLowerCase()); return ''; }).replace(IN_THE_APP, '')
    .replace(MAKE_FOLDERS, (_m, names: string) => { made.push(...names.split(/\s*,\s*|\s+(?:and|und)\s+/iu).map((n) => n.replace(/["'`]/g, '').trim().toLowerCase()).filter(Boolean)); return ''; });
  const sort = plainSortOf(text.trim());
  if (!sort || made.some((n) => !sort.folders.has(n))) return null;
  try {
    const folder = folderOf(sort, selected); const start = new Map<string, string>();
    for (const e of fs.readdirSync(folder, { withFileTypes: true })) if (e.isFile()) start.set(e.name, stamp(path.join(folder, e.name)) ?? '');
    return start.size ? { sort, stays, start } : null;
  } catch { return null; }
}

/** What the disk shows when every file is where the order puts it, unchanged, and nothing else was moved; null otherwise. */
export function sortProof(order: OrderedSort | null, selected: string | null | undefined): string | null {
  if (!order || !selected) return null;
  const folder = folderOf(order.sort, selected); const per = new Map<string, number>();
  for (const [name, was] of order.start) {
    const target = order.stays.includes(name.toLowerCase()) ? undefined : [...order.sort.folders].find(([, types]) => types.has(typeOf(name)))?.[0];
    if (stamp(target ? path.join(folder, target, name) : path.join(folder, name)) !== was) return null;
    if (target && stamp(path.join(folder, name)) !== null) return null;
    if (target) per.set(target, (per.get(target) ?? 0) + 1);
  }
  if (!per.size || [...order.sort.folders.keys()].some((k) => !fs.existsSync(path.join(folder, k)))) return null;
  return `each file is in the folder it was to go to: ${[...per].map(([k, n]) => `${k} ${n}`).join(', ')}`;
}
