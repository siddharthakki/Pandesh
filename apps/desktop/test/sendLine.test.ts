import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_WAITING, SEND_LINE_FULL, SEND_TAKEN_BACK, SEND_WAITED_TOO_LONG, SendLine } from '../src/host/sendLine';

afterEach(() => { vi.useRealTimers(); });
const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

describe('messages from several chat windows', () => {
  it('goes straight in when nothing runs, and one at a time in the order they were sent', async () => {
    let busy = false;
    const line = new SendLine({ busy: () => busy });
    expect(line.open()).toBe(true);
    const started: string[] = [];
    const releases: Array<() => void> = [];
    const send = (owner: string) => void line.enter(owner).then((release) => { started.push(owner); releases.push(release); });
    send('a'); send('b'); send('c');
    await flush();
    expect(line.open()).toBe(false);
    expect(started).toEqual(['a']); // b waits although nothing "runs" yet: a is still on its way in
    busy = true; releases[0]!();
    await flush();
    expect(started).toEqual(['a']);
    busy = false; line.poke();
    await flush();
    expect(started).toEqual(['a', 'b']);
    line.poke(); line.poke();
    await flush();
    expect(started).toEqual(['a', 'b']);
    releases[1]!(); // b failed at once: c is next
    await flush();
    expect(started).toEqual(['a', 'b', 'c']);
  });

  it('a message taken back, or whose window closed, never goes in', async () => {
    let busy = true;
    const line = new SendLine({ busy: () => busy });
    const a = line.enter('a');
    const b = line.enter('b');
    expect(line.cancel('a')).toBe(true);
    await expect(a).rejects.toThrow(SEND_TAKEN_BACK);
    expect(line.cancel('a')).toBe(false);
    busy = false; line.poke();
    await expect(b).resolves.toBeTypeOf('function');
  });

  it('is bounded: one per window, ten in all, one hour, and no timer when nobody waits', async () => {
    vi.useFakeTimers();
    let now = 0;
    const line = new SendLine({ busy: () => true, now: () => now });
    const waits = Array.from({ length: MAX_WAITING }, (_, i) => line.enter(`w${i}`));
    const results = Promise.allSettled(waits);
    await expect(line.enter('w0')).rejects.toThrow(/already has a message waiting/);
    await expect(line.enter('one more')).rejects.toThrow(SEND_LINE_FULL);
    expect(vi.getTimerCount()).toBe(1);
    now = 61 * 60_000;
    vi.advanceTimersByTime(700);
    for (const r of await results) expect(r).toMatchObject({ status: 'rejected', reason: { message: SEND_WAITED_TOO_LONG } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls hundreds of times while a task runs without letting anything in', async () => {
    vi.useFakeTimers();
    const line = new SendLine({ busy: () => true });
    const went = vi.fn();
    line.enter('a').then(went, () => undefined);
    vi.advanceTimersByTime(700 * 500);
    await flush();
    expect(went).not.toHaveBeenCalled();
    line.cancel('a');
  });
});
