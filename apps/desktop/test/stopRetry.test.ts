import { describe, expect, it } from 'vitest';
import { CoreApiError } from '../../../src/core-client/CoreClient';
import { STOP_RETRY_DELAYS_MS, callUntilCoreAnswers } from '../src/host/stopRetry';

/** No real waiting: records the delays it was asked for. */
function fakeSleep() { const waited: number[] = []; return { waited, sleep: async (ms: number) => { waited.push(ms); } }; }
const fetchFailed = () => new TypeError('fetch failed');

describe('Stop everything keeps trying while Core does not answer (scratch S59: one press failed on "fetch failed")', () => {
  it('Core unreachable for the first three calls, then answers: the Stop goes through on the fourth try', async () => {
    const { waited, sleep } = fakeSleep();
    let calls = 0;
    const result = await callUntilCoreAnswers(async () => { calls++; if (calls <= 3) throw fetchFailed(); return { active: true }; }, { sleep });
    expect(result).toEqual({ active: true });
    expect(calls).toBe(4);
    expect(waited).toEqual(STOP_RETRY_DELAYS_MS.slice(0, 3));
  });

  it('Core never answers: a bounded number of tries, then a plain failure that does not claim anything stopped', async () => {
    const { waited, sleep } = fakeSleep();
    let calls = 0;
    await expect(callUntilCoreAnswers(async () => { calls++; throw fetchFailed(); }, { sleep, what: 'Stop everything' }))
      .rejects.toThrow(/Stop everything could not reach Pandesh Core \(tried 7 times over about 24 s\): fetch failed\. Nothing may have stopped/);
    expect(calls).toBe(STOP_RETRY_DELAYS_MS.length + 1);
    expect(waited).toEqual(STOP_RETRY_DELAYS_MS);
  });

  it('an answer from Core is final: a refusal (HTTP 403) is not retried', async () => {
    const { waited, sleep } = fakeSleep();
    let calls = 0;
    await expect(callUntilCoreAnswers(async () => { calls++; throw new CoreApiError(403, 'forbidden', 'not permitted'); }, { sleep })).rejects.toThrow(/not permitted/);
    expect(calls).toBe(1);
    expect(waited).toEqual([]);
  });
});
