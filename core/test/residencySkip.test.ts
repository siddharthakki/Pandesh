/** Build 310: the per-turn residency call is skipped only on a recent, successful, matching sign that the model is loaded. */
import { describe, expect, it, afterEach } from 'vitest';
import { RESIDENCY_SKIP_WINDOW_MS, forgetResidentNotes, isKnownResident, noteResidentNow } from '../runtime/ollamaResidency';

afterEach(() => forgetResidentNotes());

describe('known-resident note', () => {
  it('is unknown at first, so the call is made', () => {
    expect(isKnownResident('m1', { numCtx: 32768 })).toBe(false);
  });
  it('is known after a sign, for the same model, endpoint and window only', () => {
    const t0 = 1_000_000;
    noteResidentNow('m1', { numCtx: 32768, now: t0 });
    expect(isKnownResident('m1', { numCtx: 32768, now: t0 + 1000 })).toBe(true);
    expect(isKnownResident('m2', { numCtx: 32768, now: t0 + 1000 })).toBe(false);
    expect(isKnownResident('m1', { numCtx: 65536, now: t0 + 1000 })).toBe(false);
    expect(isKnownResident('m1', { baseUrl: 'http://127.0.0.1:11999', numCtx: 32768, now: t0 + 1000 })).toBe(false);
  });
  it('expires, falling back to the call', () => {
    const t0 = 5_000_000;
    noteResidentNow('m1', { now: t0 });
    expect(isKnownResident('m1', { now: t0 + RESIDENCY_SKIP_WINDOW_MS - 1 })).toBe(true);
    expect(isKnownResident('m1', { now: t0 + RESIDENCY_SKIP_WINDOW_MS + 1 })).toBe(false);
  });
});
