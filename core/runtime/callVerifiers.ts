/**
 * Verified completion, slice 1: a tool's success response is not proof. After a consequential write Core reads back what
 * was actually persisted, independently of the call's own answer, and compares it with what the call said it stored and,
 * where the request named it unambiguously, with what the user asked for. The result rides in the tool result's
 * `details.verification`, so the turn ledger, the stored invocation evidence and judgeTurn all see the same read-back.
 *
 * Never deletes or undoes anything: a reminder stored at the wrong time is reported, not removed.
 */
import * as fs from 'node:fs';
import * as nodeCrypto from 'node:crypto';
import JSZip from 'jszip';
import type { CoreDatabase } from '../db/connection';
import { getNote } from '../domain/everydayTools';
import { getMemoryFact, normalizeMemoryText } from '../domain/memory';
import { getReminder } from '../domain/everydayTools';
import { formatZoned, parseClock, resolveTimeExpression, zonedParts } from '../domain/timeResolution';
import { namedOutputFiles } from './deliverableLedger';
import { decodeText } from './fileCommit';
import { withoutPastedData } from './makeIntent';
import type { CallVerification, VerificationCheck } from './turnOutcome';

const pad = (n: number) => String(n).padStart(2, '0');

const STOP_WORDS = new Set(('a an the my our your his her their its i me we us you he she they it is am are was were be been being to of and or in on at for '
  + 'with by from that this these those please remember note keep mind don dont t forget save store stored memory also just now so as about can could would '
  + 'will should do does did have has had not no yes there here what which who whom whose fact know want like to-do s').split(' '));
const REMINDER_WORDS = new Set(('remind reminder reminders set create add make schedule put tomorrow today tonight morning afternoon evening night noon midnight '
  + 'am pm minute minutes min mins hour hours hr hrs day days week weeks after next coming this on monday tuesday wednesday thursday friday saturday sunday').split(' '));
const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'prof', 'sir']);

function tokens(text: string): string[] { return normalizeMemoryText(text).split(' ').filter(Boolean); }

/** A negated statement (English, and German if cheap): compared between the request and what was stored. */
const NEGATION = /\b(?:not|no|never|none|nobody|nothing|neither|nor|without|dont|doesnt|didnt|isnt|arent|wasnt|werent|wont|cant|cannot|shouldnt|nicht|kein|keine|keinen|keiner|nie|niemals)\b|n['’]t\b/i;

/** Clock times, dates and "in N minutes" taken out, so the time of a reminder is not read as a stated value. */
function withoutTimes(text: string): string {
  return String(text ?? '')
    .replace(/\b\d{1,2}(?::[0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.)(?![a-z])/gi, ' ')
    .replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    // Build 257: a bare hour after a time preposition ("tomorrow at 9", "by 10.30", "at 7 o'clock") is a time, not a
    // number the person asked to be stored (2026-12-03: "Remind me tomorrow at 9 to call the dentist" failed its own check).
    .replace(/\b(?:at|by|around|before|until|till)\s+(?:[01]?\d|2[0-3])(?:[:.][0-5]\d)?(?:\s*o['’]?clock)?(?![\d%.:,]?\d)\b/gi, ' ')
    .replace(/\bin\s+(?:\d+|an?|one|two|three|four|five|ten|fifteen|twenty|thirty)\s+(?:minutes?|mins?|hours?|hrs?|days?)\b/gi, ' ');
}

/** Names and numbers the person said: capitalised words after the first word, and figures (not titles like "Dr"). */
function entities(text: string): string[] {
  const words = String(text ?? '').replace(/[“”"']/g, ' ').split(/\s+/).filter(Boolean);
  const out: string[] = [];
  words.forEach((w, i) => {
    const bare = w.replace(/[^\p{L}\p{N}]/gu, '');
    if (!bare) return;
    const norm = normalizeMemoryText(bare);
    if (!norm || TITLES.has(norm) || STOP_WORDS.has(norm)) return;
    const afterSentenceEnd = i > 0 && /[.!?:]$/.test(words[i - 1]) && !TITLES.has(normalizeMemoryText(words[i - 1]));
    if (/\d/.test(bare) || (i > 0 && /^\p{Lu}/u.test(bare) && !afterSentenceEnd)) {
      // "Anna-Lena", "1,200": in the same pieces as the stored text is compared in, or a value that is there looks missing.
      const pieces = tokens(w).filter((p) => !STOP_WORDS.has(p));
      out.push(...(pieces.length > 1 ? pieces : [norm]));
    }
  });
  return [...new Set(out)];
}

/**
 * Does what was stored cover what the PERSON asked for (their words, never the model's arguments)? Conservative and
 * deterministic, no semantic guessing:
 *  - false (not as asked): the negation differs, or a name or number they said is missing or different;
 *  - true (covered) ONLY when every content word they said is in the stored record AND every content word of the stored
 *    value is in what they said, with no name or number they did not say. Equivalence is known inflections only: case,
 *    punctuation, possessive 's, plural/3rd-person -s and -es (prefer / prefers, box / boxes);
 *  - anything else (overlap without a hard contradiction: "red" for "blue", "confirm" for "cancel") is undefined, which
 *    keeps the turn executed_unverified. Overlap may suggest a match; it never verifies one.
 */
export function coversRequest(objective: string, stored: string, extraStop: ReadonlySet<string> = new Set(), storedValue: string = stored): boolean | undefined {
  const have = tokens(stored);
  const asked = tokens(objective);
  // Known inflections only: equal after normalization (case, punctuation, possessive 's), plural or 3rd-person -s, or -es.
  // No generic prefix match and no -ed/-ing/-al: approve/approved/approval and care/career are different things.
  const near = (list: string[], t: string) => list.some((s) => s === t || s === `${t}s` || t === `${s}s` || s === `${t}es` || t === `${s}es`);
  const present = (t: string) => near(have, t);
  // Polarity: "I don't like coffee" is not covered by "likes coffee", whatever the overlap.
  if (NEGATION.test(objective) !== NEGATION.test(storedValue)) return false;
  // Every name and number the person said must be there.
  if (entities(objective).filter((e) => !extraStop.has(e)).some((e) => !present(e))) return false;
  // A name or number the person never said ("locker 12 or 21", a name the model added) cannot be confirmed: never verified.
  if (entities(storedValue).filter((e) => !extraStop.has(e)).some((e) => !near(asked, e))) return undefined;
  const content = (text: string) => [...new Set(tokens(text).filter((t) => !STOP_WORDS.has(t) && !TITLES.has(t) && !extraStop.has(t)))];
  const want = content(objective);
  if (!want.length) return undefined;
  // (1) every content word the person said is in the stored record; (2) the stored value adds no content word of its own.
  if (!want.every(present)) return undefined;
  if (!content(storedValue).every((t) => near(asked, t))) return undefined;
  return true;
}

/**
 * The request does not say what the reminders should say; it points at where that stands: "a reminder for each action item", "for
 * the deadlines in notes.txt", "remind me of all of them". Then the person's words cannot be held against the stored title
 * (2026-12-23: two reminders set right from a file were reported as NOT DONE); the time is still checked.
 */
function contentIsElsewhere(sentence: string): boolean {
  const after = /\b(?:remind(?:er)?s?|remind\s+me)\b([\s\S]*)$/i.exec(sentence)?.[1] ?? '';
  return /^\s*(?:me\s+)?(?:\w+\s+){0,2}?(?:for|of|about|on|from|to\s+(?:match|cover))\s+(?:(?:each|every|all|both|any)\b|(?:them|these|those|it)\b)/i.test(after)
    || /^\s*(?:me\s+)?(?:\w+\s+){0,2}?(?:for|of|about|from)\s+(?!to\b)[^.!?]*?\b(?:in|from|listed|mentioned)\s+(?:\S*(?:[\\/]\S|\.[a-z]{2,5}\b)|(?:the|that|this|my)\s+(?:file|list|notes?|e-?mail|mail|document|pdf|page|table|minutes)\b)/i.test(after);
}

/**
 * What a reminder request asks to be reminded of: its sentence, without the time words. Null when the request names no reminder.
 * Build 257: when the sentence says what to be reminded of with "to <task>" after the reminder words ("Remind me tomorrow at 9
 * to call the dentist", "Check my reminders, then add one for today at 6 pm to water the plants"), the subject is that task,
 * so the other clauses of the sentence ("Check my reminders, then") are not read as things the reminder should say.
 */
export function reminderSubject(requestText: string): string | null {
  const sentence = withoutPastedData(String(requestText ?? '')).split(/(?<=[.!?])\s+|\n+/).find((s) => /\bremind|\breminder/i.test(s));
  if (!sentence) return null;
  if (contentIsElsewhere(sentence)) return null;
  // A negation right before "to" ("remind me … not to call") stays part of the task, so the polarity check still sees it.
  const m = /\b(?:remind(?:er)?s?|one)\b.*?\b((?:not|never)\s+)?to\s+(.+)$/i.exec(sentence);
  const task = m ? `${m[1] ?? ''}${m[2]}` : '';
  return withoutTimes(task.trim().length > 2 ? task : sentence);
}

/**
 * Reminder phrasing that is not content: "don't forget to …", "remember to …", "reminder: …". A body written as "Don't forget
 * to water your plants." is the same task as "water the plants", not a negated one (2026-12-03: the polarity check read it
 * as a contradiction).
 */
function withoutReminderPhrasing(text: string): string {
  return String(text ?? '')
    .replace(/\b(?:don['’]?t|do\s+not|never)\s+forget\s+(?:to\s+|about\s+)?/gi, ' ')
    .replace(/\bremember\s+to\s+/gi, ' ')
    .replace(/^\s*reminder\s*[:\-–]\s*/i, ' ');
}

/** The memory id a memory_remember / memory_correct result names, or null. */
export function memoryIdFromOutput(outputText: string): string | null {
  const m = /"memoryId"\s*:\s*"([^"]+)"/.exec(String(outputText ?? ''));
  return m ? m[1] : null;
}

/**
 * Reads the memory row back. Persistence: it must exist, be active, and hold the value the call wrote. Coverage is judged
 * against the PERSON's request (`objective`, the fact they asked to be remembered), never the model's arguments: a row that
 * holds only a fragment of it does not cover it. No objective, or a redacted value → coversObjective undefined.
 */
export function verifyMemoryWrite(db: CoreDatabase, toolName: string, outputText: string, requestedValue: string, objective: string | null = null): CallVerification {
  const checks: VerificationCheck[] = [];
  const id = memoryIdFromOutput(outputText);
  checks.push({ name: 'memory_id_returned', ok: Boolean(id), ...(id ? { detail: id } : {}) });
  if (!id) return { ok: false, checks, detail: `${toolName} returned no memory id, so nothing can be confirmed as stored` };
  let row: ReturnType<typeof getMemoryFact> | null = null;
  try { row = getMemoryFact(db, id); } catch { row = null; }
  checks.push({ name: 'row_exists', ok: Boolean(row) });
  if (!row) return { ok: false, checks, detail: `${toolName} reported memory ${id}, but reading it back found no such memory; nothing is stored` };
  checks.push({ name: 'row_active', ok: row.state === 'active', detail: row.state });
  if (row.state !== 'active') return { ok: false, checks, detail: `memory ${id} is ${row.state}, not active` };
  let redacted = false;
  try { redacted = Boolean((JSON.parse(outputText) as { redaction?: { applied?: boolean } }).redaction?.applied); } catch { /* plain text */ }
  if (redacted) {
    checks.push({ name: 'value_as_written', ok: true, detail: 'value redacted on storage; not comparable' });
    return { ok: true, checks };
  }
  // Persistence: the row holds (at least) what the call wrote.
  const written = normalizeMemoryText(requestedValue);
  const have = normalizeMemoryText(row.displayValue || row.normalizedValue);
  const persisted = !written || have === written || have.includes(written);
  checks.push({ name: 'value_as_written', ok: persisted });
  if (!persisted) return { ok: false, checks, detail: `memory ${id} holds "${row.displayValue.slice(0, 120)}", not the value the call wrote` };
  // Coverage: what the person asked to be remembered, in their own words.
  if (!objective || !objective.trim()) {
    checks.push({ name: 'covers_request', ok: true, detail: 'no stated fact to compare; not judged' });
    return { ok: true, checks };
  }
  const covers = coversRequest(objective, `${row.subject} ${row.predicate} ${row.displayValue}`, new Set(), row.displayValue);
  checks.push({ name: 'covers_request', ok: covers !== false, ...(covers === undefined ? { detail: 'could not be judged' } : {}) });
  if (covers === false) {
    return { ok: true, coversObjective: false, checks, detail: `STORED, BUT NOT AS ASKED: memory ${id} holds "${row.displayValue.slice(0, 120)}", which does not cover what was asked to be remembered ("${objective.slice(0, 160)}")` };
  }
  return { ok: true, ...(covers ? { coversObjective: true } : {}), checks };
}

/**
 * Reads a note back: it exists, is not deleted, and holds exactly the title and body the call wrote (persistence).
 * Coverage is judged against the person's own words only when the request states the fact to keep (`objective`); without
 * it coverage is not judged and the call stays executed_unverified.
 */
export function verifyNote(db: CoreDatabase, noteId: string, written: { title: string; body: string }, objective: string | null = null): CallVerification {
  const checks: VerificationCheck[] = [];
  let row: ReturnType<typeof getNote> | null = null;
  try { row = getNote(db, noteId); } catch { row = null; }
  checks.push({ name: 'row_exists', ok: Boolean(row && !row.deletedAt), detail: noteId });
  if (!row || row.deletedAt) return { ok: false, checks, detail: `note ${noteId} was reported saved, but reading it back found nothing` };
  checks.push({ name: 'title_as_written', ok: row.title === written.title });
  checks.push({ name: 'body_as_written', ok: row.body === written.body });
  if (!checks.every((c) => c.ok)) return { ok: false, checks, detail: `note ${noteId} as stored does not match what the call wrote` };
  if (!objective || !objective.trim()) return { ok: true, checks };
  const covers = coversRequest(objective, `${row.title} ${row.body}`, new Set(), row.body);
  checks.push({ name: 'covers_request', ok: covers !== false, ...(covers === undefined ? { detail: 'could not be judged' } : {}) });
  if (covers === false) return { ok: true, coversObjective: false, checks, detail: `STORED, BUT NOT AS ASKED: note ${noteId} says "${row.body.slice(0, 120)}", which does not cover what was asked ("${objective.slice(0, 160)}")` };
  return { ok: true, ...(covers ? { coversObjective: true } : {}), checks };
}

/**
 * Reads a written file back from disk: it exists and holds exactly the text the call wrote; Core's own parse check of it
 * (syntaxOk) must not have failed. Whether the file is what the person asked for is not judged here (executed_unverified).
 */
/** True when the request names this file (its full name, with the extension, case-insensitive). The only objective check files get: the right artifact, not the quality of its content. */
export function requestNamesFile(requestText: string | undefined, file: string): boolean {
  const base = file.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  return base.length >= 3 && String(requestText ?? '').toLowerCase().includes(base);
}

const MAKE_OR_CHANGE_VERB = /\b(?:create|creates|created|write|writes|save|saves|produce|produces|generate|generates|make|makes|export|exports|output|store|stores|put|build|draft|compose|update|edit|modify|change|fix|correct|rewrite|rework|revise|replace|append|extend|patch|overwrite|translate|clean\s*up|tidy)\b/i;
const NOT_THIS_FILE = /\b(?:do\s+not|don't|never|without|unchanged|leave)\b/i;
const INPUT_MARKER = /\b(?:of|about|from|using|reading|reads?|based\s+on|given|for|see|out\s+of|taken\s+from|in\s+the\s+file)\b/gi;
const TARGET_MARKER = /\b(?:into|to|as|named|called)\b/gi;

/**
 * Build 326 (audit A3): the role a file has in the request. "output" = the request asks for it to be made or changed (the
 * ledger's output-file extraction, or a making/changing verb before it in its sentence); "input" = it is only something to
 * read from ("a summary of data.csv"); "unknown" = the words do not say. Only "output" lets a write count as the thing asked for.
 */
export function fileRoleInRequest(requestText: string | undefined, file: string): 'output' | 'input' | 'unknown' {
  const text = String(requestText ?? '');
  const base = file.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  if (base.length < 3 || !text.toLowerCase().includes(base)) return 'unknown';
  if (namedOutputFiles(text).some((n) => (n.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase() === base)) return 'output';
  let sawInput = false;
  let sawOutput = false;
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const at = sentence.toLowerCase().indexOf(base);
    if (at < 0 || NOT_THIS_FILE.test(sentence)) continue;
    const before = sentence.slice(Math.max(0, at - 60), at);
    const last = (re: RegExp) => { let i = -1; for (const m of before.matchAll(re)) i = m.index ?? -1; return i; };
    if (last(INPUT_MARKER) > last(TARGET_MARKER)) { sawInput = true; continue; }
    if (MAKE_OR_CHANGE_VERB.test(sentence.slice(0, at))) sawOutput = true;
  }
  return sawOutput ? 'output' : sawInput ? 'input' : 'unknown';
}

export function verifyFileWrite(filePath: string, written: string, check?: { syntaxOk?: boolean | null; syntaxProblem?: string | null }, requestText?: string): CallVerification {
  const checks: VerificationCheck[] = [];
  let text: string | null = null;
  try { text = decodeText(fs.readFileSync(filePath)).text; } catch { text = null; }
  checks.push({ name: 'file_exists', ok: text !== null, detail: filePath });
  if (text === null) return { ok: false, checks, detail: `${filePath} was reported written, but reading it back found no file` };
  checks.push({ name: 'content_as_written', ok: text === written });
  if (text !== written) return { ok: false, checks, detail: `${filePath} does not hold the text that was written (read back ${text.length} characters, wrote ${written.length})` };
  if (check && check.syntaxOk === false) {
    checks.push({ name: 'parses', ok: false, ...(check.syntaxProblem ? { detail: check.syntaxProblem } : {}) });
    return { ok: false, checks, detail: `${filePath} was written but does not parse${check.syntaxProblem ? `: ${check.syntaxProblem}` : ''}` };
  }
  if (check && check.syntaxOk === true) checks.push({ name: 'parses', ok: true });
  // Verified (not just executed) when the request named this very file and its content was read back exactly as written.
  // Build 326 (audit A3): a file the request names only as an INPUT (or whose role the words do not tell) that got overwritten
  // is not "the artifact asked for" just because its name appears in the request: coversObjective stays undefined.
  if (requestText !== undefined && requestNamesFile(requestText, filePath) && fileRoleInRequest(requestText, filePath) === 'output') { checks.push({ name: 'file_named_in_request', ok: true }); return { ok: true, coversObjective: true, checks }; }
  return { ok: true, checks };
}

/** Letters and digits only, case-folded: markup, punctuation and layout whitespace do not count. */
function contentKey(text: string): string {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/**
 * The text blocks Pandesh RENDERED into the PDF (not the raw Markdown): the HTML body with head, styles and tags removed,
 * one block per paragraph, heading, list item, table cell or line of preformatted text. Link URLs, image refs and
 * Markdown markers never reach the PDF, so they are not in here either.
 */
export function renderedTextBlocks(html: string): string[] {
  return String(html ?? '')
    .replace(/<head[\s\S]*?<\/head>/i, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(?:p|li|h[1-6]|tr|td|th|div|pre|blockquote|table|ul|ol|dt|dd|figcaption)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => HTML_ENTITIES[e.toLowerCase()] ?? (/^#x/i.test(e) ? String.fromCodePoint(parseInt(e.slice(2), 16)) : /^#\d/.test(e) ? String.fromCodePoint(Number(e.slice(1))) : m))
    .split(/\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
}

/**
 * Blocks at least this long (in letters and digits) are compared layout-independently (whitespace and hyphenated wraps
 * ignored); shorter ones ("€120", "Tea", "5 pm") must appear as whole words, so "120" never matches inside "1120".
 */
const LONG_BLOCK_KEY_CHARS = 12;
const words = (text: string) => String(text ?? '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Reads a saved PDF back from disk (it exists, starts with %PDF-, has the size the export reported) and carries the export's
 * own page count and text extraction. Extractable text alone proves nothing about WHAT it says: the objective is covered
 * only for a SOURCE-based export where EVERY non-empty block Pandesh rendered appears in the PDF's extracted text (long
 * blocks reduced to letters and digits, case-folded, so page breaks, line wraps and table layout do not matter; short
 * blocks as whole words). Any missing block, or no checkable block, leaves it executed_unverified (fail-safe). An
 * inline-Markdown export is never confirmed.
 */
export function verifyPdfExport(outputPath: string, reported: { bytes: number; pages: number | null; textChars: number | null; text?: string | null }, renderedHtml: string | null = null): CallVerification {
  const checks: VerificationCheck[] = [];
  let size = -1;
  let header = '';
  try {
    size = fs.statSync(outputPath).size;
    const buf = Buffer.alloc(5);
    const fd = fs.openSync(outputPath, 'r');
    try { fs.readSync(fd, buf, 0, 5, 0); } finally { fs.closeSync(fd); }
    header = buf.toString('latin1');
  } catch { /* missing or unreadable */ }
  checks.push({ name: 'file_exists', ok: size >= 0, detail: outputPath });
  checks.push({ name: 'pdf_header', ok: header === '%PDF-' });
  checks.push({ name: 'size_as_reported', ok: size === reported.bytes, detail: `${size} bytes` });
  checks.push({ name: 'page_count', ok: (reported.pages ?? 0) > 0, detail: reported.pages === null ? 'not measured (pdfinfo unavailable)' : `${reported.pages} page(s)` });
  const textOk = (reported.textChars ?? 0) > 0;
  checks.push({ name: 'text_extracted', ok: textOk, detail: reported.textChars === null ? 'not measured (pdftotext unavailable)' : `${reported.textChars} characters` });
  const persisted = size >= 0 && header === '%PDF-' && size === reported.bytes;
  if (!persisted) return { ok: false, checks, detail: `${outputPath} was reported saved, but reading it back did not find the same PDF` };
  if (!renderedHtml || !textOk || typeof reported.text !== 'string') return { ok: true, checks };
  // EVERY non-empty block must be there: the complete content, not an excerpt.
  const rendered = renderedTextBlocks(renderedHtml).filter((b) => contentKey(b).length > 0);
  if (!rendered.length) return { ok: true, checks };
  const blocks = rendered.map(contentKey);
  const pdfKey = contentKey(reported.text);
  const pdfWords = ` ${words(reported.text).join(' ')} `;
  const found = (block: string, i: number) => (block.length >= LONG_BLOCK_KEY_CHARS ? pdfKey.includes(block) : pdfWords.includes(` ${words(rendered[i]).join(' ')} `));
  const missing = blocks.findIndex((k, i) => !found(k, i));
  if (missing >= 0) {
    // The diagnostic names only the block's position and size; its text only when explicitly asked for (tests, fixtures).
    const snippet = process.env.PANDESH_VERIFY_DIAGNOSTIC === '1' ? `: "${blocks[missing].slice(0, 80)}"` : '';
    checks.push({ name: 'source_text_in_pdf', ok: false, detail: `block ${missing + 1} of ${blocks.length} (${blocks[missing].length} chars) not found in the PDF text${snippet}` });
    return { ok: true, checks };
  }
  checks.push({ name: 'source_text_in_pdf', ok: true, detail: `${blocks.length} block(s) found` });
  return { ok: true, coversObjective: true, checks };
}

export interface ReminderObjective {
  /** 'instant': a day and a clock time, or "in N minutes"; 'wall_time': only a clock time (any day). */
  kind: 'instant' | 'wall_time';
  /** For 'instant'. */
  utc?: string;
  toleranceMs?: number;
  /** For 'wall_time': HH:MM in the reminder's zone. */
  hm?: string;
  /** The words of the request the objective came from. */
  phrase: string;
}

const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fifteen: 15, twenty: 20, thirty: 30, 'forty-five': 45, sixty: 60 };

/**
 * The time the request asks the reminder for, only when it is unambiguous: an explicit clock time (with am/pm or HH:MM),
 * optionally with today / tonight / tomorrow / the day after tomorrow / an ISO date, or "in N minutes/hours". Anything
 * relative to something else (before, after, earlier, later), repeating, or naming several times gives null: not checked.
 */
export function reminderObjective(requestText: string, nowMs: number, timeZone: string): ReminderObjective | null {
  const text = withoutPastedData(String(requestText ?? '')).toLowerCase().replace(/\s+/g, ' ');
  if (/\b(?:before|after|earlier|later|every|each|daily|weekly|monthly|until|between|or)\b/.test(text)) return null;
  const rel = [...text.matchAll(/\bin\s+(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty-five|sixty)\s+(minutes?|mins?|hours?|hrs?)\b/g)];
  const clockAmPm = [...text.matchAll(/\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm|a\.m\.|p\.m\.)(?![a-z])/g)];
  const rest = clockAmPm.reduce((t, m) => t.replace(m[0], ' '), text);
  const clock24 = [...rest.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)];
  const named = [...rest.matchAll(/\b(?:noon|midnight)\b/g)];
  const clocks = [...clockAmPm, ...clock24, ...named];
  if (rel.length + clocks.length !== 1) return null;
  if (rel.length) {
    const n = /^\d+$/.test(rel[0][1]) ? Number(rel[0][1]) : NUMBER_WORDS[rel[0][1]];
    if (!n) return null;
    const ms = nowMs + n * (/^h/.test(rel[0][2]) ? 3_600_000 : 60_000);
    return { kind: 'instant', utc: new Date(ms).toISOString(), toleranceMs: 3 * 60_000, phrase: rel[0][0] };
  }
  const parsed = parseClock(clocks[0][0]);
  if ('error' in parsed || !parsed.time) return null;
  const day = /\b(day after tomorrow|tomorrow|tonight|today|\d{4}-\d{2}-\d{2})\b/.exec(text);
  if (day) {
    const resolved = resolveTimeExpression(`${day[1]} at ${parsed.time}`, nowMs, timeZone);
    if ('error' in resolved || !resolved.utc) return null;
    return { kind: 'instant', utc: resolved.utc, toleranceMs: 60_000, phrase: `${day[1]} ${clocks[0][0].trim()}` };
  }
  return { kind: 'wall_time', hm: parsed.time, phrase: clocks[0][0].trim() };
}

/**
 * Reads the reminder back: it must exist, be scheduled, and carry exactly the title and due time the call stored; then,
 * when the request named its time unambiguously, the due time must be that time.
 */
export function verifyReminder(db: CoreDatabase, reminderId: string, stored: { title: string; dueAt: string }, objective: ReminderObjective | null, subject: string | null = null): CallVerification {
  const checks: VerificationCheck[] = [];
  let row: ReturnType<typeof getReminder> | null = null;
  try { row = getReminder(db, reminderId); } catch { row = null; }
  checks.push({ name: 'row_exists', ok: Boolean(row), detail: reminderId });
  if (!row) return { ok: false, checks, detail: `reminder ${reminderId} was reported created, but reading it back found nothing` };
  checks.push({ name: 'scheduled', ok: row.status === 'scheduled', detail: row.status });
  checks.push({ name: 'title_matches', ok: row.title === stored.title });
  const dueMs = Date.parse(row.dueAt);
  checks.push({ name: 'due_matches_call', ok: dueMs === Date.parse(stored.dueAt), detail: row.dueAt });
  if (!checks.every((c) => c.ok)) return { ok: false, checks, detail: `reminder ${reminderId} as stored does not match what the call wrote` };
  const tz = row.timezone || 'UTC';
  // Coverage of WHAT to be reminded of: the person's words against the stored title and text.
  const storedAbout = withoutReminderPhrasing(withoutTimes(`${row.title} ${row.body ?? ''}`));
  const about = subject ? coversRequest(withoutReminderPhrasing(subject), storedAbout, REMINDER_WORDS) : undefined;
  if (subject) checks.push({ name: 'content_as_requested', ok: about !== false, ...(about === undefined ? { detail: 'could not be judged' } : {}) });
  // Coverage of WHEN: only when the request named the time unambiguously.
  let timeOk: boolean | undefined;
  let asked = '';
  if (objective) {
    if (objective.kind === 'instant') {
      const want = Date.parse(objective.utc!);
      timeOk = Math.abs(dueMs - want) <= (objective.toleranceMs ?? 60_000);
      asked = formatZoned(want, tz);
    } else {
      const p = zonedParts(dueMs, tz);
      timeOk = `${pad(p.hour)}:${pad(p.minute)}` === objective.hm;
      asked = `${objective.hm} (${tz})`;
    }
    checks.push({ name: 'time_as_requested', ok: timeOk, detail: `asked "${objective.phrase}"` });
  }
  const wrong: string[] = [];
  if (timeOk === false) wrong.push(`the reminder is due ${formatZoned(dueMs, tz)}, but the request asked for ${asked}`);
  if (about === false) wrong.push(`the reminder says "${row.title.slice(0, 120)}", which is not what the request asked to be reminded of`);
  if (wrong.length) return { ok: false, coversObjective: false, checks, detail: `STORED, BUT NOT AS ASKED: ${wrong.join('; ')}; the reminder was not removed` };
  return { ok: true, ...(timeOk === true && about === true ? { coversObjective: true } : {}), checks };
}

// ---------------------------------------------------------------------------------------------------------------------
// File move / copy and Office documents (skill-learning directive, step 1): a tool's own "done" is not the evidence; the
// file system is. Each verifier re-reads the real result on disk and says so. A tool that cannot be read back stays
// unverified (the caller attaches no verification at all).

function sha256File(file: string): string | null {
  try { return nodeCrypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; }
}

/** The request names the file that was moved or copied and either its new name or a folder on its new path: the read-back is then also what was asked for. */
function withPlaceNamed(v: CallVerification, plan: { from: string; to: string }, requestText: string | undefined): CallVerification {
  if (requestText === undefined || !requestNamesFile(requestText, plan.from)) return v;
  const text = requestText.toLowerCase();
  const segments = plan.to.replace(/\\/g, '/').split('/').slice(0, -1).filter((p) => p.length >= 3).map((p) => p.toLowerCase());
  if (!requestNamesFile(requestText, plan.to) && !segments.some((p) => text.includes(p))) return v;
  return { ...v, coversObjective: true, checks: [...v.checks, { name: 'named_in_request', ok: true }] };
}

/** After a rename or move: the destination is a regular file with the expected bytes, and the source is gone (a case-only rename keeps the folder entry). */
export function verifyFileMove(plan: { from: string; to: string; caseOnly?: boolean }, expected: { bytes: number; sha256?: string }, requestText?: string): CallVerification {
  const checks: VerificationCheck[] = [];
  let size: number | null = null;
  try { const st = fs.statSync(plan.to); size = st.isFile() ? st.size : null; } catch { size = null; }
  checks.push({ name: 'destination_exists', ok: size !== null, detail: plan.to });
  if (size === null) return { ok: false, checks, detail: `${plan.to} was reported moved, but reading it back found no file` };
  checks.push({ name: 'same_size', ok: size === expected.bytes });
  if (size !== expected.bytes) return { ok: false, checks, detail: `${plan.to} holds ${size} bytes, the file had ${expected.bytes}` };
  if (expected.sha256) {
    const hash = sha256File(plan.to);
    checks.push({ name: 'same_content', ok: hash === expected.sha256 });
    if (hash !== expected.sha256) return { ok: false, checks, detail: `${plan.to} does not hold the content the file had before the move` };
  }
  if (!plan.caseOnly) {
    const gone = !fs.existsSync(plan.from);
    checks.push({ name: 'source_gone', ok: gone, detail: plan.from });
    if (!gone) return { ok: false, checks, detail: `${plan.from} is still there after the move` };
  }
  return withPlaceNamed({ ok: true, checks }, plan, requestText);
}

/** After a copy: the destination holds byte-for-byte what the source holds, and the source is still in place. */
export function verifyFileCopy(plan: { from: string; to: string }, requestText?: string): CallVerification {
  const checks: VerificationCheck[] = [];
  const dest = sha256File(plan.to);
  checks.push({ name: 'destination_exists', ok: dest !== null, detail: plan.to });
  if (dest === null) return { ok: false, checks, detail: `${plan.to} was reported copied, but reading it back found no file` };
  const source = sha256File(plan.from);
  checks.push({ name: 'source_still_there', ok: source !== null, detail: plan.from });
  if (source === null) return { ok: false, checks, detail: `${plan.from} is gone after a copy` };
  checks.push({ name: 'same_content', ok: dest === source });
  if (dest !== source) return { ok: false, checks, detail: `${plan.to} does not hold the same content as ${plan.from}` };
  return withPlaceNamed({ ok: true, checks }, plan, requestText);
}

const OFFICE_MAIN_PART: Record<string, { part: string; label: string }> = {
  docx: { part: 'word/document.xml', label: 'document body' },
  xlsx: { part: 'xl/workbook.xml', label: 'workbook' },
  xlsm: { part: 'xl/workbook.xml', label: 'workbook' },
  pptx: { part: 'ppt/presentation.xml', label: 'presentation' },
};

/**
 * The text of an Office XML part: one line per paragraph, with the runs of a paragraph joined (Word and PowerPoint cut a
 * sentence into several runs at a format change; a space between them would make a saved text look missing).
 */
export function xmlText(xml: string): string {
  return xml
    .replace(/<\/(?:w:p|a:p|si|c|dc:title)>|<(?:w|a):(?:br|tab)\b[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => HTML_ENTITIES[e.toLowerCase()] ?? (/^#x/i.test(e) ? String.fromCodePoint(parseInt(e.slice(2), 16)) : /^#\d/.test(e) ? String.fromCodePoint(Number(e.slice(1))) : m));
}

/** Not content: how something is written, where, or a formula (its result is recomputed). */
const NOT_CONTENT = new Set(['output', 'type', 'level', 'formula', 'overwrite', 'card', 'placeholders', 'columnWidths', 'replacesSha256']);
/**
 * Every text a call sent as content, wherever it stands in the arguments and whatever its field is called, one line each and
 * without the marks of a list or a table. The saved file is compared with these and not with what was left after reading them.
 */
export function textsSent(args: unknown, without: readonly string[] = []): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (/^=\s*\S/.test(v)) return;
      for (const line of v.split(/\r?\n|&#10;/)) {
        const parts = /^\s*\|.*\|\s*$/.test(line) ? line.split('|').filter((c) => !/^\s*:?-{2,}:?\s*$/.test(c)) : [line.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '')];
        for (const p of parts) if (/[\p{L}\p{N}]/u.test(p)) out.push(p.trim());
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!NOT_CONTENT.has(k) && !without.includes(k)) walk(x);
  };
  walk(args);
  return [...new Set(out)].slice(0, 5_000);
}

/**
 * After an Office file was saved: open it again as a zip, require the package manifest and the main part, and (when the
 * caller names texts it wrote) require each of them in the saved text. Does not judge whether the file is what the user
 * asked for; that stays executed_unverified unless the caller passes the texts.
 */
export async function verifyOfficeFile(file: string, expectedTexts: readonly string[] = []): Promise<CallVerification> {
  const checks: VerificationCheck[] = [];
  const kind = file.toLowerCase().split('.').pop() ?? '';
  const main = OFFICE_MAIN_PART[kind];
  if (!main) return { ok: false, checks, detail: `${file} is not a .docx, .xlsx or .pptx file` };
  let buffer: Buffer | null = null;
  try { buffer = fs.readFileSync(file); } catch { buffer = null; }
  checks.push({ name: 'file_exists', ok: buffer !== null && buffer.length > 0, detail: file });
  if (!buffer || buffer.length === 0) return { ok: false, checks, detail: `${file} was reported saved, but reading it back found ${buffer ? 'an empty file' : 'no file'}` };
  let zip: Awaited<ReturnType<typeof JSZip.loadAsync>>;
  try { zip = await JSZip.loadAsync(buffer); } catch { checks.push({ name: 'opens_as_package', ok: false }); return { ok: false, checks, detail: `${file} is not a valid Office package` }; }
  checks.push({ name: 'opens_as_package', ok: true });
  const hasManifest = zip.file('[Content_Types].xml') !== null;
  const mainXml = await zip.file(main.part)?.async('string');
  checks.push({ name: 'has_main_part', ok: hasManifest && Boolean(mainXml), detail: main.part });
  if (!hasManifest || !mainXml) return { ok: false, checks, detail: `${file} has no ${main.label} (${main.part}) when read back` };
  if (expectedTexts.length) {
    const parts = kind === 'docx' ? ['word/document.xml'] : kind === 'pptx' ? Object.keys(zip.files).filter((n) => /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)\d+\.xml$/.test(n)) : ['docProps/core.xml', 'xl/sharedStrings.xml', ...Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))];
    let saved = '';
    for (const p of parts) { const x = await zip.file(p)?.async('string'); if (x) saved += `\n${xmlText(p === 'docProps/core.xml' ? /<dc:title>[\s\S]*?<\/dc:title>/.exec(x)?.[0] ?? '' : x)}`; }
    const key = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    const haystack = key(saved);
    const missing = expectedTexts.filter((t) => t.trim() && !haystack.includes(key(t)));
    checks.push({ name: 'texts_saved', ok: missing.length === 0, ...(missing.length ? { detail: `${missing.length} missing` } : {}) });
    if (missing.length) return { ok: false, checks, detail: `${file} was saved, but ${missing.length} of the texts it should hold are not in it when read back: ${missing.slice(0, 5).map((t) => `"${t.replace(/\s+/g, ' ').trim().slice(0, 80)}"`).join(', ')}${missing.length > 5 ? ' …' : ''}` };
  }
  return { ok: true, checks };
}
