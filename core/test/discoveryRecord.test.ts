import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RENAME_ATTEMPTS, RENAME_WAIT_MS, readDiscoveryRecord, writeDiscoveryRecord, type DiscoveryRecord } from '../discovery/record';

const record: DiscoveryRecord = { pid: 4242, port: 3992, apiVersion: 1, coreVersion: '0.0.0', instanceId: 'new', startedAtIso: '2026-12-15T00:00:00.000Z' };
const older: DiscoveryRecord = { ...record, pid: 1111, instanceId: 'old' };
const failure = (code: string) => Object.assign(new Error(`${code}: rename`), { code });

let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discovery-record-')); file = path.join(dir, 'core.json'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** A rename that fails `failures` times with `code`, then does the real rename. */
function flakyIo(failures: number, code: string, opts: { retryRename?: boolean; unlinkFails?: boolean } = {}) {
  const seen = { renames: 0, waits: [] as number[], froms: new Set<string>(), unlinked: [] as string[] };
  return {
    seen,
    io: {
      retryRename: opts.retryRename ?? true,
      rename(from: string, to: string) { seen.renames++; seen.froms.add(from); if (seen.renames <= failures) throw failure(code); fs.renameSync(from, to); },
      unlink(target: string) { seen.unlinked.push(target); if (opts.unlinkFails) throw failure('EBUSY'); fs.unlinkSync(target); },
      async wait(ms: number) { seen.waits.push(ms); },
    },
  };
}
const leftovers = () => fs.readdirSync(dir).filter((name) => name !== 'core.json');

describe('writeDiscoveryRecord', () => {
  it('writes the record with the real file system and leaves no temp file', async () => {
    await writeDiscoveryRecord(file, older);
    await writeDiscoveryRecord(file, record);
    expect(readDiscoveryRecord(file)).toEqual(record);
    expect(leftovers()).toEqual([]);
  });

  it.each(['EPERM', 'EBUSY', 'EACCES'])('succeeds on the last attempt after %s, renaming the same temp file each time', async (code) => {
    await writeDiscoveryRecord(file, older);
    const { io, seen } = flakyIo(RENAME_ATTEMPTS - 1, code);
    await writeDiscoveryRecord(file, record, io);
    expect(readDiscoveryRecord(file)).toEqual(record);
    expect(seen.renames).toBe(RENAME_ATTEMPTS);
    expect(seen.froms.size).toBe(1);
    expect(seen.waits).toEqual(Array(RENAME_ATTEMPTS - 1).fill(RENAME_WAIT_MS));
    expect(seen.unlinked).toEqual([]);
    expect(leftovers()).toEqual([]);
  });

  it('gives up after the fixed number of attempts, keeps the old record and removes only its temp file', async () => {
    await writeDiscoveryRecord(file, older);
    const { io, seen } = flakyIo(Number.POSITIVE_INFINITY, 'EPERM');
    await expect(writeDiscoveryRecord(file, record, io)).rejects.toMatchObject({ code: 'EPERM' });
    expect(seen.renames).toBe(RENAME_ATTEMPTS);
    expect(seen.waits).toHaveLength(RENAME_ATTEMPTS - 1);
    expect(seen.unlinked).toEqual([...seen.froms]);
    expect(readDiscoveryRecord(file)).toEqual(older);
    expect(leftovers()).toEqual([]);
  });

  it('does not retry an error that waiting cannot fix', async () => {
    await writeDiscoveryRecord(file, older);
    const { io, seen } = flakyIo(Number.POSITIVE_INFINITY, 'ENOSPC');
    await expect(writeDiscoveryRecord(file, record, io)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(seen.renames).toBe(1);
    expect(seen.waits).toEqual([]);
    expect(readDiscoveryRecord(file)).toEqual(older);
    expect(leftovers()).toEqual([]);
  });

  it('does not retry where the platform has no such refusal', async () => {
    const { io, seen } = flakyIo(Number.POSITIVE_INFINITY, 'EPERM', { retryRename: false });
    await expect(writeDiscoveryRecord(file, record, io)).rejects.toMatchObject({ code: 'EPERM' });
    expect(seen.renames).toBe(1);
    expect(seen.waits).toEqual([]);
  });

  it('reports the rename error when the temp file cannot be removed either, and leaves the old record', async () => {
    await writeDiscoveryRecord(file, older);
    const { io, seen } = flakyIo(Number.POSITIVE_INFINITY, 'EPERM', { unlinkFails: true });
    await expect(writeDiscoveryRecord(file, record, io)).rejects.toMatchObject({ code: 'EPERM', message: expect.stringContaining('rename') });
    expect(seen.unlinked).toHaveLength(1);
    expect(readDiscoveryRecord(file)).toEqual(older);
  });

  it.runIf(process.platform === 'win32')('gets through a reader that keeps opening the record (real file system)', async () => {
    await writeDiscoveryRecord(file, older);
    let reads = 0;
    const realRename = fs.renameSync;
    // A reader holds the record open for the first three attempts, as a polling launcher does.
    let fd: number | undefined;
    const io = {
      retryRename: true,
      rename(from: string, to: string) { reads++; if (reads <= 3) fd = fs.openSync(file, 'r'); try { realRename(from, to); } finally { if (fd !== undefined) { fs.closeSync(fd); fd = undefined; } } },
      unlink(target: string) { fs.unlinkSync(target); },
      async wait() { /* no need to wait: the reader lets go after each attempt */ },
    };
    await writeDiscoveryRecord(file, record, io);
    expect(reads).toBe(4);
    expect(readDiscoveryRecord(file)).toEqual(record);
    expect(leftovers()).toEqual([]);
  });
});
