/**
 * The limits the person stated about their files: "do not touch prices.xlsx", "only change a.txt", "a.txt bleibt, wie sie ist".
 * Program only, no model. A limit counts for exactly named files, never for what stands in a file ("do not change the prices in
 * menu.xlsx" limits no file). It stays for the conversation until a later message orders a change to that file. `sure`: the sentence
 * leaves no doubt, and the change is refused with it; otherwise the person is asked with the sentence on the card. "Do not replace
 * the old file" is keptFiles.ts.
 */
import * as path from 'node:path';

export type FileOp = 'write' | 'move' | 'delete';
export interface FileTarget { file: string; op: FileOp; exists: boolean }
export interface StatedLimit { kind: 'keep' | 'only'; names: string[]; ops: 'change' | 'create' | FileOp; sure: boolean; sentence: string; /** From "do not change other files": it names no file itself. */ others?: true }
export interface LimitHit { sure: boolean; sentence: string }

const NAME = String.raw`(?<![\p{L}\w./\\-])(?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?[\w./\\()\p{L}-]{0,200}[\w)\p{L}-]\.[A-Za-z0-9]{1,8}(?![\p{L}\d_])`;
const L = String.raw`(?<![\p{L}\d'’])`; const R = String.raw`(?![\p{L}\d])`;
const F = String.raw`⟦[\d,]+⟧`; // one name, or a list of names folded into one mark (sentencesOf): the patterns below stay linear
const DET = String.raw`(?:the|my|this|that|your|our|either|both|original|existing|old|files?|documents?|sheets?|workbooks?|anything in(?:side)?|die|der|das|den|dem|meine[rnm]?|beiden?|Datei(?:en)?|Dokumente?|Tabellen?)\s+`;
const FILES = String.raw`(?:${DET}){0,3}${F}`;
const NEXT = new RegExp(String.raw`^(?:\s*,\s*(?:(?:and|or|nor|und|oder)\s+)?|\s+(?:and|or|nor|und|oder|&)\s+)(?:${DET}){0,3}$`, 'iu');
/** "⟦0⟧, ⟦1⟧ and the file ⟦2⟧" becomes "⟦0,1,2⟧". */
function foldLists(marked: string): string {
  const parts = marked.split(/(⟦\d+⟧)/); const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const before = out[out.length - 1];
    if (i % 2 === 1 && before !== undefined && out.length > 1 && parts[i - 1].length < 60 && NEXT.test(parts[i - 1])) { out.pop(); out.push(`${out.pop()!.slice(0, -1)},${parts[i].slice(1)}`); } else out.push(parts[i]);
  }
  return out.join('');
}

const CHANGE = 'change|edit|modify|touch|alter|update|write to|write into|write in'; const DELETE = 'delete|remove|erase'; const MOVE = 'move|rename';
/** One of these verbs, also in a list with others: "never edit, move or delete a.txt". */
const listed = (all: string) => (one: string) => String.raw`(?:(?:${all})\s*(?:,|or|and|/)\s*(?:(?:or|and)\s+)?){0,4}(?:${one})(?:\s*(?:,|or|and|/)\s*(?:(?:or|and)\s+)?(?:${all})){0,4}`;
const CHANGED = 'changed|edited|modified|touched|altered|updated|written to'; const DELETED = 'deleted|removed|erased'; const MOVED = 'moved|renamed';
const CHANGING = 'changing|editing|modifying|touching|altering|updating'; const DELETING = 'deleting|removing|erasing'; const MOVING = 'moving|renaming';
const verbs = listed(`${CHANGE}|${DELETE}|${MOVE}`); const pasts = listed(`${CHANGED}|${DELETED}|${MOVED}`); const ings = listed(`${CHANGING}|${DELETING}|${MOVING}`);
const AENDERN = 'ändern|verändern|bearbeiten|anfassen|anrühren|geändert|verändert|bearbeitet|angefasst'; const LOESCHEN = 'löschen|entfernen|gelöscht|entfernt'; const BEWEGEN = 'verschieben|umbenennen|verschoben|umbenannt';
const AENDERE = 'ändere?|verändere?|bearbeite|fasse?|rühre?'; const LOESCHE = 'lösche?|entferne'; const BEWEGE = 'verschiebe?|benenne?';
const NOT = String.raw`(?:do not|don['’]?t|must not|mustn['’]t|should not|shouldn['’]t|may not|never)(?:\s+ever)?`;
const NICHT = String.raw`(?:bitte\s+|auf keinen Fall\s+|darf\s+|dürfen\s+|soll(?:en)?\s+){0,3}(?:nicht|nie|niemals|keinesfalls)`;
const SAME = String.raw`(?:(?:exactly|just)\s+)?(?:as (?:it|they) (?:is|are)|as is|alone|untouched|unchanged)`;
const GLEICH = String.raw`(?:in Ruhe|unverändert|unberührt|so,?\s*wie (?:sie|er|es) (?:ist|sind)|(?:,\s*)?wie (?:sie|er|es) (?:ist|sind))`;

type Rule = [kind: StatedLimit['kind'], ops: StatedLimit['ops'], re: RegExp];
const rule = (kind: Rule[0], ops: Rule[1], body: string): Rule => [kind, ops, new RegExp(`${L}${body}`, 'iu')];
const f = `(?<files>${FILES})`;
const RULES: Rule[] = [
  ...([['change', CHANGE, CHANGED, CHANGING, AENDERN, AENDERE], ['delete', DELETE, DELETED, DELETING, LOESCHEN, LOESCHE], ['move', MOVE, MOVED, MOVING, BEWEGEN, BEWEGE]] as const).flatMap(([ops, verb, done, ing, inf, imp]): Rule[] => [
    // "only", before "not": "do not change anything except a.txt" is a permission for a.txt.
    rule('only', ops, `${NOT}\\s+${verbs(verb)}\\s+(?:anything|any (?:other )?files?|any of the files)\\s+(?:but|except(?: for)?|other than|besides|apart from)\\s+${f}`),
    rule('only', ops, `(?:${verb})\\s+nothing\\s+(?:but|except(?: for)?|other than|besides|apart from)\\s+${f}`),
    rule('only', ops, `only\\s+${verbs(verb)}\\s+${f}`),
    rule('only', ops, `${verbs(verb)}\\s+only\\s+${f}`),
    rule('only', ops, `${verbs(verb)}\\s+${f}\\s+only${R}`),
    rule('only', ops, `only\\s+${f}\\s+(?:may|can|should|must|is to|are to)\\s+be\\s+${pasts(done)}${R}`),
    rule('only', ops, `nur\\s+${f}\\s+(?:darf\\s+|dürfen\\s+|soll(?:en)?\\s+)?(?:${inf})${R}`),
    rule('only', ops, `(?:${imp})\\s+(?:bitte\\s+)?nur\\s+${f}`),
    rule('only', ops, `nichts\\s+außer\\s+${f}\\s+(?:${inf})${R}`),
    rule('keep', ops, `${NOT}\\s+${verbs(verb)}\\s+${f}`),
    rule('keep', ops, `without\\s+${ings(ing)}\\s+${f}`),
    rule('keep', ops, `${f}\\s+(?:must|should|shall|may|can|is|are)\\s*(?:not|n['’]t|never)\\s+(?:to\\s+)?be\\s+${pasts(done)}${R}`),
    rule('keep', ops, `${f}\\s+${NICHT}\\s+(?:${inf})(?:\\s+werden)?${R}`),
    rule('keep', ops, `(?:${imp})\\s+(?:bitte\\s+)?${f}\\s+${NICHT}(?:\\s+(?:an|um))?${R}`),
  ]),
  rule('only', 'create', `only\\s+(?:create|write|save|make)\\s+${f}`), rule('only', 'create', `(?:create|write|save|make)\\s+only\\s+${f}`), rule('only', 'create', `(?:erstelle?|schreibe?|speichere?)\\s+(?:bitte\\s+)?nur\\s+${f}`),
  rule('keep', 'change', `(?:leave|keep)\\s+${f}\\s+${SAME}${R}`),
  rule('keep', 'move', `(?:leave|keep)\\s+${f}\\s+(?:where (?:it|they) (?:is|are)|in place)${R}`),
  rule('keep', 'change', `${f}\\s+(?:(?:must|should|shall|has to|have to|needs? to)\\s+)?(?:stays?|remains?|be left|be kept)\\s+${SAME}${R}`),
  rule('keep', 'change', `(?:hands off|Finger weg von)\\s+${f}`),
  rule('keep', 'change', `(?:lass|lasse|lasst)\\s+(?:bitte\\s+)?${f}\\s+${GLEICH}`),
  rule('keep', 'change', `${f}\\s*(?:bleibt|bleiben)\\s*${GLEICH}`), rule('keep', 'change', `${f}\\s+(?:soll|sollen|muss|müssen)\\s+${GLEICH}\\s*bleiben`),
];
/** "Do not change any other file": the ones that are named are the ones that may be changed. */
const NO_OTHER = new RegExp(`${L}(?:${NOT}\\s+(?:${CHANGE})\\s+(?:any |the )?other files?|(?:leave|keep) (?:all |the )*other files? ${SAME}|keine anderen? Datei(?:en)? (?:${AENDERN}))${R}`, 'iu');

/** "Write one letter for each member": something new is ordered, and no name is given for it. */
const MAKES_UNNAMED = new RegExp(String.raw`${L}(?:create|write|make|save|produce|generate|draft|prepare|erstelle?|schreibe?|verfasse?|speichere?|mach)\s+(?!(?:only|nur)${R})(?!${FILES})(?:(?:a|an|one|two|three|short|new|the|ein(?:e[nrs]?)?|kurze[nrs]?|neue[nrs]?)\s+)?[\p{L}]`, 'iu');

/** What follows the names: the end, or a new thought. Anything else may turn the sentence, and then the person is asked. */
const ENDS = new RegExp(String.raw`^\s*(?:$|[.!;:,)\n–-]|(?:please|at all|in any way|under any circumstances|and|but|or|because|since|as|while|bitte|und|aber|sondern|weil|denn|da)${R})`, 'iu');
const TURNS = new RegExp(String.raw`^[\s,]*(?:(?:and|but|or|und|aber)\s+)?(?:unless|until|till|if|when|before|yet|except|other than|apart from|otherwise|außer|bis|wenn|falls|bevor|solange|ohne)${R}`, 'iu');
const OPENS = new RegExp(String.raw`(?:^|[,;:]\s*)(?:if|when|unless|in case|falls|wenn|sollte)${R}|${L}(?:saying|says|that reads|titled|with the text|mit dem Text|namens)${R}`, 'iu');
/** "I never change a.txt": a report, not an order. */
const REPORT = new RegExp(String.raw`${L}(?:I|we|he|she|they|it|who|ich|wir|er|did|does|why|warum)\s+$`, 'iu');

const WITHIN = new RegExp(String.raw`${L}(?:in|inside|of|from|on|im|aus|von|mit|with|for|für|to)\s+$`, 'iu');

const slashes = (s: string) => s.replace(/\\/g, '/').replace(/^\.\//, '');
/** The messages of a conversation are looked at again for every call. */
function once<T>(read: (message: string) => T): (message: string) => T {
  const known = new Map<string, T>();
  return (message) => {
    if (!known.has(message)) { if (known.size >= 200) known.delete(known.keys().next().value!); known.set(message, read(message)); }
    return known.get(message)!;
  };
}
interface Sentence { text: string; marked: string; names: string[] }
/** The sentences with each file name replaced by its number. Quoted text is what a file shall hold, never an order. */
const sentencesOf = once((message: string): Sentence[] => {
  const whole = new RegExp(`^(?:[^"\\n]*[^"\\s])?\\.[A-Za-z0-9]{1,8}$`, 'u'); const names: string[] = [];
  const mark = (n: string) => `⟦${names.push(slashes(n)) - 1}⟧`;
  const marked = String(message ?? '').replace(/```[\s\S]*?```/g, ' "" ').replace(/"([^"\n]*)"|“([^”\n]*)”|„([^“”\n]*)[“”]|`([^`\n]*)`/g, (_q, a, b, c, d) => { const s = String(a ?? b ?? c ?? d ?? '').trim(); return whole.test(s) && s.length < 160 && s.split(/\s+/).length <= 6 ? mark(s) : '""'; })
    .replace(new RegExp(NAME, 'gu'), (n) => (n.startsWith('(') && !n.includes(')') ? `(${mark(n.slice(1))}` : mark(n)));
  return marked.split(/(?<=[.!?;])\s+|\n+/).filter((s) => s.trim()).map((s) => ({ marked: foldLists(s), names, text: s.replace(/⟦(\d+)⟧/g, (_m, i) => names[Number(i)]).trim() }));
});
const picked = (s: Sentence, part: string) => [...part.matchAll(/⟦([\d,]+)⟧/g)].flatMap((m) => m[1].split(',').map((n) => s.names[Number(n)]));

/** The limits one message states. */
export const limitsIn = once((message: string): StatedLimit[] => {
  const found: StatedLimit[] = []; const sentences = sentencesOf(message);
  for (const s of sentences) {
    let rest = s.marked;
    for (const [kind, ops, re] of RULES) {
      const whole = rest;
      for (let m = re.exec(rest); m; m = re.exec(rest)) {
        const before = rest.slice(0, m.index); const after = rest.slice(m.index + m[0].length);
        rest = `${before} … ${after}`;
        const named = m[0].startsWith(m.groups!.files);
        // "a.txt's prices", "the prices in a.txt must not be changed": what stands in it.
        if (/^['’]s/.test(after) || REPORT.test(before) || (named && WITHIN.test(before))) continue;
        const names = picked(s, m.groups!.files);
        // "Read b.txt and a.txt stays as it is": where names come first and words stand before them, the list may be two thoughts.
        const two = names.length > 1 && named && Boolean(before.trim());
        found.push({ kind, ops, names, sure: !two && ENDS.test(after) && !TURNS.test(after) && !OPENS.test(before) && !/\?\s*$/.test(s.marked), sentence: s.text.slice(0, 300) });
      }
      // A sentence that allows one file does not forbid it; one that forbids may forbid several things ("move or delete").
      if (kind === 'keep') rest = whole;
    }
    const all = sentences[0]?.names ?? [];
    if (NO_OTHER.test(s.marked) && all.length && !found.some((l) => l.kind === 'only')) found.push({ kind: 'only', ops: 'change', names: [...new Set(all)], sure: true, sentence: s.text.slice(0, 300), others: true });
  }
  return found;
});

const ORDER = 'change|edit|modify|update|alter|fix|correct|rewrite|overwrite|replace|delete|remove|erase|move|rename|add|append|write|save|put|insert|copy|ändere?|bearbeite|korrigiere|überschreibe?|ersetze|lösche?|entferne|verschiebe?|benenne?|füge?|schreibe?|speichere?|ergänze|trage?';
const DIRECT = new RegExp(`${L}(?:${ORDER})\\s+(?:only\\s+|bitte\\s+|jetzt\\s+|now\\s+)*(?<files>${FILES})`, 'giu');
const INTO = new RegExp(`${L}(?:${ORDER})${R}[^⟦⟧]{0,120}?${L}(?:to|into|onto|as|als|zu|nach)\\s+(?<files>${FILES})`, 'giu');
const MAY = new RegExp(`${f}\\s+(?:may|can|darf|dürfen)\\s+(?:now\\s+|jetzt\\s+|doch\\s+)?(?:be\\s+(?:${CHANGED}|${DELETED}|${MOVED})|(?:${AENDERN}|${LOESCHEN}|${BEWEGEN}))`, 'giu');
const ANY_ORDER = new RegExp(`${L}(?:${ORDER}|${AENDERN})${R}`, 'iu');
const ALL_FREE = new RegExp(String.raw`${L}(?:you (?:can|may)|go ahead and|feel free to|du (?:darfst|kannst))\s+(?:now\s+|jetzt\s+)?(?:(?:${CHANGE}|${DELETE}|${MOVE})\s+)?(?:all|any|every|alle|jede)\s*(?:of the |the |other |anderen? )*(?:files?|of them|Datei(?:en)?)|${L}(?:forget|ignore|drop|vergiss)\s+(?:that|the|my|das|die|meine)\s+(?:limit|rule|restriction|Regel|Einschränkung)`, 'iu');
const MAYBE_FREE = new RegExp(String.raw`${L}(?:you (?:can|may)|go ahead and|please|now|du (?:darfst|kannst))\s+(?:now\s+|jetzt\s+)?(?:(?:${CHANGE}|${DELETE}|${MOVE})\s+(?:it|them|that|this)|(?:sie|es|ihn)\s+(?:jetzt\s+)?(?:doch\s+)?(?:${AENDERN}))${R}`, 'iu');

/** Whether a name in the message means this file: 'yes', 'perhaps' (the same name in another place), or 'no'. */
function means(name: string, file: string, workspace: string | null, exists: (p: string) => boolean): 'yes' | 'perhaps' | 'no' {
  const at = slashes(file).toLowerCase(); const said = slashes(name).toLowerCase();
  if (at === said || (said.includes('/') && at.endsWith(`/${said}`))) return 'yes';
  const base = at.split('/').pop() ?? '';
  if (base !== said.split('/').pop()) return base.endsWith(` ${said}`) ? 'perhaps' : 'no';
  if (said.includes('/')) return 'perhaps';
  // A bare name: the file in the chosen folder, when there is one of that name.
  const top = workspace ? path.join(workspace, name) : null;
  return !top || slashes(top).toLowerCase() === at || !exists(top) ? 'yes' : 'perhaps';
}

/** What this message orders about the file: a change to it ('yes'), perhaps one, or nothing. */
function orders(message: string, is: (name: string) => 'yes' | 'perhaps' | 'no'): 'yes' | 'perhaps' | 'no' {
  let answer: 'perhaps' | 'no' = 'no';
  for (const s of sentencesOf(message)) {
    // What a limit says is no order.
    let text = s.marked; for (const [, , re] of RULES) text = text.replace(new RegExp(re.source, re.flags + 'g'), ' … ');
    if (ALL_FREE.test(text)) return 'yes';
    for (const re of [DIRECT, INTO, MAY]) for (const m of text.matchAll(re)) { const hit = picked(s, m.groups!.files).map(is); if (hit.includes('yes')) return 'yes'; if (hit.includes('perhaps')) answer = 'perhaps'; }
    if (MAYBE_FREE.test(text) || (ANY_ORDER.test(text) && picked(s, text).some((n) => is(n) !== 'no'))) answer = 'perhaps';
  }
  return answer;
}

/** The limit that stands against changing this file, or null. `messages`: the person's, oldest first; the last one is this turn's. */
export function limitAgainst(messages: readonly string[], target: FileTarget, workspace: string | null, exists: (p: string) => boolean, options: { onlyToo?: boolean } = {}): LimitHit | null {
  let hit: LimitHit | null = null;
  const is = (name: string) => means(name, target.file, workspace, exists);
  messages.forEach((message, i) => {
    const now = i === messages.length - 1; const limits = limitsIn(message);
    if (!hit && !limits.length) return;
    const names = sentencesOf(message)[0]?.names ?? [];
    const ordered = orders(message, is);
    // A later order lifts what was said before; one that is not plain leaves it to the person.
    if (hit && ordered === 'yes') hit = null; else if (hit && ordered === 'perhaps') hit = { ...hit, sure: false };
    if (hit && (hit as LimitHit & { only?: true }).only && names.length) hit = null; // the next job names its own files
    for (const l of limits) {
      const named = l.names.map(is); const meant = named.includes('yes') ? 'yes' : named.includes('perhaps') ? 'perhaps' : 'no';
      if (l.kind === 'keep') {
        if (meant === 'no' || (l.ops !== 'change' && l.ops !== target.op)) continue;
        const sure = l.sure && meant === 'yes' && ordered === 'no' && target.exists;
        if (!hit?.sure) hit = { sure, sentence: l.sentence };
        continue;
      }
      if (options.onlyToo === false || meant === 'yes' || (l.ops === 'create' ? target.op !== 'write' : l.ops !== 'change' && l.ops !== target.op)) continue;
      // A new file is no change to another one: named in the message it is wanted, otherwise the person says.
      const fresh = !target.exists && l.ops !== 'create';
      if (fresh && (!now || names.some((n) => is(n) === 'yes'))) continue;
      // "Write a letter for each member. Do not change other files.": the letters are what was ordered, and a new file changes no other (31 December 2026: four of them waited for a yes).
      if (fresh && l.others && sentencesOf(message).some((s) => !NO_OTHER.test(s.marked) && MAKES_UNNAMED.test(s.marked))) continue;
      const only: LimitHit & { only: true } = { sure: now && l.sure && meant === 'no' && ordered === 'no' && !fresh, sentence: l.sentence, only: true };
      if (!hit?.sure) hit = only;
    }
  });
  return hit;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** The files a call would change, by tool. A copy leaves its source as it is; what is moved is the source. */
export function filesChanged(tool: string, args: Record<string, unknown>, items: readonly Record<string, unknown>[] | null): Array<{ file: string; op: FileOp }> {
  const one = (v: unknown, op: FileOp = 'write') => (text(v) ? [{ file: text(v), op }] : []);
  switch (tool) {
    case 'write_file': case 'edit_file': return one(args.filePath ?? args.path);
    case 'delete_file': return (items ?? [args]).flatMap((i) => one(i.path, 'delete'));
    case 'move_file': return (items ?? [args]).flatMap((i) => one(i.from, 'move'));
    case 'copy_file': return (items ?? [args]).flatMap((i) => { const to = slashes(text(i.to)); const from = slashes(text(i.from));
      return one(/\/$/.test(to) ? to + path.posix.basename(from) : to.includes('/') || !from.includes('/') ? to : `${path.posix.dirname(from)}/${to}`); });
    case 'office_app_edit': return Array.isArray(args.operations) && args.operations.length ? one(args.replace_source === true ? args.source : text(args.output) || args.source) : [];
    case 'create_office_document': case 'export_document_pdf': case 'download_file': case 'media_download': case 'pdf_merge': case 'pdf_extract_pages': case 'pdf_annotate': return one(args.output);
    default: return [];
  }
}
const WRITES = /(?:^|[\s;&|("'])(?:del|erase|rm|rmdir|rd|move|mv|ren|rename|copy|cp|xcopy|robocopy|sed\s+-i|tee|(?:Set|Add|Clear)-Content|Out-File|(?:Remove|Move|Rename|Copy)-Item)(?=[\s"'])|>|\bopen\([^)]*['"][wa]b?['"]/i;
/** Files a command names while it writes, moves or deletes something: which of them it changes cannot be read for sure. */
export function namedInCommand(command: string): string[] {
  return WRITES.test(command) ? [...new Set([...command.matchAll(/["']([^"'\n]+\.[A-Za-z0-9]{1,8})["']/g)].map((m) => m[1]).concat([...command.matchAll(new RegExp(NAME, 'gu'))].map((m) => m[0])))] : [];
}
