/**
 * The ownership ledger is bounded: records of processes that are gone (or whose pid was reused) are dropped at Core start,
 * a live record never is, the write is atomic, and running it again writes nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  createProcessOwnershipBoundary,
  createProcessOwnershipLedger,
  type OwnershipProvenance,
  type ProcessIdentitySnapshot,
} from '../runtime/processOwnership';

const T0 = 1_700_000_000_000;
const OWNER = 'owner-a';
const EXE = 'C:\\Pandesh\\node.exe';

function record(pid: number, over: Partial<OwnershipProvenance> = {}): OwnershipProvenance {
  return { pid, ownerToken: OWNER, creationTimeMs: T0 + pid, spawnedAtMs: T0 + pid, executablePath: EXE, recordedAt: new Date(T0).toISOString(), source: 'core:boot', dataDir: 'D:\\data', ...over };
}
function alive(pid: number, creationTimeMs: number | null): ProcessIdentitySnapshot {
  return { pid, alive: true, executablePath: EXE, creationTimeMs, commandLine: null };
}
function setup(records: OwnershipProvenance[], identities: Record<number, ProcessIdentitySnapshot>, over: { writes?: string[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-prune-'));
  const ledger = createProcessOwnershipLedger({ dataDir: dir });
  for (const r of records) ledger.record(r);
  const writes = over.writes ?? [];
  const spied = createProcessOwnershipLedger({ dataDir: dir, writeFileFn: (p, c) => { writes.push(c); fs.writeFileSync(p, c); } });
  const identityProvider = vi.fn(async (pid: number) => identities[pid] ?? { pid, alive: false, executablePath: null, creationTimeMs: null, commandLine: null });
  const boundary = createProcessOwnershipBoundary({ dataDir: dir, ownerToken: OWNER, identityProvider, ledger: spied });
  return { dir, ledger, boundary, identityProvider, writes };
}
const livePids = new Set<number>();
const isAliveFn = (pid: number) => livePids.has(pid);

describe('ledger prune', () => {
  it('drops records of processes that are gone or replaced, keeps the live one, and a second run writes nothing', async () => {
    const dead = [101, 102, 103, 104, 105];
    livePids.clear();
    [200, 300].forEach((p) => livePids.add(p));
    const { ledger, boundary, identityProvider, writes } = setup(
      [...dead, 200, 300].map((p) => record(p)),
      { 200: alive(200, T0 + 200), 300: alive(300, T0 + 5 * 24 * 3_600_000) }, // 300: the pid now belongs to a process created days later
    );

    const first = await boundary.pruneStale({ isAliveFn });
    expect(first.removed.sort((a, b) => a - b)).toEqual([101, 102, 103, 104, 105, 300]);
    expect(Object.keys(ledger.read())).toEqual(['200']);
    expect(first).toMatchObject({ kept: 1, deferred: 0 });
    expect(identityProvider).toHaveBeenCalledTimes(2); // a pid that is not running needs no OS query
    expect(writes).toHaveLength(1); // one write for all of them

    const second = await boundary.pruneStale({ isAliveFn });
    expect(second.removed).toEqual([]);
    expect(writes).toHaveLength(1); // nothing written
    expect(Object.keys(ledger.read())).toEqual(['200']);
  });

  it('a live record whose identity cannot be read is kept, never dropped', async () => {
    livePids.clear(); livePids.add(7);
    const { ledger, boundary } = setup([record(7)], { 7: { pid: 7, alive: true, executablePath: null, creationTimeMs: null, commandLine: null } });
    expect((await boundary.pruneStale({ isAliveFn })).removed).toEqual([]);
    expect(Object.keys(ledger.read())).toEqual(['7']);
  });

  it('a record with only a spawn window is judged by it: created far outside it means a reused pid', async () => {
    livePids.clear(); livePids.add(8); livePids.add(9);
    const { ledger, boundary } = setup(
      [record(8, { creationTimeMs: null }), record(9, { creationTimeMs: null })],
      { 8: alive(8, T0 + 8 + 1_000), 9: alive(9, T0 + 9 + 3_600_000) },
    );
    expect((await boundary.pruneStale({ isAliveFn })).removed).toEqual([9]);
    expect(Object.keys(ledger.read())).toEqual(['8']);
  });

  it('looks up at most maxIdentityLookups live pids per call and leaves the rest for the next one', async () => {
    livePids.clear(); [11, 12, 13].forEach((p) => livePids.add(p));
    const ids = { 11: alive(11, T0 + 11), 12: alive(12, T0 + 12), 13: alive(13, T0 + 13) };
    const { boundary, identityProvider } = setup([11, 12, 13].map((p) => record(p)), ids);
    const r = await boundary.pruneStale({ isAliveFn, maxIdentityLookups: 2 });
    expect(identityProvider).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ removed: [], kept: 3, deferred: 1 });
  });

  it('removeChecked leaves a pid that was recorded again after it was checked', () => {
    const { ledger } = setup([record(50)], {});
    const checked = record(50);
    ledger.record(record(50, { source: 'kandev:launcher', creationTimeMs: T0 + 999 })); // a new launch under the same pid
    expect(ledger.removeChecked([checked])).toEqual([]);
    expect(ledger.get(50)?.source).toBe('kandev:launcher');
  });

  it('the default write is atomic: it goes through a temp file and leaves none behind', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-atomic-'));
    const ledger = createProcessOwnershipLedger({ dataDir: dir });
    ledger.record(record(1));
    ledger.record(record(2));
    expect(fs.readdirSync(dir)).toEqual(['process-ownership-ledger.json']);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'process-ownership-ledger.json'), 'utf8')))).toEqual(['1', '2']);
  });
});
