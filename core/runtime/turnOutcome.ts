import { classifyEffect } from '../domain/toolJournal';
/**
 * What actually happened in a turn — decided from evidence, not from the
 * model's own claim that it finished.
 *
 * The defect this fixes: a turn that asked for something to be *done* ended
 * by saying "done", and Core recorded the final verification as passed and
 * the attempt as completed. A declined approval, a missing permission, a
 * connector that was not connected — all of them produced a green result,
 * because the only witness was the model's own sentence.
 *
 * The rule this module applies is narrow and defensible:
 *
 *   - A *consequential* action (one that changes something outside the
 *     conversation) is verified only when the tool itself says it succeeded.
 *   - A read-only action is never a reason to fail a turn: a model that could
 *     not read a file and said so plainly has done its job.
 *   - A turn with no tool call at all is a conversation, not a task, and is
 *     reported as such.
 *
 * The verdict is derived from the tool results Core already recorded. It never
 * re-runs anything and never trusts the reply text.
 */

export interface TurnToolCall {
  tool: string;
  status?: string;
  result?: unknown;
}

export type TurnOutcomeVerdict =
  /** A consequential action ran and the tool said it succeeded. */
  | 'verified'
  /** A consequential action was refused: nothing happened at all. */
  | 'unverified'
  /** A consequential action ran and returned a failure result. */
  | 'attempted_failed'
  /** Some of what the request asked for exists and some does not (deliverable ledger, M1). */
  | 'partial'
  /** The turn only read, or only talked. Nothing to verify. */
  | 'conversational';

export interface TurnOutcome {
  verdict: TurnOutcomeVerdict;
  /** Plain words for the reason, ready to be shown to the operator. */
  reason: string;
  /** The consequential tools that ran and reported success. */
  performed: string[];
  /** The consequential tools that were refused: nothing happened. */
  refused: string[];
  /** The consequential tools that ran and returned a failure result. */
  failed: string[];
}

/**
 * The Pi surface's tools that change something outside the conversation.
 *
 * A tool is consequential when calling it can be observed by the world:
 * a file written, a command run, a draft created, an event changed, a
 * promise recorded, a memory stored, a file shared. Read-only tools are
 * deliberately absent — their failure is information, not a broken task.
 */
export const CONSEQUENTIAL_PI_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  // A declined rename or an app that did not start is a refused action, not a conversation.
  'move_file',
  'copy_file',
  'pdf_merge',
  'pdf_extract_pages',
  'pdf_annotate',
  'open_app',
  'run_command',
  // Pi's own shell tool and printer: a declined deletion or print is a refused action, not a conversation.
  'run_checks',
  'print_test_page',
  'propose_file_change',
  'propose_text_edit',
  'gmail_create_draft',
  'gmail_send_draft',
  'gmail_apply_plan',
  'gmail_undo_plan',
  'calendar_draft_event',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'create_reminder',
  'create_note',
  'update_note',
  'delete_note',
  'create_commitment',
  'update_commitment',
  'memory_remember',
  'memory_forget',
  'memory_correct',
  'memory_learning_policy',
  'memory_resolve_contradiction',
  'schedule_task',
  'cancel_scheduled_task',
  'send_to_phone',
  'delegate_to_opencode',
  'delegate_to_coding_agent',
  'delegate_to_agent',
  'create_project',
  'dev_stories_dispatch',
  'dev_story_approve_review',
  // Sending a web form is the browser's one outward action; a declined send must never read as "submitted".
  'browser_submit',
]);

/**
 * The list above names tools by hand, so a tool added later (or one it forgot, such as dismiss_reminder: P0 test 10,
 * "Dismiss that reminder" failed and the reply "Done — all taken care of." stood) was judged as conversation. A tool the
 * journal classifies as creating, changing or undoing something is consequential too.
 */
export function isConsequentialTool(toolName: string): boolean {
  if (CONSEQUENTIAL_PI_TOOLS.has(toolName)) return true;
  const effect = classifyEffect(toolName);
  return effect === 'created' || effect === 'modified' || effect === 'undone';
}

/**
 * The words Core's own tools use when an action did not happen at all.
 *
 * A refusal is different from a failure. A refused action left the world
 * untouched: the approval was declined, the service was not connected, the
 * permission was not granted. A failed action *ran* and returned a bad
 * result — a build that does not compile is a finding, not a non-action, and
 * the turn that reports it has done its job.
 *
 * Every governed tool reports refusal in these terms, so the check needs no
 * per-tool special case.
 */
export const REFUSED_PATTERN =
  /\b(NOT DONE|NOT AVAILABLE|declined|denied|rejected|refused|not granted|has not been granted|not connected|is not connected|nothing was done|nothing was written|no action was taken|was not sent|did not happen|did not approve|approval is still|awaiting approval)\b|^Not run:/im;

interface ToolResultShape {
  isError?: boolean;
  content?: Array<{ type?: string; text?: string }>;
}

function resultText(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const content = (result as ToolResultShape).content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n');
}

/**
 * Decides what happened in a turn.
 *
 * `calls` is the tool ledger Core already keeps for the turn. The ledger
 * holds a 'running' entry when a call starts and a 'completed' entry when it
 * finishes, so a call that finished is judged by its completed entry — only
 * a call that started and never finished counts as refused, because an action
 * that never reported success never happened.
 */
/** Tools that keep Core's own records. A refusal or failure of one still counts; its success is not an action. */
const BOOKKEEPING_TOOL = /^(?:update_task_outcome|request_tools)$/;

export function evaluateTurnOutcome(calls: readonly TurnToolCall[]): TurnOutcome {
  const performed: string[] = [];
  const refused: string[] = [];
  const failed: string[] = [];

  // The last completed entry per tool is the authoritative outcome; a tool
  // that only ever has a 'running' entry was interrupted mid-call.
  const completed = new Map<string, TurnToolCall>();
  const started = new Set<string>();
  for (const call of calls) {
    if (!isConsequentialTool(call.tool)) continue;
    if (call.status === 'running') {
      started.add(call.tool);
      continue;
    }
    completed.set(call.tool, call);
  }

  for (const [tool, call] of completed) {
    const full = resultText(call.result);
    const errored = Boolean((call.result as ToolResultShape | undefined)?.isError);
    // A refusal is what a tool says about itself: its first line, or the text of an error result. The rest of a result
    // is its output — a hand-off's report (live revenue run 2026-11-09: a completed offer was judged "did not happen"),
    // a test run, a file name — which may legitimately say "declined", "refused" or "denied" about its subject (Build 161
    // audit: a passing test run that printed "connection refused" was reported as refused). A result that declares its
    // own success is performed.
    const declaredSuccess = !errored && (call.result as { details?: { success?: unknown } } | undefined)?.details?.success === true;
    const text = tool === 'delegate_to_agent' || !errored ? full.split('\n')[0] : full;
    if (!declaredSuccess && !(tool === 'write_file' && /^UNCHANGED:/i.test(text.trim())) && REFUSED_PATTERN.test(text)) {
      if (!refused.includes(tool)) refused.push(tool);
    } else if (errored) {
      if (!failed.includes(tool)) failed.push(tool);
    } else if (BOOKKEEPING_TOOL.test(tool)) {
      // Writing "in progress" into the task record, or asking for more tools, changed nothing the person asked for
      // (live run 2026-11-23: a turn whose only successful call was update_task_outcome(in_progress) was "verified").
      continue;
    } else if (!performed.includes(tool)) {
      performed.push(tool);
    }
  }

  // A consequential call that started and never finished: the turn was
  // stopped or the process died before it could report an outcome.
  for (const tool of started) {
    if (completed.has(tool)) continue;
    if (!refused.includes(tool)) refused.push(tool);
  }

  // Real-world challenge T13: OpenCode produced nothing (NOT DONE), then the turn wrote and opened the file itself, and
  // the reply still ended "the requested work did not happen". A producing step that did not work, followed later by a
  // producing step that did, is a recovery. A declined approval is never "recovered": the person said no.
  const PRODUCING = /^(?:write_file|propose_file_change|propose_text_edit|delegate_to_opencode|delegate_to_coding_agent|delegate_to_agent)$/;
  const lastIndex = (tool: string) => { for (let i = calls.length - 1; i >= 0; i -= 1) if (calls[i].tool === tool && calls[i].status !== 'running') return i; return -1; };
  const unrecovered = (list: string[]) => list.filter((tool) => {
    if (!PRODUCING.test(tool)) return true;
    if (/declin|did not approve|didn't approve|not approved/i.test(resultText(completed.get(tool)?.result))) return true;
    const at = lastIndex(tool);
    return !performed.some((p) => PRODUCING.test(p) && lastIndex(p) > at);
  });
  const recovered = [...refused, ...failed].filter((t) => !unrecovered([t]).length);
  if (recovered.length > 0 && unrecovered(refused).length === 0 && unrecovered(failed).length === 0) {
    return {
      verdict: 'verified',
      reason: `${recovered.join(', ')} did not work, then ${performed.filter((p) => PRODUCING.test(p)).join(', ')} completed the work (recovered)`,
      performed,
      refused,
      failed,
    };
  }

  if (refused.length > 0) {
    return {
      verdict: 'unverified',
      reason: `the requested work did not happen: ${refused.join(', ')} reported that it could not do it`,
      performed,
      refused,
      failed,
    };
  }
  if (failed.length > 0) {
    return {
      verdict: 'attempted_failed',
      reason: `${failed.join(', ')} ran and reported a failure result; the turn reports what actually happened`,
      performed,
      refused,
      failed,
    };
  }
  if (performed.length > 0) {
    return {
      verdict: 'verified',
      reason: `${performed.length} action${performed.length === 1 ? '' : 's'} completed and reported success`,
      performed,
      refused,
      failed,
    };
  }
  return {
    verdict: 'conversational',
    reason: 'no action was taken in this turn; it was an answer, not a task',
    performed,
    refused,
    failed,
  };
}
