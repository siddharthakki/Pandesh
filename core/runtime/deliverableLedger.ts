/**
 * The deliverable ledger (M1, reliability program): what the request asked to exist, checked against what exists.
 *
 * The defect this closes (audit S21): a turn that asked for six files and produced four plus an index that linked to
 * the missing ones was recorded `verified`, because the verdict counted which KINDS of tool succeeded ("1 action
 * completed"), not whether the requested results exist. This module decides, from the request and the file system and
 * never from the model's sentence, which deliverables are still missing.
 *
 * Three sources of expected deliverables, all deterministic and conservative (a false "missing" is as harmful as a
 * false "done", so each source only fires on an unambiguous signal):
 *   1. files the request names as OUTPUT ("create invoices-summary.md", "save the result to out/report.csv");
 *   2. one output per input ("write an analysis for each file in inbox"): as many new files as the folder holds;
 *   3. link closure: a Markdown/HTML file written in this turn that links to a local file that does not exist.
 * Present means: exists, non-empty, and written or changed during this turn (a stale file of the same name is not
 * a deliverable).
 */
import { linesOwed, owedLineThere } from './perFilePlan';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { keptFilesRule, ruleCovers } from './keptFiles';

const EXT = 'md|markdown|txt|csv|tsv|json|jsonl|xlsx?|docx?|pptx?|pdf|html?|xml|ya?ml|toml|ini|log|js|mjs|cjs|ts|tsx|jsx|py|ps1|bat|sh|sql|css|png|jpe?g|gif|webp|svg|zip';
// A full Windows path ("D:\\data\\out.xlsx") is one token too (mission run 2026-12-13: two requested outputs written as full paths
// were never expected, and a turn that produced neither was recorded complete).
const FILE_TOKEN = new RegExp(`(?<![\\w/\\\\:.-])((?:[A-Za-z]:[\\\\/])?(?:[\\w.-]+[\\\\/])*[\\w][\\w.-]*\\.(?:${EXT}))(?![\\w/-])`, 'gi');
// A verb, not part of a file name or path: "Rename draft.txt to final.txt" has no output verb (everyday tasks 2026-11-24:
// "draft" in draft.txt made final.txt an expected new file, and a correct rename was reported "Missing: final.txt").
const OUTPUT_VERB = /(?<![\\/.\w-])(create|creates|created|write|writes|save|saves|produce|produces|generate|generates|make|makes|export|exports|output|store|put|build|draft|compose)\b(?![\w-]*\.\w)/i;
const INPUT_CUTOFF = /\b(?:from|using|based on|by reading|reading|reads?|out of|given|taken from|in the file|about|for|that|which|of)\b/i;
const INPUT_WORDS = /\b(?:of|about|from|using|reading|reads?|based on|given|for|see)\b/gi;
/** Well-known JavaScript libraries written as "<Name>.js": a name, not a deliverable. */
const JS_LIBRARY_NAME = /^(?:three|node|vue|react|next|nuxt|chart|p5|anime|express|ember|backbone|angular|alpine|svelte|d3|moment|lodash|underscore|ml5|tone|matter|pixi|babylon|phaser|leaflet|plotly|socket\.io|deno|bun|cannon|ammo|hammer|paper|fabric|konva|gsap|popper|tailwind|bootstrap|jquery)\.js$/i;
/** What stands before a file that is only looked at beside the one to make: "the same columns as members.csv", "like old.csv", "matches a.csv" (31 December 2026: a right result failed because members.csv "was missing", and four jobs after it were left out). */
const COMPARED_WITH = /\b(?:(?:same|identical|equal|similar|equivalent|compared?|comparable)\b[^.;\n]{0,60}?\b(?:as|to|with|in)|(?:un)?like|match(?:es|ing)?(?:\b[^.;\n]{0,60}?\b(?:in|of|from))?|as\s+(?:in|it\s+is\s+in)|than|against)\s+(?:in\s+)?(?:the\s+)?(?:(?:original|existing|old|file)\s+){0,2}["'`„“]?(?:[\w:.-]*[\\/])*$/i;
/** Files a sentence says to leave as they are: "Do not change members.csv itself", "leave notes.md unchanged". */
function leftAlone(requestText: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const sentence of requestText.split(/(?<=[.!?;])\s+|\n+/)) {
    for (const m of sentence.matchAll(/\b(?:(?:do\s+not|don't|never|without)\s+(?:chang|modify|edit|touch|overwrit|alter|delet|renam|mov)\w*|(?:leave|keep))\s+([^,;]{1,120})/gi)) {
      if (/^(?:leave|keep)/i.test(m[0]) && !/\b(?:unchanged|untouched|as\s+(?:it|they)\s+(?:is|are)|alone|intact)\b/i.test(sentence)) continue;
      for (const f of m[1].matchAll(FILE_TOKEN)) out.add(path.posix.basename(f[1].replace(/\\/g, '/')).toLowerCase());
    }
  }
  return out;
}
const NEGATED_SENTENCE = /\b(?:not|n't|never|without|no need|unchanged|leave|keep)\b/i;

export interface LedgerInput {
  requestText: string;
  workspace: string;
  /** Absolute paths of files this turn wrote successfully (from the tool ledger). */
  writtenFiles: readonly string[];
  /** Epoch ms when the turn started; a deliverable must have been written or changed at or after it. */
  turnStartMs: number;
  /** Files this turn confirmed already hold exactly the requested text (write_file said UNCHANGED): current, though not rewritten. */
  unchangedFiles?: readonly string[];
}
export interface LedgerResult {
  /** Human-readable list of what was expected. */
  expected: string[];
  /** What is not on disk (or empty, or stale). */
  missing: string[];
  /** What is verified present. */
  present: string[];
}

/** "Put receipt.png into an Excel file", "wandle notes.txt in ein PDF um": the file before it is what the result is made of (31 December 2026: a right table was called partly done, "missing: receipt.png"). */
const MADE_INTO = /^["'`”“]?\s+(?:(?:in)?to|in)\s+(?:(?:an?|one|ein\p{L}*)\s+)?(?:(?:new|proper|nice|simple|neat|neu\p{L}*|schön\p{L}*)\s+){0,2}(?:excel|word|pdf|powerpoint|csv|html|json|markdown|tables?|spreadsheets?|workbooks?|documents?|letters?|slides?|presentations?|web ?pages?|tabellen?|dokumente?|briefe?)(?![\p{L}])/iu;
/** Output files the request names. Exported for tests. */
/** The folder a sentence puts a named file in ("in <folder> named <file>", "<file> in <folder>"), or null. */
export function folderNamedFor(sentence: string, fileName: string): string | null {
  const name = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const folder = String.raw`((?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?[\w.\\/-]*[\w-])`;
  const before = new RegExp(`\\b(?:in|into|to)\\s+(?:the\\s+)?(?:folder\\s+)?${folder}\\s+(?:folder\\s+)?(?:named|called|as)\\s+[\`"']?${name}`, 'i').exec(sentence);
  const after = new RegExp(`${name}[\`"']?\\s+(?:in|into)\\s+(?:the\\s+)?(?:folder\\s+)?${folder}(?=[\\s,.;:!?)]|$)`, 'i').exec(sentence);
  const hit = (before ?? after)?.[1];
  // Only a folder written as a path ("D:\x\passI", "out/reports"); "in this", "in my" are words, not folders.
  if (!hit || !/[\\/]/.test(hit) || /\.[A-Za-z0-9]{1,5}$/.test(hit)) return null;
  return hit;
}

/** Every file name a text mentions, input or output. */
export function fileNamesIn(text: string): string[] {
  return [...new Set([...text.matchAll(FILE_TOKEN)].map((m) => m[1].replace(/\\/g, '/')).filter((t) => !/[<>*{}]/.test(t) && !/^https?:/i.test(t) && !JS_LIBRARY_NAME.test(t)))];
}

export function namedOutputFiles(requestText: string): string[] {
  // A name given only for the case that the first one is taken ("or plan-2.txt if it exists") is not a second file to make.
  const wayOut = new Set((keptFilesRule(requestText)?.instead ?? []).map((n) => path.posix.basename(n).toLowerCase()));
  const alone = leftAlone(requestText);
  const found: string[] = [];
  for (const sentence of requestText.split(/(?<=[.!?])\s+|\n+/)) {
    // "Using the four files created before (january.csv, ...), write year.md": those are there already. Read as an order, they were called missing and
    // written a second time (30 December 2026).
    // "its output", "contains output matching a.csv": a thing, no order.
    const verb = OUTPUT_VERB.exec(sentence.replace(/\bcreated\b/gi, '-------').replace(/\b(?:the|its|their|your|an?|any|this|that|exact|printed|full|contains?|containing|with|whose|standard|console|[\p{L}]+['’]s)\s+output\b/giu, (m) => '-'.repeat(m.length)));
    if (!verb) continue;
    // "do not create x", "make sure y is not changed": a negated sentence names no deliverable (review finding).
    if (NEGATED_SENTENCE.test(sentence)) continue;
    const tail = sentence.slice(verb.index + verb[0].length);
    // Clauses joined by "and"/comma: the first is the verb's own object; later ones count only when they have an output
    // verb of their own ("a script that reads data.csv and writes totals.csv" -> totals.csv only).
    const clauses = tail.split(/\s*(?:[,;]|\band\b)\s*/i);
    // "Make a lovely page out of it, story.html": a name that stands alone after a comma is the name of what was just ordered.
    let ordered = false;
    clauses.forEach((clause, i) => {
      const nameOnly = ordered && /^\s*(?:(?:the\s+)?file\s+)?["'`„“]?[\p{L}\d_-]+(?:[\\/.][\p{L}\d_-]+)*\.[a-z\d]{1,5}["'`”“]?\s*[.!]?\s*$/iu.test(clause);
      ordered = false;
      if (i > 0 && !nameOnly && !new RegExp(`^\\s*(?:then\\s+|also\\s+)?${OUTPUT_VERB.source}`, 'i').test(clause)) return;
      if (/^\s*(?:reads?|uses?|loads?|opens?|parses?|checks?|compares?)\b/i.test(clause)) return;
      ordered = !/\b(?:from|reads?|using|based on|out of|with)\s+[^\s]+\.[a-z\d]{1,5}\b/i.test(clause);
      const cut = INPUT_CUTOFF.exec(clause);
      const part = cut ? clause.slice(0, cut.index) : clause;
      for (const m of part.matchAll(FILE_TOKEN)) {
        const token = m[1].replace(/\\/g, '/');
        if (/[<>*{}]/.test(token) || /^https?:/i.test(token)) continue;
        // A JavaScript library's name is not a file to create (scratch 2026-12-02: "Three.js from a CDN" was reported missing).
        if (JS_LIBRARY_NAME.test(token) || wayOut.has(path.posix.basename(token).toLowerCase())) continue;
        if (alone.has(path.posix.basename(token).toLowerCase()) || COMPARED_WITH.test(part.slice(Math.max(0, (m.index ?? 0) - 110), m.index ?? 0))) continue;
        if (MADE_INTO.test(sentence.slice(sentence.indexOf(m[1]) + m[1].length))) continue;
        const before = part.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
        const lastOf = (re: RegExp) => { let at = -1; for (const x of before.matchAll(re)) at = x.index ?? -1; return at; };
        if (lastOf(INPUT_WORDS) > lastOf(/\b(?:into|to|as|named|called)\b/gi)) continue;
        // "save it in D:\x\passI named y.txt" / "save y.txt in D:\x\passI": the deliverable is that folder's y.txt, not a y.txt
        // anywhere (Notepad pass I, 2026-12-13: saved one folder up and the turn was recorded complete).
        const withFolder = !token.includes('/') ? folderNamedFor(sentence, m[1]) : null;
        const entry = withFolder ? `${withFolder.replace(/\\/g, '/').replace(/\/$/, '')}/${token}` : token;
        if (!found.includes(entry)) found.push(entry);
      }
    });
  }
  return found.slice(0, 12);
}

/**
 * The exact text the request asks one named text file to hold ("Type 'How are you?', save it ... named x.txt"), or null.
 * Only one named .txt/.md output and one quoted text right after a typing verb: anything looser is not checked
 * (Notepad pass Y, 2026-12-13: the file held "How are you?8How are you?8" and the turn was recorded complete).
 */
export function requestedFileText(requestText: string): { file: string; text: string } | null {
  const files = namedOutputFiles(requestText);
  if (files.length !== 1 || !/\.(?:txt|md)$/i.test(files[0])) return null;
  const quote = /\b(?:type|types|typing|write|writes|enter|with the text|with text|containing|that says|saying)\s*:?\s*(?:"([^"\n]{1,200})"|“([^”\n]{1,200})”|'([^'\n]{1,200})'(?!\w)|‘([^’\n]{1,200})’)/gi;
  const hits = [...requestText.matchAll(quote)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]);
  // Any other quoted text in the request makes "which text" ambiguous: not checked.
  const quotedAll = requestText.match(/"[^"\n]+"|“[^”\n]+”|(?<!\w)'[^'\n]+'(?!\w)|‘[^’\n]+’/g) ?? [];
  if (hits.length !== 1 || quotedAll.length !== 1 || !hits[0].trim()) return null;
  return { file: files[0], text: hits[0] };
}

const NAME_PATTERN = /[\w/\\.-]*<[^<>\n]{2,40}>[\w.-]*\.\w{1,8}\b/;
const PART_OF_ONE = /\b(?:lines?|rows?|entr(?:y|ies)|sections?|sentences?|paragraphs?|bullets?|points?|columns?|cells?|headings?|chapters?|slides?|items?|words?|records?|totals?|counts?)\b/i;
const INTO_ONE = /\b(?:in|into|to|as)\s+(?:(?:a|one|the|this)\s+)?(?:(?:single|same|common)\s+)?(?:[\w./\\-]+\.\w{1,5}\b|(?:file|table|list|document|page|sheet|report|overview)\b)/i;
/**
 * Whether the words order an output FOR each file, and not that each file is read. "Read every letter file in the january folder. Write january.csv
 * with one line per letter": the list was told that 5 files were missing, twice, and made 18 that nobody wanted (30 December 2026).
 */
function oneOutputEach(requestText: string): boolean {
  if (NAME_PATTERN.test(requestText)) return true;
  return requestText.split(/(?<=[.;!?])\s+|\n/).some((sentence) => {
    const after = new RegExp(`${OUTPUT_VERB.source}(.{0,80}?)\\b(?:for|per)\\s+(?:each|every)\\b(.*)`, 'i').exec(sentence);
    const before = after ? null : new RegExp(`\\b(?:for|per)\\s+(?:each|every)\\b.{0,60}?${OUTPUT_VERB.source}(.*)`, 'i').exec(sentence);
    const thing = after?.[2] ?? before?.[2]; if (thing === undefined) return false;
    return !PART_OF_ONE.test(before ? thing.slice(0, 60) : thing) && !(after && /[\w-]+\.\w{1,5}\b/.test(thing)) && !INTO_ONE.test(after ? after[3] : thing);
  });
}

/** "one analysis for each file in inbox": how many outputs, and the folder that decides it. Exported for tests. */
export function perInputRequirement(requestText: string, workspace: string): { folder: string; count: number } | null {
  const m = /\b(?:for|of|per)\s+(?:each|every)\s+(?:of\s+the\s+)?(?:\w+\s+){0,3}?(?:files?|documents?|pages?|sources?)\s+(?:in|inside|of|from)\s+(?:the\s+)?[`"']?([\w./\\-]+?)[`"']?(?:\s+(?:folder|directory))?(?=[\s,.;:!?)]|$)/i.exec(requestText)
    ?? /\b(?:each|every)\s+(?:of\s+the\s+)?(?:\w+\s+){0,3}?(?:files?|documents?)\s+in\s+(?:the\s+)?[`"']?([\w./\\-]+?)[`"']?(?:\s+(?:folder|directory))?(?=[\s,.;:!?)]|$)/i.exec(requestText);
  if (!m) return null;
  if (!OUTPUT_VERB.test(requestText) || !oneOutputEach(requestText)) return null;
  const folder = path.resolve(workspace, m[1]);
  if (!isInside(folder, workspace)) return null;
  try {
    const count = fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile()).length;
    return count > 0 ? { folder: m[1], count } : null;
  } catch { return null; }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function freshAndNonEmptyFile(file: string, turnStartMs: number): boolean {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size > 0 && st.mtimeMs >= turnStartMs - 2000;
  } catch { return false; }
}

/** Relative local link targets inside a Markdown/HTML file ("[x](a.md)", "href=\"a.html\""), minus anchors and URLs. */
/** In a page only its own links count: "makers[i](g)" in a script is no link to a file g (sushi.html, 25 December 2026). */
export function localLinkTargets(text: string, page = false): string[] {
  const out = new Set<string>();
  for (const m of (page ? text.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/\]\(/g, '] (') : text).matchAll(/\]\(([^)\s]+?)(?:\s+"[^"]*")?\)|href=["']([^"']+)["']/gi)) {
    const raw = (m[1] ?? m[2] ?? '').split('#')[0].split('?')[0];
    if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//') || raw.startsWith('mailto:')) continue;
    out.add(decodeURIComponent(raw));
  }
  return [...out];
}

export function deliverableLedger(input: LedgerInput): LedgerResult {
  const { workspace, turnStartMs } = input;
  const unchanged = new Set((input.unchangedFiles ?? []).map((f) => path.resolve(f)));
  const freshAndNonEmpty = (file: string, since: number) => (unchanged.has(path.resolve(file)) ? (() => { try { return fs.statSync(file).size > 0; } catch { return false; } })() : freshAndNonEmptyFile(file, since));
  const expected: string[] = []; const missing: string[] = []; const present: string[] = [];
  const mark = (label: string, ok: boolean) => { expected.push(label); (ok ? present : missing).push(label); };

  // 1. Output files the request names. A bare name may be satisfied anywhere in the workspace by a file written this
  //    turn (the model may choose the folder); a path must match exactly.
  const written = input.writtenFiles.map((f) => path.resolve(f));
  const rule = keptFilesRule(input.requestText);
  for (const token of namedOutputFiles(input.requestText)) {
    const exact = path.resolve(workspace, token);
    const bare = !token.includes('/');
    // The name was taken and the person said the old file stays: the result is the file under the other name.
    if (rule && ruleCovers(rule, token) && fs.existsSync(exact) && !freshAndNonEmpty(exact, turnStartMs)) {
      const old = path.basename(exact);
      const other = rule.instead.length
        ? rule.instead.map((n) => path.resolve(path.dirname(exact), path.isAbsolute(n) ? n : path.basename(n))).find((f) => freshAndNonEmpty(f, turnStartMs))
        : written.find((w) => path.dirname(w).toLowerCase() === path.dirname(exact).toLowerCase() && path.extname(w).toLowerCase() === path.extname(exact).toLowerCase() && w.toLowerCase() !== exact.toLowerCase() && freshAndNonEmpty(w, turnStartMs));
      mark(other ? `${path.basename(other)} (${old} was already there and stays as it was)`
        : `${rule.instead[0] ?? `a new file beside ${old}, under another name`} (${old} is already there and must not be replaced)`, Boolean(other));
      const said = requestedFileText(input.requestText);
      if (other && said?.file === token) {
        let held = ''; try { held = fs.readFileSync(other, 'utf8').replace(/^\uFEFF/, ''); } catch { /* unreadable: counts as different */ }
        const right = held.trim() === said.text.trim();
        mark(`${path.basename(other)} holds exactly "${said.text}"${right ? '' : ` (it holds "${held.slice(0, 80)}")`}`, right);
      }
      continue;
    }
    const ok = freshAndNonEmpty(exact, turnStartMs)
      || (bare && written.some((w) => path.basename(w).toLowerCase() === token.toLowerCase() && isInside(w, workspace) && freshAndNonEmpty(w, turnStartMs)));
    mark(token, ok);
    const want = requestedFileText(input.requestText);
    if (ok && want && want.file === token) {
      const file = freshAndNonEmpty(exact, turnStartMs) ? exact : written.find((w) => path.basename(w).toLowerCase() === token.toLowerCase() && isInside(w, workspace)) ?? exact;
      let held = ''; try { held = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { /* unreadable: counts as different */ }
      mark(`${token} holds exactly "${want.text}"${held.trim() === want.text.trim() ? '' : ` (it holds "${held.slice(0, 80)}")`}`, held.trim() === want.text.trim());
    }
  }

  // 2. One output per input file.
  const per = perInputRequirement(input.requestText, workspace);
  if (per) {
    const inputFolder = path.resolve(workspace, per.folder);
    const outputs = new Set(written.filter((w) => isInside(w, workspace) && !isInside(w, inputFolder) && freshAndNonEmpty(w, turnStartMs)));
    mark(`${per.count} output files, one for each file in ${per.folder}`, outputs.size >= per.count);
  }

  // 2b. The lines an item of a list owes a table that all its items fill.
  for (const owed of linesOwed(input.requestText)) mark(`a line for ${owed.stem} in ${owed.table}`, owedLineThere(workspace, owed));

  // 3. Link closure of what this turn wrote.
  for (const file of written) {
    if (!/\.(md|markdown|html?)$/i.test(file) || !isInside(file, workspace)) continue;
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const target of localLinkTargets(text, /\.html?$/i.test(file))) {
      const resolved = path.resolve(path.dirname(file), target);
      if (!isInside(resolved, workspace)) continue;
      mark(`${path.relative(workspace, file).replace(/\\/g, '/')} links to ${target}`, fs.existsSync(resolved));
    }
  }
  // 4. An index the request says should list or link the outputs must mention each sibling output (M2 gate run: an index.md that
  //    linked nothing passed every other check).
  if (/\b(lists?|links?|linking|listing|references?)\b[^.]{0,60}\b(all|each|every|the)\b/i.test(input.requestText)) {
    for (const idx of written.filter((f) => /(^|[/\\])(index|toc|table-of-contents|overview)\.(md|markdown|html?)$/i.test(f) && isInside(f, workspace) && freshAndNonEmpty(f, turnStartMs))) {
      let text = ''; try { text = fs.readFileSync(idx, 'utf8').toLowerCase(); } catch { continue; }
      // The page that starts a program is no list of files. A website whose request ended "... and list it at the end" was called partly done,
      // because its index.html did not name NOTES.md and a file that was deleted again (test copy, 29 Dec 2026).
      if (/\.html?$/i.test(idx) && /<script\b[^>]*\bsrc\s*=/.test(text) && !/\b(?:index(?!\.html?\b)|table of contents|overview|inhaltsverzeichnis|übersicht)\b/i.test(input.requestText)) continue;
      const siblings = [...new Set(written.filter((f) => f !== idx && fs.existsSync(f) && path.dirname(f) === path.dirname(idx) && /\.(md|markdown|html?|txt)$/i.test(f) && isInside(f, workspace)))];
      for (const sib of siblings) mark(`${path.relative(workspace, idx).split(path.sep).join('/')} mentions ${path.basename(sib)}`, text.includes(path.basename(sib).toLowerCase()) || text.includes(path.basename(sib).replace(/\.[^.]+$/, '').toLowerCase()));
    }
  }
  return { expected, missing, present };
}

/**
 * Verification as a deliverable (audit S16): "git works" after its own `run_checks git --version` failed. When the turn's
 * own checks ended in failure and no later check succeeded, a reply that says the thing works / passes / is verified is
 * unbacked. Returns what is missing ("a successful check ... (the check failed: ...)"), or null.
 */
const CHECK_TOOLS = /^(?:run_checks|run_command)$/;
const WORKS_CLAIM = /\b(?:works?|is working|are working|working (?:correctly|fine|properly)|functional|operational|verified|passes|passed|all (?:good|green|set)|correctly (?:installed|configured|set up|working))\b/i;
const NEGATION = /\b(?:not|never|could ?not|unable|failed|fails|did not|no longer|unverified|cannot|should|probably|likely|might|may|presumably|appears?|seems?)\b|n't/i; // negated or hedged: not a claim
export function unbackedWorkingClaim(reply: string, calls: ReadonlyArray<{ tool: string; status: string; result?: unknown }>): string | null {
  const checks = calls.filter((c) => CHECK_TOOLS.test(c.tool) && c.status !== 'running');
  if (!checks.length) return null;
  const isErr = (c: { result?: unknown }) => Boolean((c.result as { isError?: boolean } | undefined)?.isError);
  if (!isErr(checks[checks.length - 1]) || checks.some((c, i) => !isErr(c) && i > checks.findIndex(isErr))) return null;
  const claim = reply.split(/(?<=[.!?\n])\s+/).find((s) => WORKS_CLAIM.test(s) && !NEGATION.test(s));
  if (!claim) return null;
  const last = checks[checks.length - 1];
  const text = ((last.result as { content?: Array<{ text?: string }> } | undefined)?.content ?? []).map((p) => p.text ?? '').join(' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `a successful check behind "${claim.trim().slice(0, 80)}" (the check failed: ${text || 'no output'})`;
}

/**
 * Dates the owner stated explicitly (ISO, "2026-12-01") for tasks must be the dates that were stored (audit S20: a due date
 * and a priority silently lost, reply "done"). Judged only on requests about tasks/deadlines; relative dates ("next
 * Friday") are resolved by the model and are not judged here.
 */
export function statedTaskDates(requestText: string): string[] {
  if (!/\b(?:task|todo|to-do|deadline|due|project)s?\b/i.test(requestText)) return [];
  return [...new Set([...requestText.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)].map((m) => m[1]))].slice(0, 12);
}
type RecordedCall = { tool: string; args?: unknown; status: string; result?: unknown };
interface StoredTask { title: string; dueAt: string; priority: string; blockedBy: string }
/** Task fields this turn really stored: add_task / update_task calls, and the task objects inside create_project. */
function storedTasks(calls: ReadonlyArray<RecordedCall>): { touched: boolean; tasks: StoredTask[] } {
  const tasks: StoredTask[] = []; let touched = false;
  for (const c of calls) {
    if (!['add_task', 'update_task', 'create_project'].includes(c.tool)) continue;
    touched = true;
    if (c.status !== 'completed' || (c.result as { isError?: boolean } | undefined)?.isError) continue;
    const a = (c.args ?? {}) as Record<string, unknown>;
    const s = (v: unknown) => String(v ?? '').trim();
    if (c.tool === 'create_project') {
      for (const t of Array.isArray(a.tasks) ? a.tasks : []) if (t && typeof t === 'object') { const o = t as Record<string, unknown>; tasks.push({ title: s(o.title), dueAt: s(o.dueAt), priority: s(o.priority), blockedBy: s(o.blockedBy) }); }
    } else tasks.push({ title: s(a.title ?? a.task), dueAt: s(a.dueAt), priority: s(a.priority), blockedBy: s(a.blockedBy) });
  }
  return { touched, tasks };
}
// Judged only when this turn actually wrote tasks: a question or a reminder that mentions dates is not a task request.
export function missingTaskDates(requestText: string, calls: ReadonlyArray<RecordedCall>): string[] {
  const dates = statedTaskDates(requestText);
  const { touched, tasks } = storedTasks(calls);
  if (!dates.length || !touched) return [];
  return dates.filter((d) => !tasks.some((t) => t.dueAt.startsWith(d))).map((d) => `a task due ${d} stored (the date you gave)`);
}

/**
 * A dependency the owner stated between tasks ("Build frame ..., after buying wood") must be stored as the task's blocker
 * (audit S20: silently dropped). Heuristic and conservative: a clause that names a task (quoted title or the word task) and
 * says after / depends on / blocked by, in a request that also creates tasks. Judged by whether any task call stored a blocker.
 */
export function statedTaskDependency(requestText: string): string | null {
  // Needs several tasks in the request (two quoted titles, or "tasks"), and a real dependency phrase. "after lunch", "once I
  // am home" are times, not dependencies (review finding).
  const quoted = (requestText.match(/"[^"]{2,60}"/g) ?? []).length;
  if (quoted < 2 && !/\btasks\b/i.test(requestText)) return null;
  for (const clause of requestText.split(/[;.\n]/)) {
    if (!/"[^"]{2,60}"|\btask\b/i.test(clause)) continue;
    if (/\b(?:depends? on|blocked by|waits? for)\b/i.test(clause)) return clause.trim().slice(0, 100);
    if (/\bafter\s+(?:buying|getting|finishing|completing|doing|the\s+\w+ing|\w+ing)\b|\bafter\s+(?!lunch|dinner|breakfast|work|school|midnight|noon|today|tomorrow|that|this|the meeting|i\b|we\b)\w+ing\b/i.test(clause)) return clause.trim().slice(0, 100);
  }
  return null;
}
export function missingTaskDependency(requestText: string, calls: ReadonlyArray<RecordedCall>): string[] {
  const clause = statedTaskDependency(requestText);
  const { touched, tasks } = storedTasks(calls);
  if (!clause || !touched) return [];
  return tasks.some((t) => t.blockedBy) ? [] : [`the dependency you stated stored as a blocker ("${clause}")`];
}

/** Priorities the owner stated ("priority high") must be stored: as many stored priorities as stated ones (audit S20). */
export function missingTaskPriorities(requestText: string, calls: ReadonlyArray<RecordedCall>): string[] {
  if (!/\b(?:task|todo|to-do|project)s?\b/i.test(requestText)) return [];
  const stated = [...requestText.matchAll(/\bpriority\s*(?:is|:|=)?\s*(high|medium|normal|low)\b/gi)].length;
  const { touched, tasks } = storedTasks(calls);
  if (!stated || !touched) return [];
  const stored = new Set(tasks.filter((t) => t.priority).map((t, i) => (t.title || String(i)).toLowerCase()));
  return stored.size >= stated ? [] : [`${stated - stored.size} of ${stated} priorities you stated stored (priority high / normal / low)`];
}
