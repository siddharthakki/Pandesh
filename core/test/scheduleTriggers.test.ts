/** "When this happens, do that": Core looks without the model, the model runs once per thing, nothing is lost or repeated (25 December 2026). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { settleAttemptsOnBoot } from '../domain/bootReconciliation';
import { listNotifications } from '../domain/notificationOutbox';
import { createScheduledTask } from '../domain/scheduledTasks';
import { describeTrigger, look, triggerFrom, type LookDeps, type Trigger, type TriggerState } from '../runtime/scheduleTriggers';
import { startScheduledTaskLoop } from '../runtime/scheduler';
import { groupsForText } from '../runtime/chatToolSelection';
import { EventBroadcaster } from '../ws/broadcaster';

let dir: string; let db: CoreDatabase; const NOW = Date.parse('2026-12-25T12:00:00Z');
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-trig-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const deps = (data: unknown, o: Partial<LookDeps> = {}): LookDeps => ({ db, adapters: new Map(), cwd: dir, timezone: 'UTC', since: NOW, now: () => NOW, read: (async () => (data instanceof Error ? { ok: false, reason: data.message } : { ok: true, data })) as never, ...o });
const good = async (t: Trigger, before: TriggerState | null, d: LookDeps) => { const r = await look(t, before, d); if (!r.ok) throw new Error(r.reason); return r; };
const mail = (id: string, receivedAt: string, subject = 's') => ({ id, accountEmail: 'a@example.com', from: 'Air <air@example.com>', subject, receivedAt, snippet: 'text' });

describe('a mail', () => {
  const t: Trigger = { kind: 'mail', search: 'from:air' };
  it('that came after the job was set up counts at the first look, an older one never, and each only once', async () => {
    const list = { results: [mail('1', '2026-12-25T11:00:00Z'), mail('2', '2026-12-25T12:01:00Z', 'Gate changed')] };
    const first = await good(t, null, deps(list)); expect(first.happened.map((h) => h.text)).toEqual([expect.stringMatching(/subject "Gate changed".*message id 2/)]);
    let s = first.state; for (let i = 0; i < 300; i++) { const r = await good(t, s, deps(list)); expect(r.happened).toEqual([]); s = r.state; } expect(s).toEqual(first.state);
    expect((await good(t, s, deps({ results: [mail('3', '2026-12-25T13:00:00Z')] }))).happened).toHaveLength(1);
  });
  it('more than one run can take waits for the next look', async () => {
    const list = { results: Array.from({ length: 14 }, (_, i) => mail(String(i), '2026-12-25T12:01:00Z')) }; const a = await good(t, { seen: [] }, deps(list)); const b = await good(t, a.state, deps(list)); expect([a.happened.length, b.happened.length]).toEqual([10, 4]);
  });
  it('a mailbox that cannot be read is no empty mailbox', async () => { expect(await look(t, null, deps(new Error('Gmail is not connected')))).toEqual({ ok: false, reason: 'Gmail is not connected' }); });
});

describe('the calendar', () => {
  const ev = (id: string, start: string, title = 'Flight', location = '') => ({ id, title, start, location });
  it('before each event, once, and again when it was moved; not for whole days', async () => {
    const t: Trigger = { kind: 'before_event', minutes: 60 }; const a = await good(t, null, deps({ events: [ev('1', '2026-12-25T12:40:00Z'), ev('2', '2026-12-25T15:00:00Z'), ev('3', '2026-12-25')] })); expect(a.happened.map((h) => h.text)).toEqual([expect.stringMatching(/"Flight" at .* begins in 40 minutes/)]);
    expect((await good(t, a.state, deps({ events: [ev('1', '2026-12-25T12:40:00Z')] }))).happened).toEqual([]); expect((await good(t, a.state, deps({ events: [ev('1', '2026-12-25T12:55:00Z')] }))).happened).toHaveLength(1);
  });
  it('new, moved and gone; what only passed or came into view is no change', async () => {
    const t: Trigger = { kind: 'calendar_change' }; const base = await good(t, null, deps({ events: [ev('1', '2026-12-26T10:00:00Z'), ev('2', '2026-12-27T10:00:00Z'), ev('4', '2026-12-25T12:10:00Z')] })); expect(base.happened).toEqual([]);
    const r = await good(t, base.state, deps({ events: [ev('1', '2026-12-26T11:00:00Z'), ev('3', '2026-12-28T10:00:00Z', 'Dentist'), ev('5', '2027-01-08T10:00:00Z', 'Far')] }, { now: () => NOW + 1_800_000 }));
    expect(r.happened.map((h) => h.text)).toEqual([expect.stringMatching(/^changed: "Flight" at .*10:00 is now .*11:00/), expect.stringMatching(/^new in the calendar: "Dentist"/), expect.stringMatching(/^no longer in the calendar: "Flight" at 27/)]);
    expect((await good(t, r.state, deps({ events: [ev('1', '2026-12-26T11:00:00Z'), ev('3', '2026-12-28T10:00:00Z', 'Dentist'), ev('5', '2027-01-08T10:00:00Z', 'Far')] }))).happened).toEqual([]);
  });
  it('more than ten changes at once are not lost: the rest waits for the next look', async () => {
    const t: Trigger = { kind: 'calendar_change' };
    const all = (tag: string) => Array.from({ length: 12 }, (_, i) => ev(String(i), '2026-12-26T10:00:00Z', `${tag} ${i}`));
    const base = await good(t, null, deps({ events: all('One') }));
    const a = await good(t, base.state, deps({ events: all('Two') }));
    expect(a.happened).toHaveLength(10);
    const b = await good(t, a.state, deps({ events: all('Two') }));
    expect(b.happened).toHaveLength(2);
    expect((await good(t, b.state, deps({ events: all('Two') }))).happened).toEqual([]);
  });
});

describe('several accounts', () => {
  it('one that cannot be read right now does not make its events look deleted', async () => {
    const partial = { ...deps(null), read: (async () => ({ ok: true, data: { events: [] }, reason: 'could not read b@example.com (timeout)' })) as never };
    expect(await look({ kind: 'calendar_change' }, { seen: [], events: { x: { text: '"Flight"', startMs: NOW + 3_600_000 } } }, partial)).toEqual({ ok: false, reason: 'could not read b@example.com (timeout)' });
  });
});

describe('what was asked', () => {
  it('becomes something to wait for', () => {
    expect(triggerFrom({ whenMail: 'from:anna' })).toEqual({ kind: 'mail', search: 'from:anna' }); expect(triggerFrom({ whenFolder: dir, fileTypes: 'pdf, *.docx' })).toEqual({ kind: 'folder', folder: dir, extensions: ['.pdf', '.docx'] }); expect(triggerFrom({ minutesBeforeEvent: 30 })).toEqual({ kind: 'before_event', minutes: 30 });
    expect(triggerFrom({ whenCalendarChanges: true })).toEqual({ kind: 'calendar_change' }); expect(triggerFrom({ dailyTime: '08:00' })).toBeNull(); expect(triggerFrom({ whenFolder: path.join(dir, 'none') })).toMatchObject({ error: expect.stringMatching(/does not exist/) }); expect(describeTrigger({ kind: 'mail', search: 'from:anna' })).toContain('from:anna');
  });
  it.each(['tell me as soon as a mail from the airline comes', 'when a new pdf lands in my downloads, summarise it', 'remind me 2 hours before each flight', 'every 6 hours check the price', 'on weekdays at 8 give me the news', 'let me know when my calendar changes', 'keep track of my bookings', 'sobald eine Mail von Anna kommt, sag mir Bescheid'])('brings the tools for jobs: %s', (t) => { expect([...groupsForText(t)]).toContain('scheduling'); });
});

describe('the whole way, with a folder', () => {
  let stop: (() => void) | null = null; let ran: string[] = [];
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] }); vi.setSystemTime(NOW); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); ran = []; });
  afterEach(() => { stop?.(); vi.useRealTimers(); vi.restoreAllMocks(); });
  const executor = { contextDefaults: () => ({ selectedModel: 'm', selectedProvider: 'ollama' }), activeCount: () => 0, execute: async (id: string) => { ran.push(db.get<{ m: string }>('SELECT r.currentMessage AS m FROM requests r JOIN attempts a ON a.requestId = r.id WHERE a.id = ?', [id])!.m); db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES (?, ?, 'read_file', '{}', 'succeeded', ?)", [`t-${id}`, id, new Date().toISOString()]); db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [id]); } };
  const begin = () => { stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 30_000, { cwd: dir }); }; const pass = async (ms: number) => { for (let t = 0; t < ms; t += 30_000) { await vi.advanceTimersByTimeAsync(30_000); await new Promise((r) => setImmediate(r)); } };
  const rows = () => db.get<{ n: number }>("SELECT COUNT(*) AS n FROM routine_runs WHERE routine = 'instruction'")!.n;
  it('the model sleeps until the file is there, runs once for it, also across a restart, and quiet looks leave nothing behind', async () => {
    const inbox = path.join(dir, 'inbox'); fs.mkdirSync(inbox); const put = (n: string) => { const f = path.join(inbox, n); fs.writeFileSync(f, n); const at = new Date(Date.now()); fs.utimesSync(f, at, at); }; put('old.pdf'); vi.setSystemTime(NOW + 60_000);
    createScheduledTask(db, { title: 'Invoices', instruction: 'Summarise the new invoice.', timezone: 'UTC', recurrence: { kind: 'minutes', every: 5, from: '00:00', to: '23:59' }, scope: { trigger: { kind: 'folder', folder: inbox, extensions: ['.pdf'] }, onlyNews: true } });
    begin(); await pass(60 * 60_000); expect(ran).toEqual([]); expect(rows()).toBe(0);
    put('invoice.pdf'); await pass(12 * 60_000); expect(ran).toHaveLength(1); expect(ran[0]).toMatch(/WHAT HAPPENED[\s\S]*invoice\.pdf[\s\S]*END OF WHAT HAPPENED[\s\S]*Summarise the new invoice\.$/); expect(ran[0]).not.toContain('old.pdf');
    stop?.(); db.close(); db = openCoreDatabase(path.join(dir, 'core.db')).db; settleAttemptsOnBoot(db); begin(); await pass(60 * 60_000); expect(ran).toHaveLength(1); expect(rows()).toBe(1);
  }, 60_000);
  it('a folder that is gone is told once a day, and it goes on looking', async () => {
    const inbox = path.join(dir, 'gone'); createScheduledTask(db, { title: 'Invoices', instruction: 'I', timezone: 'UTC', recurrence: { kind: 'minutes', every: 5, from: '00:00', to: '23:59' }, scope: { trigger: { kind: 'folder', folder: inbox, extensions: [] } } });
    begin(); await pass(3 * 60 * 60_000); expect(listNotifications(db, 50).filter((n) => n.sourceId.startsWith('sched-look:'))).toHaveLength(1); expect(rows()).toBe(0); expect(ran).toEqual([]);
  }, 60_000);
});
