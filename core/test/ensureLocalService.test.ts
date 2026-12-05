import { describe, expect, it } from 'vitest';
import { ensureFailureText, ensureLocalService, type EnsureDeps } from '../runtime/ensureLocalService';

function fake(opts: { upAfterChecks?: number; registered?: boolean; startOk?: boolean } = {}) {
  let checks = 0; let starts = 0; let t = 0;
  const deps: EnsureDeps = {
    healthy: async () => { checks++; return opts.upAfterChecks !== undefined && checks > opts.upAfterChecks; },
    find: async () => (opts.registered === false ? null : { id: 'w1', label: 'Image Studio' }),
    start: async () => { starts++; return opts.startOk === false ? { started: false, reason: 'exit 1' } : { started: true }; },
    sleep: async (ms) => { t += ms; }, now: () => t, timeoutMs: 10_000, pollMs: 2_000,
  };
  return { deps, starts: () => starts };
}

describe('Build 288: start the local service a tool needs, then continue', () => {
  it('already up: nothing is started', async () => {
    const f = fake({ upAfterChecks: 0 });
    expect(await ensureLocalService('a', f.deps)).toEqual({ ok: true, started: false });
    expect(f.starts()).toBe(0);
  });
  it('down and registered: started once, waited for, then ready', async () => {
    const f = fake({ upAfterChecks: 3 });
    expect(await ensureLocalService('b', f.deps)).toEqual({ ok: true, started: true });
    expect(f.starts()).toBe(1);
  });
  it('down and not registered: says so (never starts something unknown)', async () => {
    const f = fake({ registered: false });
    const r = await ensureLocalService('c', f.deps);
    expect(r).toMatchObject({ ok: false, step: 'not_registered' });
    expect(ensureFailureText('ComfyUI', r as never)).toMatch(/Software & Services/);
    expect(f.starts()).toBe(0);
  });
  it('start fails, or never gets ready: the failed step is named', async () => {
    expect(await ensureLocalService('d', fake({ startOk: false }).deps)).toMatchObject({ ok: false, step: 'start_failed' });
    expect(await ensureLocalService('e', fake({}).deps)).toMatchObject({ ok: false, step: 'not_ready_in_time' });
  });
  it('two requests at once start it once', async () => {
    const f = fake({ upAfterChecks: 2 });
    const [a, b] = await Promise.all([ensureLocalService('f', f.deps), ensureLocalService('f', f.deps)]);
    expect(a).toEqual(b);
    expect(f.starts()).toBe(1);
  });
});
