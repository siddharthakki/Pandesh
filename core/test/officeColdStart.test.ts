import { describe, expect, it } from 'vitest';
import { runOfficeJob, type OfficeJob, type OfficeRunOutcome } from '../runtime/officeCom';

describe('an Excel that is only starting', () => {
  const job = { app: 'excel', source: 'C:\\x\\a.xlsx', output: 'C:\\x\\no-such-folder\\b.xlsx', operations: [] } as unknown as OfficeJob;
  const waits = (own: boolean, released = true): OfficeRunOutcome => ({ ok: false, category: 'office_app_check_failed', output: 'NOT DONE: EXCEL is waiting for an answer in a window of its own, for example a first start', result: { instance: { owned: own, pid: 1 }, released } as never });
  const good: OfficeRunOutcome = { ok: true, category: 'office_app_verified', output: 'Saved', result: null };
  const run = async (answers: OfficeRunOutcome[], signal?: AbortSignal) => { let n = 0; const r = await runOfficeJob(job, { signal }, async () => answers[Math.min(n++, answers.length - 1)]!, 1); return [r.ok, n]; };
  it('is tried once more, and once only', async () => { expect(await run([waits(true), good])).toEqual([true, 2]); expect(await run([waits(true), waits(true), good])).toEqual([false, 2]); });
  it('not when it is the Excel of the person, still runs, was stopped, or failed for another reason', async () => {
    expect(await run([waits(false), good])).toEqual([false, 1]); expect(await run([waits(true, false), good])).toEqual([false, 1]); expect(await run([{ ...waits(true), output: 'NOT DONE: a.xlsx is open in Excel' }, good])).toEqual([false, 1]);
    const c = new AbortController(); c.abort(); expect(await run([waits(true), good], c.signal)).toEqual([false, 1]);
  });
});
