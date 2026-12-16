/**
 * Build 236 review (final P0): the lock-file layer Core takes BEFORE it opens the database. Exactly one starter wins;
 * a live owner of this profile blocks; a dead owner's lock and a lock copied from another profile are taken over;
 * a takeover in progress (its marker) excludes a second taker, and a marker left by a starter that died expires.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { acquireLockFile } from '../singleton/acquireSingleton';

let dir: string; let lockPath: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lockfile-')); lockPath = path.join(dir, 'core.lock'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const take = (instanceId: string, extra: Partial<Parameters<typeof acquireLockFile>[0]> = {}) =>
  acquireLockFile({ lockFilePath: lockPath, instanceId, apiVersion: 1, coreVersion: 'test', dataDir: dir, ...extra });
const write = (rec: Record<string, unknown>) => fs.writeFileSync(lockPath, JSON.stringify({ processStartedAtIso: null, port: 1, apiVersion: 1, coreVersion: 'old', heartbeatAt: new Date().toISOString(), ...rec }));
const owner = () => JSON.parse(fs.readFileSync(lockPath, 'utf8')).instanceId as string;

describe('acquireLockFile', () => {
  it('no lock: the first starter wins, the second is refused by the live owner (this process), port 0 until the API listens', () => {
    expect(take('a')).toMatchObject({ acquired: true, record: { instanceId: 'a', pid: process.pid, port: 0, dataDir: dir } });
    expect(take('b')).toMatchObject({ acquired: false, reason: expect.stringMatching(/live owner/) });
    expect(owner()).toBe('a');
  });

  it('a lock left unreadable by an unclean shutdown (zero bytes) is taken over once it is old; a fresh one is another starter writing', () => {
    fs.writeFileSync(lockPath, Buffer.alloc(275));
    expect(take('a')).toMatchObject({ acquired: false, reason: expect.stringMatching(/kept changing/) });
    expect(fs.readFileSync(lockPath).length).toBe(275);
    const old = new Date(Date.now() - 60_000); fs.utimesSync(lockPath, old, old);
    const results = [take('a'), take('b')];
    expect(results.filter((r) => r.acquired)).toHaveLength(1);
    expect(owner()).toBe('a');
    expect(fs.existsSync(`${lockPath}.takeover`)).toBe(false);
  });

  it('a dead owner\'s lock is taken over by exactly one of two starters', () => {
    write({ instanceId: 'dead', pid: 2_147_000_000, dataDir: dir });
    const results = [take('a'), take('b')];
    expect(results.filter((r) => r.acquired)).toHaveLength(1);
    expect(owner()).toBe('a');
    expect(fs.existsSync(`${lockPath}.takeover`)).toBe(false);
  });

  it('a takeover in progress excludes a second taker; a marker left by a starter that died expires', () => {
    write({ instanceId: 'dead', pid: 2_147_000_000, dataDir: dir });
    fs.writeFileSync(`${lockPath}.takeover`, '{}');
    expect(take('b')).toMatchObject({ acquired: false, reason: expect.stringMatching(/taking over/) });
    expect(owner()).toBe('dead');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${lockPath}.takeover`, old, old);
    expect(take('b').acquired).toBe(true);
    expect(owner()).toBe('b');
  });

  it('a Build 160 lock (no directory) naming a live Core of ANOTHER profile is taken over once that is proven; unproven, it blocks', () => {
    write({ instanceId: 'other-profile', pid: process.pid });
    expect(take('a').acquired).toBe(false); // not proven foreign: a live owner blocks, as before
    expect(take('a', { foreignInstanceIds: new Set(['other-profile']) }).acquired).toBe(true);
    expect(owner()).toBe('a');
  });

  it('a lock that records another directory is not this profile\'s, whoever holds it', () => {
    write({ instanceId: 'elsewhere', pid: process.pid, dataDir: path.join(dir, 'other') });
    expect(take('a').acquired).toBe(true);
  });
});
