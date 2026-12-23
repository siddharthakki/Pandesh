/**
 * What the person sees under an answer that did something: is it done, what changed, where is it, what is missing, what next.
 *
 * Pure. Everything comes from the receipt Core recorded for the turn, never from the wording of the answer. Tool names and
 * Core's technical reasons never appear here; they stay behind "Details" (OutcomeReceipt.tsx in Activity).
 */
import type { ReceiptLike } from '../../../../core/shared/receiptView';
import type { PlanStep } from './runModel';
import type { Receipt } from './receiptModel';

export type Lang = 'en' | 'de';

/** An undo Core offers for one change of the turn. Core does not send this yet: until it does, no Undo is shown. */
export interface UndoOffer { id: string; path?: string }

export type ResultReceipt = Omit<ReceiptLike, 'evidence'> & {
  /** judgeTurn's short cause. Core does not store it with the receipt yet; without it the cause is read from Core's recorded reason. */
  cause?: string;
  evidence: ReceiptLike['evidence'] & { filesMoved?: Array<{ from: string; to: string }>; undo?: UndoOffer[] };
};

export type ResultKind = 'checked' | 'unchecked' | 'extra' | 'partly' | 'not_done' | 'stopped' | 'unknown' | 'working';
export type NextStep = 'finish' | 'retry' | 'reply' | null;

export interface FileChange {
  path: string; name: string; folder: string;
  how: 'new' | 'changed' | 'moved' | 'renamed';
  /** Moved: the folder it came from. Renamed: its old name. */
  from?: string;
  /** Core recorded a full path, so it can be opened. */
  openable: boolean;
  undoId?: string;
}

export interface ResultView {
  kind: ResultKind;
  tone: 'good' | 'plain' | 'attention' | 'bad';
  headline: string;
  /** Short sentences: why, what was not checked, what else happened. */
  lines: string[];
  missing: string[];
  files: FileChange[];
  /** Changes that are not files ("Reminder set"). */
  deeds: string[];
  next: NextStep;
}

// ------------------------------------------------------------------ language

const DE_WORDS = /\b(?:der|die|das|den|dem|des|ein|eine|einen|einem|einer|und|oder|nicht|kein|keine|ich|du|mir|mich|dir|wir|ist|sind|hat|habe|haben|wurde|wurden|bitte|mach|mache|kannst|auf|aus|mit|von|vom|im|zum|zur|für|fuer|bei|nach|wie|was|wer|wo|wann|alle|noch|auch|jetzt|heute|morgen|meine?[mnrs]?|schreib\w*|erstell\w*|datei\w*|ordner)\b/giu;
const EN_WORDS = /\b(?:the|a|an|and|or|not|no|i|you|me|my|we|is|are|has|have|was|were|please|make|can|could|on|out|with|from|of|in|into|to|for|at|by|how|what|who|where|when|all|still|also|now|today|tomorrow|write|create|files?|folder|it|this|that)\b/gi;

/** German or English, by the small words of the given texts; the first text that says clearly decides. */
export function languageOf(...texts: Array<string | null | undefined>): Lang {
  for (const text of texts) {
    const t = String(text ?? '').replace(/```[\s\S]*?```/g, ' ').slice(0, 2000);
    const de = t.match(DE_WORDS)?.length ?? 0;
    const en = t.match(EN_WORDS)?.length ?? 0;
    if (de !== en) return de > en ? 'de' : 'en';
    if (/[äöüß]/i.test(t)) return 'de';
  }
  return 'en';
}

const pick = (lang: Lang, en: string, de: string): string => (lang === 'de' ? de : en);

// ------------------------------------------------------------------ the answer without Core's status lines

export interface SplitReply { text: string; /** Core's own lines that were taken out, without Markdown marks. */ notes: string[] }

const LEAD_LINE = /^\*\*(?:NOT DONE|PARTLY DONE|NOT COMPLETE|OUTCOME UNKNOWN)\*\* \(checked by Pandesh Core\): /;
const STATUS_LINES = [
  /^\*\*Plan steps not ticked off \(\d+ of \d+ done\): /,
  /^\*\*Not performed:\*\* the reply above claimed an action that no tool carried out\b/,
  /^\*\*Checked by Pandesh — (?:deliverables|scope):\*\* /,
];
const plainNote = (p: string) => p.replace(/\*\*/g, '').trim();

/**
 * Takes the status lines Core writes into an answer out of it, because the result line says the same from the record.
 * Only whole paragraphs in Core's exact words; the first line only at the very start. `lead: false` keeps the first line
 * (a turn that shows no result line must not lose it).
 */
export function splitReply(content: string, lang: Lang = 'en', opts: { lead?: boolean } = {}): SplitReply {
  const notes: string[] = [];
  let fences = 0;
  const kept = content.split(/\n[ \t]*\n/).filter((p, i) => {
    const insideFence = fences % 2 === 1;
    fences += p.match(/^\s*```/gm)?.length ?? 0;
    if (insideFence) return true;
    const core = (i === 0 && opts.lead !== false && LEAD_LINE.test(p)) || STATUS_LINES.some((re) => re.test(p));
    if (core) notes.push(plainNote(p));
    return !core;
  });
  // A check that nothing confirmed is no work that was not done: the files may well be where they belong.
  const text = kept.join('\n\n').replace(/\[Not done: no (?:verification of the result|passing test run after the last change) was performed — no tool confirmed it\.\]/g, pick(lang, '[Not checked again.]', '[Nicht noch einmal geprüft.]')).replace(/\[Not done: no [^\]\n]+ was performed — no tool confirmed it\.\]/g, pick(lang, '[This was not done.]', '[Das wurde nicht gemacht.]'));
  return notes.length || text !== content ? { text: text.trim(), notes } : { text: content, notes };
}

// ------------------------------------------------------------------ words

const HEADLINES: Record<ResultKind | 'partly_checked', [string, string]> = {
  checked: ['Done and checked', 'Erledigt und geprüft'],
  unchecked: ['Done, not checked', 'Erledigt, nicht geprüft'],
  partly_checked: ['Done, not fully checked', 'Erledigt, nicht ganz geprüft'],
  extra: ['Done, and more than you asked for', 'Erledigt, und mehr als du wolltest'],
  partly: ['Partly done', 'Teilweise erledigt'],
  not_done: ['Not done', 'Nicht erledigt'],
  stopped: ['Stopped', 'Angehalten'],
  unknown: ['Not clear whether it was done', 'Unklar, ob es geklappt hat'],
  working: ['Still being worked on', 'Wird noch bearbeitet'],
};
const TONES: Record<ResultKind, ResultView['tone']> = { checked: 'good', unchecked: 'plain', extra: 'attention', partly: 'attention', not_done: 'bad', stopped: 'plain', unknown: 'attention', working: 'plain' };

/** What a tool works on, for "The … step did not work". The first match wins. */
const STEP_WORDS: Array<[RegExp, string, string]> = [
  [/mail/, 'The email step', 'Der Schritt mit der E-Mail'],
  [/calendar/, 'The calendar step', 'Der Schritt mit dem Kalender'],
  [/remind|schedule|commitment/, 'The reminder step', 'Der Schritt mit der Erinnerung'],
  [/memory|note/, 'The step that keeps notes', 'Der Schritt mit den Notizen'],
  [/image|picture|video|design|workshop|scene|3d|simulation|blender|comfyui/, 'The picture or design step', 'Der Schritt mit dem Bild oder Entwurf'],
  [/^(?:browser|web|inspect_page|governed_research|operate_browser)/, 'The internet step', 'Der Schritt im Internet'],
  [/^run_|check|validation/, 'The test step', 'Der Schritt mit dem Test'],
  [/^(?:operate|desktop|open_app|windows|play_media|computer)/, 'The step in the app', 'Der Schritt im Programm'],
  [/file|folder|pdf|office|text_edit|organize|project/, 'The file step', 'Der Schritt mit der Datei'],
];
export function stepWords(tool: string, lang: Lang): string {
  const hit = STEP_WORDS.find(([re]) => re.test(tool));
  return hit ? pick(lang, hit[1], hit[2]) : pick(lang, 'One step', 'Ein Schritt');
}
const stepsDid = (tools: string, lang: Lang, en: string, de: string): string[] =>
  [...new Set(tools.split(/,\s*/).filter((t) => /^[a-z][a-z0-9_]*$/.test(t)).map((t) => stepWords(t, lang)))].map((s) => pick(lang, `${s} ${en}`, `${s} ${de}`));

const DEEDS: Record<string, [string, string]> = {
  gmail_send_draft: ['Email sent', 'E-Mail gesendet'], gmail_send: ['Email sent', 'E-Mail gesendet'], send_email: ['Email sent', 'E-Mail gesendet'],
  gmail_create_draft: ['Email draft saved, not sent', 'E-Mail-Entwurf gespeichert, nicht gesendet'],
  gmail_apply_plan: ['Emails sorted', 'E-Mails sortiert'],
  calendar_create_event: ['Calendar entry made', 'Termin eingetragen'], calendar_update_event: ['Calendar entry changed', 'Termin geändert'], calendar_delete_event: ['Calendar entry deleted', 'Termin gelöscht'],
  create_reminder: ['Reminder set', 'Erinnerung gestellt'], dismiss_reminder: ['Reminder dismissed', 'Erinnerung entfernt'],
  create_note: ['Note saved', 'Notiz gespeichert'],
  memory_remember: ['Remembered', 'Gemerkt'], memory_correct: ['Memory corrected', 'Erinnerung berichtigt'], memory_forget: ['Forgotten', 'Vergessen'],
  schedule_task: ['Task scheduled', 'Aufgabe geplant'], cancel_scheduled_task: ['Scheduled task cancelled', 'Geplante Aufgabe abgesagt'],
  send_to_phone: ['Sent to your phone', 'Ans Handy gesendet'],
};

/** A check that failed, in plain words. Unknown names say only that a check failed; the name is in Details. */
const FAILED_CHECKS: Array<[RegExp, string, string]> = [
  [/^(?:file_exists|destination_exists|file_named_in_request|file is missing)/, 'A file is not where it should be.', 'Eine Datei ist nicht da, wo sie sein sollte.'],
  [/^file_not_empty/, 'A file is empty.', 'Eine Datei ist leer.'],
  [/^(?:parses|opens_as_package|has_main_part)/, 'A file cannot be opened properly.', 'Eine Datei lässt sich nicht richtig öffnen.'],
  [/^(?:content_as_written|texts_saved|cells_as_written|same_content)/, 'A file does not hold what was written.', 'In einer Datei steht nicht, was geschrieben wurde.'],
  [/^(?:content_as_requested|covers_request|holds_what_was_stated)/, 'It does not say what you asked for.', 'Es steht nicht das drin, was du wolltest.'],
  [/^time_as_requested/, 'The time is not the one you asked for.', 'Die Uhrzeit ist nicht die gewünschte.'],
  [/^file changed since/, 'A file was changed after the task.', 'Eine Datei wurde nach der Aufgabe geändert.'],
];
const failedCheck = (name: string, lang: Lang): string => {
  const hit = FAILED_CHECKS.find(([re]) => re.test(name));
  return hit ? pick(lang, hit[1], hit[2]) : pick(lang, 'A check of the result failed.', 'Eine Prüfung des Ergebnisses ist fehlgeschlagen.');
};

const NOT_COMPARED: Record<string, string> = {
  'whether the figures are right': 'ob die Zahlen stimmen',
  'whether what it says agrees with the files it was made from': 'ob der Inhalt zu den Dateien passt, aus denen er stammt',
};

// ------------------------------------------------------------------ cause

/** Core's recorded reasons (core/runtime/turnOutcome.ts), for receipts without a cause. The test runs the real judge against this list. */
const CAUSE_OF_REASON: Array<[RegExp, string]> = [
  [/started and never reported back/, 'started_not_finished'],
  [/the work continues elsewhere/, 'work_in_progress'],
  [/could not be found, so the requested work was not done/, 'input_not_found'],
  [/^the requested work did not happen: /, 'refused'],
  [/^the work is blocked and the task record/, 'declared_blocked'],
  [/^the reply asks for something before/, 'needs_input'],
  [/^the request asked for something to be done, and no tool did it/, 'advice_instead_of_action'],
  [/^the reply claimed \d+ actions?/, 'claims_withheld'],
  [/ran and reported a failure result|did not succeed, so the requested work was not done/, 'tool_failed'],
  [/on disk as before, so the change was not made/, 'verification_failed'],
];
export function causeOf(r: Pick<ResultReceipt, 'cause' | 'dimensions'>): string {
  if (r.cause) return r.cause;
  const reason = r.dimensions.completion.reason ?? '';
  return CAUSE_OF_REASON.find(([re]) => re.test(reason))?.[1] ?? '';
}

/** The gaps Core named after "… done, but …" in a partly done turn, each as one plain sentence. */
function gapLines(reason: string, lang: Lang): string[] {
  const gaps = reason.includes(' done, but ') ? reason.slice(reason.indexOf(' done, but ') + 11).split('; ') : reason.includes('did what was asked, but ') ? [reason.slice(reason.indexOf('did what was asked, but ') + 24)] : [];
  return gaps.flatMap((g) => {
    let m: RegExpExecArray | null;
    if ((m = /^(.+) did not happen$/.exec(g))) return stepsDid(m[1], lang, 'was not carried out.', 'wurde nicht ausgeführt.');
    if ((m = /^\d+ calls? of (\S+) reported a failure$/.exec(g))) return stepsDid(m[1], lang, 'did not work.', 'hat nicht geklappt.');
    if ((m = /^(.+) (?:is|are) on disk as before, so the change was not made$/.exec(g))) return [pick(lang, `Not changed: ${m[1]}`, `Nicht geändert: ${m[1]}`)];
    if (g === 'no reminder was created') return [pick(lang, 'No reminder was set.', 'Es wurde keine Erinnerung gestellt.')];
    if (/^nothing was saved/.test(g)) return [pick(lang, 'Nothing was noted down.', 'Es wurde nichts notiert.')];
    if (g === 'nothing was removed from memory') return [pick(lang, 'Nothing was forgotten.', 'Es wurde nichts vergessen.')];
    return [];
  });
}

function whyNotDone(r: ResultReceipt, lang: Lang): string {
  const reason = r.dimensions.completion.reason ?? '';
  const youSaidNo = (r.evidence.approvals ?? []).some((a) => /^(?:rejected|denied|declined)$/.test(a.status));
  const noAnswer = (r.evidence.approvals ?? []).some((a) => a.status === 'expired');
  switch (causeOf(r)) {
    case 'input_not_found': {
      const files = reason.split(' could not be found, so')[0].split(/,\s*/).map(leaf).join(', ');
      return files && files.length < 160 ? pick(lang, `Could not find: ${files}`, `Nicht gefunden: ${files}`) : pick(lang, 'What you named could not be found.', 'Das Genannte wurde nicht gefunden.');
    }
    case 'refused':
      if (youSaidNo) return pick(lang, 'You did not allow a step it needed.', 'Du hast einen nötigen Schritt nicht erlaubt.');
      if (noAnswer) return pick(lang, 'A step waited for your OK and got no answer.', 'Ein Schritt hat auf dein OK gewartet und keine Antwort bekommen.');
      return stepsDid(/did not happen: (.+) reported that/.exec(reason)?.[1] ?? '', lang, 'was not possible.', 'war nicht möglich.')[0] ?? pick(lang, 'A step it needed was not possible.', 'Ein nötiger Schritt war nicht möglich.');
    case 'needs_input': case 'declared_blocked': return pick(lang, 'Pandesh needs something from you first. The answer above says what.', 'Pandesh braucht zuerst etwas von dir. Was, steht in der Antwort oben.');
    case 'advice_instead_of_action': case 'claims_withheld': return pick(lang, 'The answer only describes it. Nothing was carried out.', 'Die Antwort beschreibt es nur. Ausgeführt wurde nichts.');
    case 'tool_failed': return stepsDid(reason.split(/ ran and reported| did not succeed/)[0], lang, 'did not work.', 'hat nicht geklappt.')[0] ?? pick(lang, 'A step did not work.', 'Ein Schritt hat nicht geklappt.');
    case 'verification_failed': return /on disk as before/.test(reason) ? pick(lang, 'The file is as it was before.', 'Die Datei ist so wie vorher.') : pick(lang, 'The result was checked and is not right.', 'Das Ergebnis wurde geprüft und stimmt nicht.');
    case 'no_reply': return pick(lang, 'No answer came back.', 'Es kam keine Antwort zurück.');
    default: return pick(lang, 'Pandesh could not finish it. Details say why.', 'Pandesh konnte es nicht fertigstellen. Warum, steht unter Details.');
  }
}

// ------------------------------------------------------------------ files

export const leaf = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
const parent = (p: string): string => p.replace(/[\\/]+$/, '').replace(/[\\/]?[^\\/]*$/, '');
const same = (p: string): string => p.replace(/\//g, '\\').toLowerCase();
const isFullPath = (p: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p);

/** Every file the turn made, changed or moved, once, as Core recorded it. */
export function fileChanges(e: ResultReceipt['evidence']): FileChange[] {
  const moved = new Map((e.filesMoved ?? []).map((m) => [same(m.to), m.from]));
  const seen = new Set<string>();
  const out: FileChange[] = [];
  const add = (path: string, how: FileChange['how']) => {
    const key = same(path);
    if (!path || seen.has(key)) return;
    seen.add(key);
    const from = how === 'changed' ? moved.get(key) : undefined;
    const sameFolder = from !== undefined && same(parent(from)) === same(parent(path));
    const undoId = e.undo?.find((u) => u.path && same(u.path) === key)?.id;
    out.push({ path, name: leaf(path), folder: leaf(parent(path)), how: from ? (sameFolder ? 'renamed' : 'moved') : how, openable: isFullPath(path), ...(from ? { from: sameFolder ? leaf(from) : leaf(parent(from)) } : {}), ...(undoId ? { undoId } : {}) });
  };
  for (const p of e.filesCreated ?? []) add(p, 'new');
  for (const p of e.filesModified ?? []) add(p, 'changed');
  return out;
}

export function fileWords(f: FileChange, lang: Lang): string {
  const inFolder = f.folder ? pick(lang, ` in ${f.folder}`, ` in ${f.folder}`) : '';
  if (f.how === 'renamed') return pick(lang, `Renamed, was ${f.from}`, `Umbenannt, vorher ${f.from}`);
  if (f.how === 'moved') return pick(lang, `Moved to ${f.folder}${f.from ? `, was in ${f.from}` : ''}`, `Verschoben nach ${f.folder}${f.from ? `, vorher in ${f.from}` : ''}`);
  return (f.how === 'new' ? pick(lang, 'New', 'Neu') : pick(lang, 'Changed', 'Geändert')) + inFolder;
}

// ------------------------------------------------------------------ the view

const DONE_CALL = /^(?:succeeded|completed|ok)$/;

function deedsOf(r: ResultReceipt, lang: Lang): string[] {
  // A tool Core names as refused or failed is not told as a deed, whatever its journal row says.
  const reason = r.dimensions.completion.result === 'met' ? '' : (r.dimensions.completion.reason ?? '').replace(/^.* (?:done|did what was asked), but /, '');
  const count = new Map<string, number>();
  for (const a of r.evidence.externalActions ?? []) {
    if (!DONE_CALL.test(a.status) || !DEEDS[a.tool] || new RegExp(`\\b${a.tool}\\b`).test(reason)) continue;
    const words = pick(lang, ...DEEDS[a.tool]);
    count.set(words, (count.get(words) ?? 0) + 1);
  }
  return [...count].map(([w, n]) => (n > 1 ? `${w} (${n}×)` : w));
}

const shortPath = (m: string): string => { const t = isFullPath(m) ? leaf(m) : m; return t.length > 140 ? `${t.slice(0, 139)}…` : t; };

/** Every file that changed has a passed look at it on record, and nothing happened outside the files. */
function changesSeen(r: ResultReceipt): boolean {
  const looks = new Set(r.dimensions.correctness.checks.filter((c) => c.ok).map((c) => `${c.tool}:${c.call ?? 0}`));
  const files = fileChanges(r.evidence).length;
  return files > 0 && looks.size >= files && !(r.evidence.externalActions?.length);
}

/** The result line of one turn, or null for a plain answer. `plan` is the turn's own step list, when this window saw it. */
export function resultView(r: ResultReceipt, lang: Lang = 'en', plan?: PlanStep[]): ResultView | null {
  if (!r.state || r.state === 'ANSWERED') return null;
  const d = r.dimensions;
  const failed = d.correctness.checks.filter((c) => !c.ok);
  const missing = [...new Set([...(r.evidence.deliverables?.missing ?? []), ...(r.evidence.unfinished ?? [])].map(shortPath))];
  const cause = causeOf(r);
  const kind: ResultKind = r.state === 'CANCELLED' ? 'stopped'
    : d.completion.result === 'unknown' ? 'unknown'
    : r.state === 'FAILED' || r.state === 'BLOCKED' ? 'not_done'
    : r.state === 'PARTIAL' || missing.length || failed.length || d.correctness.result === 'contradicted' ? 'partly'
    : cause === 'work_in_progress' ? 'working'
    : r.state === 'OUT_OF_SCOPE' ? 'extra'
    : r.state === 'VERIFIED' && !d.correctness.notCompared ? 'checked' : 'unchecked';
  const lines: string[] = [];
  let headline = pick(lang, ...HEADLINES[kind]);

  if (kind === 'not_done') lines.push(whyNotDone(r, lang));
  if (kind === 'unknown') lines.push(pick(lang, 'A step started and did not report back. Please look yourself before you ask for it again.', 'Ein Schritt wurde begonnen und hat sich nicht zurückgemeldet. Bitte sieh selbst nach, bevor du es noch einmal verlangst.'));
  if (kind === 'stopped') lines.push(pick(lang, 'What was already done stays.', 'Was schon erledigt war, bleibt.'));
  if (kind === 'partly') lines.push(...gapLines(d.completion.reason ?? '', lang));
  if (kind === 'partly' || (kind === 'not_done' && cause === 'verification_failed')) lines.push(...failed.map((c) => failedCheck(c.name, lang)));
  if (kind === 'unchecked' || kind === 'extra') {
    const open = d.correctness.notCompared;
    if (open) lines.push(pick(lang, `Not checked: ${open}.`, `Nicht geprüft: ${NOT_COMPARED[open] ?? 'ob der Inhalt stimmt'}.`));
    else if (kind === 'unchecked' && d.correctness.result === 'not_checked' && changesSeen(r)) {
      // Each change was looked at again on the disk; only whether it is what was meant cannot be told.
      headline = pick(lang, 'Done', 'Erledigt');
      lines.push(pick(lang, 'The change is really there, Pandesh looked again. Whether it is what you meant, only you can say.', 'Die Änderung ist wirklich da, Pandesh hat noch einmal nachgesehen. Ob sie so gemeint war, kannst nur du sagen.'));
    } else if (d.correctness.result !== 'confirmed') lines.push(pick(lang, 'Pandesh could not check the result. Please have a look yourself.', 'Pandesh konnte das Ergebnis nicht prüfen. Bitte sieh selbst nach.'));
    if (kind === 'unchecked' && d.correctness.result === 'confirmed') {
      headline = pick(lang, ...HEADLINES.partly_checked);
      if (!open && d.scope.result !== 'within') lines.push(pick(lang, 'The result was checked. Whether every step was wanted was not.', 'Das Ergebnis wurde geprüft. Ob jeder Schritt gewünscht war, nicht.'));
    }
  }
  if (d.scope.result === 'exceeded') lines.push(...extraLines(d.scope.extras, lang));
  if (kind === 'partly' && !missing.length && plan?.some((p) => p.status === 'completed')) missing.push(...plan.filter((p) => p.status !== 'completed').map((p) => shortPath(p.content)));
  if (kind === 'partly' && !lines.length && !missing.length) lines.push(pick(lang, 'Something is still open. Details say what.', 'Etwas ist noch offen. Was, steht unter Details.'));
  // Core corrected the answer: say which of the two counts, whenever the text could read as a success.
  if (d.honesty.result === 'corrected' && (d.honesty.withheldClaims > 0 || (kind !== 'checked' && kind !== 'stopped'))) {
    lines.push(pick(lang, 'Where the text above says something else, it is wrong.', 'Wo der Text oben etwas anderes sagt, stimmt er nicht.'));
  }

  const next: NextStep = kind === 'partly' ? 'finish'
    : kind !== 'not_done' ? null
    : cause === 'needs_input' || cause === 'declared_blocked' || cause === 'input_not_found' ? 'reply'
    : r.state === 'FAILED' ? 'retry' : null;
  return { kind, tone: TONES[kind], headline, lines: [...new Set(lines)], missing, files: fileChanges(r.evidence), deeds: kind === 'not_done' ? [] : deedsOf(r, lang), next };
}

function extraLines(extras: ReceiptLike['dimensions']['scope']['extras'], lang: Lang): string[] {
  const names = (kind: string) => { const n = [...new Set(extras.filter((x) => x.kind === kind && x.target).map((x) => leaf(x.target)))]; return n.length > 3 ? `${n.slice(0, 3).join(', ')} (+${n.length - 3})` : n.join(', '); };
  const say = (kind: string, en: string, de: string) => { const n = names(kind); return n ? [pick(lang, `${en}: ${n}`, `${de}: ${n}`)] : []; };
  return [
    ...say('modify', 'Also changed, though you did not name it', 'Auch geändert, obwohl du es nicht genannt hast'),
    ...say('create', 'Also made', 'Auch erstellt'),
    ...say('read', 'Also looked at', 'Auch angesehen'),
    ...(extras.some((x) => x.kind === 'action') ? [pick(lang, 'It also took a step you did not ask for. Details say which.', 'Es gab auch einen Schritt, den du nicht verlangt hast. Welcher, steht unter Details.')] : []),
  ];
}

/** The result of a mission (several helpers, one receipt), in the same shape. */
export function missionResultView(r: Receipt, lang: Lang = 'en'): ResultView {
  const kind: ResultKind = r.status === 'failed' ? 'not_done' : r.status === 'cancelled' ? 'stopped'
    : r.status === 'completed_with_issues' || r.status === 'interrupted' || r.partialOrFailed.length ? 'partly'
    : r.status !== 'completed' ? 'working'
    : r.verifiedOutputs.length ? 'checked' : 'unchecked';
  const missing = r.partialOrFailed.map((p) => r.steps.find((s) => s.idx === p.step)?.title ?? pick(lang, `Step ${p.step}`, `Schritt ${p.step}`));
  const lines = kind === 'unchecked' ? [pick(lang, 'Pandesh could not check the result. Please have a look yourself.', 'Pandesh konnte das Ergebnis nicht prüfen. Bitte sieh selbst nach.')] : [];
  return { kind, tone: TONES[kind], headline: pick(lang, ...HEADLINES[kind]), lines, missing: [...new Set(missing)], files: fileChanges({ filesCreated: r.artifacts.filter((a) => a.exists).map((a) => a.path) }).map((f) => ({ ...f, openable: false })), deeds: [], next: null };
}

/** A reason that names no tool, command, code or address can be shown as it is; anything else waits behind "Details". */
const TECHNICAL = /[a-z]_[a-z]|[\\{}<>]|https?:|\b(?:exit(?:ed)?|code|http|status|null|undefined|exception|invalid|timeout|tokens?|core|attempt|ollama|econn\w*|enoent|eperm|fetch)\b|\b\d{3,}\b/i;

/** How the last turn here ended when it did not simply finish and left no result line of its own. */
export function endedView(i: { outcome: 'completed' | 'failed' | 'cancelled' | null; run: { outcome?: string; reason?: string } | null; blockedReason: string | null; declined: boolean; lang: Lang }): { view: ResultView; raw: string | null } | null {
  const { lang } = i;
  const outcome = i.outcome ?? i.run?.outcome ?? null;
  const interrupted = i.run?.outcome === 'interrupted' && i.outcome !== 'completed';
  const make = (kind: ResultKind, line: string, raw: string | null, headline = pick(lang, ...HEADLINES[kind])) => ({ view: { kind, tone: TONES[kind], headline, lines: [line], missing: [], files: [], deeds: [], next: null }, raw });
  if (interrupted) return make('not_done', pick(lang, 'The task was cut off before it finished. You can go on with it under Work.', 'Die Aufgabe wurde unterbrochen, bevor sie fertig war. Unter Work kannst du sie fortsetzen.'), i.run?.reason ?? null, pick(lang, 'Interrupted', 'Unterbrochen'));
  if (outcome === 'failed' && !i.declined) {
    const why = (i.blockedReason ?? i.run?.reason ?? '').trim();
    const partly = /^Partly done:\s*/.test(why);
    const plain = why.replace(/^Partly done:\s*/, '');
    const readable = lang === 'en' && plain.length > 0 && plain.length <= 160 && !TECHNICAL.test(plain);
    return make(partly ? 'partly' : 'not_done', readable ? plain.replace(/^[a-z]/, (c) => c.toUpperCase()) : pick(lang, 'Something went wrong on the way.', 'Unterwegs ist etwas schiefgegangen.'), readable || !why ? null : why);
  }
  if (outcome === 'cancelled') return make('stopped', pick(lang, 'What was already done stays.', 'Was schon erledigt war, bleibt.'), null);
  return null;
}

/** The result line as one spoken sentence (screen reader, voice). */
export function resultSpoken(v: ResultView, lang: Lang): string {
  return [`${v.headline}.`, ...v.lines.map((l) => (/[.!?]$/.test(l) ? l : `${l}.`)), v.missing.length ? `${pick(lang, 'Missing', 'Es fehlt')}: ${v.missing.join(', ')}.` : ''].filter(Boolean).join(' ');
}
