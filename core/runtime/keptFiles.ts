/**
 * "Save it as plan.txt. If that name is taken, do not replace the old file; save it as plan-2.txt instead."
 * Live 2026-12-23: plan-2.txt was saved, correct, and Core then said "still missing: plan.txt, create it now with write_file".
 * What the person said about a file that is already there comes before the list of names the request mentions.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const FILE = String.raw`(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?[\w./\\()-]*[\w)-]\.[A-Za-z0-9]{1,8}(?![\w])`;
const FILE_G = new RegExp(FILE, 'g');
const OLD = String.raw`(?:old(?:er)?|existing|previous|original|current|first|other|earlier)`;
const THING = String.raw`(?:files?|ones?|versions?|documents?|copy|copies|notes?|lists?|sheets?)`;
const ALT = String.raw`(?:alte|ältere|bestehende|vorhandene|vorige|bisherige|erste|ursprüngliche|existierende)[nrs]?`;
const DING = String.raw`(?:Datei(?:en)?|Fassung|Version|Dokument|Notiz|Liste|Tabelle|Kopie)`;
// \b does not see ü, so German words are bounded by letters.
const W = String.raw`(?<![\p{L}\d])`; const E = String.raw`(?![\p{L}\d])`;
const re = (body: string) => new RegExp(body, 'iu');

/** The name may already be used: "if that name is taken", "if it exists", "falls es die Datei schon gibt". */
const TAKEN = [
  re(String.raw`${W}(?:if|in case|when|should|unless)${E}.{0,120}?${W}(?:taken|in use|used|exists?|occupied|there already|already there|already (?:have|has)|is there)${E}`),
  re(String.raw`${W}(?:falls|wenn|sollte|sofern)${E}.{0,120}?${W}(?:vergeben|belegt|existiert|existieren|vorhanden|(?:schon|bereits) (?:da|gibt|eine)|gibt|benutzt|verwendet)${E}`),
];
/** The old file stays, whatever the sentence calls it. */
const KEEP = [
  re(String.raw`${W}(?:not|n['’]t|never|without)\s+(?:\w+\s+)?(?:replac(?:e|ing)|overwrit(?:e|ing)|(?:sav|writ)(?:e|ing)\s+over)${E}`),
  re(String.raw`${W}(?:not|n['’]t|never|without)\s+(?:\w+\s+)?(?:chang(?:e|ing)|touch(?:ing)?|delet(?:e|ing)|remov(?:e|ing)|los(?:e|ing))\s+(?:the\s+|that\s+|my\s+|any\s+)?${OLD}\s+${THING}${E}`),
  re(String.raw`${W}(?:keep|leave)\s+(?:the\s+|that\s+|my\s+|any\s+)?${OLD}\s+${THING}${E}`),
  re(String.raw`${W}(?:keep|leave)\s+(?:the\s+(?:file\s+)?)?["'\x60]?${FILE}["'\x60]?\s+(?:as it is|as is|alone|untouched|unchanged|there|in place)${E}`),
  re(String.raw`${W}(?:nicht|nie|niemals|nichts)\s+(?:\p{L}+\s+)?(?:überschreiben|ersetzen|überschrieben|ersetzt)${E}`),
  re(String.raw`${W}ohne${E}.{0,80}?${W}(?:zu\s+)?(?:überschreiben|ersetzen)${E}`),
  re(String.raw`${W}(?:überschreibe?|ersetze?|überschreiben|ersetzen)${E}.{0,80}?${W}(?:nicht|nie|niemals)${E}`),
  re(String.raw`${W}(?:lass|lasse|lassen|behalte?|behalten)${E}.{0,20}?${W}${ALT}\s+${DING}${E}`),
  re(String.raw`${W}${ALT}\s+${DING}${E}.{0,40}?${W}(?:bleibt|bleiben|behalten|stehen\s*lassen|nicht\s+(?:anfassen|ändern|löschen|verändern))${E}`),
];
/** The rule is about words inside the file, not about the file. */
const INSIDE = re(String.raw`${W}(?:words?|text|lines?|entry|entries|paragraphs?|numbers?|sections?|rows?|cells?|values?|Wort|Wörter|Texte?|Zeilen?|Eintrag|Einträge|Absatz|Absätze|Nummern?|Zellen?|Werte?)${E}`);
/** Adding to a file keeps what is in it: "add it to notes.txt, do not overwrite it" names notes.txt as the place to write. */
const ADDS = re(String.raw`${W}(?:append|add(?:ed)?|at the end of|anhängen|hänge?|ergänzen?|füge?|hinzufügen)${E}`);

export interface KeptFilesRule {
  /** Names (lower case, no folder) that must not be replaced; empty means whatever file already has the wanted name. */
  names: string[];
  /** Names the person gave for the case that the first one is taken, as written (forward slashes). */
  instead: string[];
}

const baseOf = (p: string) => (p.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase();
const namesIn = (text: string) => [...text.matchAll(FILE_G)].map((m) => m[0].replace(/\\/g, '/'));

/** What the request says about a file that is already there, or null when it says nothing. */
export function keptFilesRule(requestText: string): KeptFilesRule | null {
  const sentences = String(requestText ?? '').split(/(?<=[.!?;])\s+|\n+/).filter((s) => s.trim());
  const kept = new Set<string>(); const instead: string[] = [];
  const wanted: string[] = [];
  let any = false; let after = false;
  for (const sentence of sentences) {
    const names = namesIn(sentence);
    // Quoted text is what the file shall hold, never a rule about files.
    const words = sentence.replace(/"[^"\n]*"|“[^”\n]*”|„[^“”\n]*[“”]/g, (q) => (new RegExp(FILE).test(q) && !/\s/.test(q.trim()) ? q : '""'));
    const taken = TAKEN.some((r) => r.test(words));
    const clauses = words.split(/\s*(?:,|;|\b(?:and|but|und|aber|sondern)\b)\s*/i);
    const rules = clauses.filter((c) => KEEP.some((r) => r.test(c)) && !INSIDE.test(c));
    for (const rule of rules) { any = true; for (const n of namesIn(rule)) kept.add(baseOf(n)); }
    if (taken || after || rules.length) {
      // "... as plan.txt, or as plan-2.txt if that name is taken": the first name is the wanted one, a later one the way out.
      for (const n of names) {
        const base = baseOf(n);
        if (kept.has(base)) continue;
        if (wanted.some((w) => baseOf(w) === base)) continue;
        if (!wanted.length) { wanted.push(n); continue; }
        if (taken || /(?<![\p{L}])(?:instead|stattdessen)(?![\p{L}])/iu.test(sentence)) { if (!instead.includes(n)) instead.push(n); }
        else wanted.push(n);
      }
      // "If that name is taken, do not replace the old file; save it as plan-2.txt instead": one thought, cut at the semicolon.
      after = (taken || after) && /;\s*$/.test(sentence);
    } else {
      const way = /(?<![\p{L}])(?:instead|stattdessen|otherwise|ansonsten)(?![\p{L}])/iu.test(sentence) && any;
      for (const n of names) (way && wanted.length && !wanted.includes(n) ? instead : wanted).push(n);
    }
  }
  if (!any && !instead.length) return null;
  if (!instead.length && ADDS.test(requestText)) return null;
  return { names: [...kept], instead: [...new Set(instead)] };
}

const REPLACES = [
  re(String.raw`${W}(?:replac(?:e|ing)|overwrit(?:e|ing)|(?:sav|writ)(?:e|ing)\s+(?:it\s+)?over)${E}`),
  re(String.raw`${W}(?:überschreib\p{L}*|ersetz\p{L}*)${E}`),
];
/** The old, existing file itself, or a plain "overwrite it". */
const WHOLE = re(String.raw`${W}(?:(?:the|that|my|any|a|an)\s+)?(?:${OLD}\s+)?${THING}${E}|${W}it${E}|${W}(?:sie|ihn|es|${DING})${E}|${W}${ALT}${E}`);
/**
 * The person ordered this file as a whole to be replaced ("overwrite payments.txt", "ersetze die alte Datei"). Changing words IN a
 * file ("replace rice with potato in menu.txt") is not that, and neither is a file name said without such an order.
 */
export function asksToReplaceFile(requestText: string, file: string): boolean {
  const text = String(requestText ?? '');
  if (keptFilesRule(text)) return false;
  const base = baseOf(file); const all = namesIn(text).map(baseOf);
  if (all.length && !all.includes(base)) return false;
  return text.split(/(?<=[.!?;])\s+|\n+|,\s+/).some((clause) => {
    const words = clause.replace(/"[^"\n]*"|“[^”\n]*”|„[^“”\n]*[“”]/g, (q) => (/\s/.test(q.trim()) ? '""' : q));
    if (!REPLACES.some((r) => r.test(words)) || INSIDE.test(words)) return false;
    const at = words.toLowerCase().indexOf(base);
    const verb = Math.min(...REPLACES.map((r) => { const m = r.exec(words); return m ? m.index : Infinity; }));
    // "replace rice in menu.txt": something in the file. "replace menu.txt", "overwrite the old menu.txt": the file.
    const german = /überschreib|ersetz/i.test(words);
    if (at >= 0) { const between = words.slice(verb, at); return at > verb ? !/(?<!\p{L})(?:in|with|by|from|durch|mit|im)(?!\p{L})/iu.test(between) && between.trim().split(/\s+/).length <= 6 : german && !/(?<!\p{L})(?:durch|mit)(?!\p{L})/iu.test(words.slice(at)) && !/(?<!\p{L})(?:in|im)\s*["'\x60]?$/iu.test(words.slice(0, at)); }
    return WHOLE.test(words.slice(verb)) && !/(?<!\p{L})(?:with|by|durch)(?!\p{L})/iu.test(words.slice(verb));
  });
}

/** True when the rule covers this file. */
export function ruleCovers(rule: KeptFilesRule, file: string): boolean {
  const base = baseOf(file);
  if (rule.instead.some((n) => baseOf(n) === base)) return false;
  return !rule.names.length || rule.names.includes(base);
}

/**
 * write_file on a file that was there before the turn and that the person said stays. Content that still holds everything the old
 * file held only adds to it and is let through.
 */
export function keptFileRefusal(requestText: string, file: string, content: string, writtenThisTurn: readonly string[]): string | null {
  const rule = keptFilesRule(requestText);
  if (!rule || !ruleCovers(rule, file)) return null;
  const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  if (writtenThisTurn.some((w) => same(w, file))) return null;
  let old: string;
  try { old = fs.readFileSync(file, 'utf8'); } catch { return null; }
  if (old.trim() && content.includes(old.trim())) return null;
  const other = rule.instead[0] ? `save it as ${rule.instead[0]}, as the user said` : 'use another name beside it and tell the user which';
  return `NOT DONE (refused by Pandesh Core): ${path.basename(file)} is already there and the user said it must not be replaced. It was not touched. If the content is not saved yet, ${other}; if it already is, say so and end the turn.`;
}
