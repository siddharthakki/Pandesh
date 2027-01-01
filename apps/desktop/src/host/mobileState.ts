/**
 * What the phone needs from the desktop snapshot, and nothing more: no paths beyond the workspace folder's name,
 * no tool arguments, no credentials. The approval wording matches the v2 conversation (renderer-v2/src/Chat.tsx),
 * so a decision reads the same on the phone and on the PC.
 */
import * as path from 'node:path';
import { shortModelName } from '../../../../core/shared/plainWords';
import type { DesktopActivityEvent, DesktopSnapshot } from '../ipc';

export type PhoneDecisionKind = 'tool' | 'image' | 'weather';

export interface PhoneDecision {
  kind: PhoneDecisionKind;
  approvalId: string;
  title: string;
  rows: Array<[string, string]>;
  detail: string;
  allowLabel: string;
}

/** One step of the plan the phone shows for the running job. */
export interface PhonePlanStep {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface PhoneState {
  coreState: 'connected' | 'connecting' | 'offline';
  /** The globe next to the message box. */
  internetOn: boolean;
  model: string;
  /** A model on its way: still loading, or picked while a task runs on another one. Null when `model` is the whole story. */
  modelNote?: string | null;
  running: boolean;
  attemptId: string | null;
  conversationId: string | null;
  /** The chat whose answer is being written, when that is another one than the phone shows. */
  runningElsewhere?: boolean;
  /** The step running now (newest first), for the "working" line. */
  activity: { title: string; kind: string; startedAt: string } | null;
  decision: PhoneDecision | null;
  lastTurnOutcome: 'completed' | 'failed' | 'cancelled' | null;
  blockedReason: string | null;
  /** The workspace folder's name only, never its full path. */
  workspace: string | null;
  /** The plan of the job running now, bounded for the phone (see phonePlanSteps); null when it has none.
   *  An older page that does not know this field ignores it, and a newer page on an older PC simply finds no plan. */
  plan: PhonePlanStep[] | null;
}

const TOOL_WORDS: Record<string, { title: string; allow: string; why?: string }> = {
  delegate_to_agent: { title: 'Let an agent use the internet', allow: 'Allow internet for this task', why: 'The agent will go online (public web only)' },
  run_checks: { title: 'Run a command in this folder', allow: 'Allow running this command', why: 'It runs code in this folder' },
  delegate_to_opencode: { title: 'Let OpenCode work in this folder', allow: 'Allow OpenCode in this folder', why: 'OpenCode can create and change files and run commands there' },
  delegate_to_coding_agent: { title: 'Let a coding agent work in this folder', allow: 'Allow this coding agent here', why: 'It can create and change files there; the card says whether it runs locally or in the cloud' },
  authorize_mission: { title: 'Change files in this folder', allow: 'Allow file changes in this folder' },
  desktop_screenshot: { title: 'Take a screenshot of your whole screen', allow: 'Allow this screenshot', why: 'It saves a picture of everything on your screen, other apps included' },
  desktop_windows_list: { title: 'List the windows you have open', allow: 'Allow listing your windows', why: 'It reads the title of every open window, other apps included' },
  write_file: { title: 'Write a file', allow: 'Allow writing this file' },
  run_command: { title: 'Run a command', allow: 'Allow running this command' },
  run_check: { title: 'Run a check', allow: 'Allow running this check' },
  send_email: { title: 'Send an email', allow: 'Allow sending this email' },
  gmail_send: { title: 'Send an email', allow: 'Allow sending this email' },
  web_research: { title: 'Search the web', allow: 'Allow this web search', why: 'It goes online (public web only)' },
  governed_research: { title: 'Search the web', allow: 'Allow this web search', why: 'It goes online (public web only)' },
};

function humanize(id: string): string {
  const s = id.replace(/[_-]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function phoneDecision(s: DesktopSnapshot | null | undefined): PhoneDecision | null {
  if (!s) return null;
  if (s.pendingApproval) {
    const a = s.pendingApproval;
    const named = TOOL_WORDS[a.toolName];
    const title = named?.title ?? (a.scope || humanize(a.toolName));
    const rows: Array<[string, string]> = [['Action', title], ['Tool', a.toolName]];
    if (a.paths?.length) rows.push(['Affects', a.paths.join('\n')]);
    const why = named?.why ?? (/^(?:write_file|authorize_mission|propose_)/.test(a.toolName) ? 'It changes files'
      : /^(?:run_|delegate_to_opencode)/.test(a.toolName) ? 'It runs code'
        : /^(?:browser_|inspect_page|gmail_|calendar_)/.test(a.toolName) ? 'It acts outside this PC'
          : a.gate === 'mutation' ? 'It acts outside this chat' : a.gate);
    if (why) rows.push(['Why it asks', why]);
    return { kind: 'tool', approvalId: a.approvalId, title, rows, detail: a.detail ?? '', allowLabel: named?.allow ?? `Allow: ${title}` };
  }
  if (s.pendingImageApproval) {
    return {
      kind: 'image',
      approvalId: s.pendingImageApproval.approvalId,
      title: 'Generate image',
      rows: [['Action', 'Generate an image locally (ComfyUI)']],
      detail: s.pendingImageApproval.request?.prompt ?? '',
      allowLabel: 'Generate image',
    };
  }
  if (s.pendingWeatherApproval) {
    return {
      kind: 'weather',
      approvalId: s.pendingWeatherApproval.approvalId,
      title: 'Look up weather',
      rows: [['Action', 'Fetch the weather forecast over the network']],
      detail: '',
      allowLabel: 'Look up weather',
    };
  }
  return null;
}

export function phoneState(s: DesktopSnapshot): PhoneState {
  const running = Boolean(s.running);
  const activities = Array.isArray(s.workspaceActivities) ? s.workspaceActivities : [];
  let activity: PhoneState['activity'] = null;
  if (running) {
    for (let i = activities.length - 1; i >= 0; i -= 1) {
      const a = activities[i];
      if (a && a.state === 'running') {
        activity = { title: String(a.title ?? ''), kind: String(a.kind ?? ''), startedAt: String(a.startedAt ?? '') };
        break;
      }
    }
  }
  const folder = typeof s.folder === 'string' && s.folder.trim() ? path.win32.basename(s.folder.replace(/[\\/]+$/, '')) : null;
  return {
    coreState: s.coreState === 'connected' ? 'connected' : s.coreState === 'starting' || s.coreState === 'reconnecting' ? 'connecting' : 'offline',
    model: s.modelIsAuto ? (s.autoRouting === 'on' ? 'Auto (measured)' : 'Auto') : (s.model ? shortModelName(s.model) : 'Auto'),
    modelNote: phoneModelNote(s, running),
    running,
    attemptId: s.attemptId ?? null,
    conversationId: s.selectedConversationId ?? null,
    runningElsewhere: Boolean(running && s.activeConversationId && s.activeConversationId !== s.selectedConversationId),
    activity,
    decision: phoneDecision(s),
    lastTurnOutcome: s.lastTurnOutcome ?? null,
    blockedReason: s.blockedReason ?? null,
    workspace: folder,
    internetOn: s.internetOn !== false,
    // The plan is not part of the snapshot; the server fills it in from the plan_updated events (PhonePlanTracker).
    plan: null,
  };
}

/** "Gemma4 26B is loading", or "Gemma4 26B is next" while the running task finishes on the model it began with. */
function phoneModelNote(s: DesktopSnapshot, running: boolean): string | null {
  const name = (ref: string) => (ref === '__auto__' ? 'Auto' : shortModelName(ref));
  if (s.modelLoading) return `${name(s.modelLoading)} is loading`;
  if (running && s.model && s.modelPicked && s.modelPicked !== '__auto__' && s.modelPicked !== s.model) return `${name(s.modelPicked)} is next`;
  return null;
}

/** The phone's own bounds for a plan: at most 20 steps, at most 160 characters a step. */
export const PHONE_PLAN_MAX_STEPS = 20;
export const PHONE_PLAN_MAX_CHARS = 160;

/**
 * A plan as it goes to the phone: at most 20 steps, each one a single line of at most 160 characters with one plain
 * status word; anything else is dropped. Returns null when nothing usable remains (no plan, or an empty one).
 */
export function phonePlanSteps(raw: unknown): PhonePlanStep[] | null {
  if (!Array.isArray(raw)) return null;
  const steps: PhonePlanStep[] = [];
  for (const item of raw) {
    if (steps.length >= PHONE_PLAN_MAX_STEPS) break;
    if (!item || typeof item !== 'object') continue;
    const entry = item as { content?: unknown; status?: unknown };
    const content = typeof entry.content === 'string' ? entry.content.replace(/\s+/g, ' ').trim().slice(0, PHONE_PLAN_MAX_CHARS) : '';
    if (!content) continue;
    const status = entry.status === 'completed' || entry.status === 'in_progress' ? entry.status : 'pending';
    steps.push({ content, status });
  }
  return steps.length ? steps : null;
}

/**
 * The plan of the job running now, as the Core events carry it. Plans are kept per request: the plan of an earlier job is
 * never the plan of a new one, and work that goes on under a new attempt id after an approval keeps its plan. Only the
 * last few are kept.
 */
export class PhonePlanTracker {
  private readonly byJob = new Map<string, PhonePlanStep[]>();

  /** Notes a session event; only a plan_updated event of an attempt changes anything. */
  note(event: Pick<DesktopActivityEvent, 'eventType' | 'attemptId' | 'requestId' | 'detail'>): void {
    const job = event.requestId || event.attemptId;
    if (event.eventType !== 'plan_updated' || !job) return;
    const steps = phonePlanSteps(event.detail?.plan);
    if (!steps) return;
    this.byJob.delete(job);
    this.byJob.set(job, steps);
    if (this.byJob.size > 8) this.byJob.delete(this.byJob.keys().next().value as string);
  }

  /** The plan of what runs now, or null when it has none (or nothing runs). */
  currentFor(now: { running: boolean; requestId?: string | null; attemptId?: string | null }): PhonePlanStep[] | null {
    const job = now.requestId || now.attemptId;
    return now.running && job ? this.byJob.get(job) ?? null : null;
  }
}

const EVENT_TEXT_KINDS = new Set(['result', 'conversation_message', 'error', 'cancelled']);

/** A session event as the phone sees it: no tool arguments, check details or token counts. */
export function phoneEvent(e: DesktopActivityEvent): Record<string, unknown> {
  const out: Record<string, unknown> = { kind: e.kind, at: e.at, summary: typeof e.summary === 'string' ? e.summary.slice(0, 500) : '' };
  if (e.attemptId) out.attemptId = e.attemptId;
  if (e.conversationId) out.conversationId = e.conversationId;
  if (e.eventType) out.eventType = e.eventType;
  if (e.toolName) out.toolName = e.toolName;
  if (e.messageRole) out.messageRole = e.messageRole;
  if (e.clientOrigin) out.clientOrigin = e.clientOrigin;
  if (EVENT_TEXT_KINDS.has(e.kind) && typeof e.text === 'string') out.text = e.text;
  return out;
}