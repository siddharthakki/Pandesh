/**
 * What real work can teach: things that went wrong and were put right, as Core recorded them, in a turn that Core verified in the end.
 *
 *   - inside the turn: a call failed, and later the same call worked;
 *   - inside a job of several turns (a mission, or one item of long work: jobEvents): the same, across its attempts;
 *   - across turns: an earlier turn of the conversation failed or was only partly done on the same request.
 *
 * Core decides here that something happened. How it is said comes later, from the local model in a practice session
 * (academyPractice.ts), which is shown these events and nothing else.
 *
 *   - An event holds fixed sentences, tool names, parameter names and task words from TASK_WORDS, and of the error message only its plain
 *     working words (lessonWords.ts). No message of the person, reply, file name or value can reach the writer or the skill.
 *   - A refusal teaches nothing. A call that was declined, or was outside what Pandesh may do, is never compared with what came
 *     after it: a lesson from it would be a way around the refusal. Neither do lost connections and time limits, which say nothing
 *     about how the task was done.
 *   - When the records do not show what made the difference, there is no event.
 *
 * The result is a draft (practiceSkill.ts saveRecoveryLesson). It is never offered by itself: it waits for the exam, or for the person.
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { plainWords } from '../platform/skills/lessonWords';
import { generalizeRequest, type LessonEvent } from '../platform/skills/skillWorkflow';
import { tokens } from '../platform/skills/skillRuntime';
import { getTurnReceipt, type TurnReceipt } from './turnReceipt';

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
interface Call { tool: string; status: string; effect: string; params: string[]; key: string; error: CallError | null; text: string; at: string }

function callsOf(db: CoreDatabase, attemptId: string, /** A step of a job may be done by any one agent. */ inJob = false): Call[] | null {
  const rows = db.all<{ toolName: string; status: string; effect: string; argsJson: string; resultText: string | null; agentId: string | null; startedAt: string }>('SELECT toolName, status, effect, argsJson, resultText, agentId, startedAt FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [attemptId]);
  if (inJob ? new Set(rows.map((r) => r.agentId ?? 'chief')).size > 1 : rows.some((r) => r.agentId && r.agentId !== 'chief')) return null; // work shared between agents is not one way of working
  return rows.filter((r) => SAFE_NAME.test(r.toolName)).map((r) => {
    let params: string[] = [];
    try { const a = JSON.parse(r.argsJson) as unknown; if (a && typeof a === 'object' && !Array.isArray(a)) params = Object.keys(a).filter((k) => SAFE_NAME.test(k)).sort(); } catch { /* no names then */ }
    return { tool: r.toolName, status: r.status, effect: r.effect, params, key: `${r.toolName} ${r.argsJson}`, error: r.status === 'succeeded' ? null : callError(r.status, String(r.resultText ?? '')), text: String(r.resultText ?? ''), at: r.startedAt };
  });
}

/** Whose error messages the writer may see (their plain words): tools that work on local files. Never what a page, a mail or another service answered. */
const LOCAL_ERRORS = /^(?:read_file|list_directory|search_files|search_content|find_files|write_file|edit_file|apply_patch|move_file|copy_file|run_checks|calculate|create_office_document)$/;
interface Tools { helper: ReadonlySet<string>; /** Changing tools a lesson may tell Pandesh to use: never one that sends, deletes or acts outside files. */ safe: ReadonlySet<string> }

/** What put a failed call right: the calls that came between, or its other arguments. Null when the records do not show it. */
function explain(f: Call, before: readonly Call[], later: readonly Call[], tools: Tools, refusals: readonly string[] = []): LessonEvent | null {
  const what = TEACHES[f.error!]; if (!what || tools.helper.has(f.tool)) return null;
  const at = later.findIndex((c) => !c.error && c.tool === f.tool && (f.error !== 'check_failed' || c.key === f.key)); if (at < 0) return null; // it was done without: that says nothing about this call
  const worked = later[at]!;
  // Something was refused on the way from the failure to what worked: what worked may be a way around it.
  if (later.slice(0, at).some((c) => c.error === 'refused') || refusals.some((t) => t >= f.at && t <= worked.at)) return null;
  const step = later.slice(0, at).filter((c) => !c.error && !tools.helper.has(c.tool));
  const known = new Set(before.filter((c) => !c.error).map((c) => c.tool));
  const first = [...new Set(step.filter((c) => c.effect === 'read' && c.tool !== f.tool && !known.has(c.tool)).map((c) => c.tool))].slice(-2);
  const added = worked.params.filter((p) => !f.params.includes(p)); const dropped = f.params.filter((p) => !worked.params.includes(p));
  let fix: string | null = null; let how = '';
  if (f.error === 'check_failed') { if (step.some((c) => c.effect !== 'read')) { fix = 'Change what its message points to, then run the same check again until it passes.'; how = 'changed'; } }
  else if (first.length) { fix = `Call ${first.join(' and ')} before ${f.tool}, and take what it needs from there.`; how = first.join('+'); }
  else if (f.error === 'arguments' && (added.length || dropped.length)) { fix = `Call ${f.tool}${added.length ? ` with ${added.slice(0, 4).join(', ')}` : ''}${dropped.length ? `${added.length ? ' and' : ''} without ${dropped.slice(0, 4).join(', ')}` : ''}.`; how = `${added.join('+')}-${dropped.join('+')}`; }
  else if (worked.key !== f.key) { fix = 'It worked with other values: look up what it needs instead of guessing again.'; how = 'values'; }
  if (!fix) return null;
  const words = LOCAL_ERRORS.test(f.tool) ? plainWords(f.text, new Set([f.tool, ...f.params, ...worked.params])) : '';
  return { key: `${f.tool}:${f.error}:${how}`, mistake: `${f.tool} failed because ${what}.`, fix, ...(words ? { words } : {}) };
}
const refusedIn = (t: { calls: Call[]; receipt: TurnReceipt }): boolean => t.calls.some((c) => c.error === 'refused') || t.receipt.evidence.approvals.some((a) => a.status !== 'approved');
const once = (events: ReadonlyArray<LessonEvent | null>): LessonEvent[] => events.filter((e, i): e is LessonEvent => e !== null && events.findIndex((x) => x?.key === e.key) === i);

/** Calls that failed and worked later, most frequent first: in long work the mistake that keeps coming back is the one worth a line. */
function repairsIn(calls: readonly Call[], refusals: readonly string[], tools: Tools): LessonEvent[] {
  const all = calls.flatMap((c, i) => { const e = c.error && c.error !== 'refused' ? explain(c, calls.slice(0, i), calls.slice(i + 1), tools, refusals) : null; return e ? [e] : []; });
  const count = (key: string) => all.filter((e) => e.key === key).length;
  return once(all).map((e) => ({ e, n: count(e.key) })).sort((a, b) => b.n - a.n).map(({ e }) => e);
}
/** When a card of these attempts was not approved. */
function refusalTimes(db: CoreDatabase, attemptIds: readonly string[]): string[] {
  return attemptIds.flatMap((id) => db.all<{ at: string }>("SELECT requestedAt AS at FROM approvals WHERE attemptId = ? AND status NOT IN ('approved', 'pending')", [id]).map((r) => r.at));
}

/** One job of several attempts, in order. The caller vouches for its end: without a verified end there are no events, whatever worked on the way. */
export interface Job { attemptIds: readonly string[]; task: string; verified: boolean }
export function jobEvents(input: { db: CoreDatabase; job: Job } & Tools): Recovery | { none: string } {
  const { db, job } = input;
  if (!job.verified) return { none: 'the job did not end verified' };
  const calls: Call[] = [];
  for (const id of job.attemptIds) { const c = callsOf(db, id, true); if (!c) return { none: 'delegated work is not compared' }; calls.push(...c); }
  const events = repairsIn(calls, refusalTimes(db, job.attemptIds), input).slice(0, 6);
  if (!events.length) return { none: 'nothing went wrong and was put right in this job' };
  const tags = [...wordsOf(job.task)].filter((t) => TASK_WORDS.has(t)).slice(0, 8);
  return tags.length < 2 ? { none: 'the task has too few task words to recognise a later one by' } : { events, tags, attemptIds: [...job.attemptIds] };
}

/** What the records of a turn that went wrong and of a later one that did not say made the difference. */
export function compareTurns(bad: { calls: Call[]; receipt: TurnReceipt }, good: { calls: Call[]; receipt: TurnReceipt }, tools: Tools): { findings: LessonEvent[]; why: string } {
  const failed = bad.calls.filter((c) => c.error);
  const none = (why: string) => ({ findings: [], why });
  if (refusedIn(bad)) return none('something was refused in the earlier turn, and a refusal is not a thing to learn a way around');
  const goodOk = good.calls.filter((c) => !c.error && !tools.helper.has(c.tool)); const badOk = new Set(bad.calls.filter((c) => !c.error).map((c) => c.tool));
  const findings = once(failed.map((f) => explain(f, bad.calls.slice(0, bad.calls.indexOf(f)), good.calls, tools)));
  if (findings.length) return { findings, why: '' };
  if (failed.some((c) => c.error === 'technical')) return none('the earlier turn had a technical fault');
  // No call explains it: what did the result lack?
  const missing = bad.receipt.evidence.deliverables?.missing.length ?? 0;
  if (missing && !good.receipt.evidence.deliverables?.missing.length) return { findings: [{ key: 'result:missing_file', mistake: 'The task ended although a file that was asked for was missing.', fix: 'Before you answer, compare the list of files that were asked for with the files that were written, and write the missing ones.' }], why: '' };
  if (bad.receipt.dimensions.scope.result === 'exceeded') return { findings: [{ key: 'result:scope', mistake: 'It read or changed something the request did not name.', fix: 'Use only the files and folders that the request names.' }], why: '' };
  const changes = [...new Set(goodOk.filter((c) => tools.safe.has(c.tool)).map((c) => c.tool))].slice(0, 3);
  if (changes.length && !changes.some((t) => badOk.has(t)) && bad.calls.every((c) => c.effect === 'read')) return { findings: [{ key: `result:not_done:${changes.join('+')}`, mistake: 'It ended after looking things up, without the step that makes the result.', fix: `Do the step that makes the result (${changes.join(', ')}) before you answer.` }], why: '' };
  return none('the records do not show what made the difference');
}

const FAILED_STATES = new Set(['FAILED', 'PARTIAL', 'OUT_OF_SCOPE']);
/** Core's own record that a finished turn left something wrong. Without one, "the person came back to it" may just be more work. */
const contradicted = (r: TurnReceipt): boolean => r.dimensions.correctness.result === 'contradicted' || (r.evidence.deliverables?.missing.length ?? 0) > 0;
const LOOK_BACK = 5;
const LOOK_BACK_MS = 24 * 3_600_000;
export const SAME_REQUEST_OVERLAP = 0.6;

const wordsOf = (text: string): Set<string> => new Set(tokens(generalizeRequest(text).replace(/<[a-z]+>/g, ' ')));
const overlap = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => { const shared = [...a].filter((x) => b.has(x)).length; return shared ? shared / (a.size + b.size - shared) : 0; };
const filesOf = (r: TurnReceipt): Set<string> => new Set([...r.evidence.filesCreated, ...r.evidence.filesModified].map((f) => path.win32.normalize(f).toLowerCase()));

export interface Recovery { events: LessonEvent[]; tags: string[]; attemptIds: string[] }

/** What this verified turn, and an earlier one that went wrong on the same request, can teach. */
export function recoveryOf(input: { db: CoreDatabase; attemptId: string; requestText: string; receipt: TurnReceipt } & Tools): Recovery | { none: string } {
  if (input.receipt.state !== 'VERIFIED') return { none: 'this turn is not verified' };
  const calls = callsOf(input.db, input.attemptId); if (!calls) return { none: 'delegated work is not compared' };
  const here = repairsIn(calls, refusalTimes(input.db, [input.attemptId]), input); const before = earlierFailure(input, calls);
  const events = once([...here, ...('none' in before ? [] : before.findings)]).slice(0, 6);
  if (!events.length) return { none: 'none' in before ? before.none : 'the records do not show what made the difference' };
  // A correction ("no, with the totals") says less about the task than the request it corrects: words of both.
  const tags = [...new Set([...('none' in before ? [] : wordsOf(before.message)), ...wordsOf(input.requestText)])].filter((t) => TASK_WORDS.has(t)).slice(0, 8);
  if (tags.length < 2) return { none: 'the request has too few task words to recognise a later one by' };
  return { events, tags, attemptIds: ['none' in before ? null : before.attemptId, input.attemptId].filter((x): x is string => x !== null) };
}

/** The newest earlier turn of this conversation that went wrong on the same request, and what the verified one did differently. */
function earlierFailure(input: { db: CoreDatabase; attemptId: string; requestText: string; receipt: TurnReceipt } & Tools, calls: Call[]): { findings: LessonEvent[]; message: string; attemptId: string } | { none: string } {
  const { db, receipt } = input;
  const me = db.get<{ conversationId: string | null; requestId: string | null; judgedAt: string }>('SELECT conversationId, requestId, judgedAt FROM attempt_receipts WHERE attemptId = ?', [input.attemptId]);
  if (!me?.conversationId) return { none: 'no conversation' };
  const earlier = db.all<{ attemptId: string; requestId: string | null; judgedAt: string; message: string | null; broke: string | null }>(
    `SELECT r.attemptId, r.requestId, r.judgedAt, q.currentMessage AS message, a.failureReason AS broke FROM attempt_receipts r LEFT JOIN requests q ON q.id = r.requestId LEFT JOIN attempts a ON a.id = r.attemptId
     WHERE r.conversationId = ? AND r.attemptId != ? AND r.judgedAt <= ? ORDER BY r.judgedAt DESC LIMIT ?`, [me.conversationId, input.attemptId, me.judgedAt, LOOK_BACK]);
  const mine = wordsOf(input.requestText); const myFiles = filesOf(receipt);
  for (const e of earlier) {
    if (Date.parse(me.judgedAt) - Date.parse(e.judgedAt) > LOOK_BACK_MS) break;
    const bad = getTurnReceipt(db, e.attemptId); if (!bad) continue;
    const sameFile = [...filesOf(bad)].some((f) => myFiles.has(f));
    const same = (e.requestId !== null && e.requestId === me.requestId) || sameFile || overlap(mine, wordsOf(e.message ?? '')) >= SAME_REQUEST_OVERLAP;
    if (!same) continue;
    if (bad.state === 'VERIFIED') return { none: 'the same request was already verified before' };
    if (!FAILED_STATES.has(bad.state) && !contradicted(bad)) continue;
    if (e.broke) return { none: 'the earlier turn broke off for a technical reason' };
    const badCalls = callsOf(db, e.attemptId);
    if (!badCalls) return { none: 'delegated work is not compared' };
    const { findings, why } = compareTurns({ calls: badCalls, receipt: bad }, { calls, receipt }, input);
    if (!findings.length) return { none: why };
    return { findings, message: e.message ?? '', attemptId: e.attemptId };
  }
  return { none: 'nothing went wrong on this request before' };
}
