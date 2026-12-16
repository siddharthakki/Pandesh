/**
 * Build 326: one shared "rename a temp file over its target" helper for Windows (EPERM/EBUSY/EACCES retried a fixed number of
 * times), used by the discovery record, the lock file, the state-file savers, write_file and the Office in-place continue.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { RENAME_ATTEMPTS, RENAME_WAIT_MS, renameWithRetry, renameWithRetrySync, type RenameRetryIo } from '../platform/renameRetry';
import { applyExistingTextStyle, readExistingTextStyle, writeTextFileAtomic } from '../runtime/fileWriteStyle';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-rename-retry-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function flaky(failures: number, code: string, retryRename = true) {
  const seen = { renames: 0, waits: [] as number[] };
  const io: RenameRetryIo & { wait(ms: number): Promise<void> } = {
    retryRename,
    rename: () => { seen.renames += 1; if (seen.renames <= failures) throw Object.assign(new Error(code), { code }); },
    waitSync: (ms) => { seen.waits.push(ms); },
    wait: async (ms) => { seen.waits.push(ms); },
  };
  return { io, seen };
}

describe('renameWithRetrySync / renameWithRetry', () => {
  it.each(['EPERM', 'EBUSY', 'EACCES'])('retries %s a fixed number of times, then succeeds', async (code) => {
    const a = flaky(RENAME_ATTEMPTS - 1, code);
    renameWithRetrySync('a', 'b', a.io);
    expect(a.seen.renames).toBe(RENAME_ATTEMPTS);
    expect(a.seen.waits).toEqual(Array(RENAME_ATTEMPTS - 1).fill(RENAME_WAIT_MS));
    const b = flaky(RENAME_ATTEMPTS - 1, code);
    await renameWithRetry('a', 'b', b.io);
    expect(b.seen.renames).toBe(RENAME_ATTEMPTS);
  });

  it('throws the rename error after the last attempt, and never retries another error or a non-Windows failure', async () => {
    const stuck = flaky(RENAME_ATTEMPTS + 5, 'EPERM');
    expect(() => renameWithRetrySync('a', 'b', stuck.io)).toThrow(/EPERM/);
    expect(stuck.seen.renames).toBe(RENAME_ATTEMPTS);
    const other = flaky(1, 'ENOENT');
    expect(() => renameWithRetrySync('a', 'b', other.io)).toThrow(/ENOENT/);
    expect(other.seen.renames).toBe(1);
    const notWindows = flaky(1, 'EPERM', false);
    await expect(renameWithRetry('a', 'b', notWindows.io)).rejects.toThrow(/EPERM/);
    expect(notWindows.seen.renames).toBe(1);
  });

  it('really replaces an existing file', () => {
    fs.writeFileSync(path.join(dir, 'target.txt'), 'old');
    fs.writeFileSync(path.join(dir, 'next.txt'), 'new');
    renameWithRetrySync(path.join(dir, 'next.txt'), path.join(dir, 'target.txt'));
    expect(fs.readFileSync(path.join(dir, 'target.txt'), 'utf8')).toBe('new');
    expect(fs.existsSync(path.join(dir, 'next.txt'))).toBe(false);
  });

  it('a failed rename leaves the original in place (the Office in-place continue no longer deletes it first)', () => {
    fs.writeFileSync(path.join(dir, 'target.txt'), 'original');
    expect(() => renameWithRetrySync(path.join(dir, 'missing-temp.txt'), path.join(dir, 'target.txt'))).toThrow();
    expect(fs.readFileSync(path.join(dir, 'target.txt'), 'utf8')).toBe('original');
    const source = fs.readFileSync(path.join(__dirname, '../runtime/documentToolsCapability.ts'), 'utf8');
    expect(source).toContain('renameWithRetrySync(inPlace.temp, inPlace.file)');
    expect(source).not.toMatch(/fs\.rmSync\(inPlace\.file\)/);
  });
});

describe('the state-file savers use the shared helper', () => {
  const sites = [
    'domain/projectRegistry.ts', 'domain/revenuePipeline.ts', 'platform/hostVoicePreference.ts', 'runtime/aiRadar.ts',
    'runtime/bots/botStore.ts', 'runtime/companionVault.ts', 'runtime/freeModelRegistryService.ts', 'runtime/jugaad/households.ts',
    'runtime/projectPorts.ts', 'runtime/setup/connectEngine.ts', 'runtime/software/updates.ts',
    '../apps/desktop/src/host/cloudListingCache.ts', '../apps/desktop/src/host/cloudProviderSettings.ts', '../apps/desktop/src/host/credentialVault.ts',
    '../apps/desktop/src/host/mobilePairing.ts', '../apps/desktop/src/host/workspaceActivity.ts',
  ];
  it.each(sites)('%s has no bare renameSync', (site) => {
    const source = fs.readFileSync(path.join(__dirname, '..', site), 'utf8');
    expect(source).not.toMatch(/fs\.renameSync\(/);
    expect(source).toContain('renameWithRetrySync(');
  });
});

describe('write_file text style and atomic write', () => {
  it('keeps the BOM and the dominant line ending of an existing file, and leaves matching or mixed text alone', () => {
    const file = path.join(dir, 'a.txt');
    fs.writeFileSync(file, '﻿one\r\ntwo\r\n', 'utf8');
    const style = readExistingTextStyle(file);
    expect(style).toEqual({ bom: true, lineEnding: 'crlf' });
    expect(applyExistingTextStyle('one\ntwo\n', style)).toBe('﻿one\r\ntwo\r\n');
    expect(applyExistingTextStyle('﻿one\r\ntwo\r\n', style)).toBe('﻿one\r\ntwo\r\n');
    expect(applyExistingTextStyle('one\r\ntwo\nthree\n', style)).toBe('﻿one\r\ntwo\nthree\n');
    fs.writeFileSync(file, 'x\ny\n', 'utf8');
    const lf = readExistingTextStyle(file);
    expect(lf).toEqual({ bom: false, lineEnding: 'lf' });
    expect(applyExistingTextStyle('x\r\ny\r\n', lf)).toBe('x\ny\n');
    expect(applyExistingTextStyle('anything\n', null)).toBe('anything\n');
    expect(readExistingTextStyle(path.join(dir, 'absent.txt'))).toBeNull();
  });

  it('writes through a temp file: creates a new file, replaces an existing one, and leaves no temp file', () => {
    const file = path.join(dir, 'new.txt');
    writeTextFileAtomic(file, 'first');
    expect(fs.readFileSync(file, 'utf8')).toBe('first');
    writeTextFileAtomic(file, 'second');
    expect(fs.readFileSync(file, 'utf8')).toBe('second');
    expect(fs.readdirSync(dir)).toEqual(['new.txt']);
  });

  it('never leaves its temp file behind when the target cannot be written (a folder in the way)', () => {
    const target = path.join(dir, 'taken');
    fs.mkdirSync(target);
    expect(() => writeTextFileAtomic(target, 'text')).toThrow();
    expect(fs.readdirSync(dir)).toEqual(['taken']);
  });
});
