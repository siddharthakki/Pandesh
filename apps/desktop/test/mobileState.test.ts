import { describe, expect, it } from 'vitest';
import { PhonePlanTracker, phoneDecision, phoneEvent, phonePlanSteps, phoneState } from '../src/host/mobileState';

const base: any = {
  coreState: 'connected',
  model: 'gemma4:12b',
  modelIsAuto: false,
  running: false,
  attemptId: null,
  selectedConversationId: 'conv-1',
  activeConversationId: null,
  pendingApproval: null,
  pendingImageApproval: null,
  pendingWeatherApproval: null,
  workspaceActivities: [],
  lastTurnOutcome: 'completed',
  blockedReason: null,
  folder: 'D:\\Projects\\Example App\\',
};

describe('what the phone gets from the snapshot', () => {
  it('the workspace folder name only, never its path', () => {
    const s = phoneState(base);
    expect(s.workspace).toBe('Example App');
    expect(JSON.stringify(s)).not.toContain('Projects');
    expect(s).toMatchObject({ coreState: 'connected', model: 'Gemma4 12B', running: false, conversationId: 'conv-1', decision: null });
  });

  it('says which model is on its way: loading, or next after the running task', () => {
    expect(phoneState({ ...base, modelPicked: base.model }).modelNote).toBeNull();
    expect(phoneState({ ...base, modelLoading: 'qwen4:35b' }).modelNote).toMatch(/is loading$/);
    expect(phoneState({ ...base, running: true, modelPicked: 'qwen4:35b' }).modelNote).toMatch(/is next$/);
    expect(phoneState({ ...base, running: true, modelPicked: base.model }).modelNote).toBeNull();
  });

  it('Auto, Core states, and the step running now', () => {
    expect(phoneState({ ...base, modelIsAuto: true }).model).toBe('Auto');
    expect(phoneState({ ...base, coreState: 'reconnecting' }).coreState).toBe('connecting');
    expect(phoneState({ ...base, coreState: 'database_failed' }).coreState).toBe('offline');
    const running = phoneState({
      ...base,
      running: true,
      attemptId: 'att-2',
      workspaceActivities: [
        { id: 'a', state: 'completed', title: 'Read README.md', kind: 'file', startedAt: '2026-11-10T10:00:00Z' },
        { id: 'b', state: 'running', title: 'Search the web: tide times', kind: 'web', startedAt: '2026-11-10T10:00:05Z' },
      ],
    });
    expect(running.activity).toEqual({ title: 'Search the web: tide times', kind: 'web', startedAt: '2026-11-10T10:00:05Z' });
  });

  it('shows nobody the inner name of an action', () => {
    const d = (toolName: string, scope: string) => JSON.stringify(phoneDecision({ ...base, pendingApproval: { approvalId: 'a', gate: 'mutation', toolName, scope, paths: [], detail: '' } }));
    expect(d('operate_open_app', 'mutation:operate_open_app')).toContain('"title":"Use an app on your PC"');
    for (const t of ['operate_open_app', 'some_new_tool']) expect(d(t, `mutation:${t}`)).not.toMatch(/mutation:|[a-z]_[a-z]/);
    expect(d('some_new_tool', 'mutation:some_new_tool')).toContain('Allow: Some new tool');
  });
  it('a tool approval reads as it does on the PC (v2 wording)', () => {
    const d = phoneDecision({
      ...base,
      pendingApproval: { approvalId: 'ap-1', gate: 'mutation', toolName: 'web_research', scope: 'search', paths: [], detail: 'tide times' },
    });
    expect(d).toEqual({
      kind: 'tool',
      approvalId: 'ap-1',
      title: 'Search the web',
      rows: [['Why it asks', 'It goes online (public web only)']],
      detail: 'tide times',
      allowLabel: 'Allow this web search',
    });
  });

  it('image and weather approvals reach the phone too', () => {
    expect(phoneDecision({ ...base, pendingImageApproval: { approvalId: 'img-1', attemptId: null, presentation: null, request: { prompt: 'a red bicycle' } } }))
      .toMatchObject({ kind: 'image', approvalId: 'img-1', detail: 'a red bicycle', allowLabel: 'Generate image' });
    expect(phoneDecision({ ...base, pendingWeatherApproval: { approvalId: 'wx-1', attemptId: null, presentation: null } }))
      .toMatchObject({ kind: 'weather', approvalId: 'wx-1', allowLabel: 'Look up weather' });
  });

  it('events lose tool arguments and check details on the way to the phone', () => {
    const e = phoneEvent({
      kind: 'activity', at: '2026-11-10T10:00:00Z', attemptId: 'att-2', toolName: 'read_file', summary: 'Reading',
      toolArgs: { path: 'C:\\secret\\file.txt' }, check: { kind: 'status', status: 'passed', command: 'npm test' }, text: 'body',
    } as any);
    expect(e).toEqual({ kind: 'activity', at: '2026-11-10T10:00:00Z', summary: 'Reading', attemptId: 'att-2', toolName: 'read_file' });
    expect(phoneEvent({ kind: 'result', at: 'x', summary: 'done', text: 'The answer' } as any).text).toBe('The answer');
  });
});

describe('the plan of the running job', () => {
  it('keeps at most 20 steps and 160 characters a step, each with one plain status', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ content: `step ${i} ` + 'x'.repeat(200), status: 'pending' }));
    const steps = phonePlanSteps(many)!;
    expect(steps).toHaveLength(20);
    expect(steps[0].content.length).toBe(160);
    expect(steps.every((s) => s.status === 'pending')).toBe(true);
    const messy = phonePlanSteps([
      { content: '  Read\nthe files ', status: 'in_progress' },
      { content: '<b>bold</b>', status: 'weird' },
      null,
      'nope',
      { status: 'completed' },
      { content: '', status: 'completed' },
    ])!;
    expect(messy).toEqual([
      { content: 'Read the files', status: 'in_progress' },
      { content: '<b>bold</b>', status: 'pending' },
    ]);
    expect(phonePlanSteps([])).toBeNull();
    expect(phonePlanSteps(undefined)).toBeNull();
    expect(phonePlanSteps([{ content: 'x' }])).toEqual([{ content: 'x', status: 'pending' }]);
  });

  it('the tracker keeps each job apart, replaces a changed plan, and only serves the job running', () => {
    const t = new PhonePlanTracker();
    const note = (attemptId: string | null, plan: unknown, eventType = 'plan_updated') =>
      t.note({ eventType, attemptId, detail: { plan } } as any);
    note('att-1', [{ content: 'Old job', status: 'completed' }]);
    expect(t.currentFor({ attemptId: 'att-1', running: true })).toEqual([{ content: 'Old job', status: 'completed' }]);
    // A new job never shows the earlier job's plan.
    expect(t.currentFor({ attemptId: 'att-2', running: true })).toBeNull();
    // A changed plan of the same job replaces its own list.
    note('att-1', [{ content: 'Round two', status: 'in_progress' }]);
    expect(t.currentFor({ attemptId: 'att-1', running: true })).toEqual([{ content: 'Round two', status: 'in_progress' }]);
    // Other events and events without an attempt change nothing.
    note('att-1', [{ content: 'ignored', status: 'in_progress' }], 'turn_started');
    note(null, [{ content: 'ignored', status: 'in_progress' }]);
    expect(t.currentFor({ attemptId: 'att-1', running: true })).toEqual([{ content: 'Round two', status: 'in_progress' }]);
    // A finished turn shows nothing.
    expect(t.currentFor({ attemptId: 'att-1', running: false })).toBeNull();
  });

  it('after an approval the work goes on under a new attempt id, and its plan stays; a new request has none', () => {
    const t = new PhonePlanTracker();
    t.note({ eventType: 'plan_updated', attemptId: 'att-1', requestId: 'req-1', detail: { plan: [{ content: 'Build it', status: 'in_progress' }] } } as any);
    expect(t.currentFor({ requestId: 'req-1', attemptId: 'att-2', running: true })).toEqual([{ content: 'Build it', status: 'in_progress' }]);
    expect(t.currentFor({ requestId: 'req-2', attemptId: 'att-3', running: true })).toBeNull();
    for (let i = 10; i < 30; i += 1) t.note({ eventType: 'plan_updated', attemptId: 'a', requestId: `req-${i}`, detail: { plan: [{ content: 'x', status: 'pending' }] } } as any);
    expect(t.currentFor({ requestId: 'req-1', running: true })).toBeNull();
  });

  it('the snapshot itself carries no plan: the server fills it in from the events', () => {
    expect(phoneState({ ...base, running: true, attemptId: 'att-1' }).plan).toBeNull();
  });
});
