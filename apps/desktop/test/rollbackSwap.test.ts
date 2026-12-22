import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error plain .mjs script without types
import { swapPackage } from '../scripts/rollback-swap.mjs';

let dir: string; let canonical: string; let candidate: string; let archivesRoot: string;
const read = (d: string) => fs.readFileSync(path.join(d, 'id.txt'), 'utf8');
const isPackage = (d: string) => fs.existsSync(path.join(d, 'id.txt'));
const make = (d: string, id: string) => { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'id.txt'), id); };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-swap-'));
  canonical = path.join(dir, 'dist', 'current'); candidate = path.join(dir, 'dist', 'older'); archivesRoot = path.join(dir, 'dist', 'archives');
  make(canonical, 'new'); make(candidate, 'old'); fs.mkdirSync(archivesRoot);
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const swap = (over: Record<string, unknown> = {}) => swapPackage({ candidate, canonical, archivesRoot, stamp: 's', isPackage, ...over });

describe('the rollback swap never leaves the current package missing', () => {
  it('swaps and keeps the previous package', () => {
    const kept = swap();
    expect(read(canonical)).toBe('old'); expect(read(kept)).toBe('new');
  });
  it('puts the previous package back when the new one cannot be moved in', () => {
    const renameSync = (a: string, b: string) => { if (a === candidate) throw new Error('EXDEV'); fs.renameSync(a, b); };
    expect(() => swap({ fs: { ...fs, renameSync } })).toThrow(/previous package was put back/);
    expect(read(canonical)).toBe('new'); expect(read(candidate)).toBe('old');
  });
  it('copies a package from another drive first, and touches nothing when the copy is incomplete', () => {
    const other = 'Q:\\packages\\older'; const cpSync = (_a: string, b: string) => make(b, 'other drive');
    expect(() => swap({ candidate: other, fs: { ...fs, cpSync: (_a: string, b: string) => fs.mkdirSync(b) } })).toThrow(/current package is untouched/);
    expect(read(canonical)).toBe('new'); expect(fs.readdirSync(path.join(dir, 'dist')).sort()).toEqual(['archives', 'current', 'older']);
    swap({ candidate: other, fs: { ...fs, cpSync } });
    expect(read(canonical)).toBe('other drive');
  });
});
