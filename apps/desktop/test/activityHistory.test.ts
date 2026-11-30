import { test } from 'vitest';
import assert from 'node:assert/strict';
import { loadRecentRuntimeEvents, sequenceBefore, MAX_REPLAY_EVENTS, type ListRuntimeEvents } from '../src/host/activityHistory';
import type { RuntimeEventLike } from '../src/host/officeFeed';

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
// a log of n events, one a minute, ending at NOW; sequences start at `first` (old rows can be gone)
const makeLog = (n: number, first = 1): RuntimeEventLike[] =>
  Array.from({ length: n }, (_, i) => ({ sequence: first + i, domain: 'attempt', entityId: 'a', eventType: 'tool_call', createdAt: new Date(NOW - (n - 1 - i) * 60_000).toISOString(), metadata: {} }));
const route = (log: RuntimeEventLike[]) => {
  let calls = 0;
  const list: ListRuntimeEvents = async (after, limit) => { calls++; return log.filter((e) => e.sequence > after).slice(0, limit); };
  return { list, calls: () => calls };
};

test('finds the window start without reading the whole log', async () => {
  const log = makeLog(20_000); // ~14 days, one event a minute
  const r = route(log);
  const before = await sequenceBefore(r.list, NOW - 3600_000);
  assert.ok(Date.parse(log.find((e) => e.sequence === before + 1)!.createdAt) >= NOW - 3600_000);
  assert.ok(Date.parse(log.find((e) => e.sequence === before)!.createdAt) < NOW - 3600_000);
  assert.ok(r.calls() < 45, `${r.calls()} calls`);
});

test('loads exactly the last hour, oldest first', async () => {
  const log = makeLog(5_000);
  const got = await loadRecentRuntimeEvents(route(log).list, 1, NOW);
  assert.equal(got.length, 61); // NOW-60 min .. NOW, one a minute
  assert.deepEqual(got.map((e) => e.sequence), [...got.map((e) => e.sequence)].sort((a, b) => a - b));
  assert.ok(got.every((e) => Date.parse(e.createdAt) >= NOW - 3600_000));
});

test('a log that starts inside the window is read from the start', async () => {
  const log = makeLog(30, 500);
  assert.equal((await loadRecentRuntimeEvents(route(log).list, 24, NOW)).length, 30);
});

test('an empty log gives nothing', async () => {
  assert.deepEqual(await loadRecentRuntimeEvents(route([]).list, 24, NOW), []);
});

test('very busy windows are capped', async () => {
  const log = Array.from({ length: MAX_REPLAY_EVENTS + 700 }, (_, i) => ({ sequence: i + 1, domain: 'attempt', entityId: 'a', eventType: 'tool_call', createdAt: new Date(NOW - 1000 + i % 10).toISOString(), metadata: {} }));
  const got = await loadRecentRuntimeEvents(route(log).list, 1, NOW);
  assert.equal(got.length, MAX_REPLAY_EVENTS);
});
