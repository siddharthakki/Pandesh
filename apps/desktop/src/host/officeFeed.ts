// Read-only adapter: Pandesh runtime events -> Agent Office events.
//
// Input is Core's existing `RuntimeEventRecord` (the append-only `runtime_events` log the desktop
// already receives live and can page through with GET /v1/runtime-events?after=). Output is the
// event shape the office already understands (the same one its Claude Code hooks send).
//
// Privacy rule: nothing free-form ever leaves this file. An office event is built only from
//   - fixed English labels written here,
//   - identifiers that pass SAFE_ID (tool names, model tags, agent ids, enum values),
//   - numbers.
// Prompts, tool arguments, outputs, paths, titles, reasons, errors and email fields in `metadata`
// are never read. A value that fails SAFE_ID becomes a generic label.
//
// It never writes anything and owns no state beyond small in-memory maps (attempt -> agent).

export interface RuntimeEventLike {
  sequence: number;
  domain: string;
  entityId: string;
  eventType: string;
  createdAt: string;
  metadata: Record<string, unknown> | string | null;
}

/** One office event, as the office's live handler expects it. */
export type OfficeEvent = Record<string, unknown> & { hook: string };

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;
const MAX_ATTEMPTS = 500;

/** Pandesh's coordinating agent sits at the office's manager desk. */
const MANAGER = 'manager';
const LOCAL_MODELS = 'local-models';
const ROUTINES = 'routines';
const ROUTINE_DOMAINS = new Set(['assistant_routine', 'scout_routine', 'watchdog_routine', 'background_task']);
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'recovery_required']);

const safe = (v: unknown, fallback: string): string => (typeof v === 'string' && SAFE_ID.test(v) ? v : fallback);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const agentId = (v: unknown): string => {
  const id = safe(v, '');
  return !id || id === 'chief' ? MANAGER : id.toLowerCase();
};
/** "daily_brief_delivered" -> "Daily brief delivered" (event types are code identifiers, never data). */
const humanize = (eventType: string): string => {
  const t = safe(eventType, 'activity').replace(/[_.:/-]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const meta = (e: RuntimeEventLike): Record<string, unknown> => {
  if (!e.metadata) return {};
  if (typeof e.metadata === 'string') {
    try { const m = JSON.parse(e.metadata); return m && typeof m === 'object' ? m : {}; } catch { return {}; }
  }
  return e.metadata;
};

export class OfficeFeed {
  /** attemptId -> office agent id */
  private attempts = new Map<string, string>();
  /** attemptId -> coding agents it started (so they leave when the attempt ends) */
  private coders = new Map<string, Set<string>>();

  /** Maps one runtime event to zero or more office events. Never throws. */
  map(e: RuntimeEventLike): OfficeEvent[] {
    try { return this.mapUnsafe(e); } catch { return []; }
  }

  private agentOf(attemptId: unknown): string {
    return (typeof attemptId === 'string' && this.attempts.get(attemptId)) || MANAGER;
  }

  private remember(attemptId: string, agent: string): void {
    this.attempts.delete(attemptId);
    this.attempts.set(attemptId, agent);
    if (this.attempts.size > MAX_ATTEMPTS) this.attempts.delete(this.attempts.keys().next().value as string);
  }

  /** The office's "hand a task to a teammate" pair: the teammate walks to their desk and works in the background. */
  private spawn(from: string, to: string, useId: string, task: string): OfficeEvent[] {
    return [
      { hook: 'PreToolUse', tool: 'Agent', agent_type: from, tool_use_id: useId, input: { subagent_type: to, description: task } },
      { hook: 'PostToolUse', tool: 'Agent', agent_type: from, tool_use_id: useId, async: true },
    ];
  }

  private mapUnsafe(e: RuntimeEventLike): OfficeEvent[] {
    const m = meta(e);
    const type = e.eventType;

    if (ROUTINE_DOMAINS.has(e.domain)) {
      const failed = /fail|error/.test(type);
      return [{ hook: 'Log', agent: ROUTINES, text: humanize(type), severity: failed ? 'moderate' : 'info', source: e.domain }];
    }

    switch (e.domain) {
      case 'request':
        if (type === 'request_created') return [{ hook: 'UserPromptSubmit', prompt: 'New request' }];
        return [];

      case 'approval': {
        const who = this.agentOf(m.attemptId);
        const tool = safe(m.toolName, 'an action');
        if (type === 'approval_requested') return [{ hook: 'Log', agent: who, text: `Waiting for your approval: ${tool}`, severity: 'minor', source: 'approval' }];
        if (type === 'approval_resolved') return [{ hook: 'Log', agent: who, text: `Approval ${safe(m.resolution, 'resolved')}: ${tool}`, severity: 'info', source: 'approval' }];
        if (type === 'approval_expired') return [{ hook: 'Log', agent: who, text: `Approval expired: ${tool}`, severity: 'minor', source: 'approval' }];
        return [];
      }

      case 'notification':
        if (type === 'notification_failed') return [{ hook: 'Log', agent: ROUTINES, text: 'A notification could not be delivered', severity: 'minor', source: 'notification' }];
        return [];

      case 'attempt':
        return this.attempt(e.entityId, type, m);

      default:
        return [];
    }
  }

  private attempt(attemptId: string, type: string, m: Record<string, unknown>): OfficeEvent[] {
    const who = this.agentOf(attemptId);
    switch (type) {
      case 'attempt_created':
        if (!this.attempts.has(attemptId)) this.remember(attemptId, MANAGER);
        return [];

      case 'agent_scope_applied': {
        const agent = agentId(m.agentId);
        const before = this.attempts.get(attemptId);
        this.remember(attemptId, agent);
        if (agent === MANAGER || before === agent) return [];
        return this.spawn(MANAGER, agent, attemptId, 'Specialist task');
      }

      case 'agent_delegated': {
        const to = agentId(m.toAgentId);
        const child = safe(m.childAttemptId, '');
        if (child) this.remember(child, to);
        return to === who ? [] : this.spawn(who, to, child || `${attemptId}:${to}`, 'Handoff');
      }

      case 'specialist_routed_by_core': {
        const agent = agentId(m.agent);
        if (agent === MANAGER || agent === who) return [];
        this.remember(attemptId, agent);
        return this.spawn(MANAGER, agent, attemptId, 'Specialist task');
      }

      case 'coding_agent_started': {
        const coder = agentId(m.agent);
        let set = this.coders.get(attemptId);
        if (!set) this.coders.set(attemptId, (set = new Set()));
        set.add(coder);
        return this.spawn(who, coder, `${attemptId}:${coder}`, 'Coding task');
      }

      case 'coding_agent_finished': {
        const coder = agentId(m.agent);
        this.coders.get(attemptId)?.delete(coder);
        const bad = m.timedOut === true || (num(m.exit) !== null && m.exit !== 0);
        const out: OfficeEvent[] = [];
        if (bad) out.push({ hook: 'Log', agent: coder, text: m.timedOut === true ? 'Coding agent timed out' : 'Coding agent exited with an error', severity: 'major', source: 'coding' });
        out.push({ hook: 'SubagentStop', agent_type: coder });
        return out;
      }

      case 'tool_call': {
        const tool = safe(m.toolName, 'tool');
        if (tool === 'delegate_to_opencode') {
          let set = this.coders.get(attemptId);
          if (!set) this.coders.set(attemptId, (set = new Set()));
          set.add('opencode');
          return this.spawn(who, 'opencode', `${attemptId}:opencode`, 'Coding task');
        }
        return [{ hook: 'PreToolUse', tool, agent_type: who, input: {} }];
      }

      case 'tool_result': {
        const tool = safe(m.toolName, 'tool');
        if (m.success === false) return [{ hook: 'PostToolUseFailure', tool, agent_type: who, error: 'returned an error', severity: 'moderate' }];
        return [{ hook: 'PostToolUse', tool, agent_type: who }];
      }

      case 'model_loading_started':
        return [{ hook: 'Log', agent: LOCAL_MODELS, text: `Loading ${safe(m.model, 'a model')}`, severity: 'info', source: 'ollama' }];

      case 'model_call': {
        const model = safe(m.model, 'model');
        const ms = num(m.totalMs);
        const label = ms === null ? model : `${model} · ${(ms / 1000).toFixed(1)} s`;
        const failed = typeof m.status === 'string' && /fail|error|timeout/.test(m.status);
        return [
          { hook: 'PreToolUse', tool: label, agent_type: LOCAL_MODELS, input: {} },
          failed
            ? { hook: 'PostToolUseFailure', tool: model, agent_type: LOCAL_MODELS, error: 'returned an error', severity: 'moderate' }
            : { hook: 'PostToolUse', tool: model, agent_type: LOCAL_MODELS },
        ];
      }

      case 'cloud_turn_started':
        return [{ hook: 'Log', agent: who, text: `Cloud model: ${safe(m.provider, 'provider')}`, severity: 'info', source: 'cloud' }];

      case 'attempt_escalated':
        return [{ hook: 'Log', agent: who, text: 'Escalated to another model', severity: 'info', source: 'routing' }];
      case 'escalation_exhausted':
        return [{ hook: 'Log', agent: who, text: 'No stronger model available', severity: 'moderate', source: 'routing' }];
      case 'turn_blocked':
        return [{ hook: 'Log', agent: who, text: 'Task blocked', severity: 'moderate', source: 'task' }];

      case 'attempt_transitioned': {
        const to = safe(m.to, '');
        if (to === 'waiting_for_approval') return [{ hook: 'Log', agent: who, text: 'Waiting for your approval', severity: 'minor', source: 'approval' }];
        if (!TERMINAL.has(to)) return [];
        const out: OfficeEvent[] = [];
        for (const coder of this.coders.get(attemptId) ?? []) out.push({ hook: 'SubagentStop', agent_type: coder });
        this.coders.delete(attemptId);
        const failed = to === 'failed' || to === 'recovery_required';
        if (failed) out.push({ hook: 'Log', agent: who, text: to === 'failed' ? 'Task failed' : 'Task needs recovery', severity: 'major', source: 'task' });
        if (who === MANAGER) out.push(failed ? { hook: 'StopFailure', error: 'Task failed', severity: 'major' } : { hook: 'Stop' });
        else out.push({ hook: 'SubagentStop', agent_type: who });
        return out;
      }

      default:
        return [];
    }
  }
}

/**
 * Historical playback: turns a stretch of past runtime events into the office's replay format
 * `{ title, recordedAt, events: [{ t, ev }] }` (t = ms since the first event; the office squeezes long gaps).
 */
export function toReplay(records: RuntimeEventLike[], title = 'Pandesh activity'): { title: string; recordedAt: string | null; events: { t: number; ev: OfficeEvent }[] } {
  const feed = new OfficeFeed();
  const sorted = [...records].sort((a, b) => a.sequence - b.sequence);
  const t0 = sorted.length ? Date.parse(sorted[0].createdAt) || 0 : 0;
  const events: { t: number; ev: OfficeEvent }[] = [];
  for (const r of sorted) {
    const t = Math.max(0, (Date.parse(r.createdAt) || t0) - t0);
    for (const ev of feed.map(r)) events.push({ t, ev });
  }
  return { title, recordedAt: sorted[0]?.createdAt ?? null, events };
}
