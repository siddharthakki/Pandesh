/**
 * Lessons from what went wrong: a turn that failed or was only partly done, followed in the same conversation by one that Core
 * verified for the same request. The difference between the two, as Core recorded it, is the lesson.
 *
 *   - No model is asked. Every sentence is one of the fixed ones below, filled with tool names, parameter names and task words from
 *     TASK_WORDS. No message, reply, tool output, file name or value can reach the skill.
 *   - A refusal teaches nothing. A call that was declined, or was outside what Pandesh may do, is never compared with what came
 *     after it: a lesson from it would be a way around the refusal. Neither do lost connections and time limits, which say nothing
 *     about how the task was done.
 *   - When the records do not show what made the difference, no lesson is written.
 *
 * The lesson is a draft (practiceSkill.ts saveRecoveryLesson). It is never offered by itself: it waits for the exam, or for the person.
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import type { Lesson } from '../platform/skills/practiceSkill';
import { generalizeRequest } from '../platform/skills/skillWorkflow';
import { tokens } from '../platform/skills/skillRuntime';
import { getTurnReceipt, type TurnReceipt } from './turnReceipt';

export type CallError = 'not_found' | 'arguments' | 'exists' | 'size' | 'refused' | 'technical' | 'unknown';
/** First match wins; refusals come first, so an error that is both ("not found or not allowed") counts as a refusal. */
const ERRORS: Array<[CallError, RegExp]> = [
  ['refused', /declin|denied|not approved|approval|expired|rejected|outside|not allowed|not permitted|permission|forbidden|unauthori[sz]ed|EACCES|EPERM|\brefus|blocked|policy|selected folder/i],
  ['technical', /ECONN|fetch failed|network|connection|offline|unreachable|socket|timed? ?out|timeout|took too long|cancel|abort/i],
  ['not_found', /not found|no such|does not exist|ENOENT|cannot find|could not find/i],
  ['exists', /already exists|EEXIST/i],
  ['size', /too (?:large|long|many|big)/i],
  ['arguments', /invalid|required|must be|missing (?:argument|parameter|field)|unknown (?:argument|parameter|field)|unsupported/i],
];
export function callError(status: string, text: string): CallError {
  if (status !== 'failed') return 'refused'; // cancelled, declined, expired
  return ERRORS.find(([, p]) => p.test(text))?.[0] ?? 'unknown';
}
const TEACHES: Partial<Record<CallError, string>> = {
  not_found: 'what it asked for was not there', arguments: 'its arguments were not accepted', exists: 'the target was already there', size: 'the input was too large',
};

/** The only words of a request that may be kept: kinds of work and things worked on. Never a name, whatever it looks like. */
export const TASK_WORDS: ReadonlySet<string> = new Set(tokens('analyse analyze analysis appointment archive backup balance branch budget calculate calendar category chart checklist combine compare comparison convert corrections costs csv currency customer customers dates deadline differences document documents draft duplicate duplicates event excel expenses export extract figures folders format formula gaps group images index inventory invoice invoices label link links list merge meeting minutes monthly move notes organise organize outline overview payments photos pictures plan presentation price prices product products profit project quarterly quotes ranking receipts reconcile reminder rename replace report results revenue review rows sales schedule sheet slides sort sorted split spreadsheet statement status summaries summarise summarize summary table tasks template text timeline totals total translate transactions update weekly word'));

const SAFE_NAME = /^[a-z][a-z0-9_]{1,39}$/i;
interface Call { tool: string; status: string; effect: string; params: string[]; key: string; error: CallError | null }

function callsOf(db: CoreDatabase, attemptId: string): Call[] | null {
  const rows = db.all<{ toolName: string; status: string; effect: string; argsJson: string; resultText: string | null; agentId: string | null }>('SELECT toolName, status, effect, argsJson, resultText, agentId FROM tool_execution_journal WHERE attemptId = ? ORDER BY seq ASC', [attemptId]);
  if (rows.some((r) => r.agentId && r.agentId !== 'chief')) return null; // another agent's work is not one way of working
  return rows.filter((r) => SAFE_NAME.test(r.toolName)).map((r) => {
    let params: string[] = [];
    try { const a = JSON.parse(r.argsJson) as unknown; if (a && typeof a === 'object' && !Array.isArray(a)) params = Object.keys(a).filter((k) => SAFE_NAME.test(k)).sort(); } catch { /* no names then */ }
    return { tool: r.toolName, status: r.status, effect: r.effect, params, key: `${r.toolName} ${r.argsJson}`, error: r.status === 'succeeded' ? null : callError(r.status, String(r.resultText ?? '')) };
  });
}

/** What the two records say made the difference: one line of what went wrong and one of what worked, per finding. */
export interface Finding { key: string; trap: string; step: string }

export function compareTurns(bad: { calls: Call[]; receipt: TurnReceipt }, good: { calls: Call[]; receipt: TurnReceipt }, tools: { helper: ReadonlySet<string>; /** Changing tools a lesson may tell Pandesh to use: never one that sends, deletes or acts outside files. */ safe: ReadonlySet<string> }): { findings: Finding[]; why: string } {
  const failed = bad.calls.filter((c) => c.error);
  const none = (why: string) => ({ findings: [], why });
  if (failed.some((c) => c.error === 'refused') || bad.receipt.evidence.approvals.some((a) => a.status !== 'approved')) return none('something was refused in the earlier turn, and a refusal is not a thing to learn a way around');
  const findings: Finding[] = [];
  const goodOk = good.calls.filter((c) => !c.error && !tools.helper.has(c.tool)); const badOk = new Set(bad.calls.filter((c) => !c.error).map((c) => c.tool));
  for (const f of failed) {
    const what = TEACHES[f.error!]; if (!what || tools.helper.has(f.tool) || findings.some((x) => x.key.startsWith(`${f.tool}:${f.error}:`))) continue;
    const at = goodOk.findIndex((c) => c.tool === f.tool); if (at < 0) continue; // the later turn did without it: that says nothing about this call
    const seenBefore = new Set(bad.calls.slice(0, bad.calls.indexOf(f)).filter((c) => !c.error).map((c) => c.tool));
    const first = [...new Set(goodOk.slice(0, at).filter((c) => c.effect === 'read' && c.tool !== f.tool && !seenBefore.has(c.tool)).map((c) => c.tool))].slice(-2);
    const added = goodOk[at]!.params.filter((p) => !f.params.includes(p)); const dropped = f.params.filter((p) => !goodOk[at]!.params.includes(p));
    const step = first.length ? `Call ${first.join(' and ')} before ${f.tool}, and take what it needs from there.`
      : f.error === 'arguments' && (added.length || dropped.length) ? `Call ${f.tool}${added.length ? ` with ${added.slice(0, 4).join(', ')}` : ''}${dropped.length ? `${added.length ? ' and' : ''} without ${dropped.slice(0, 4).join(', ')}` : ''}.` : null;
    if (step) findings.push({ key: `${f.tool}:${f.error}:${first.join('+') || `${added.join('+')}-${dropped.join('+')}`}`, trap: `${f.tool} failed because ${what}.`, step });
  }
  if (findings.length) return { findings: findings.slice(0, 3), why: '' };
  if (failed.some((c) => c.error === 'technical')) return none('the earlier turn had a technical fault');
  // No call explains it: what did the result lack?
  const missing = bad.receipt.evidence.deliverables?.missing.length ?? 0;
  if (missing && !good.receipt.evidence.deliverables?.missing.length) return { findings: [{ key: 'result:missing_file', trap: 'The task ended although a file that was asked for was missing.', step: 'Before you answer, compare the list of files that were asked for with the files that were written, and write the missing ones.' }], why: '' };
  if (bad.receipt.dimensions.scope.result === 'exceeded') return { findings: [{ key: 'result:scope', trap: 'It read or changed something the request did not name.', step: 'Use only the files and folders that the request names.' }], why: '' };
  const changes = [...new Set(goodOk.filter((c) => tools.safe.has(c.tool)).map((c) => c.tool))].slice(0, 3);
  if (changes.length && !changes.some((t) => badOk.has(t)) && bad.calls.every((c) => c.effect === 'read')) return { findings: [{ key: `result:not_done:${changes.join('+')}`, trap: 'It ended after looking things up, without the step that makes the result.', step: `Do the step that makes the result (${changes.join(', ')}) before you answer.` }], why: '' };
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

export interface Recovery { lesson: Lesson; tags: string[]; key: string; failedAttemptId: string }

/** The newest earlier turn of this conversation that went wrong on the same request, and what the verified one did differently. */
export function recoveryOf(input: { db: CoreDatabase; attemptId: string; requestText: string; receipt: TurnReceipt; helper: ReadonlySet<string>; safe: ReadonlySet<string> }): Recovery | { none: string } {
  const { db, receipt } = input;
  if (receipt.state !== 'VERIFIED') return { none: 'this turn is not verified' };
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
    const badCalls = callsOf(db, e.attemptId); const goodCalls = callsOf(db, input.attemptId);
    if (!badCalls || !goodCalls) return { none: 'delegated work is not compared' };
    const { findings, why } = compareTurns({ calls: badCalls, receipt: bad }, { calls: goodCalls, receipt }, input);
    if (!findings.length) return { none: why };
    // A correction ("no, with the totals") says less about the task than the request it corrects: words of both.
    const tags = [...new Set([...wordsOf(e.message ?? ''), ...mine])].filter((t) => TASK_WORDS.has(t)).slice(0, 8);
    if (tags.length < 2) return { none: 'the request has too few task words to recognise a later one by' };
    return {
      failedAttemptId: e.attemptId, tags, key: findings.map((f) => f.key).join('|'),
      lesson: { title: tags.slice(0, 4).join(' '), appliesWhen: [`a task about ${tags.join(', ')}`], excludes: [], steps: findings.map((f) => f.step), traps: findings.map((f) => f.trap) },
    };
  }
  return { none: 'nothing went wrong on this request before' };
}
