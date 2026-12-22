/** What the one-button setup says it is doing: exact words, and a bar that moves only on something measured. */
import { describe, expect, it } from 'vitest';
import { allDone, eventText, lasting, newTelemetry, onAction, onEvent, overall, type Telemetry } from '../renderer-v2/src/firstrun/setupTelemetry';
import type { EasyConsent, EasyWorld } from '../renderer-v2/src/firstrun/easyPlan';

const MB = 1024 ** 2;
const consent = (over: Partial<EasyConsent> = {}): EasyConsent => ({ v: 1, at: 0, cardId: 'c1', model: 'small:2b', connect: null, folder: true, decided: false, downloadStarted: false, attemptId: 'a1', ...over });
const world = (over: Record<string, unknown> = {}) => ({ r: { usableModels: [], workspace: { suggested: 'C:\\u\\Documents\\Pandesh' } }, install: { card: { label: 'Ollama', command: 'winget install --id Ollama.Ollama' } }, download: null, starters: [], installedNotOpen: false, online: true, ...over }) as unknown as EasyWorld;
const states = (t: Telemetry) => t.steps.map((s) => `${s.id}:${s.state}`).join(' ');
const nowOf = (t: Telemetry) => t.steps.find((s) => s.state === 'now')?.now;
const loading = (done: number) => world({ download: { state: 'running', model: 'small:2b', completedBytes: done * MB, totalBytes: 1000 * MB, percent: 0, message: null } });

describe('setup telemetry', () => {
  it('lists only the steps that were agreed', () => {
    expect(states(newTelemetry(consent(), 0))).toBe('program:todo brain:todo folder:todo note:todo');
    expect(states(newTelemetry(consent({ cardId: null, folder: false, connect: 'http://x' }), 0))).toBe('connect:todo brain:todo note:todo');
  });
  it('an install says the command and its time, and never a percentage', () => {
    let t = onAction(newTelemetry(consent(), 0), { kind: 'decide', cardId: 'c1' }, world(), 1000);
    expect(nowOf(t)).toBe('Starting: winget install --id Ollama.Ollama');
    t = onAction(t, { kind: 'wait', what: 'install' }, world(), 90_000);
    expect(nowOf(t)).toContain('does not say how far'); expect(overall(t)).toBe(0); expect(t.steps[0].startedAt).toBe(1000);
  });
  it('a download gives size, speed and time left, and moves the bar by what has arrived', () => {
    let t = newTelemetry(consent(), 0);
    for (const [at, mb] of [[0, 0], [2000, 100], [4000, 200]] as const) t = onAction(t, { kind: 'wait', what: 'download' }, loading(mb), at);
    expect(states(t)).toBe('program:done brain:now folder:todo note:todo');
    expect(nowOf(t)).toContain('Downloading small:2b: 0.2 GB of 1.0 GB · 50.0 MB/s · about 16 s left');
    expect(overall(t)).toBe(30); // one of four steps, and a fifth of the second
    expect(t.log.map((l) => l.text)).toEqual(['Downloading small:2b (1.0 GB)']); // the log is not flooded
  });
  it('the note\'s own events are told in plain words, and another task\'s never', () => {
    let t = onAction(newTelemetry(consent({ cardId: null }), 0), { kind: 'first_task' }, world(), 0);
    t = onEvent(t, { kind: 'activity', attemptId: 'other', eventType: 'tool_invocation_started', toolName: 'write_file' }, 'a1', 1);
    expect(nowOf(t)).toContain('Asking my brain');
    t = onEvent(t, { kind: 'activity', attemptId: 'a1', eventType: 'tool_invocation_started', toolName: 'write_file' }, 'a1', 2);
    expect(nowOf(t)).toBe('Writing Pandesh-first-note.md');
    // The next look of the setup does not write over what the task says.
    expect(nowOf(onAction(t, { kind: 'first_task' }, world(), 3))).toBe('Writing Pandesh-first-note.md');
    expect(eventText({ kind: 'activity', eventType: 'tool_invocation_completed', toolName: 'write_file', invocationStatus: 'failed' })).toBe('The note was not written');
  });
  it('ends at 100 with every step done', () => {
    const t = allDone(onAction(newTelemetry(consent(), 0), { kind: 'folder' }, world(), 5), 9);
    expect(overall(t)).toBe(100); expect(t.steps.every((s) => s.state === 'done')).toBe(true);
    expect(lasting(61_000)).toBe('1 min 01 s');
  });
});
