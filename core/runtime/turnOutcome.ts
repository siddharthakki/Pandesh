import * as fs from 'node:fs';
import * as path from 'node:path';
import { classifyEffect } from '../domain/toolJournal';
import type { TaskOutcomeState } from '../domain/taskOutcomes';
import type { LeftThisPc } from './outwardClaims';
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
  /** The model's tool-call id: pairs a 'running' entry with its finished entry (one invocation). */
  callId?: string;
  /** The call's arguments (used only to tell which deliverable a write targets). */
  args?: unknown;
}

/**
 * The deliverable a producing call writes to, normalized (absolute, real path when it exists, case-folded on Windows),
 * or null when the call names no destination (a hand-off, a change proposal without a path).
 */
export function destinationOf(call: TurnToolCall | undefined): string | null {
  const a = (call?.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
  const raw = [a.filePath, a.path, a.file, a.output, a.target, a.project].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  if (!raw) return null;
  let full = path.resolve(raw.trim());
  try { full = fs.realpathSync.native(full); } catch { /* not there (yet): the resolved path stands */ }
  return process.platform === 'win32' ? full.toLowerCase() : full;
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
  // Spell Forge: a real run moves or copies files (it asks first, with the planned moves on the card).
  'cast_spell',
  // Fusion: a link replaces the rows of the table it feeds (it asks first).
  'connect_apps',
  // Multiverse: applying or undoing a chosen alternative moves files (both ask first).
  'commit_alternative',
  'rollback_alternative',
  // A declined rename or an app that did not start is a refused action, not a conversation.
  'move_file',
  'copy_file',
  'delete_file',
  'pdf_merge',
  'pdf_extract_pages',
  'pdf_annotate',
  'open_app',
  'windows_volume',
  'windows_brightness',
  'windows_media_key',
  'play_media',
  'run_command',
  // Pi's own shell tool and printer: a declined deletion or print is a refused action, not a conversation.
  'run_checks',
  'print_test_page',
  'print_file',
  'propose_file_change',
  'propose_text_edit',
  'gmail_create_draft',
  'gmail_save_attachment',
  'gmail_fetch_attachment',
  'gmail_send_draft',
  'gmail_apply_plan',
  'gmail_undo_plan',
  'calendar_draft_event',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'create_reminder',
  'create_note',
  'practice_account',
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
  // Operating an app: the steps that send, buy, delete or install (operate_act's routine steps are judged by the journal).
  'operate_send',
  'operate_browser_send',
  // Build 326: the rest of what the capability registry flags consequential and that really acts (runs a workflow,
  // creates or changes a Bot). Not listed on purpose, although a registry or the model may call them
  // risky: bot_ask, bot_list (registry: read-only), operate_act / operate_draw / operate_browser_act (routine steps, no
  // card, registry: read-only; a repeated click is legitimate) and desktop_screenshot / desktop_windows_list / desktop_act
  // (registry flags them consequential only so that they ask first; the first two change nothing, the steps of desktop_act are like operate_act's). operate_open_app and
  // operate_browser_open are left out too: opening is the preparation for a task, not its outcome. Counted as an action,
  // an open followed by a failed send was judged "partly done" instead of failed (operatorCarryRequirements test).
  // core/test/toolReliabilityBatch326.test.ts fails when a registry-consequential tool is neither here nor on its exempt list.
  'n8n_run_workflow',
  'plugin_use', 'plugin_add', 'plugin_remove',
  'bot_create',
  'bot_schedule',
  'bot_set_status',
  // Creative apps (2026-12-14, creative run cs6b: two failed blender_run calls and a stray write_file read as success).
  'blender_run',
  'blender_resume_jobs',
  'comfyui_run_workflow',
  'comfyui_save_workflow',
  'comfyui_resume_jobs',
]);

/**
 * The list above names tools by hand, so a tool added later (or one it forgot, such as dismiss_reminder: P0 test 10,
 * "Dismiss that reminder" failed and the reply "Done — all taken care of." stood) was judged as conversation. A tool the
 * journal classifies as creating, changing or undoing something is consequential too.
 */
/**
 * The model's own plan record. Declaring a plan changes nothing outside the conversation (its adapter classifies it
 * read-only), so neither its success nor a refusal of it (a capability name it got wrong, which it can correct) is an
 * action's outcome. Each step's own tool is judged on its own.
 */
const PLAN_RECORD_TOOL = /^(?:declare_execution_plan|execution_plan_status)$/;

export function isConsequentialTool(toolName: string): boolean {
  if (PLAN_RECORD_TOOL.test(toolName)) return false;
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
const BOOKKEEPING_TOOL = /^(?:update_task_outcome|update_plan|request_tools)$/;

/** What one finished consequential call says about itself: refused (nothing happened), failed, performed, or bookkeeping. */
function classifyFinishedCall(tool: string, call: TurnToolCall): 'refused' | 'failed' | 'performed' | 'bookkeeping' {
  const full = resultText(call.result);
  // The ledger entry itself says 'failed' when the tool threw or reported status failed (the engine sets it from the hook
  // context, and a thrown tool's result carries no isError): that is an error whatever the result object says (F-04).
  const errored = Boolean((call.result as ToolResultShape | undefined)?.isError) || call.status === 'failed';
  // A refusal is what a tool says about itself: its first line, or the text of an error result. The rest of a result
  // is its output — a hand-off's report (live revenue run 2026-11-09: a completed offer was judged "did not happen"),
  // a test run, a file name — which may legitimately say "declined", "refused" or "denied" about its subject (Build 161
  // audit: a passing test run that printed "connection refused" was reported as refused). A result that declares its
  // own success is performed.
  const declaredSuccess = !errored && (call.result as { details?: { success?: unknown } } | undefined)?.details?.success === true;
  // run_checks: only its first line is the tool's own ("Check failed. Exit code 1." / "Not run: ..."); the rest is the command's output,
  // which may say "Permission denied" about its subject without the tool having refused anything (Build 334 run: a confined write
  // that Windows refused made a later-recovered run_checks "did not happen").
  const text = tool === 'delegate_to_agent' || tool === 'run_checks' || !errored ? full.split('\n')[0] : full;
  // The task record repeats the request after its status: a briefing whose request says "runs that were declined, blocked or failed"
  // was judged "did not happen" on several mornings although it was done (2026-12-22). Only its own words count.
  if (!errored && tool === 'update_task_outcome' && /^Task record updated \(/.test(text.trim())) return 'bookkeeping';
  if (!declaredSuccess && !(tool === 'write_file' && /^UNCHANGED:/i.test(text.trim())) && REFUSED_PATTERN.test(text)) return 'refused';
  if (errored) return 'failed';
  // Writing "in progress" into the task record, or asking for more tools, changed nothing the person asked for
  // (live run 2026-11-23: a turn whose only successful call was update_task_outcome(in_progress) was "verified").
  if (BOOKKEEPING_TOOL.test(tool)) return 'bookkeeping';
  return 'performed';
}

/** Producing steps: a later success of one recovers an earlier failure of one (real-world challenge T13). */
const PRODUCING_TOOL = /^(?:write_file|propose_file_change|propose_text_edit|delegate_to_opencode|delegate_to_coding_agent|delegate_to_agent|blender_run|create_office_document|download_file)$/;

/** The file a call made or changed, as its own read-back found it on disk ("file_exists"), when that read-back held. */
export function fileProvenBy(call: TurnToolCall | undefined): string | null {
  const v = verificationOf(call?.result);
  if (!v?.ok || v.coversObjective === false || (call!.status !== undefined && call!.status !== 'completed') || (call!.result as ToolResultShape | undefined)?.isError) return null;
  if (/^UNCHANGED:/i.test(resultText(call!.result).trim())) return null; // it is there, as before: this call made nothing
  const check = v.checks.find((c) => /^(?:file|destination)_exists$/.test(c.name) && c.ok);
  if (!check) return null;
  const said = (call!.result as { details?: { output?: unknown } }).details?.output;
  return [check.detail, said].find((f): f is string => typeof f === 'string' && path.isAbsolute(f)) ?? null;
}

const NAMES_IT = ['title', 'name', 'subject', 'label'] as const;
const nameOf = (call: TurnToolCall | undefined): string => {
  const a = (call?.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
  return String(NAMES_IT.map((k) => a[k]).find((v) => typeof v === 'string' && v.trim()) ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
};

/** Most lines that the first change wanted to put in came with the second. */
function sameChange(first: TurnToolCall, second: TurnToolCall): boolean {
  const lines = (c: TurnToolCall) => String((c.args as { replace?: unknown } | undefined)?.replace ?? '').split('\n').map((l) => l.trim()).filter((l) => l.length > 3);
  const wanted = lines(first); const came = new Set(lines(second));
  return wanted.length > 0 && wanted.filter((l) => came.has(l)).length >= wanted.length * 0.6;
}
/** What a call puts into a file, whatever the path to it looks like; '' when it brings none. */
const contentOf = (call: TurnToolCall): string => { const a = (call.args ?? {}) as Record<string, unknown>; const c = ['title', 'blocks', 'sheets', 'slides', 'markdown', 'content'].map((k) => a[k] ?? null); return c.slice(1).some((v) => v !== null) ? JSON.stringify(c) : ''; };
/**
 * The END state decides: a step that was refused or failed is made good when a later call brought about the same thing and that call's own
 * read-back proves it. For a file: the same file is there now, whichever tool made it. For anything else: the same tool, for the thing of the
 * same name, and it is what was asked. No list of tool names, so a new tool that checks itself counts from its first day. A "no" from the
 * person is never made good, and neither is sending or printing a file by making it, nor one failed change to a file by another change
 * (the same change that went in at the second try is no other one).
 */
export function madeGoodLater(calls: readonly TurnToolCall[], at: number): boolean {
  const call = calls[at];
  if (!call || /declin|did not approve|didn't approve|not approved/i.test(resultText(call.result))) return false;
  const later = calls.slice(at + 1).filter((c) => c.status !== 'running');
  // An undo that named a receipt which is not there touched nothing; the undo after it did the work (31 December 2026: the file was back, and
  // the person read "One step did not work").
  if (call.tool === 'undo_last_change' && /^NOT UNDONE: (?:there is no receipt|receipt \S+ belongs to another conversation)/.test(resultText(call.result).trim())
    && later.some((c) => c.tool === 'undo_last_change' && classifyFinishedCall(c.tool, c) === 'performed')) return true;
  const wanted = destinationOf(call);
  // Made a moment ago with the same content, and asked for once more: the file stands (a Word letter that was there and read back counted as
  // "did not happen", 31 December 2026).
  if (wanted && /already exists and was left unchanged/.test(resultText(call.result)) && contentOf(call)
    && calls.slice(0, at).some((c) => c.tool === call.tool && contentOf(c) === contentOf(call) && path.basename(fileProvenBy(c) ?? '').toLowerCase() === path.basename(wanted).toLowerCase())) return true;
  // A small change that found nothing to change, in a page this very turn wrote and that was run and passed after it (fireworks of
  // 24 December 2026: the page was whole, and a tint that was not applied made it "NOT COMPLETE").
  const has = (c: TurnToolCall, k: string) => (c.args as Record<string, unknown> | undefined)?.[k] !== undefined;
  if (wanted && call.tool === 'write_file' && has(call, 'find') && /edit_anchor_not_found/.test(resultText(call.result))
    && calls.slice(0, at).some((c) => c.tool === 'write_file' && has(c, 'content') && !has(c, 'find') && destinationOf(c) === wanted && classifyFinishedCall(c.tool, c) === 'performed')
    && later.some((c) => c.tool === 'verify_web_artifact' && path.basename(String((c.args as { path?: unknown } | undefined)?.path ?? '')).toLowerCase() === path.basename(wanted).toLowerCase() && /^PASSED:/.test(resultText(c.result).trim()))) return true;
  // Held back or sent in a wrong form, so nothing was written; then the same change went into the same file. One such call kept a finished
  // item of a list open, and with it the item that waited for it (29 December 2026).
  if (wanted && call.tool === 'write_file' && has(call, 'find') && /^NOT WRITTEN\b/.test(resultText(call.result).trim())
    && later.some((c) => c.tool === 'write_file' && destinationOf(c) === wanted && classifyFinishedCall(c.tool, c) === 'performed' && (!has(call, 'replace') || sameChange(call, c)))) return true;
  if (wanted && MAKES_A_FILE.test(call.tool)) return later.some((c) => { const f = fileProvenBy(c); return f !== null && destinationOf({ tool: c.tool, args: { path: f } }) === wanted; });
  const name = nameOf(call);
  return !wanted && name !== '' && later.some((c) => {
    const v = verificationOf(c.result);
    return c.tool === call.tool && nameOf(c) === name && classifyFinishedCall(c.tool, c) === 'performed' && v?.ok === true && v.coversObjective === true;
  });
}
/** Steps that make a whole file. (An edit is only part of one: another edit says nothing about it.) */
const MAKES_A_FILE = /^(?:write_|create_|export_|generate_|build_|download_|save_)|_(?:save|export|download|merge|create)(?:_|$)/;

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
    const kind = classifyFinishedCall(tool, call);
    if (kind === 'refused') { if (!refused.includes(tool)) refused.push(tool); }
    else if (kind === 'failed') { if (!failed.includes(tool)) failed.push(tool); }
    else if (kind === 'performed' && !performed.includes(tool)) performed.push(tool);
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
  // An app that saved the file through its own Save dialog (operate_act / operate_send with a save step that succeeded) produced
  // it too (run 2026-12-13: a stray create_office_document failed, then Notepad saved the requested file, and the turn said NOT DONE).
  const PRODUCING = /^(?:write_file|propose_file_change|propose_text_edit|delegate_to_opencode|delegate_to_coding_agent|delegate_to_agent|create_office_document|office_app_edit)$/;
  const lastIndex = (tool: string) => { for (let i = calls.length - 1; i >= 0; i -= 1) if (calls[i].tool === tool && calls[i].status !== 'running') return i; return -1; };
  const producedAt = (i: number) => {
    const c = calls[i];
    if (!c || c.status === 'running') return false;
    if (PRODUCING.test(c.tool)) return classifyFinishedCall(c.tool, c) === 'performed';
    if (/^operate_(?:act|send)$/.test(c.tool)) return classifyFinishedCall(c.tool, c) === 'performed' && /saved through the app's Save as dialog|^Saved on disk by the app: /m.test(resultText(c.result));
    return false;
  };
  // A save attempt in an app that failed (a shortcut the app ignored, a dialog that did not open) is recovered by a later save in
  // the SAME app that wrote the file (final Notepad run 2026-12-13: Ctrl+N / File / Save as failed, save_as then saved and the
  // reopen matched, and the turn said NOT DONE). Only an attempt that was itself a save; a failed send stays a failure.
  const appOf = (c: TurnToolCall | undefined) => String((c?.args as { app?: unknown } | undefined)?.app ?? '').trim().toLowerCase();
  const saveAttempt = (c: TurnToolCall | undefined) => /"(?:save_as|save as(?:\.\.\.)?|save|speichern(?: unter)?)"|"\^s"|"f12"|"\{f12\}"|\["ctrl","s"\]/i.test(JSON.stringify((c?.args as { steps?: unknown } | undefined)?.steps ?? []));
  const unrecovered = (list: string[]) => list.filter((tool) => {
    if (madeGoodLater(calls, lastIndex(tool))) return false;
    if (/^operate_(?:act|send)$/.test(tool)) {
      const at = lastIndex(tool);
      const failedCall = calls[at];
      if (!saveAttempt(failedCall)) return true;
      return !calls.some((c, i) => i > at && producedAt(i) && /^operate_(?:act|send)$/.test(c.tool) && appOf(c) === appOf(failedCall));
    }
    if (!PRODUCING.test(tool)) return true;
    if (/declin|did not approve|didn't approve|not approved/i.test(resultText(completed.get(tool)?.result))) return true;
    const at = lastIndex(tool);
    return !calls.some((_, i) => i > at && producedAt(i));
  });
  const recovered = [...refused, ...failed].filter((t) => !unrecovered([t]).length);
  if (recovered.length > 0 && unrecovered(refused).length === 0 && unrecovered(failed).length === 0) {
    return {
      verdict: 'verified',
      reason: `${recovered.join(', ')} did not work, then ${[...new Set(calls.filter((c, i) => producedAt(i) || fileProvenBy(c)).map((c) => c.tool))].join(', ') || recovered.join(', ')} completed the work (recovered)`,
      performed,
      refused,
      failed,
    };
  }

  if (refused.length > 0) {
    // Something else that was asked for is there, and its own read-back proves it: then "the requested work did not happen" is false.
    const proven = [...completed].filter(([tool, c]) => performed.includes(tool) && verificationOf(c.result)?.ok && verificationOf(c.result)?.coversObjective === true).map(([tool]) => tool);
    const open = unrecovered(refused);
    if (proven.length > 0 && open.length > 0) return { verdict: 'partial', reason: `${proven.join(', ')} did what was asked, but ${open.join(', ')} did not happen`, performed, refused, failed };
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

// ── Verified completion, slice 1: one judged outcome per turn ──────────────────────────────────────────────────────

/** A tool's own read-back of what it stored (carried in `result.details.verification`). */
export interface VerificationCheck { name: string; ok: boolean; detail?: string }
export interface CallVerification {
  /** The read-back found what the call says it stored. */
  ok: boolean;
  checks: VerificationCheck[];
  /** The stored thing is what the user asked for (false: stored, but not as asked). Undefined: not checkable. */
  coversObjective?: boolean;
  detail?: string;
  /** Something left this PC, and this check found that out: the only thing that lets a reply say "sent" (outwardClaims.ts). */
  left?: readonly LeftThisPc[];
}

export function verificationOf(result: unknown): CallVerification | undefined {
  const v = (result as { details?: { verification?: unknown } } | undefined)?.details?.verification as CallVerification | undefined;
  return v && typeof v === 'object' && typeof v.ok === 'boolean' && Array.isArray(v.checks) ? v : undefined;
}

/** Tool groups a request needs (Rule K). Any one tool of a group covers the need. */
export const NEED_TOOLS: Readonly<Record<string, readonly string[]>> = {
  reminder: ['create_reminder', 'schedule_task'],
  memory: ['memory_remember', 'memory_correct'],
  /** "Forget my seat preference": removed or corrected in memory (P1 2026-12-01). */
  forget: ['memory_forget', 'memory_correct'],
  /** "Note: the supplier delivers on Wednesdays" asks for an actual note (owner decision 2026-12-01), not a memory write. */
  note: ['create_note', 'update_note'],
  /** "Note that …" / "keep this": kept by a note as well as by a memory write. */
  note_or_memory: ['memory_remember', 'memory_correct', 'create_note', 'update_note', 'write_file'],
};

export type JudgedState = Exclude<TaskOutcomeState, 'awaiting_approval'>;

const FINDING_TOOL = /^run_checks$/;
/** What a turn may consist of when it did nothing but open an app: opening, reading its window, looking the app up, and Pandesh's own records. */
const ONLY_OPENED = /^(?:operate_open_app|operate_read|find_installed_app|request_tools|update_task_outcome|update_plan|declare_execution_plan|execution_plan_status)$/;

export interface JudgeTurnInput {
  calls: readonly TurnToolCall[];
  /** evaluateTurnOutcome's verdict after the engine's own overrides (unanswered, research, project, deliverables). */
  legacy: TurnOutcome;
  /** The model produced no reply (or the model call failed before one). */
  unanswered: boolean;
  requestKind: 'action' | 'answer';
  /** The request asked for information, something was looked up for it, and the reply gives it (lookedUpAndAnswered). */
  answeredFromLookups?: boolean;
  /** Needs named by the request (keys of NEED_TOOLS). */
  needs?: readonly string[];
  /** The reply asks the user something, declines on safety grounds or waits for their go-ahead. */
  asksOrDeclines: boolean;
  withheldCount: number;
  /** Of those, claims about checking only ("verified"): no gap in the work. */
  withheldChecking?: number;
  missingDeliverables: number;
  /** A non-lookup tool did something this turn although none of it is consequential (open a file, run a check). */
  otherWork?: boolean;
  /** Non-lookup, non-consequential tools that were tried and failed (image generation down, a scan that errored). */
  otherFailed?: readonly string[];
  /** Work for this request is still running elsewhere (an active worker in this chat). */
  workInProgress?: boolean;
  /** Build 306: files the request named that were not found and that nothing later in the turn found or created. */
  inputsNotFound?: readonly string[];
  /** The request said what to do when a file is not there, it is not there, and the reply says so: that is the answer. */
  toldNotThere?: readonly string[];
  /** The disk shows the whole result the request ordered (words for the person). */
  resultProven?: string | null;
  /** Files the reply called changed, or the request ordered to change, that are on disk as they were before the turn (fileChangeProof.ts). */
  unchangedFiles?: readonly string[];
  /** Something of the request is proven: a deliverable is there, a file was written, moved or saved. */
  provenWork?: boolean;
  /** Nothing but looking and opening succeeded: a claim taken out of the reply leaves no part that was done. */
  nothingDone?: boolean;
  /** Build 330: the request asked for tests or checks to be run (see asksToRunChecks). With it, a passing check after the last file change verifies the turn. */
  checksAsked?: boolean;
}

/** The request asks for tests or checks to run ("run the unit tests", "make sure pytest passes"). */
export function asksToRunChecks(text: string): boolean {
  return /\b(?:tests?|unit[- ]?tests?|test\s+suite|pytest|vitest|jest|mocha|checks?)\b/i.test(String(text ?? ''));
}

export interface JudgedTurn {
  state: JudgedState;
  /** A short machine-readable cause, e.g. 'advice_instead_of_action', 'verification_failed'. */
  cause: string;
  legacyVerdict: TurnOutcomeVerdict;
  /** Plain words for the person. */
  reason: string;
  performed: string[];
  verified: string[];
  refused: string[];
  failed: string[];
  unknown: string[];
  /** call = which call of that tool (0-based, in order) produced the check (review R.66: checks belong to one invocation). */
  checks: Array<VerificationCheck & { tool: string; call?: number }>;
}

/**
 * Decides the turn's outcome from evidence, never from the reply's wording (decision table, first match wins):
 *  1 no reply → failed · 2 a consequential call started and never finished → unknown · 3 nothing performed and a call was
 *  refused → blocked · 4 nothing performed and a call failed (including a read-back that did not match) → failed ·
 *  5 no consequential call, action request, the reply asks/declines/waits → blocked · 6 no consequential call, action
 *  request → failed (Rule J) · 7 answer with withheld claims → failed · 8 answer → answered · 9 something performed plus a
 *  refusal, failure, missing deliverable, withheld claim or uncovered need → partial · 10 every performed call read back
 *  ok and covers its objective, every need covered → verified · 11 otherwise → executed_unverified.
 */
const NOTE_FILE = /\.(?:md|txt|log)$/i;
function passedCheckAfterChange(
  kinds: ReadonlyArray<{ tool: string; index: number; kind: string; call?: TurnToolCall; v?: CallVerification }>,
  performedInv: ReadonlyArray<{ tool: string; index: number; call?: TurnToolCall; v?: CallVerification }>,
  verifiedInv: ReadonlyArray<unknown>,
): string | null {
  const writes = performedInv.filter((k) => k.tool === 'write_file');
  if (!writes.length || !writes.every((k) => k.v?.ok === true)) return null;
  // The note about the work is written after the test run, and no test reads it: 30 December 2026, repairs with 72 passing tests stood as "not checked"
  // because their line in FINDINGS.md came last. A program or a page that was written later still needs its own check.
  const tested = writes.filter((k) => !NOTE_FILE.test(String((k.call?.args as { filePath?: unknown } | undefined)?.filePath ?? '')));
  const lastWrite = Math.max(...(tested.length ? tested : writes).map((k) => k.index));
  const checks = kinds.filter((k) => k.tool === 'run_checks' && k.call && !/^(?:Not run:|SERVER RUNNING\b)/.test(resultText(k.call.result)));
  const last = checks.reduce<(typeof checks)[number] | null>((a, k) => (!a || k.index > a.index ? k : a), null);
  if (!last || last.kind !== 'performed' || last.index <= lastWrite) return null;
  if (!performedInv.every((k) => verifiedInv.includes(k) || k.tool === 'run_checks' || (k.tool === 'write_file' && k.v?.ok === true))) return null;
  const command = (last.call?.args as { command?: unknown } | undefined)?.command;
  return typeof command === 'string' && command.trim() ? command.trim().slice(0, 120) : 'the test run';
}

function partsAreRecorded(call: TurnToolCall, calls: readonly TurnToolCall[]): boolean {
  const d = (call.result as { details?: { partsRecorded?: unknown; success?: unknown; steps?: unknown } } | undefined)?.details;
  if (call.status !== 'completed' || d?.partsRecorded !== true || d.success !== true || !Array.isArray(d.steps)) return false;
  // Only when they really are there: a list whose parts left no record stays a call that nothing confirms.
  return calls.filter((c) => c !== call && c.tool === call.tool && c.status === 'completed' && !Array.isArray((c.args as { items?: unknown } | undefined)?.items)).length >= d.steps.length;
}

export function judgeTurn(input: JudgeTurnInput): JudgedTurn {
  const { calls, legacy } = input;
  // Each INVOCATION is judged on its own: a finished call of a tool never hides another call of the same tool that failed
  // or never reported back. Entries pair by callId; entries without one pair a finished entry with the oldest open entry of
  // the same tool (or stand alone).
  interface Invocation { tool: string; index: number; call?: TurnToolCall }
  const invocations: Invocation[] = [];
  const byId = new Map<string, Invocation>();
  const openNoId = new Map<string, Invocation[]>();
  calls.forEach((call, index) => {
    if (!isConsequentialTool(call.tool) || BOOKKEEPING_TOOL.test(call.tool)) return;
    // A list of files that ran to its end: each file is a call of its own here, with its own check. The list adds nothing to judge
    // (2026-12-23: nine moves checked on disk, and the list around them, which had no check, made it "Done, not checked").
    if (partsAreRecorded(call, calls)) { const open = call.callId ? byId.get(call.callId) : undefined; if (open && !open.call) invocations.splice(invocations.indexOf(open), 1); return; }
    if (call.status === 'running') {
      const inv: Invocation = { tool: call.tool, index };
      invocations.push(inv);
      if (call.callId) byId.set(call.callId, inv); else openNoId.set(call.tool, [...(openNoId.get(call.tool) ?? []), inv]);
      return;
    }
    const open = call.callId ? byId.get(call.callId) : openNoId.get(call.tool)?.shift();
    if (open && !open.call) { open.call = call; open.index = index; } else invocations.push({ tool: call.tool, index, call });
  });
  const unknownInv = invocations.filter((i) => !i.call);
  const unknown = [...new Set(unknownInv.map((i) => i.tool))];
  const consequentialCalled = invocations.length > 0;
  const kinds = invocations.filter((i) => i.call).map((i) => ({ ...i, kind: classifyFinishedCall(i.tool, i.call!), v: verificationOf(i.call!.result) }));
  // T13: a producing step that did not work, followed later by a producing step that did, is a recovery. A declined
  // approval is never recovered (the person said no).
  // A write whose read-back failed (e.g. a file that did not parse) and was then rewritten successfully is recovered too.
  // Only the SAME deliverable recovers it: the later successful write must target the same normalized destination
  // (report.txt failed + notes.txt written is not a recovery). A call that names no destination is never recovered.
  const readBackBadOf = (k: { v?: CallVerification }) => Boolean(k.v && (!k.v.ok || k.v.coversObjective === false));
  const recovered = (k: (typeof kinds)[number]) => {
    if ((k.kind === 'refused' || k.kind === 'failed') && madeGoodLater(calls, k.index)) return true;
    if (!PRODUCING_TOOL.test(k.tool) || !(k.kind === 'refused' || k.kind === 'failed' || (k.kind === 'performed' && readBackBadOf(k)))) return false;
    if (/declin|did not approve|didn't approve|not approved/i.test(resultText(k.call!.result))) return false;
    const dest = destinationOf(k.call);
    if (!dest) return false;
    return kinds.some((o) => o.index > k.index && PRODUCING_TOOL.test(o.tool) && o.kind === 'performed' && !readBackBadOf(o) && destinationOf(o.call) === dest);
  };
  const checks: JudgedTurn['checks'] = [];
  const refusedInv: typeof kinds = [];
  const failedInv: typeof kinds = [];
  const performedInv: typeof kinds = [];
  const verifiedInv: typeof kinds = [];
  const readBackFailedInv: typeof kinds = [];
  const ordinal = new Map<string, number>();
  for (const k of kinds) {
    const call = ordinal.get(k.tool) ?? 0; ordinal.set(k.tool, call + 1);
    for (const c of k.v?.checks ?? []) checks.push({ tool: k.tool, call, ...c });
    if (recovered(k)) continue;
    // Pointed to the tool that opens files: nothing of the work is missing for it. Seven finished items of a list stood as open (30 December 2026).
    if (k.kind === 'refused' && k.tool === 'run_checks' && /^Not run: opening a file for the user is not a check\b/.test(resultText(k.call!.result))) continue;
    const readBackBad = Boolean(k.v && (!k.v.ok || k.v.coversObjective === false));
    if (k.kind === 'refused') { refusedInv.push(k); continue; }
    // A check that ran and failed is a finding, not a broken task: it counts as performed (never as verified).
    if (k.kind === 'failed' && FINDING_TOOL.test(k.tool) && !k.v) { performedInv.push(k); continue; }
    if (k.kind === 'failed' || readBackBad) { failedInv.push(k); if (readBackBad) readBackFailedInv.push(k); continue; }
    performedInv.push(k);
    // Verified only when the read-back also showed it is what was asked for; an objective that could not be checked
    // (a redacted value, a PDF with no extractable text, a reminder with no named time) stays executed_unverified.
    if (k.v?.ok && k.v.coversObjective === true) verifiedInv.push(k);
  }
  const names = (list: typeof kinds) => [...new Set(list.map((k) => k.tool))];
  const performed = names(performedInv);
  const verified = names(verifiedInv);
  const refused = names(refusedInv);
  const failed = names(failedInv);
  const readBackFailed = names(readBackFailedInv);
  const needs = input.needs ?? [];
  const uncovered = needs.filter((n) => !(NEED_TOOLS[n] ?? []).some((t) => performed.includes(t)));
  const out = (state: JudgedState, cause: string, reason: string): JudgedTurn => ({ state, cause, legacyVerdict: legacy.verdict, reason, performed, verified, refused, failed, unknown, checks });
  const readBackReason = (tool: string) => readBackFailedInv.filter((k) => k.tool === tool).map((k) => k.v?.detail ?? `${tool} could not be confirmed by reading back what it stored`).join('; ');
  const allPerformedVerified = performedInv.length > 0 && performedInv.every((k) => verifiedInv.includes(k));
  // Build 330 (scene 03): "run the tests, fix the bug, run them again" ended "Done, but not checked" although the last test run
  // passed after the edit and the edited file was read back. A passing check after the LAST file change is the evidence the
  // request asked for. Everything else that ran must itself be verified; a failed last check, or a check before the edit, is not it.
  const passingCheck = input.checksAsked && !allPerformedVerified ? passedCheckAfterChange(kinds, performedInv, verifiedInv) : null;

  // An action that may have happened outranks everything, including a missing reply: the person must check before repeating it.
  if (unknownInv.length) {
    const also = performed.length ? ` (${performed.join(', ')} did complete)` : '';
    return out('unknown', 'started_not_finished', `${unknownInv.length} call${unknownInv.length === 1 ? '' : 's'} of ${unknown.join(', ')} started and never reported back${also}, so it is not known whether ${unknownInv.length === 1 ? 'it' : 'they'} happened; check before repeating it`);
  }
  // ProgressGuard (or the step ceiling) ended this turn: never success, whatever else ran. The engine records it as one pseudo-call.
  const guardStop = calls.find((c) => c.tool === 'progress_guard');
  if (guardStop) {
    const info = (guardStop.args ?? {}) as { cause?: string; reason?: string };
    return out(performed.length ? 'partial' : 'failed', String(info.cause ?? 'progress_guard_stopped'), `Pandesh stopped this turn: ${String(info.reason ?? 'it was not making progress')}`);
  }
  if (input.unanswered) return out('failed', 'no_reply', legacy.reason);
  if (input.toldNotThere?.length && !performed.length) {
    return out('answered', 'not_there', `${input.toldNotThere.join(', ')} is not there, and the request asked to be told so`);
  }
  // Build 306 (live, Build 305): the file to summarise did not exist, the model wrote a note saying so, and the attempt ended
  // "completed". A requested input that was not found means the requested work was not done; a note about it is not the work.
  if (input.inputsNotFound?.length) {
    return out('blocked', 'input_not_found', `${input.inputsNotFound.join(', ')} could not be found, so the requested work was not done${performed.length ? ` (${performed.join(', ')} ran)` : ''}`);
  }
  if (!performed.length && refused.length) return out('blocked', 'refused', legacy.reason);
  if (!performed.length && failed.length) {
    return readBackFailed.length ? out('failed', 'verification_failed', readBackFailed.map(readBackReason).join('; ')) : out('failed', 'tool_failed', legacy.reason);
  }
  if (input.resultProven && !input.withheldCount && !input.missingDeliverables && !refused.length && !uncovered.length && !(readBackFailed.length)) return out('verified', 'read_back', input.resultProven);
  // Nothing was right, so it is not "partly done": the file to be changed is as it was, and nothing else is proven.
  const unchanged = input.unchangedFiles?.length ? `${input.unchangedFiles.join(', ')} ${input.unchangedFiles.length === 1 ? 'is' : 'are'} on disk as before, so the change was not made` : '';
  if (unchanged) {
    const some = input.provenWork || verified.length > 0 || performed.some((t) => !/^operate_(?:act|send)$/.test(t));
    if (!some) return out('failed', 'verification_failed', unchanged);
    if (!consequentialCalled) return out('partial', 'verification_failed', unchanged);
  }
  if (!consequentialCalled) {
    // F-04: the request's kind is judged from what the turn did as well as from the words. A model that wrote a task record
    // (update_task_outcome) treated the request as work to do, and a tool the model reached for that then failed shows work
    // was meant: neither can end as "answered". Reuses calls already recorded; nothing is asked of the model.
    const declared = calls.filter((c) => c.tool === 'update_task_outcome' && c.status === 'completed' && !(c.result as ToolResultShape | undefined)?.isError);
    const declaredBlocked = declared.some((c) => (c.args as { status?: unknown } | undefined)?.status === 'blocked');
    const treatAsAction = input.requestKind === 'action' || (declared.length > 0 && !input.answeredFromLookups) || (Boolean(input.otherFailed?.length) && !input.otherWork && !input.answeredFromLookups);
    if (treatAsAction && declaredBlocked && !input.otherWork) return out('blocked', 'declared_blocked', 'the work is blocked and the task record says what blocks it');
    if (treatAsAction && input.nothingDone && input.withheldCount > (input.withheldChecking ?? 0)) return out('failed', 'claims_withheld', `the reply claimed ${input.withheldCount} action${input.withheldCount === 1 ? '' : 's'} that no tool carried out`);
    if (treatAsAction && !input.otherWork) {
      if (input.workInProgress) return out('executed_unverified', 'work_in_progress', 'the work continues elsewhere in this chat');
      if (input.asksOrDeclines) return out('blocked', 'needs_input', 'the reply asks for something before the work can be done');
      if (input.otherFailed?.length) return out('failed', 'tool_failed', `${input.otherFailed.join(', ')} did not succeed, so the requested work was not done`);
      return out('failed', 'advice_instead_of_action', 'the request asked for something to be done, and no tool did it in this turn; the reply only describes it');
    }
    // The whole request was to open an app (coversObjective says so), its window was seen, and nothing else was done to it.
    const opened = calls.filter((c) => c.tool === 'operate_open_app' && c.status === 'completed' && verificationOf(c.result)?.ok && verificationOf(c.result)?.coversObjective === true);
    if (treatAsAction && opened.length && !input.otherFailed?.length && !input.missingDeliverables && !input.withheldCount && calls.every((c) => c.status !== 'running' && ONLY_OPENED.test(c.tool))) {
      opened.forEach((c, call) => { for (const k of verificationOf(c.result)!.checks) checks.push({ tool: c.tool, call, ...k }); });
      return out('verified', 'read_back', 'the window of the app was seen after opening it');
    }
    if (treatAsAction) {
      return input.missingDeliverables ? out('partial', 'missing_deliverable', legacy.reason) : out('executed_unverified', 'not_verified', legacy.reason);
    }
    if (input.withheldCount > 0) return out('failed', 'claims_withheld', `the reply claimed ${input.withheldCount} action${input.withheldCount === 1 ? '' : 's'} that no tool carried out`);
    return out('answered', 'answered', legacy.reason);
  }
  const gaps: string[] = [];
  if (unchanged) gaps.push(unchanged);
  if (refused.length) gaps.push(`${refused.join(', ')} did not happen`);
  for (const t of failed) {
    if (readBackFailed.includes(t)) gaps.push(readBackReason(t));
    const plain = failedInv.filter((k) => k.tool === t && !readBackFailedInv.includes(k)).length;
    if (plain) gaps.push(`${plain} call${plain === 1 ? '' : 's'} of ${t} reported a failure`);
  }
  if (input.missingDeliverables) gaps.push(legacy.verdict === 'partial' ? legacy.reason.replace(/^Partly done:\s*/i, '') : `${input.missingDeliverables} deliverable(s) missing`);
  const claimedWork = input.withheldCount - (input.withheldChecking ?? 0);
  if (claimedWork > 0) gaps.push(`${claimedWork} claim(s) in the reply had no tool behind them`);
  for (const n of uncovered) gaps.push(n === 'reminder' ? 'no reminder was created' : n === 'memory' ? 'nothing was saved to memory' : n === 'note' ? 'nothing was saved as a note' : n === 'note_or_memory' ? 'nothing was saved as a note or to memory' : n === 'forget' ? 'nothing was removed from memory' : `${n} was not done`);
  if (gaps.length) {
    const cause = readBackFailed.length || unchanged ? 'verification_failed' : uncovered.length ? 'need_uncovered' : 'partial';
    return out('partial', cause, `${performed.join(', ')} done, but ${gaps.join('; ')}`);
  }
  if (allPerformedVerified) return out('verified', 'read_back', `${verified.join(', ')} confirmed by reading back what was stored`);
  // A sorting job: each move is in the place the request names, and the folder as a whole was right after the last one (sortRule.ts).
  const has = (k: (typeof kinds)[number] | undefined, name: string) => Boolean(k?.v?.ok && k.v.checks.some((c) => c.name === name && c.ok));
  const lastMove = performedInv.find((k) => k.tool === 'move_file' && has(k, 'folder_sorted_as_requested')); // only the move that completed it has this
  if (lastMove && performedInv.every((k) => verifiedInv.includes(k) || (k.tool === 'move_file' && has(k, 'place_as_requested')))) {
    return out('verified', 'read_back', `the folder was read after the last move: ${lastMove.v!.checks.find((c) => c.name === 'folder_sorted_as_requested')!.detail}`);
  }
  if (passingCheck) {
    checks.push({ tool: 'run_checks', name: 'check_passed_after_change', ok: true, detail: passingCheck });
    return out('verified', 'checked_after_change', `the check ${passingCheck} passed after the last file change, and the changed file was read back`);
  }
  return out('executed_unverified', 'not_verified', legacy.reason);
}

/**
 * Build 252 (owner, 2026-12-02): a build request answered with a STAND-IN — a file was written, but the model says it is a
 * stub, a simulation or a template, or a producing tool reported it could not do the work. Scratch, Gemma 26B, "a real 3D
 * Rubik's cube": it wrote a page whose Scramble/Solve only changed a status line, said so honestly, and offered a mission
 * instead of a stronger model trying. Such a turn is unfinished, so escalation hands it to a stronger local model.
 *
 * Only when every acting step was a file in the workspace (re-running it overwrites the same files) and nothing else
 * changed: a message sent, a command run or anything outside the folder is never repeated by another model.
 */
const STAND_IN_ADMISSION = /\b(?:stub|placeholder|simulation|simulated|mock(?:ed)?|visual template|not (?:yet |fully )?implemented|simplified (?:stub|version|template))\b/i;
const WORKSPACE_FILE_STEP = /^(?:write_file|propose_file_change|propose_text_edit|create_design|open_local_file|update_task_outcome|update_plan|request_tools|verify_web_artifact)$/;

/** True when every acting step was a file in the workspace, so another model may write the same files again. */
export function onlyWorkspaceFileSteps(tools: readonly string[]): boolean {
  return tools.every((t) => WORKSPACE_FILE_STEP.test(t));
}

export function builtStandIn(input: { reply: string; calls: readonly TurnToolCall[]; isLookup: (tool: string) => boolean }): boolean {
  const acted = input.calls.filter((c) => c.status === 'completed' && !input.isLookup(c.tool));
  if (!acted.length || acted.some((c) => !WORKSPACE_FILE_STEP.test(c.tool))) return false;
  const refusedProducer = evaluateTurnOutcome(input.calls).verdict === 'unverified';
  return refusedProducer || STAND_IN_ADMISSION.test(input.reply);
}
