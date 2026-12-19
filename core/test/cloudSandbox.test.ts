import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudRunProvenance, cloudSandbox, sandboxExport, sandboxImport, sandboxList, sandboxPath, sandboxRead, sandboxWrite, type SandboxRef } from '../runtime/cloudSandbox';
import { isCloudAllowedTool, partitionCloudTools } from '../runtime/cloudDataBoundary';

describe('cloud sandbox', () => {
  let root: string; let data: string; let home: string; let sb: SandboxRef;
  const yes = async () => true; const no = async () => false;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-sbx-unit-'));
    data = path.join(root, 'data'); home = path.join(root, 'home');
    fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
    fs.writeFileSync(path.join(home, 'Documents', 'taxes.txt'), 'OWNER-TAX-DATA');
    fs.writeFileSync(path.join(home, 'Documents', 'keys.txt'), 'token ' + ['sk-abcdefghijklmnopqr', 'stuvwxyz0123456789ABCD'].join('') + ' end' /* a fake key, split so no secret scanner mistakes the source for a real one */);
    fs.writeFileSync(path.join(home, 'Documents', 'bin.dat'), Buffer.from([1, 2, 0, 3]));
    sb = cloudSandbox(data, 'task-1')!;
  });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('gets one folder per task under the data dir, and none without a data dir or task', () => {
    expect(sb.dir).toBe(path.join(path.resolve(data), 'cloud-sandbox', 'task-1'));
    expect(fs.existsSync(sb.dir)).toBe(true);
    expect(cloudSandbox(undefined, 'task-1')).toBeNull();
    expect(cloudSandbox(data, '')).toBeNull();
    expect(cloudSandbox(data, '../../x')!.dir.startsWith(path.join(path.resolve(data), 'cloud-sandbox'))).toBe(true);
  });

  it('reads and writes inside, refuses Documents, absolute paths, parent escapes and links', () => {
    expect(sandboxWrite(sb, 'a/b.txt', 'hi').ok).toBe(true);
    expect(sandboxRead(sb, 'a/b.txt')).toEqual({ ok: true, text: 'hi' });
    expect(sandboxList(sb).text).toContain('a/b.txt');
    expect(sandboxRead(sb, path.join(home, 'Documents', 'taxes.txt')).ok).toBe(false);
    expect(sandboxRead(sb, '../../../home/Documents/taxes.txt').ok).toBe(false);
    expect(sandboxWrite(sb, '../x.txt', 'x').ok).toBe(false);
    expect(sandboxWrite(sb, path.join(home, 'Documents', 'new.txt'), 'x').ok).toBe(false);
    expect(fs.existsSync(path.join(home, 'Documents', 'new.txt'))).toBe(false);
    try {
      fs.symlinkSync(path.join(home, 'Documents'), path.join(sb.dir, 'link'), 'junction');
      expect(sandboxPath(sb, 'link/taxes.txt')).toBeNull();
      expect(sandboxRead(sb, 'link/taxes.txt').ok).toBe(false);
    } catch { /* links not creatable here */ }
  });

  it('import needs approval, redacts secrets, refuses binaries, protected files and folders', async () => {
    const docs = (n: string) => path.join(home, 'Documents', n);
    expect((await sandboxImport(sb, [docs('taxes.txt')], { approve: no, env: { USERPROFILE: home } })).ok).toBe(false);
    expect(fs.existsSync(path.join(sb.dir, 'imported'))).toBe(false);
    const r = await sandboxImport(sb, [docs('taxes.txt'), docs('keys.txt'), docs('bin.dat'), path.join(home, 'Documents')], { approve: yes, env: { USERPROFILE: home } });
    expect(r.ok).toBe(true);
    expect(sandboxRead(sb, 'imported/taxes.txt').text).toBe('OWNER-TAX-DATA');
    expect(sandboxRead(sb, 'imported/keys.txt').text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(fs.existsSync(path.join(sb.dir, 'imported', 'bin.dat'))).toBe(false);
    const sysFile = path.join(root, 'AppData', 'Roaming', 's.txt');
    fs.mkdirSync(path.dirname(sysFile), { recursive: true }); fs.writeFileSync(sysFile, 'cookie');
    const blocked = await sandboxImport(sb, [sysFile], { approve: yes, env: { USERPROFILE: home, APPDATA: path.join(root, 'AppData', 'Roaming') } });
    expect(blocked.ok).toBe(false);
    expect((await sandboxImport(sb, [], { approve: yes })).ok).toBe(false);
  });

  it('the approval card names the exact files', async () => {
    let seen: string[] = [];
    await sandboxImport(sb, [path.join(home, 'Documents', 'taxes.txt')], { approve: async (c) => { seen = c.files; return false; }, env: { USERPROFILE: home } });
    expect(seen).toEqual([path.join(home, 'Documents', 'taxes.txt')]);
  });

  it('export needs approval, never overwrites, never goes to protected places or sandbox', async () => {
    sandboxWrite(sb, 'out/result.txt', 'RESULT');
    const dest = path.join(home, 'Documents', 'result.txt');
    const env = { USERPROFILE: home };
    expect((await sandboxExport(sb, 'out/result.txt', dest, { approve: no, env })).ok).toBe(false);
    expect(fs.existsSync(dest)).toBe(false);
    expect((await sandboxExport(sb, 'out/result.txt', dest, { approve: yes, env })).ok).toBe(true);
    expect(fs.readFileSync(dest, 'utf8')).toBe('RESULT');
    expect((await sandboxExport(sb, 'out/result.txt', dest, { approve: yes, env })).ok).toBe(false);
    expect((await sandboxExport(sb, 'out/result.txt', path.join(home, 'Documents', 'run.bat'), { approve: yes, env })).ok).toBe(false);
    expect((await sandboxExport(sb, 'out/result.txt', path.join(sb.dir, 'copy.txt'), { approve: yes, env })).ok).toBe(false);
    expect((await sandboxExport(sb, 'out/result.txt', path.join(root, 'AppData', 'Roaming', 'x.txt'), { approve: yes, env: { ...env, APPDATA: path.join(root, 'AppData', 'Roaming') } })).ok).toBe(false);
    expect((await sandboxExport(sb, 'missing.txt', path.join(home, 'Documents', 'm.txt'), { approve: yes, env })).ok).toBe(false);
  });

  it('cloud turns keep the fail-closed tool list: reading, checks, launch and computer use stay withheld', () => {
    for (const t of ['read_file', 'list_directory', 'search_files', 'run_checks', 'launch_app', 'desktop_act', 'gmail_search', 'memory_recall']) expect(isCloudAllowedTool(t, { workspace: true })).toBe(false);
    for (const t of ['sandbox_list', 'sandbox_read', 'sandbox_write', 'sandbox_import', 'sandbox_export']) expect(isCloudAllowedTool(t)).toBe(true);
    expect(partitionCloudTools([{ name: 'read_file' }, { name: 'sandbox_read' }]).allowed.map((t) => t.name)).toEqual(['sandbox_read']);
  });

  it('states which model and environment ran', () => {
    const p = cloudRunProvenance({ provider: 'orcarouter', model: 'glm-x', label: 'OrcaRouter', sandbox: sb });
    expect(p).toContain('OrcaRouter');
    expect(p).toContain('glm-x');
    expect(p).toContain(`cloud sandbox ${sb.dir}`);
    expect(cloudRunProvenance({ provider: 'p', model: 'm', sandbox: null })).toContain('no workspace');
  });
});
