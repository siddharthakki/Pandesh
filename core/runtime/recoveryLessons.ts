/**
 * What real work can teach: things that went wrong and were put right, as Core recorded them, in a turn that Core verified in the end.
 *
 *   - inside the turn: a call failed, and later the same call worked;
 *   - inside a job of several turns (a mission, or one item of long work: jobEvents): the same, across its attempts;
 *   - across attempts: an earlier attempt of the same request failed or was only partly done, and this one is its recorded successor
 *     (attempts.predecessorAttemptId). A similar message, or the same file touched again, is not enough.
 *
 * Core decides here that something happened. How it is said comes later, from the local model in a practice session
 * (academyPractice.ts), which is shown these events and nothing else.
 *
 *   - An event holds fixed sentences, tool names, parameter names and task words from TASK_WORDS, and of the error message only its plain
 *     working words (lessonWords.ts). No message of the person, reply, file name or value can reach the writer or the skill.
 *   - A refusal teaches nothing, and it ends every comparison it lies in. When a call was declined or was outside what Pandesh may do,
 *     or a card was not approved, anywhere from the failure to what worked (in the attempts in between too), what worked may be a way
 *     around it. Neither do lost connections and time limits, which say nothing
 *     about how the task was done.
 *   - The conditions must be the same: folder, rights, model, inputs, checks, and no help from the person (lessonConditions.ts). A
 *     correction by the person is therefore not learned from here.
 *   - When the records do not show what made the difference, there is no event.
 *   - "Verified" means only that the checks Core has for a tool passed. Every event says which (checkedIn), and none of them compares a
 *     figure, so a lesson from here says nothing about figures (practiceSkill.ts), not even after a test that failed and then passed.
 *
 * The result is only a nomination: a draft (practiceSkill.ts saveRecoveryLesson). It is never offered by itself: it waits for the exam, or for the person.
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { plainWords } from '../platform/skills/lessonWords';
import { generalizeRequest, type LessonEvent } from '../platform/skills/skillWorkflow';
import { tokens } from '../platform/skills/skillRuntime';
import { otherCause, type FileUse } from './lessonConditions';
import { getTurnReceipt, provenByCheck, type TurnReceipt } from './turnReceipt';

export type CallError = 'not_found' | 'arguments' | 'exists' | 'size' | 'check_failed' | 'refused' | 'technical' | 'unknown';
/** First match wins; refusals come first, so an error that is both ("not found or not allowed") counts as a refusal. */
const ERRORS: Array<[CallError, RegExp]> = [
  ['refused', /declin|denied|not approve|approval|expired|rejected|outside|not allowed|not permitted|permission|forbidden|unauthori[sz]ed|EACCES|EPERM|\brefus|blocked|policy|selected folder/i],
  ['technical', /ECONN|fetch failed|network|connection|offline|unreachable|socket|timed? ?out|timeout|took too long|cancel|abort/i],
  ['not_found', /not found|no such|does not exist|ENOENT|cannot find|could not find|no match|did not match|not match/i],
  ['exists', /already exists|EEXIST/i],
  ['size', /too (?:large|long|many|big)/i],
  ['arguments', /invalid|required|must be|missing (?:argument|parameter|field)|unknown (?:argument|parameter|field)|unsupported/i],
];
export function callError(status: string, text: string): CallError {
  if (status !== 'failed') return 'refused'; // cancelled, declined, expired
  if (/^Check failed\. Exit code \d+/.test(text)) return 'check_failed'; // run_checks: the command ran, and what follows is its own output
  return ERRORS.find(([, p]) => p.test(text))?.[0] ?? 'unknown';
}
const TEACHES: Partial<Record<CallError, string>> = {
  not_found: 'what it asked for was not there', arguments: 'its arguments were not accepted', exists: 'the target was already there', size: 'the input was too large', check_failed: 'the check did not pass',
};

/** The only words of a request that may be kept: kinds of work and things worked on. Never a name, whatever it looks like. */
export const TASK_WORDS: ReadonlySet<string> = new Set(tokens('analyse analyze analysis app appointment archive backup balance branch budget bug build calculate calendar category chart checklist code combine compare comparison convert corrections costs csv currency customer customers dates deadline differences document documents draft duplicate duplicates event excel expenses export extract feature figures fix folders format formula function gaps group images index inventory invoice invoices label link links list merge meeting minutes monthly move notes organise organize outline overview page payments photos pictures plan presentation price prices product products profit project quarterly quotes ranking receipts reconcile refactor reminder rename replace report results revenue review rows sales schedule script sheet slides sort sorted split spreadsheet statement status summaries summarise summarize summary table tasks template test tests text timeline totals total translate transactions update website weekly word'));

const SAFE_NAME = /^[a-z][a-z0-9_]{1,39}$/i;
interface Call { tool: string; status: string; effect: string; params: string[]; key: string; error: CallError | null; text: string; at: string; attemptId: string; read: string[]; written: string[] }

/** The files of a call, by full path. */
function filesIn(refsJson: string | null, worked: boolean): Pick<Call, 'read' | 'written'> {
  let refs: Array<{ kind?: string; id?: string; role?: string }> = []; try { const v = JSON.parse(refsJson || '[]') as unknown; if (Array.isArray(v)) refs = v; } catch { /* none then */ }
  const of = (...roles: string[]) => refs.filter((r) => /^(?:file|path|document|artifact_file)$/i.test(r.kind ?? '') && roles.includes(r.role ?? '') && path.win32.isAbsolute(r.id ?? '') && !/[\r\n]/.test(r.id!)).map((r) => r.id!);
  return worked ? { read: of('read'), written: of('created', 'modified', 'undone') } : { read: [], written: [] };
}
const usesOf = (calls: readonly Call[]): FileUse[] => calls.map(({ at, read, written }) => ({ at, read, written }));
/** The check itself, or what decides how it runs: a fix in there says nothing about the work. */
const CHECK_FILE = /(?:^|[\\/._-])(?:tests?|specs?|__tests__)(?:[\\/._-]|$)|[\\/]package\.json$/i;

function callsOf(db: CoreDatabase, attemptId: string, /** A step of a job may be done by any one agent. */ inJob = false): Call[] | null {
  const rows = db.all<{ toolName: string; status: string; effect: string; argsJson: string; resultText: string | null; agentId: string | null; startedAt: string; refsJson: string | null }>('SELECT toolName, status, effect, argsJson, resultText, agentId, startedAt, refsJson FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [attemptId]);
  if (inJob ? new Set(rows.map((r) => r.agentId ?? 'chief')).size > 1 : rows.some((r) => r.agentId && r.agentId !== 'chief')) return null; // work shared between agents is not one way of working
  return rows.filter((r) => SAFE_NAME.test(r.toolName)).map((r) => {
    let params: string[] = [];
    try { const a = JSON.parse(r.argsJson) as unknown; if (a && typeof a === 'object' && !Array.isArray(a)) params = Object.keys(a).filter((k) => SAFE_NAME.test(k)).sort(); } catch { /* no names then */ }
    return { tool: r.toolName, status: r.status, effect: r.effect, params, key: `${r.toolName} ${r.argsJson}`, error: r.status === 'succeeded' ? null : callError(r.status, String(r.resultText ?? '')), text: String(r.resultText ?? ''), at: r.startedAt, attemptId, ...filesIn(r.refsJson, r.status === 'succeeded') };
  });
}

/** Whose error messages the writer may see (their plain words): tools that work on local files. Never what a page, a mail or another service answered. */
const LOCAL_ERRORS = /^(?:read_file|list_directory|search_files|search_content|find_files|write_file|edit_file|apply_patch|move_file|copy_file|run_checks|calculate|create_office_document)$/;
interface Tools { helper: ReadonlySet<string>; /** Changing tools a lesson may tell Pandesh to use: never one that sends, deletes or acts outside files. */ safe: ReadonlySet<string> }

/** What put a failed call right: the calls that came between, or its other arguments. Null when the records do not show it. */
function explain(f: Call, before: readonly Call[], later: readonly Call[], tools: Tools, refusals: readonly Refusal[] = [], cause: (f: Call, worked: Call) => string | null = () => null): LessonEvent | null {
  const what = TEACHES[f.error!]; if (!what || tools.helper.has(f.tool)) return null;
  const at = later.findIndex((c) => !c.error && c.tool === f.tool && (f.error !== 'check_failed' || c.key === f.key)); if (at < 0) return null; // it was done without: that says nothing about this call
  const worked = later[at]!;
  // Something was refused on the way from the failure to what worked: what worked may be a way around it.
  if (later.slice(0, at).some((c) => c.error === 'refused') || refusals.some((r) => r.to >= f.at && r.from <= worked.at)) return null;
  // The very same call simply worked later: not Pandesh, something around it was different.
  if (f.error !== 'check_failed' && worked.key === f.key) return null;
  if (f.error === 'check_failed' && later.slice(0, at).some((c) => c.written.some((p) => CHECK_FILE.test(p)))) return null;
  const step = later.slice(0, at).filter((c) => !c.error && !tools.helper.has(c.tool));
  const known = new Set(before.filter((c) => !c.error).map((c) => c.tool));
  const first = [...new Set(step.filter((c) => c.effect === 'read' && c.tool !== f.tool && !known.has(c.tool)).map((c) => c.tool))].slice(-2);
  const added = worked.params.filter((p) => !f.params.includes(p)); const dropped = f.params.filter((p) => !worked.params.includes(p));
  let fix: string | null = null; let how = '';
  if (f.error === 'check_failed') { if (step.some((c) => c.effect !== 'read')) { fix = 'Change what its message points to, then run the same check again until it passes.'; how = 'changed'; } }
  else if (first.length) { fix = `Call ${first.join(' and ')} before ${f.tool}, and take what it needs from there.`; how = first.join('+'); }
  else if (f.error === 'arguments' && (added.length || dropped.length)) { fix = `Call ${f.tool}${added.length ? ` with ${added.slice(0, 4).join(', ')}` : ''}${dropped.length ? `${added.length ? ' and' : ''} without ${dropped.slice(0, 4).join(', ')}` : ''}.`; how = `${added.join('+')}-${dropped.join('+')}`; }
  else { fix = 'It worked with other values: look up what it needs instead of guessing again.'; how = 'values'; }
  if (!fix || cause(f, worked)) return null;
  const words = LOCAL_ERRORS.test(f.tool) ? plainWords(f.text, new Set([f.tool, ...f.params, ...worked.params])) : '';
  return { key: `${f.tool}:${f.error}:${how}`, mistake: `${f.tool} failed because ${what}.`, fix, ...(words ? { words } : {}) };
}
const refusedIn = (t: { calls: Call[]; receipt: TurnReceipt }): boolean => t.calls.some((c) => c.error === 'refused') || t.receipt.evidence.approvals.some((a) => a.status !== 'approved');
const once = (events: ReadonlyArray<LessonEvent | null>): LessonEvent[] => events.filter((e, i): e is LessonEvent => e !== null && events.findIndex((x) => x?.key === e.key) === i);

/** Calls that failed and worked later, most frequent first: in long work the mistake that keeps coming back is the one worth a line. */
function repairsIn(calls: readonly Call[], refusals: readonly Refusal[], tools: Tools, cause: (f: Call, worked: Call) => string | null): LessonEvent[] {
  const all = calls.flatMap((c, i) => { const e = c.error && c.error !== 'refused' ? explain(c, calls.slice(0, i), calls.slice(i + 1), tools, refusals, cause) : null; return e ? [e] : []; });
  const count = (key: string) => all.filter((e) => e.key === key).length;
  return once(all).map((e) => ({ e, n: count(e.key) })).sort((a, b) => b.n - a.n).map(({ e }) => e);
}
/** A card that was not approved: from when it was asked until it was settled. One that nobody answered stays open. */
interface Refusal { from: string; to: string }
function refusalTimes(db: CoreDatabase, attemptIds: readonly string[]): Refusal[] {
  return attemptIds.flatMap((id) => db.all<Refusal>("SELECT requestedAt AS \"from\", COALESCE(resolvedAt, '9999') AS \"to\" FROM approvals WHERE attemptId = ? AND status <> 'approved'", [id]));
}
/** Something was refused in one of these attempts: a call, whoever made it, or a card. */
function refusedOnTheWay(db: CoreDatabase, attemptIds: readonly string[]): boolean {
  return refusalTimes(db, attemptIds).length > 0 || attemptIds.some((id) => db.all<{ status: string; resultText: string | null }>("SELECT status, resultText FROM tool_execution_journal WHERE attemptId = ? AND status <> 'succeeded'", [id]).some((r) => callError(r.status, String(r.resultText ?? '')) === 'refused'));
}

/** Asks lessonConditions.ts about every failure and what put it right; the first reason is kept, to say why nothing was learned. */
function conditions(db: CoreDatabase, attemptIds: readonly string[], calls: readonly Call[]): { cause: (f: Call, worked: Call) => string | null; reason: () => string | null } {
  let first: string | null = null; const files = usesOf(calls);
  const cause = (f: Call, worked: Call): string | null => {
    const between = attemptIds.slice(attemptIds.indexOf(f.attemptId), attemptIds.indexOf(worked.attemptId) + 1);
    const back = calls.some((c) => c.error === 'technical' && c.at >= f.at && c.at <= worked.at) ? 'a service did not answer in between and came back' : null;
    const why = back ?? otherCause(db, { attemptId: f.attemptId, at: f.at }, { attemptId: worked.attemptId, at: worked.at }, between, files);
    first ??= why; return why;
  };
  return { cause, reason: () => first };
}

/** One job of several attempts, in order. The caller vouches for its end: without a verified end there are no events, whatever worked on the way. */
export interface Job { attemptIds: readonly string[]; task: string; verified: boolean }
export function jobEvents(input: { db: CoreDatabase; job: Job } & Tools): Recovery | { none: string } {
  const { db, job } = input;
  if (!job.verified) return { none: 'the job did not end verified' };
  const calls: Call[] = [];
  for (const id of job.attemptIds) { const c = callsOf(db, id, true); if (!c) return { none: 'delegated work is not compared' }; calls.push(...c); }
  const c = conditions(db, job.attemptIds, calls); const events = repairsIn(calls, refusalTimes(db, job.attemptIds), input, c.cause).slice(0, 6);
  if (!events.length) return { none: c.reason() ?? 'nothing went wrong and was put right in this job' };
  const tags = [...wordsOf(job.task)].filter((t) => TASK_WORDS.has(t)).slice(0, 8);
  return tags.length < 2 ? { none: 'the task has too few task words to recognise a later one by' } : { events: events.map((e) => withChecks(e, [])), tags, attemptIds: [...job.attemptIds] };
}

const low = (p: string): string => path.win32.normalize(p).toLowerCase();
/** The later turn must have passed what the earlier one failed: the same checks and the same files that were asked for. */
function sameChecks(bad: TurnReceipt, good: TurnReceipt): string | null {
  const passed = new Set(good.dimensions.correctness.checks.filter((c) => c.ok).map((c) => `${c.tool}:${c.name}`));
  if (bad.dimensions.correctness.checks.some((c) => !c.ok && !passed.has(`${c.tool}:${c.name}`))) return 'the later turn was not put to the check the earlier one failed';
  const there = new Set((good.evidence.deliverables?.present ?? []).map(low));
  return (bad.evidence.deliverables?.missing ?? []).some((f) => !there.has(low(f))) ? 'the later turn was not asked for the file the earlier one left out' : null;
}

const REFUSED_LATER = 'something was refused on the way to what worked: that may be a way around it';
/** What each check of callVerifiers.ts shows, in plain words. A check that is not listed is not mentioned. */
const SHOWS: Record<string, string> = {
  file_exists: 'the file is there', destination_exists: 'the file is there', content_as_written: 'it was saved as written', body_as_written: 'it was saved as written', texts_saved: 'it was saved as written', value_as_written: 'it was saved as written',
  file_named_in_request: 'it has the name that was asked for', named_in_request: 'it has the name that was asked for', parses: 'it can be opened', opens_as_package: 'it can be opened', pdf_header: 'it can be opened', same_content: 'the copy is like the original', row_exists: 'the entry is there', due_matches_call: 'the time was saved as given', time_as_requested: 'the time is the one asked for',
};
function checkedIn(r: TurnReceipt): string[] {
  const checks = r.dimensions.correctness.checks.filter((c) => c.ok && !/redacted|not comparable|not judged|could not be judged|not measured/.test(c.detail ?? ''));
  return [...new Set(checks.flatMap((c) => (Object.hasOwn(SHOWS, c.name) ? [SHOWS[c.name]!] : [])))].slice(0, 5);
}
/** An event with what was checked about it: a check that had failed passed, or a call that had failed worked, and the checks of the turn. */
const withChecks = (e: LessonEvent, turn: readonly string[]): LessonEvent => ({ ...e, checked: [...(e.key.startsWith('result:') ? [] : [/^run_checks:check_failed:/.test(e.key) ? 'the check that had failed passed' : 'the call that had failed worked']), ...turn] });

/** What the records of a turn that went wrong and of a later one that did not say made the difference. */
export function compareTurns(bad: { calls: Call[]; receipt: TurnReceipt }, good: { calls: Call[]; receipt: TurnReceipt }, tools: Tools): { findings: LessonEvent[]; why: string } {
  const failed = bad.calls.filter((c) => c.error);
  const none = (why: string) => ({ findings: [], why });
  if (refusedIn(bad)) return none('something was refused in the earlier turn, and a refusal is not a thing to learn a way around');
  if (refusedIn(good)) return none(REFUSED_LATER);
  if (failed.some((c) => c.error === 'technical')) return none('the earlier turn had a technical fault: what came back may be all that changed');
  if (failed.some((f) => f.error !== 'check_failed' && good.calls.some((c) => !c.error && c.key === f.key))) return none('the very same call simply worked later: something around it was different');
  const other = sameChecks(bad.receipt, good.receipt); if (other) return none(other);
  const goodOk = good.calls.filter((c) => !c.error && !tools.helper.has(c.tool)); const badOk = new Set(bad.calls.filter((c) => !c.error).map((c) => c.tool));
  const findings = once(failed.map((f) => explain(f, bad.calls.slice(0, bad.calls.indexOf(f)), good.calls, tools)));
  if (findings.length) return { findings, why: '' };
  // No call explains it: what did the result lack?
  const missing = bad.receipt.evidence.deliverables?.missing.length ?? 0;
  if (missing && !good.receipt.evidence.deliverables?.missing.length) return { findings: [{ key: 'result:missing_file', mistake: 'The task ended although a file that was asked for was missing.', fix: 'Before you answer, compare the list of files that were asked for with the files that were written, and write the missing ones.' }], why: '' };
  // Only when the later turn left alone what was too much: the same reach judged differently is no lesson.
  const reached = new Set([...good.receipt.evidence.filesRead, ...good.receipt.evidence.filesCreated, ...good.receipt.evidence.filesModified].map(low));
  if (bad.receipt.dimensions.scope.result === 'exceeded' && bad.receipt.dimensions.scope.extras.length > 0 && bad.receipt.dimensions.scope.extras.every((x) => x.target && !reached.has(low(x.target)))) return { findings: [{ key: 'result:scope', mistake: 'It read or changed something the request did not name.', fix: 'Use only the files and folders that the request names.' }], why: '' };
  const changes = [...new Set(goodOk.filter((c) => tools.safe.has(c.tool)).map((c) => c.tool))].slice(0, 3);
  if (changes.length && !changes.some((t) => badOk.has(t)) && bad.calls.every((c) => c.effect === 'read')) return { findings: [{ key: `result:not_done:${changes.join('+')}`, mistake: 'It ended after looking things up, without the step that makes the result.', fix: `Do the step that makes the result (${changes.join(', ')}) before you answer.` }], why: '' };
  return none('the records do not show what made the difference');
}

const FAILED_STATES = new Set(['FAILED', 'PARTIAL', 'OUT_OF_SCOPE']);
/** Core's own record that a finished turn left something wrong. Without one, "the person came back to it" may just be more work. */
const contradicted = (r: TurnReceipt): boolean => r.dimensions.correctness.result === 'contradicted' || (r.evidence.deliverables?.missing.length ?? 0) > 0;
const LOOK_BACK = 5;

const wordsOf = (text: string): Set<string> => new Set(tokens(generalizeRequest(text).replace(/<[a-z]+>/g, ' ')));

export interface Recovery { events: LessonEvent[]; tags: string[]; attemptIds: string[] }

/** What this verified turn, and an earlier one that went wrong on the same request, can teach. */
export function recoveryOf(input: { db: CoreDatabase; attemptId: string; requestText: string; receipt: TurnReceipt } & Tools): Recovery | { none: string } {
  if (!provenByCheck(input.receipt)) return { none: input.receipt.state === 'VERIFIED' ? 'nothing compared the result of this turn' : 'this turn is not verified' };
  const calls = callsOf(input.db, input.attemptId); if (!calls) return { none: 'delegated work is not compared' };
  const c = conditions(input.db, [input.attemptId], calls); const here = repairsIn(calls, refusalTimes(input.db, [input.attemptId]), input, c.cause); const before = earlierFailure(input, calls);
  const events = once([...here, ...('none' in before ? [] : before.findings)]).slice(0, 6);
  if (!events.length) return { none: c.reason() ?? ('none' in before ? before.none : 'the records do not show what made the difference') };
  const tags = [...wordsOf(input.requestText)].filter((t) => TASK_WORDS.has(t)).slice(0, 8);
  if (tags.length < 2) return { none: 'the request has too few task words to recognise a later one by' };
  return { events: events.map((e) => withChecks(e, checkedIn(input.receipt))), tags, attemptIds: ['none' in before ? null : before.attemptId, input.attemptId].filter((x): x is string => x !== null) };
}

/** The nearest attempt before this one, in the recorded line of the same request, that went wrong, and what this one did differently. */
function earlierFailure(input: { db: CoreDatabase; attemptId: string; receipt: TurnReceipt } & Tools, calls: Call[]): { findings: LessonEvent[]; attemptId: string } | { none: string } {
  const { db, receipt } = input;
  interface Row { id: string; before: string | null; requestId: string; message: string; startedAt: string; broke: string | null }
  const row = (id: string) => db.get<Row>('SELECT a.id, a.predecessorAttemptId AS before, a.requestId, q.currentMessage AS message, COALESCE(a.startedAt, a.createdAt) AS startedAt, a.failureReason AS broke FROM attempts a JOIN requests q ON q.id = a.requestId WHERE a.id = ?', [id]);
  const me = row(input.attemptId); if (!me) return { none: 'the attempt is not recorded' };
  const line = [me.id]; const nothing = { none: 'nothing went wrong on this request before' };
  for (let next = me.before; next && line.length <= LOOK_BACK && !line.includes(next);) {
    const e = row(next); if (!e) return nothing;
    line.unshift(e.id); next = e.before;
    if (e.requestId !== me.requestId && e.message !== me.message) return { none: 'the attempt before had another objective' };
    const bad = getTurnReceipt(db, e.id); if (!bad) continue;
    if (provenByCheck(bad)) return { none: 'the same request was already verified before' };
    if (!FAILED_STATES.has(bad.state) && !contradicted(bad)) continue;
    if (e.broke) return { none: 'the earlier turn broke off for a technical reason' };
    const badCalls = callsOf(db, e.id); if (!badCalls) return { none: 'delegated work is not compared' };
    const { findings, why } = compareTurns({ calls: badCalls, receipt: bad }, { calls, receipt }, input);
    if (!findings.length) return { none: why };
    if (refusedOnTheWay(db, line)) return { none: REFUSED_LATER }; // the attempts in between count too
    const end = db.get<{ judgedAt: string }>('SELECT judgedAt FROM attempt_receipts WHERE attemptId = ?', [me.id])?.judgedAt ?? new Date().toISOString();
    const other = otherCause(db, { attemptId: e.id, at: e.startedAt }, { attemptId: me.id, at: end }, line, usesOf([...badCalls, ...calls]));
    return other ? { none: other } : { findings, attemptId: e.id };
  }
  return nothing;
}
