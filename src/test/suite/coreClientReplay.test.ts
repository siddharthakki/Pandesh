import { describe, it, expect, vi } from 'vitest';
import { CoreClient, REPLAY_MAX_PAGES, REPLAY_PAGE_SIZE } from '../../core-client/CoreClient';

// Build 326: replay after a reconnect pages until a short page; it is bounded and stops on failure.
type Internals = { request: (path: string, o: { query: { after: number; limit: number } }) => Promise<{ events: unknown[] }>; replayMissedEvents: () => Promise<void>; replayMissedRuntimeEvents: () => Promise<void> };

function client(onStoryEvent: (e: { id: string; sequence: number }) => void, onRuntimeEvent: (e: { id: string; sequence: number }) => void = () => undefined) {
  const c = new CoreClient({ baseUrl: 'http://127.0.0.1:1', token: 'x', onStoryEvent, onRuntimeEvent } as never);
  return c as unknown as Internals;
}
const page = (after: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: `e${after + i + 1}`, sequence: after + i + 1 }));

describe('CoreClient event replay', () => {
  it('replays a gap longer than one page, in order, once each', async () => {
    const total = REPLAY_PAGE_SIZE * 2 + 37;
    const seen: number[] = [];
    const c = client((e) => seen.push(e.sequence));
    const calls: number[] = [];
    c.request = vi.fn(async (_p, o) => { calls.push(o.query.after); expect(o.query.limit).toBe(REPLAY_PAGE_SIZE); return { events: page(o.query.after, Math.max(0, Math.min(REPLAY_PAGE_SIZE, total - o.query.after))) }; });
    await c.replayMissedEvents();
    expect(seen).toHaveLength(total);
    expect(seen).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(calls).toEqual([0, REPLAY_PAGE_SIZE, REPLAY_PAGE_SIZE * 2]);
  });
  it('replays runtime events the same way', async () => {
    const total = REPLAY_PAGE_SIZE + 5;
    const seen: number[] = [];
    const c = client(() => undefined, (e) => seen.push(e.sequence));
    c.request = vi.fn(async (_p, o) => ({ events: page(o.query.after, Math.max(0, Math.min(REPLAY_PAGE_SIZE, total - o.query.after))) }));
    await c.replayMissedRuntimeEvents();
    expect(seen).toHaveLength(total);
  });
  it('stops at the page cap when Core keeps returning full pages', async () => {
    const c = client(() => undefined);
    const req = vi.fn(async (_p: string, o: { query: { after: number } }) => ({ events: page(o.query.after, REPLAY_PAGE_SIZE) }));
    c.request = req as never;
    await c.replayMissedEvents();
    expect(req).toHaveBeenCalledTimes(REPLAY_MAX_PAGES);
  });
  it('stops when a full page does not move the sequence forward, and on any failure', async () => {
    const stuck = client(() => undefined);
    const req = vi.fn(async () => ({ events: Array.from({ length: REPLAY_PAGE_SIZE }, () => ({ id: 'same', sequence: 0 })) }));
    stuck.request = req as never;
    await stuck.replayMissedEvents();
    expect(req).toHaveBeenCalledTimes(1);
    const seen: number[] = [];
    const failing = client((e) => seen.push(e.sequence));
    let n = 0;
    failing.request = vi.fn(async (_p, o) => { if (n++ === 1) throw new Error('down'); return { events: page(o.query.after, REPLAY_PAGE_SIZE) }; });
    await expect(failing.replayMissedEvents()).resolves.toBeUndefined();
    expect(seen).toHaveLength(REPLAY_PAGE_SIZE);
  });
});
