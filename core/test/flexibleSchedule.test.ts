/** Plans beyond "every day": weekdays, every few hours, a last day, and a job that only speaks when there is news (25 December 2026). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { claimDueScheduledTasks, createScheduledTask, getScheduledTask, nextOccurrence, setScheduledTaskEnabled, type Recurrence } from '../domain/scheduledTasks';
import { claimScheduledRuns, stoppedByPerson } from '../domain/scheduledRuns';
import { describeSchedule } from '../domain/householdRoutines';
import { recurrenceFrom } from '../runtime/scheduleArgs';
import { personsRequest, saysNothingNew, scheduledRunMessage } from '../runtime/scheduledRequest';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-flex-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const TODAY = '2026-12-25'; // a Friday
const zone = 'Europe/Berlin';
const runs = (recurrence: Recurrence, after: string, n: number, dailyTime = '08:00') => { const out: string[] = []; let at = new Date(after); for (let i = 0; i < n; i++) { at = nextOccurrence({ dailyTime, timezone: zone, recurrence }, at); out.push(at.toISOString().slice(5, 16)); } return out; };

describe('what the model says becomes a plan', () => {
  it.each([
    [{ weekdays: ['weekdays'], dailyTime: '08:00' }, { kind: 'weekly', weekdays: [1, 2, 3, 4, 5] }], [{ weekdays: 'Monday, Thu' }, { kind: 'weekly', weekdays: [1, 4] }], [{ everyDays: 3 }, { kind: 'interval_days', every: 3, anchor: TODAY }],
    [{ everyHours: 6 }, { kind: 'minutes', every: 360, from: '00:00', to: '23:59' }], [{ everyMinutes: 30, from: '8:00', to: '18:00', weekdays: ['weekdays'] }, { kind: 'minutes', every: 30, from: '08:00', to: '18:00', weekdays: [1, 2, 3, 4, 5] }],
    [{ everyMinutes: 1 }, { kind: 'minutes', every: 15, from: '00:00', to: '23:59' }], [{ dailyTime: '07:00', until: '2027-01-01' }, { kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], until: '2027-01-01' }], [{ dailyTime: '07:00' }, null], [{ everyHours: 24, dailyTime: '07:00' }, null],
  ])('%j', (args, plan) => { expect(recurrenceFrom(args, TODAY)).toEqual(plan); });
});

describe('when it runs', () => {
  it('every few hours, and every half hour in the working time of working days', () => {
    expect(runs({ kind: 'minutes', every: 360, from: '00:00', to: '23:59' }, '2026-12-25T18:00:00Z', 3)).toEqual(['12-25T23:00', '12-26T05:00', '12-26T11:00']);
    expect(runs({ kind: 'minutes', every: 30, from: '08:00', to: '18:00', weekdays: [1, 2, 3, 4, 5] }, '2026-12-25T16:20:00Z', 3)).toEqual(['12-25T16:30', '12-25T17:00', '12-28T07:00']);
  });
  it('the clock change moves nothing', () => { expect(runs({ kind: 'minutes', every: 720, from: '08:00', to: '23:59' }, '2027-03-27T12:00:00Z', 3)).toEqual(['03-27T19:00', '03-28T06:00', '03-28T18:00']); });
  it('is told in words', () => {
    const say = (recurrence: Recurrence | null) => describeSchedule({ dailyTime: '08:00', timezone: zone, repeat: 'daily', recurrence });
    expect(say({ kind: 'minutes', every: 360, from: '00:00', to: '23:59', until: '2027-01-01' })).toBe('every 6 hours until 2027-01-01 (Europe/Berlin)'); expect(say({ kind: 'minutes', every: 30, from: '08:00', to: '18:00' })).toBe('every 30 minutes from 08:00 to 18:00 (Europe/Berlin)');
    expect(say({ kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], until: '2027-01-01' })).toBe('every day at 08:00 until 2027-01-01 (Europe/Berlin)');
  });
});

describe('a last day', () => {
  it('it runs on its last day, then it is off and nobody "stopped" it; hundreds of ticks change nothing', () => {
    const t = createScheduledTask(db, { title: 'T', instruction: 'I', dailyTime: '08:00', timezone: zone, now: new Date('2026-12-30T12:00:00Z'), recurrence: { kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], until: '2026-12-31' } });
    expect(claimDueScheduledTasks(db, new Date('2026-12-31T07:00:10Z'))).toHaveLength(1); const after = getScheduledTask(db, t.id); expect(after.enabled).toBe(false); expect(stoppedByPerson(db, after)).toBe(false);
    for (let i = 0; i < 300; i++) expect(claimDueScheduledTasks(db, new Date(Date.parse('2027-01-01T07:00:00Z') + i * 3_600_000))).toEqual([]);
    expect(getScheduledTask(db, t.id)).toEqual(after); expect(() => setScheduledTaskEnabled(db, t.id, true, new Date('2027-01-02T00:00:00Z'))).toThrow(/last day/);
  });
  it('a person who switches it off before that did stop it; a plan that is over already is refused', () => {
    const t = createScheduledTask(db, { title: 'T', instruction: 'I', timezone: zone, now: new Date('2026-12-25T12:00:00Z'), recurrence: { kind: 'minutes', every: 60, from: '00:00', to: '23:59', until: '2026-12-31' } });
    expect(stoppedByPerson(db, setScheduledTaskEnabled(db, t.id, false))).toBe(true);
    expect(() => createScheduledTask(db, { title: 'T', instruction: 'I', dailyTime: '08:00', timezone: zone, now: new Date('2026-12-25T12:00:00Z'), recurrence: { kind: 'weekly', weekdays: [1], until: '2026-12-26' } })).toThrow(/never run/);
  });
});

describe('a job of every few minutes', () => {
  it('has no second run beside one that is still going', () => {
    const t = createScheduledTask(db, { title: 'T', instruction: 'I', timezone: 'UTC', now: new Date('2026-12-25T12:01:00Z'), recurrence: { kind: 'minutes', every: 15, from: '00:00', to: '23:59' } }); const count = () => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM routine_runs WHERE taskId = ?', [t.id])!.n;
    claimScheduledRuns(db, new Date('2026-12-25T12:15:05Z'), () => undefined); expect(count()).toBe(1); claimScheduledRuns(db, new Date('2026-12-25T12:30:05Z'), () => undefined); expect(count()).toBe(1);
    db.run("UPDATE routine_runs SET status = 'succeeded'"); claimScheduledRuns(db, new Date('2026-12-25T12:45:05Z'), () => undefined); expect(count()).toBe(2);
  });
  it('is asked to stay quiet without news, and only that whole answer is quiet', () => {
    const m = scheduledRunMessage({ instruction: 'Tell me when the parcel is out.', title: 'Parcel', late: false, retry: false, onlyNews: true }); expect(m).toContain('exactly: Nothing new.'); expect(personsRequest(m, true)).toBe('Tell me when the parcel is out.');
    expect(['Nothing new.', '**Nothing new**', 'nothing new'].every(saysNothingNew)).toBe(true); expect(['Nothing new from the bank, but the parcel is out.', 'The parcel is out.', ''].some(saysNothingNew)).toBe(false);
  });
});
