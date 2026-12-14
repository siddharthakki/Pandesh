import { describe, expect, it } from 'vitest';
import { OperatorHotkeys, PAUSE_ACCELERATOR, STOP_ACCELERATOR, type ShortcutApi } from '../src/host/operatorHotkeys';

function fakeShortcuts(refuse: string[] = [], throwOn: string[] = []) {
  const registered = new Map<string, () => void>();
  const log: string[] = [];
  const api: ShortcutApi = {
    register: (acc, cb) => { log.push(`register ${acc}`); if (throwOn.includes(acc)) throw new Error('boom'); if (refuse.includes(acc)) return false; registered.set(acc, cb); return true; },
    unregister: (acc) => { log.push(`unregister ${acc}`); registered.delete(acc); },
  };
  return { api, registered, log };
}

describe('operator hotkeys (host wiring, fake globalShortcut)', () => {
  it('registers Ctrl+Alt+Esc and Ctrl+Alt+Space, and unregisters exactly those on dispose', () => {
    const f = fakeShortcuts();
    const h = new OperatorHotkeys(f.api, { stop: () => undefined, pause: () => undefined, resume: () => undefined });
    const s = h.register();
    expect(s.stop.registered && s.pause.registered).toBe(true);
    expect([...f.registered.keys()].sort()).toEqual([PAUSE_ACCELERATOR, STOP_ACCELERATOR].sort());
    h.dispose();
    expect(f.registered.size).toBe(0);
    expect(f.log.filter((l) => l.startsWith('unregister'))).toHaveLength(2);
  });

  it('the Stop key calls stop; the Pause key toggles pause and resume', async () => {
    const f = fakeShortcuts();
    const calls: string[] = [];
    const h = new OperatorHotkeys(f.api, { stop: () => { calls.push('stop'); }, pause: () => { calls.push('pause'); }, resume: () => { calls.push('resume'); } });
    h.register();
    f.registered.get(PAUSE_ACCELERATOR)!();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.status().paused).toBe(true);
    f.registered.get(PAUSE_ACCELERATOR)!();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.status().paused).toBe(false);
    f.registered.get(STOP_ACCELERATOR)!();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['pause', 'resume', 'stop']);
  });

  it('Stop clears a pause', async () => {
    const f = fakeShortcuts();
    const h = new OperatorHotkeys(f.api, { stop: () => undefined, pause: () => undefined, resume: () => undefined });
    h.register();
    await h.togglePause();
    expect(h.status().paused).toBe(true);
    await h.stop();
    expect(h.status().paused).toBe(false);
  });

  it('a key another program owns, or a registration that throws, is logged and reported, never a crash', () => {
    const f = fakeShortcuts([STOP_ACCELERATOR], [PAUSE_ACCELERATOR]);
    const logs: string[] = [];
    const h = new OperatorHotkeys(f.api, { stop: () => undefined, pause: () => undefined, resume: () => undefined }, (m) => logs.push(m));
    const s = h.register();
    expect(s.stop.registered).toBe(false);
    expect(s.stop.error).toMatch(/Ctrl\+Alt\+Esc could not be registered/);
    expect(s.pause.registered).toBe(false);
    expect(s.pause.error).toMatch(/boom/);
    expect(logs).toHaveLength(2);
    h.dispose(); // nothing registered: nothing unregistered
    expect(f.log.filter((l) => l.startsWith('unregister'))).toHaveLength(0);
  });

  it('a failing handler is logged, not thrown', async () => {
    const f = fakeShortcuts();
    const logs: string[] = [];
    const h = new OperatorHotkeys(f.api, { stop: () => { throw new Error('core down'); }, pause: () => undefined, resume: () => undefined }, (m) => logs.push(m));
    h.register();
    await expect(h.stop()).resolves.toBeUndefined();
    expect(logs.join(' ')).toMatch(/core down/);
  });

  it('200 idle ticks (no key pressed) register and write nothing more', () => {
    const f = fakeShortcuts();
    const h = new OperatorHotkeys(f.api, { stop: () => undefined, pause: () => undefined, resume: () => undefined });
    h.register();
    const before = f.log.length;
    for (let i = 0; i < 200; i++) h.status();
    h.register(); // already registered: no second registration
    expect(f.log.length).toBe(before);
  });
});
