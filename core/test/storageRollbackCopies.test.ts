/**
 * Storage postflight, rollback copies (Build 240). The policy keeps the installed app's previous stable build. Before this,
 * the check counted every E:\Pandesh-b* copy: the required previous build (b237 next to installed b238) failed, and b232
 * failed although it had an exact, valid `.storage-approved` exception. The previous stable build is now read from the
 * build identities, approved copies are not counted, and older copies without an exception still fail. Nothing is deleted.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain ES module without types
import * as policy from '../../scripts/lib/storage-policy.mjs';

let root: string;
const NOW = Date.parse('2026-12-01T12:00:00Z');

const app = (name: string, build?: number | string) => {
  const p = path.join(root, name);
  fs.mkdirSync(p);
  if (build !== undefined) fs.writeFileSync(path.join(p, 'build-identity.json'), typeof build === 'string' ? build : JSON.stringify({ schema: 1, buildNumber: build }));
  return p;
};
const approve = (p: string) => {
  const f = path.join(root, '.storage-approved');
  fs.writeFileSync(f, `path=${p} | owner=owner | purpose=kept rollback | evidence=owner decision | expires=2026-12-14 | review=after two stable weeks\n`);
  return policy.loadExceptions(f, NOW).valid;
};
const classify = (installed: string, copies: string[], approved = new Map()) =>
  policy.classifyRollbackCopies(policy.readBuildNumber(installed), copies.map((p) => ({ path: p, buildNumber: policy.readBuildNumber(p) })), approved);

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-rollback-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('rollback copies', () => {
  it('the installed-check case: b237 is the previous stable build, approved b232 is not counted, b235/b236 still fail', () => {
    const installed = app('Pandesh', 238);
    const b232 = app('Pandesh-b232-rollback', 232);
    const b235 = app('Pandesh-b235-rollback', 235);
    const b236 = app('Pandesh-b236-rollback', 236);
    const b237 = app('Pandesh-b237-rollback', 237);
    const r = classify(installed, [b232, b235, b236, b237], approve(b232));
    expect(r.previous).toBe(b237);
    expect(r.approved).toEqual([b232]);
    expect(r.extra.map((e: { path: string }) => e.path)).toEqual([b235, b236]);
    expect(r.extra[0].why).toMatch(/older than the previous stable build 237/);
  });

  it('only the previous stable build plus an approved copy: nothing to report', () => {
    const installed = app('Pandesh', 238);
    const b232 = app('Pandesh-b232-rollback', 232);
    const b237 = app('Pandesh-b237-rollback', 237);
    const r = classify(installed, [b232, b237], approve(b232));
    expect(r.extra).toEqual([]);
    expect(r.previous).toBe(b237);
  });

  it('the previous build comes from the build identities, not from the folder names or a fixed number', () => {
    const installed = app('Pandesh', 240);
    const named = app('Pandesh-b999-rollback', 239);
    const wrong = app('Pandesh-b239-rollback', 241);
    const r = classify(installed, [named, wrong]);
    expect(r.previous).toBe(named);
    expect(r.extra).toEqual([{ path: wrong, why: 'build 241 is not older than the installed build 240' }]);
  });

  it('a copy without a readable identity is extra; an approved copy is still not counted', () => {
    const installed = app('Pandesh', 238);
    const b237 = app('Pandesh-b237-rollback', 237);
    const broken = app('Pandesh-b236-rollback', '{not json');
    const missing = app('Pandesh-b235-rollback');
    const r = classify(installed, [b237, broken, missing], approve(missing));
    expect(r.previous).toBe(b237);
    expect(r.approved).toEqual([missing]);
    expect(r.extra).toEqual([{ path: broken, why: 'no readable build-identity.json' }]);
  });

  it('with the installed identity unreadable, no copy can be the previous build: every unapproved copy is extra', () => {
    const installed = app('Pandesh');
    const b237 = app('Pandesh-b237-rollback', 237);
    const r = classify(installed, [b237]);
    expect(r.previous).toBeNull();
    expect(r.extra.map((e: { path: string }) => e.path)).toEqual([b237]);
  });
});
