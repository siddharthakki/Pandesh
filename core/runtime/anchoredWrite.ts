/**
 * U-13 / H10: safe partial changes for write_file (Build 326).
 *
 * write_file used to take only a whole file. A local model changing three lines had to send back every line, and when it
 * shortened the rest to "// ... rest of the code unchanged" the file lost that part. Two things here:
 *  - anchoredWriteContent: the model gives find (text occurring once) and replace; Core reads the file and builds
 *    the whole new text itself (resolveAnchoredEdit, the anchored edit that until now only the legacy loop used);
 *  - elidedRewrite: a whole rewrite of an existing file whose new text has a placeholder line that the file did not have
 *    is refused, because writing it would delete what the placeholder stands for.
 * Both run before authorization, so the approval and the diff show exactly what will be written.
 */
import * as fs from 'node:fs';
import { decodeText } from './fileCommit';
import { resolveAnchoredEdit } from './textEditProposal';
import { withoutRepeatedEnd, type AnchorMatchKind } from './forgivingAnchor';

const MAX_ANCHORED_BYTES = 8 * 1024 * 1024;

export type AnchoredWrite = { ok: true; content: string; matched: AnchorMatchKind; places?: number; leftOut?: string; spared?: string[] } | { ok: false; reason: string; text: string };

export function anchoredWriteContent(full: string, find: string, replace: string | undefined, label: string, all = false): AnchoredWrite {
  const name = label;
  if (replace === undefined) return { ok: false, reason: 'find without replace', text: `NOT WRITTEN: find was given without replace. Give replace (the new text for that part; empty to remove it). Nothing was written.` };
  let stat: fs.Stats;
  try { stat = fs.statSync(full); } catch { return { ok: false, reason: 'find on a missing file', text: `NOT WRITTEN: ${name} does not exist, so there is nothing to find in it. To make a new file give content (the whole text). Nothing was written.` }; }
  if (!stat.isFile()) return { ok: false, reason: 'the path is a folder', text: `NOT WRITTEN: "${full}" is a folder, not a file. Nothing was written.` };
  if (stat.size > MAX_ANCHORED_BYTES) return { ok: false, reason: 'file too large for find/replace', text: `NOT WRITTEN: ${name} is larger than 8 MB; find/replace works on text files up to 8 MB. Nothing was written.` };
  const raw = fs.readFileSync(full);
  const { text, encoding } = decodeText(raw);
  if (encoding !== 'utf16le' && raw.includes(0)) return { ok: false, reason: 'not a text file', text: `NOT WRITTEN: ${name} is not a text file, so find/replace cannot change it. Nothing was written.` };
  // The model copies text with \n line ends; a Windows file has \r\n. Match it in the file's own line ends.
  const crlf = text.includes('\r\n') && !find.includes('\r\n');
  const findIn = crlf ? find.replace(/\r?\n/g, '\r\n') : find;
  const asGiven = crlf ? replace.replace(/\r?\n/g, '\r\n') : replace;
  const once = all ? null : withoutRepeatedEnd(text, findIn, asGiven);
  const replaceIn = once?.replace ?? asGiven;
  const r = resolveAnchoredEdit(text, findIn, replaceIn, { relativePath: label, all });
  if (r.ok) {
    if (r.content === text) return { ok: false, reason: 'the file already has this text', text: `UNCHANGED: replace is the same as find, so ${name} would not change. Nothing was written.` };
    return { ok: true, content: r.content, matched: r.matched, ...(r.places ? { places: r.places } : {}), ...(once ? { leftOut: once.line } : {}), ...(r.spared ? { spared: r.spared } : {}) };
  }
  const how = r.code === 'anchor_not_found'
    ? r.alreadyThere
      ? 'the find text is not in the file, but the new text is: this change seems to be made already. Look at the place with read_file before you change anything more'
      : 'the find text is not in the file (it must match exactly, including spaces and line breaks; copy it from read_file)'
    : r.code === 'anchor_ambiguous'
      ? `${r.reason}; give a longer find that includes nearby lines so it is unique, or replaceAll: true to change every place`
      : 'find is empty';
  return { ok: false, reason: r.code, text: `NOT WRITTEN: ${how}. Nothing was written.${r.context ? `\n\n${r.context}` : ''}` };
}

const COMMENT = String.raw`(?:\/\/+|#+|<!--|\/\*+|\*|--|;+|%|'|REM\b)?`;
const ELLIPSIS = String.raw`(?:\.{3,}|…)`;
const STANDS_FOR = String.raw`(?:rest|remaining|remainder|existing|other|previous|unchanged|same|original|more|everything else|code|content|lines|methods|functions|sections?)`;
/** "// ... rest of the code ...", "# … existing code unchanged", "<!-- ... -->"-style lines that stand for left-out text. */
const ELISION_LINE = [
  new RegExp(String.raw`^\s*${COMMENT}\s*${ELLIPSIS}\s*\(?\s*${STANDS_FOR}\b.*$`, 'i'),
  new RegExp(String.raw`^\s*${COMMENT}\s*\(?\s*(?:the\s+)?(?:rest of (?:the )?(?:file|code|content|function|class|method|module|page|document|list|text)|(?:existing|remaining|other|unchanged|original|previous) (?:code|content|lines|methods|functions|sections?|entries|rows|items|text)|everything else)\b.*(?:unchanged|as (?:before|is)|remains?|stays?|here|goes here|omitted|${ELLIPSIS})\s*\)?\s*(?:-->|\*\/)?\s*$`, 'i'),
];

/** The first placeholder line in a whole rewrite of an existing text file that the file itself does not have, or null. */
export function elidedRewrite(full: string, content: string): string | null {
  let before: string;
  try {
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_ANCHORED_BYTES) return null;
    before = decodeText(fs.readFileSync(full)).text;
  } catch {
    return null; // a new file has nothing to lose
  }
  const had = new Set(before.split(/\r?\n/).map((l) => l.trim()));
  for (const line of content.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.length > 160 || had.has(t)) continue;
    if (ELISION_LINE.some((re) => re.test(t))) return t;
  }
  return null;
}

/** Most of the text is as it was: between the first and the last changed character lies less than a fifth of it. */
export function smallChange(before: string, after: string): boolean {
  const least = Math.min(before.length, after.length); if (least < 1_000) return false;
  let start = 0; while (start < least && before[start] === after[start]) start++;
  let end = 0; while (end < least - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return Math.max(before.length, after.length) - start - end < 0.2 * least;
}
