/**
 * What the mission card shows, derived from Core's mission record (core/api/missionRoutes.ts → MissionView). Pure, so
 * it is tested without a window.
 */
import { proofOfSteps } from '../../../../core/shared/receiptView';

export interface StepEvidence { verified: Array<{ tool: string; count: number }>; unrelated: string[]; failed: string[]; unbacked: string[]; totalCalls: number; modelCalls?: number; seconds?: number; caveats?: string[]; checked?: string; notChecked?: string[] }
export interface MissionFile { path: string; bytes: number | null; kind: string; exists: boolean }
export interface StepView {
  id: string; idx: number; agentId: string; kind: 'work' | 'review'; title: string; brief: string;
  status: 'pending' | 'running' | 'succeeded' | 'unverified' | 'failed' | 'skipped' | 'cancelled';
  resultText: string | null; evidence: StepEvidence | null; artifacts: MissionFile[]; error: string | null; startedAt: string | null; completedAt: string | null;
  /** List items: what stays open, and why an item is open. */
  open?: string[]; cause?: { kind: string; text: string } | null;
}
export interface MissionView {
  /** Set when the mission is a list that is worked through item by item. */
  list?: { maxWorkMs: number; until: string | null; pauseRequested?: boolean } | null;
  id: string; conversationId: string; objective: string;
  status: 'running' | 'completed' | 'completed_with_issues' | 'failed' | 'cancelled' | 'interrupted' | 'paused';
  workspaceRoot: string | null; resultSummary: string | null; reportMessageId: string | null; cancelRequestedAt: string | null;
  createdAt: string; updatedAt: string; completedAt: string | null;
  steps: StepView[]; agentNames: Record<string, string>;
  liveActivity: { tool: string; status: string; at: string } | null;
  pendingApprovals: Array<{ approvalId: string; toolName: string; text: string; agentName: string | null; requestedAt: string }>;
}

const DONE = new Set(['succeeded', 'unverified']);

export function missionProgress(m: MissionView): { done: number; total: number; percent: number } {
  const done = m.steps.filter((s) => DONE.has(s.status)).length;
  const total = m.steps.length || 1;
  const running = m.steps.some((s) => s.status === 'running') ? 0.5 : 0;
  return { done, total: m.steps.length, percent: Math.min(100, Math.round(((done + running) / total) * 100)) };
}

/**
 * How long the mission has actually been working: from the earliest start among the steps running now. A mission that was
 * interrupted and resumed is not charged for the time it sat idle (its `createdAt` can be days ago). Null while no step runs.
 */
export function missionActiveMs(m: MissionView, now: number): number | null {
  const starts = m.steps.filter((s) => s.status === 'running' && s.startedAt).map((s) => Date.parse(s.startedAt as string)).filter(Number.isFinite);
  return starts.length ? Math.max(0, now - Math.min(...starts)) : null;
}

/** Milliseconds since Core last recorded anything for this mission (its heartbeat). */
export function missionHeartbeatMs(m: MissionView, now: number): number {
  return Math.max(0, now - Date.parse(m.updatedAt));
}

const isOpenItem = (s: StepView) => s.status === 'failed' || (s.status === 'skipped' && Boolean(s.cause));

/** Where a list stands: "7 of 23 done, 1 open, working on: Sort the invoices". Null for an ordinary mission. */
export function listProgressLine(m: MissionView): string | null {
  if (!m.list) return null;
  const { done, total } = missionProgress(m);
  const unchecked = m.steps.filter((s) => s.status === 'unverified').length;
  const open = m.steps.filter(isOpenItem).length;
  const now = m.steps.find((s) => s.status === 'running');
  return [`${done} of ${total} done`, unchecked ? `${unchecked} not checked` : '', open ? `${open} open` : '',
    m.status !== 'running' ? '' : m.cancelRequestedAt ? 'stopping' : m.list.pauseRequested && now ? `pausing after: ${now.title}` : now ? `working on: ${now.title}` : 'waiting to go on'].filter(Boolean).join(', ');
}

export function canContinue(m: MissionView): boolean {
  return m.status === 'failed' || m.status === 'cancelled' || m.status === 'interrupted' || m.status === 'paused' || (Boolean(m.list) && m.status === 'completed_with_issues' && m.steps.some((s) => !DONE.has(s.status)));
}

/** The card's first words: the phase the mission is in, never a guess about its content. */
export function missionHeadline(m: MissionView): string {
  if (m.list) {
    if (m.status === 'running') return m.pendingApprovals.length ? 'List · waiting for your OK' : m.cancelRequestedAt ? 'List · stopping' : m.list.pauseRequested ? 'List · pausing' : 'List · working';
    return { completed: 'List finished · every item checked', completed_with_issues: m.steps.some(isOpenItem) ? 'List worked through · points left' : 'List worked through · not everything checked', cancelled: 'List stopped by you', interrupted: 'List interrupted', paused: 'List paused', failed: 'List stopped' }[m.status];
  }
  if (m.status === 'running') {
    if (m.pendingApprovals.length) return 'Mission · waiting for your OK';
    if (m.cancelRequestedAt) return 'Mission · stopping';
    const s = m.steps.find((x) => x.status === 'running');
    if (!s) return 'Mission · starting';
    return `Mission · ${s.kind === 'review' ? 'reviewing' : 'working'} · ${m.agentNames[s.agentId] ?? s.agentId}`;
  }
  if (m.status === 'completed') return proofOfSteps(m.steps).proven ? 'Mission done · checked' : 'Mission done · not checked';
  if (m.status === 'completed_with_issues') return m.steps.some((s) => (s.evidence?.caveats ?? []).length > 0) ? 'Mission finished · not everything checked' : 'Mission finished · points to check';
  if (m.status === 'cancelled') return 'Mission cancelled';
  if (m.status === 'interrupted') return 'Mission interrupted';
  return 'Mission stopped';
}

const TOOL_WORDS: Record<string, string> = {
  media_produce_video: 'producing the video', media_inspect: 'inspecting the media file', run_system_diagnostics: 'running system diagnostics',
  system_hardware_telemetry: 'reading hardware telemetry', read_file: 'reading a file', list_directory: 'listing a folder', search_files: 'searching files',
  write_file: 'writing a file', run_checks: 'running checks', web_research: 'searching the web', delegate_to_opencode: 'working with OpenCode',
  delegate_to_coding_agent: 'working with the coding engine', desktop_read_window: 'reading a window', desktop_windows_list: 'listing open windows',
};

export function toolWords(tool: string): string {
  return TOOL_WORDS[tool] ?? tool.replace(/_/g, ' ');
}

function secondsWord(n: number): string {
  return n >= 60 ? `${Math.floor(n / 60)}m ${String(n % 60).padStart(2, '0')}s` : `${n}s`;
}

export function describeStep(step: StepView, mission: MissionView, now: number): { agent: string; state: string; sub: string; mark: 'done' | 'warn' | 'fail' | 'run' | 'wait' } {
  const agent = mission.agentNames[step.agentId] ?? step.agentId;
  const tools = step.evidence?.verified.map((v) => `${v.tool}${v.count > 1 ? ` ×${v.count}` : ''}`).join(', ');
  switch (step.status) {
    case 'running': {
      const since = step.startedAt ? Math.max(0, Math.round((now - Date.parse(step.startedAt)) / 1000)) : 0;
      const waiting = mission.pendingApprovals.length > 0;
      const live = mission.liveActivity;
      const sub = waiting ? 'paused until you decide' : live ? `${live.status === 'running' || live.status === 'pending' ? 'now' : 'last'}: ${toolWords(live.tool)}` : 'thinking about the brief';
      return { agent, state: secondsWord(since), sub, mark: 'run' };
    }
    case 'succeeded': {
      // A sample that Core counted as covering everything (the mission ended clean) is no longer a warning on the step.
      const caveats = (step.evidence?.caveats ?? []).filter((c) => !(c.startsWith('Sampled') && mission.status === 'completed'));
      const state = step.evidence?.seconds ? secondsWord(step.evidence.seconds) : 'done';
      // The step ran, and its own tools say what they did not establish or deliver: that is shown, not a plain tick.
      if (caveats.length) return { agent, state, sub: `${tools ? `ran ${tools}. ` : ''}${caveats[0]}${caveats.length > 1 ? ` (+${caveats.length - 1} more)` : ''}`, mark: 'warn' };
      return { agent, state, sub: tools ? `ran ${tools}` : 'done', mark: 'done' };
    }
    case 'unverified':
      if (mission.list) return { agent, state: 'not checked', sub: step.open?.[0] ?? 'no check compared the result with what was asked', mark: 'warn' };
      return { agent, state: 'not verified', sub: tools ? `ran ${tools}; part of its report is not backed by a tool call` : 'no tool call backs its report: treat it as opinion', mark: 'warn' };
    case 'failed':
      if (mission.list) return { agent, state: 'open', sub: step.cause?.text ?? step.error ?? 'did not finish', mark: 'fail' };
      return { agent, state: 'failed', sub: step.error ?? 'did not finish', mark: 'fail' };
    case 'cancelled':
      return { agent, state: 'cancelled', sub: step.error ?? 'stopped', mark: 'warn' };
    case 'skipped':
      return { agent, state: 'not started', sub: step.error ?? 'an earlier step did not finish', mark: 'wait' };
    default:
      return { agent, state: 'waiting', sub: mission.list ? 'its turn comes' : step.kind === 'review' ? 'checks the result independently' : 'starts when the step before it is done', mark: 'wait' };
  }
}

/**
 * Which missions belong on screen: every running one (wherever it was started), and this conversation's finished ones
 * for a while after they end, newest first, at most three.
 */
export function visibleMissions(all: MissionView[], conversationId: string | null, now: number): MissionView[] {
  const keepMs = 30 * 60_000;
  return all
    // This chat's own missions (running, or finished within the last half hour) and any mission anywhere that waits for a decision.
    .filter((m) => (m.conversationId === conversationId && (m.status === 'running' || m.status === 'paused' || now - Date.parse(m.completedAt ?? m.updatedAt) < keepMs)) || (m.status === 'running' && m.pendingApprovals.length > 0))
    .sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
}
