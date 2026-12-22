/** @vitest-environment jsdom */
/**
 * Conversation first: the chat shows messages, one short progress line, the result and an approval when a decision is
 * needed. Plans, timings, tool names, model and token details are in Activity, which opens only on request. Nothing
 * that failed, was left unfinished or was not checked is moved out of the chat.
 *
 * Renders the real Chat against a fake host bridge with sample data. The panda panel and a task capsule are the same
 * Chat, narrow, with their own workspace.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

type Any = Record<string, any>;
const h = React.createElement;

let messages: Any[] = [];
let receipts: Any[] = [];
let missions: Any[] = [];
const listeners = new Set<(e: Any) => void>();
const emit = (e: Any) => act(() => { for (const l of [...listeners]) l(e); });

const own: Any = {
  onEvent: (l: (e: Any) => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  openConversation: vi.fn(async (id: string) => ({ conversation: { id }, messages })),
  household: vi.fn(async (what: string) => (what === 'receiptList' ? { receipts } : what === 'missions' ? { missions } : what === 'bridgeActivity' ? { items: [] } : {})),
  getAssistantBrief: vi.fn(async () => ({ home: [] })),
  getTaskOverview: vi.fn(async () => ({ tasks: [], queued: [] })),
  listArtifacts: vi.fn(async () => []),
  listWorkshops: vi.fn(async () => []),
  folderAutoMigrationPlan: vi.fn(async () => null),
  resolveApproval: vi.fn(async () => null),
  resolveAssistantApproval: vi.fn(async () => null),
};
const bridge: Any = new Proxy(own, { get: (t, k: string) => (k in t ? t[k] : (t[k] = vi.fn(async () => null))) });

let Chat: typeof import('../renderer-v2/src/Chat').Chat;
let MissionDock: typeof import('../renderer-v2/src/Missions').MissionDock;
let resetRunStore: () => void;

beforeAll(async () => {
  (window as unknown as { desktop: unknown }).desktop = bridge;
  ({ Chat } = await import('../renderer-v2/src/Chat'));
  ({ MissionDock } = await import('../renderer-v2/src/Missions'));
  ({ resetRunStore } = await import('../renderer-v2/src/runStore'));
});
beforeEach(() => { messages = []; receipts = []; missions = []; });
afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); act(() => resetRunStore()); });

const snap = (over: Any = {}): Any => ({
  coreState: 'connected', running: false, voiceMode: false, model: 'gemma4:12b', provider: 'ollama', selectedInferenceProvider: 'ollama',
  attemptId: null, awaitingApproval: false, pendingApproval: null, workspaceActivities: [], lastTurnOutcome: null, blockedReason: null,
  selectedConversationId: 'c1', activeConversationId: 'c1', installedModels: ['gemma4:12b'], contextEnvelope: 65536,
  modelServerReachable: true, localSpeech: { capability: 'unavailable' }, ...over,
});
const user = { id: 'm1', role: 'user', content: 'Make the sample report', createdAt: '2026-12-22T09:00:00.000Z' };
const reply = { id: 'm2', role: 'assistant', content: 'Here is the sample report.', model: 'sample-model:12b', createdAt: '2026-12-22T09:00:30.000Z' };
const tool = { id: 'i1', conversationId: 'c1', taskId: 'a1', capability: 'terminal', state: 'completed', startedAt: user.createdAt, endedAt: reply.createdAt, title: 'Running sample check' };
const approval = (conversationId = 'c1') => ({ approvalId: 'ap1', gate: 'mutation', toolName: 'write_file', scope: 'Write a file', paths: ['D:\\sample\\report.md'], detail: 'sample detail', conversationId });

/** Where a chat is shown: the main window, the panda panel and a task capsule. */
const SURFACES = [
  { name: 'main chat', narrow: false, workspace: 'main' as const },
  { name: 'panda panel', narrow: true, workspace: 'companion' as const },
  { name: 'task capsule', narrow: true, workspace: 'capsule:abcdef012345' as const },
];

function chat(snapshot: Any, surface: { narrow: boolean; workspace: any } = SURFACES[0]) {
  return h(Chat, {
    snapshot: snapshot as never, snapshotError: null, refresh: () => undefined, narrow: surface.narrow, workspace: surface.workspace,
    openConversationId: 'c1', onOpenPalette: () => undefined, onOpenBoard: () => undefined,
  });
}
const activity = () => screen.queryByRole('complementary', { name: 'Activity and preview' });
const activityButton = () => screen.getByRole('button', { name: 'Activity' }) as HTMLButtonElement;

describe('a running task', () => {
  const running = () => snap({ running: true, attemptId: 'a1', workspaceActivities: [{ ...tool, state: 'running', endedAt: null }] });
  const plan = [{ content: 'Read the sample', status: 'completed' }, { content: 'Write the summary', status: 'in_progress' }, { content: 'Check it', status: 'pending' }];

  it('shows one short line: what is happening and which step; no plan list, timer or second Stop', async () => {
    messages = [user];
    render(chat(running()));
    await screen.findByText(user.content);
    emit({ kind: 'activity', at: new Date().toISOString(), attemptId: 'a1', domain: 'attempt', eventType: 'plan_updated', detail: { plan } });
    const line = document.querySelector('.thinking') as HTMLElement;
    expect(line.textContent).toBe('Write the summarystep 2 of 3');
    expect(screen.queryByText('Read the sample')).toBeNull();
    expect(screen.getAllByRole('button', { name: /stop/i })).toHaveLength(1);
    expect(activity()).toBeNull();
  });

  it('Activity stays closed through a long wait, opens on request with the plan and diagnostics, and closes again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      messages = [user];
      render(chat(running()));
      await screen.findByText(user.content);
      emit({ kind: 'activity', at: new Date().toISOString(), attemptId: 'a1', domain: 'attempt', eventType: 'plan_updated', detail: { plan } });
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(activity()).toBeNull();
      expect(activityButton().getAttribute('aria-expanded')).toBe('false');
      activityButton().focus();
      fireEvent.click(activityButton());
      const pane = activity()!;
      expect(pane.contains(document.activeElement)).toBe(true);
      expect(within(pane).getByText('Read the sample')).toBeTruthy();
      expect(within(pane).queryByText(/Context: 64K/)).toBeNull();
      fireEvent.click(within(pane).getByRole('button', { name: 'Technical details' }));
      expect(within(pane).getByText('Context: 64K tokens')).toBeTruthy();
      fireEvent.click(within(pane).getByRole('button', { name: 'Close' }));
      expect(activity()).toBeNull();
      expect(document.activeElement).toBe(activityButton());
    } finally { vi.useRealTimers(); }
  });
});

describe('a message sent while another chat works', () => {
  const elsewhere = () => snap({ running: true, attemptId: 'other', activeConversationId: 'c2' });
  const write = async (text: string) => {
    const box = document.getElementById('v2-ask') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(/Waiting for the task in another chat/);
    return box;
  };

  it('waits in its window, says so, and starts by itself', async () => {
    messages = [user, reply];
    let start: (v: unknown) => void = () => undefined;
    bridge.submitTask = vi.fn(() => new Promise((r) => { start = r; }));
    render(chat(elsewhere(), SURFACES[2]));
    await screen.findByText(reply.content);
    await write('and now the second one');
    expect(bridge.submitTask).toHaveBeenCalledTimes(1);
    await act(async () => { start({ attemptId: 'a9', requestId: 'r9', model: 'm' }); });
    expect(screen.queryByText(/Waiting for the task in another chat/)).toBeNull();
    expect(screen.queryByText(/Not sent/)).toBeNull();
  });

  it('can be taken back: the text returns to the box and nothing is called an error', async () => {
    messages = [user, reply];
    let stop: (e: Error) => void = () => undefined;
    bridge.submitTask = vi.fn(() => new Promise((_r, j) => { stop = j; }));
    bridge.takeBackSend = vi.fn(async () => { stop(new Error("Error invoking remote method 'desktop:submitTask': Error: Taken back before it was sent.")); return true; });
    render(chat(elsewhere(), SURFACES[2]));
    await screen.findByText(reply.content);
    const box = await write('and now the second one');
    fireEvent.click(screen.getByRole('button', { name: 'Take it back' }));
    await screen.findByText('Taken back. Your message is in the box again.');
    expect(box.value).toBe('and now the second one');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a finished turn', () => {
  const receipt = (over: Any = {}) => ({
    attemptId: 'a1', messageId: 'm2', state: 'UNVERIFIED',
    dimensions: { completion: { result: 'met', reason: '' }, correctness: { result: 'not_checked', checks: [] }, scope: { result: 'within', extras: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } },
    evidence: { model: 'sample-model:12b', durationMs: 4200, approvals: [] }, ...over,
  });

  it('shows the reply and time, not the model name; the model is listed in Activity', async () => {
    messages = [user, reply];
    render(chat(snap({ lastTurnOutcome: 'completed', attemptId: 'a1', workspaceActivities: [tool] })));
    await screen.findByText(reply.content);
    expect(screen.queryByText(/sample-model/)).toBeNull();
    expect(activity()).toBeNull();
    fireEvent.click(activityButton());
    fireEvent.click(within(activity()!).getByRole('button', { name: 'Technical details' }));
    expect(within(activity()!).getByText(/answered by sample-model:12b/)).toBeTruthy();
  });

  it('says "not checked" once, with no Retry when nothing is unfinished; the full receipt opens in Activity', async () => {
    messages = [user, reply];
    receipts = [receipt()];
    render(chat(snap({ lastTurnOutcome: 'completed' })));
    const card = await screen.findByRole('group', { name: 'Receipt: Done, but not checked' });
    expect(card.textContent!.match(/not checked/gi)).toHaveLength(1);
    expect(within(card).queryByRole('button', { name: 'Retry the unfinished work' })).toBeNull();
    expect(card.textContent).not.toContain('sample-model');
    fireEvent.click(within(card).getByRole('button', { name: 'Details' }));
    const pane = activity()!;
    expect(within(pane).getByText('Model: sample-model:12b')).toBeTruthy();
    expect(within(pane).getByRole('button', { name: 'Copy report' })).toBeTruthy();
    expect(within(pane).queryByRole('button', { name: 'Retry the unfinished work' })).toBeNull();
  });
});

describe('an unchecked turn with something missing', () => {
  it('offers to retry', async () => {
    messages = [user, reply];
    receipts = [{
      attemptId: 'a1', messageId: 'm2', state: 'UNVERIFIED',
      dimensions: { completion: { result: 'met', reason: '' }, correctness: { result: 'not_checked', checks: [] }, scope: { result: 'within', extras: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } },
      evidence: { unfinished: ['the second sample'] },
    }];
    render(chat(snap({ lastTurnOutcome: 'completed' })));
    const card = await screen.findByRole('group', { name: 'Receipt: Done, but not checked' });
    expect(card.textContent).toContain('Missing: the second sample');
    expect(within(card).getByRole('button', { name: 'Retry the unfinished work' })).toBeTruthy();
  });
});

describe('a failed turn', () => {
  it('says so in the chat in plain words, with what is missing and a way to retry, without opening Activity', async () => {
    messages = [user, reply];
    receipts = [{
      attemptId: 'a1', messageId: 'm2', state: 'PARTIAL',
      dimensions: { completion: { result: 'partly', reason: 'the second file was not made' }, correctness: { result: 'contradicted', checks: [{ tool: 't', name: 'sample file on disk', ok: false }] }, scope: { result: 'within', extras: [] }, honesty: { result: 'corrected', withheldClaims: 1, leadLine: true } },
      evidence: { deliverables: { expected: ['b.md'], present: [], missing: ['b.md'] } },
    }];
    render(chat(snap({ lastTurnOutcome: 'failed', blockedReason: 'the sample command exited 1', attemptId: 'a1', workspaceActivities: [{ ...tool, state: 'failed' }] })));
    expect(await screen.findByText('The last turn failed: the sample command exited 1')).toBeTruthy();
    const card = await screen.findByRole('group', { name: 'Receipt: Partly done' });
    for (const words of ['the second file was not made', 'Check failed', 'FAILED: sample file on disk', 'Missing: b.md', 'Reply corrected by Pandesh']) expect(card.textContent).toContain(words);
    expect(within(card).getByRole('button', { name: 'Retry the unfinished work' })).toBeTruthy();
    expect(activity()).toBeNull();
  });

  it('says on a closed mission card that a step is not verified', async () => {
    const step = { id: 's1', idx: 0, agentId: 'research', kind: 'work', title: 'Sample step', brief: '', status: 'unverified', artifacts: [], evidence: null, error: null, startedAt: null };
    missions = [{ id: 'mi1', conversationId: 'c1', objective: 'Sample mission', status: 'running', steps: [step], agentNames: {}, pendingApprovals: [], createdAt: user.createdAt, updatedAt: new Date().toISOString() }];
    render(h(MissionDock, { conversationId: 'c1', narrow: false, onReport: () => undefined }));
    expect(await screen.findByText(/Sample step: not verified\. no tool call backs its report/)).toBeTruthy();
  });

  it('says an interrupted task was interrupted', async () => {
    messages = [user];
    render(chat(snap({ attemptId: 'a1' })));
    await screen.findByText(user.content);
    emit({ kind: 'activity', at: new Date().toISOString(), attemptId: 'a1', domain: 'attempt', eventType: 'attempt_approval_orphaned' });
    expect(screen.getByText(/The last task was interrupted: Core restarted/)).toBeTruthy();
    expect(activity()).toBeNull();
  });
});

describe('an approval is visible and answerable', () => {
  for (const surface of SURFACES) {
    it(`in the ${surface.name}`, async () => {
      messages = [user];
      render(chat(snap({ running: true, attemptId: 'a1', awaitingApproval: true, pendingApproval: approval() }), surface));
      await screen.findByText(user.content);
      const card = screen.getByRole('region', { name: 'Approval needed: Write a file' });
      expect(card.textContent).toContain('D:\\sample\\report.md');
      expect(card.textContent).not.toContain('write_file');
      expect(screen.getByRole('button', { name: 'Allow writing this file' })).toBeTruthy();
      expect(activity()).toBeNull();
      expect(activityButton().disabled).toBe(surface.narrow);
      fireEvent.click(screen.getByRole('button', { name: "Don't allow" }));
      await waitFor(() => expect(own.resolveApproval).toHaveBeenCalledWith('ap1', 'rejected', undefined));
    });
  }

  for (const surface of SURFACES.filter((s) => s.narrow)) {
    it(`from another chat, in the ${surface.name}`, async () => {
      render(chat(snap({ running: true, activeConversationId: 'c9', pendingApproval: approval('c9') }), surface));
      const bar = await screen.findByRole('group', { name: 'Decide: Write a file (another chat)' });
      fireEvent.click(within(bar).getByRole('button', { name: 'Allow writing this file' }));
      await waitFor(() => expect(own.resolveApproval).toHaveBeenCalledWith('ap1', 'approved', undefined));
    });
  }

  it('an Activity pane already open in a panel steps aside for the approval', async () => {
    messages = [user, reply];
    const { rerender } = render(chat(snap(), SURFACES[1]));
    await screen.findByText(reply.content);
    fireEvent.click(activityButton());
    expect(activity()).toBeTruthy();
    rerender(chat(snap({ pendingApproval: approval() }), SURFACES[1]));
    expect(activity()).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow writing this file' })).toBeTruthy();
  });

  it('in a main chat with no messages yet', () => {
    render(chat(snap({ pendingApproval: approval(undefined) })));
    expect(screen.getByRole('button', { name: 'Allow writing this file' })).toBeTruthy();
  });

  it('on a mission card, even one the person had closed', async () => {
    const mission = { id: 'mi1', conversationId: 'c1', objective: 'Sample mission', status: 'running', steps: [], pendingApprovals: [] as Any[], startedAt: user.createdAt, createdAt: user.createdAt, updatedAt: user.createdAt };
    missions = [mission];
    render(h(MissionDock, { conversationId: 'c1', narrow: false, onReport: () => undefined }));
    const toggle = await screen.findByRole('button', { name: /Sample mission/ });
    fireEvent.click(toggle); fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    missions = [{ ...mission, pendingApprovals: [{ approvalId: 'ap2', text: 'Allow the sample step?' }] }];
    emit({ kind: 'activity', at: new Date().toISOString() });
    await screen.findByRole('group', { name: 'Needs your OK' });
    expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy();
    expect(screen.getByRole('button', { name: "Don't allow" })).toBeTruthy();
  });
});
