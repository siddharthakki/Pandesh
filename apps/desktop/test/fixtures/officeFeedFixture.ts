import type { RuntimeEventLike } from '../../src/host/officeFeed';

// Private strings planted in every free-text field Pandesh records. None may reach the office.
export const SECRETS = [
  'my bank PIN is 4711',
  'C:\\Users\\someone\\Documents\\taxes-2026.pdf',
  'Invoice from Dr. Example',
  'sk-test-1234567890abcdef',
  'Meeting with Anna about the divorce',
  'ECONNREFUSED 10.0.0.5:5432 password=hunter2',
];

let seq = 0;
export const at = (s: number) => new Date(Date.UTC(2026, 10, 30, 9, 0, s)).toISOString();
const ev = (domain: string, entityId: string, eventType: string, metadata: Record<string, unknown>, s = seq): RuntimeEventLike =>
  ({ sequence: ++seq, domain, entityId, eventType, createdAt: at(s), metadata });

// One evening in Pandesh: a request handled by the chief, handed to the coding specialist, which runs
// Claude Code; local model calls; one failing tool; an approval; a routine; a failed second task.
export const FIXTURE: RuntimeEventLike[] = [
  ev('conversation', 'c1', 'conversation_renamed', { title: SECRETS[4] }, 0),
  ev('request', 'r1', 'request_created', { requestedMode: 'auto', resolvedMode: 'karke_dikha', routeReason: SECRETS[0] }, 1),
  ev('attempt', 'a1', 'attempt_created', { requestId: 'r1', kind: 'karke_dikha' }, 1),
  ev('attempt', 'a1', 'step_start', { step: 1, prompt: SECRETS[0], workspace: SECRETS[1] }, 2),
  ev('attempt', 'a1', 'model_loading_started', { model: 'gemma4:26b-a4b' }, 2),
  ev('attempt', 'a1', 'model_call', { model: 'gemma4:26b-a4b', totalMs: 8123, status: 'ok', promptTokens: 900 }, 10),
  ev('attempt', 'a1', 'agent_delegated', { toAgentId: 'coding', childAttemptId: 'a2', handoffId: 'h1', brief: SECRETS[0] }, 11),
  ev('attempt', 'a2', 'attempt_created', { requestId: 'r2' }, 11),
  ev('attempt', 'a2', 'agent_scope_applied', { agentId: 'coding', agentVersion: 3, depth: 1 }, 11),
  ev('attempt', 'a2', 'tool_call', { toolName: 'read_file', args: { path: SECRETS[1] } }, 12),
  ev('attempt', 'a2', 'tool_result', { toolName: 'read_file', success: true, output: SECRETS[2] }, 13),
  ev('attempt', 'a2', 'coding_agent_started', { agent: 'claude-code', locality: 'cloud', model: null }, 14),
  ev('approval', 'ap1', 'approval_requested', { attemptId: 'a2', toolName: 'run_command', requestedCommand: SECRETS[5], requestedPath: SECRETS[1] }, 15),
  ev('approval', 'ap1', 'approval_resolved', { attemptId: 'a2', toolName: 'run_command', resolution: 'approved', reason: SECRETS[0] }, 20),
  ev('attempt', 'a2', 'tool_call', { toolName: 'run_command', args: { command: SECRETS[5] } }, 21),
  ev('attempt', 'a2', 'tool_result', { toolName: 'run_command', success: false, output: SECRETS[5] }, 22),
  ev('attempt', 'a2', 'coding_agent_finished', { agent: 'claude-code', seconds: 40, exit: 0, timedOut: false }, 54),
  ev('attempt', 'a2', 'attempt_transitioned', { from: 'running', to: 'completed', reason: SECRETS[0] }, 55),
  ev('attempt', 'a1', 'attempt_transitioned', { from: 'running', to: 'completed', reason: null }, 56),
  ev('background_task', 't1', 'background_task_completed', { taskType: 'gmail_scan', subject: SECRETS[2], filename: SECRETS[1] }, 60),
  ev('assistant_routine', 'o1', 'daily_brief_delivered', { title: SECRETS[4], body: SECRETS[0] }, 61),
  ev('request', 'r3', 'request_created', { routeReason: SECRETS[3] }, 70),
  ev('attempt', 'a3', 'attempt_created', { requestId: 'r3' }, 70),
  ev('attempt', 'a3', 'tool_call', { toolName: SECRETS[1], args: {} }, 71), // a tool name that is not an identifier
  ev('attempt', 'a3', 'escalation_exhausted', { reason: SECRETS[5] }, 72),
  ev('attempt', 'a3', 'attempt_transitioned', { from: 'running', to: 'failed', reason: SECRETS[5] }, 73),
  ev('notification', 'n1', 'notification_failed', { error: SECRETS[5] }, 74),
  ev('memory', 'm1', 'memory_remembered', { text: SECRETS[0] }, 75),
];

