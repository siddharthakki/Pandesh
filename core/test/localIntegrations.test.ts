import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { commonProjectRoots, findIntegrationHome, integrationCandidates, pandeshConfigDir } from '../shared/localIntegrations';

/**
 * Directive 2026-12-14, P3: a new Windows user with different drives, folders and usernames uses Pandesh without source
 * edits. Optional integrations are discovered; nothing assumes the owner's D:\AI or C:\Projects layout.
 */
describe('local integrations are discovered, never assumed', () => {
  const none = () => { throw new Error('no config file'); };

  it('finds the developer layout on whichever drive has it (not only D:)', () => {
    const exists = (p: string) => p === path.join('F:\\AI\\InferenceLab', 'scripts\\inferencelab-status.ps1');
    expect(findIntegrationHome('inferencelab', 'scripts\\inferencelab-status.ps1', { env: {}, exists, readFile: none, driveRoots: ['C:\\', 'F:\\'] })).toBe('F:\\AI\\InferenceLab');
  });

  it('a setting wins over the layout, and a stale setting falls through to discovery', () => {
    const marker = 'app.py';
    const env = { PANDESH_IMAGESTUDIO_HOME: 'G:\\Art\\Studio' };
    const both = (p: string) => p === path.join('G:\\Art\\Studio', marker) || p === path.join('C:\\Projects\\ImageGeneration', marker);
    expect(findIntegrationHome('imagestudio', marker, { env, exists: both, readFile: none, driveRoots: ['C:\\'] })).toBe('G:\\Art\\Studio');
    const layoutOnly = (p: string) => p === path.join('C:\\Projects\\ImageGeneration', marker);
    expect(findIntegrationHome('imagestudio', marker, { env, exists: layoutOnly, readFile: none, driveRoots: ['C:\\'] })).toBe('C:\\Projects\\ImageGeneration');
  });

  it('reads local-integrations.json from the user config folder', () => {
    const env = { APPDATA: 'C:\\Users\\ana\\AppData\\Roaming' };
    const file = path.join(pandeshConfigDir(env), 'local-integrations.json');
    const readFile = (p: string) => { if (p !== file) throw new Error('missing'); return JSON.stringify({ voicestudio: 'H:\\Voice' }); };
    expect(integrationCandidates('voicestudio', { env, readFile, exists: () => false, driveRoots: [] })).toEqual(['H:\\Voice']);
  });

  it('not installed is null, not an owner path', () => {
    expect(findIntegrationHome('inferencelab', 'scripts\\inferencelab-status.ps1', { env: {}, exists: () => false, readFile: none, driveRoots: ['C:\\', 'D:\\'] })).toBeNull();
  });

  it('project roots come from the user profile and any drive that has a Projects folder', () => {
    const dirs = new Set(['C:\\Users\\ana\\source\\repos', 'E:\\Projects']);
    const roots = commonProjectRoots({ env: { USERPROFILE: 'C:\\Users\\ana' }, driveRoots: ['C:\\', 'D:\\', 'E:\\'], isDir: (p) => dirs.has(p) });
    expect(roots.sort()).toEqual([...dirs].sort());
  });

  it('the CI gate finds no owner paths or scenario literals in shipped code', () => {
    const out = execFileSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'check-owner-assumptions.mjs')], { encoding: 'utf8' });
    expect(out).toMatch(/clean/);
  });
});
