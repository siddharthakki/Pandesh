/** First-run engine install: a card first, then exactly that command. Fakes only: no winget, no network, nothing installed. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EngineInstall, installCause, type EngineInstallDeps, type InstallExec } from '../runtime/setup/engineInstall';
import { runSetupDoctor } from '../runtime/setup/setupDoctorRun';
import { wingetInstallArgs } from '../runtime/capabilityInventory';
import { Router } from '../api/router';
import { registerToolHubRoutes } from '../api/toolHubRoutes';
import type { ApiContext, ApiResult } from '../api/context';

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-install-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const result = (code: number | null, stdout = '', stderr = '') => ({ code, stdout, stderr });

function make(over: Partial<EngineInstallDeps> & { dir?: string; after?: boolean; exec?: InstallExec } = {}) {
  let present = false;
  const exec = vi.fn<InstallExec>(over.exec ?? (async () => { present = over.after ?? true; return result(0, 'Successfully installed'); }));
  const e = new EngineInstall(over.dir ?? null, { winget: () => 'winget.exe', installed: () => present, now: () => new Date('2026-12-22T10:00:00Z'), ...over, exec });
  return { e, exec };
}

describe('engine install', () => {
  it('proposing shows what, from where, how big and the exact command, and runs nothing', () => {
    const { e, exec } = make();
    const card = e.propose('ollama').status.card!;
    expect(card).toMatchObject({ label: 'Ollama', packageId: 'Ollama.Ollama', size: 'about 1 GB' });
    expect(card.command).toBe(['winget', ...wingetInstallArgs('Ollama.Ollama')].join(' '));
    expect(exec).not.toHaveBeenCalled();
  });

  it('runs exactly the command on the approved card, once, and is done only because the program was found', async () => {
    const { e, exec } = make();
    const { id } = e.propose('ollama').status.card!;
    expect(e.decide({ id, approved: true }).status.state).toBe('running');
    expect(e.decide({ id, approved: true }).ok).toBe(false);
    expect(e.propose('ollama').ok).toBe(false);
    await e.idle();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0].slice(0, 2)).toEqual(['winget.exe', wingetInstallArgs('Ollama.Ollama')]);
    expect(e.get()).toMatchObject({ state: 'done', approvedAt: '2026-12-22T10:00:00.000Z' });
  });

  it('declined, unknown, stale or missing approvals install nothing', () => {
    const { e, exec } = make();
    expect(e.decide({ id: 'x', approved: true }).ok).toBe(false);
    const old = e.propose('ollama').status.card!.id; const now = e.propose('ollama').status.card!.id;
    expect(e.decide({ id: old, approved: true }).ok).toBe(false);
    expect(e.decide({ id: now, approved: false }).status.state).toBe('declined');
    expect(e.decide({ id: now, approved: true }).ok).toBe(false);
    expect(e.propose('some-other-program').ok).toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });

  it('winget saying "success" is not enough: a program that is not there is a failure with a next step', async () => {
    const { e } = make({ after: false });
    e.decide({ id: e.propose('ollama').status.card!.id, approved: true }); await e.idle();
    expect(e.get()).toMatchObject({ state: 'failed', cause: 'not_found_after' });
    expect(e.get().message).toMatch(/ollama\.com/);
  });

  it('names offline and refused permission, and quotes winget for anything else', async () => {
    expect(installCause(result(0x80072ee7 | 0))).toBe('offline');
    expect(installCause(result(0x80072efd))).toBe('offline');
    expect(installCause(result(1, 'InternetOpenUrl() failed.'))).toBe('offline');
    expect(installCause(result(0x800704c7 | 0))).toBe('permission');
    expect(installCause(result(5))).toBe('other');
    const { e } = make({ exec: async () => result(5, 'Downloading\r\nInstaller failed with exit code: 5') });
    e.decide({ id: e.propose('ollama').status.card!.id, approved: true }); await e.idle();
    expect(e.get().message).toContain('Installer failed with exit code: 5');
    expect(e.propose('ollama').ok).toBe(true); // it can be tried again
  });

  it('no winget: says so and offers the web page; already installed: offers nothing', () => {
    expect(make({ winget: () => null }).e.propose('ollama')).toMatchObject({ ok: false, status: { state: 'failed', cause: 'no_winget' } });
    expect(make({ installed: () => true }).e.propose('ollama')).toMatchObject({ ok: false, reason: expect.stringContaining('already') });
  });

  it('stop aborts the running command and a late result does not overwrite it', async () => {
    let signal: AbortSignal | undefined;
    const { e } = make({ exec: (_f, _a, _t, s) => new Promise((r) => { signal = s; s.addEventListener('abort', () => r(result(null))); }) });
    e.decide({ id: e.propose('ollama').status.card!.id, approved: true });
    expect(e.cancel().state).toBe('cancelled');
    await e.idle();
    expect(signal?.aborted).toBe(true); expect(e.get().state).toBe('cancelled');
  });

  it('a stopped install that ends late neither overlaps nor writes onto the next one', async () => {
    let present = false; let active = 0; let most = 0; const ends: Array<(r: ReturnType<typeof result>) => void> = [];
    const { e, exec } = make({ installed: () => present, exec: () => { active += 1; most = Math.max(most, active); return new Promise((r) => ends.push((x) => { active -= 1; r(x); })); } });
    e.decide({ id: e.propose('ollama').status.card!.id, approved: true }); e.cancel();
    const early = e.propose('ollama'); // winget has not exited yet
    expect(early).toMatchObject({ ok: false, reason: expect.stringContaining('still stopping'), status: { state: 'cancelled' } }); expect(exec).toHaveBeenCalledTimes(1);
    const first = e.idle(); ends[0](result(5, 'late failure')); await first; expect(e.get().state).toBe('cancelled');
    const second = e.propose('ollama').status.card!.id; e.decide({ id: second, approved: true });
    expect(e.get()).toMatchObject({ state: 'running', cause: null, card: { id: second } });
    present = true; const last = e.idle(); ends[1](result(0)); await last;
    expect(e.get()).toMatchObject({ state: 'done', card: { id: second } }); expect(most).toBe(1); expect(exec).toHaveBeenCalledTimes(2);
  });

  it('after a restart a running install is "interrupted", an open card is gone, and reading writes nothing', async () => {
    const dir = tmp(); const file = path.join(dir, 'setup-install.json');
    const { e } = make({ dir, exec: () => new Promise(() => undefined) });
    e.decide({ id: e.propose('ollama').status.card!.id, approved: true });
    const before = fs.readFileSync(file, 'utf8');
    const again = make({ dir }).e;
    for (let i = 0; i < 300; i += 1) expect(again.get().state).toBe('interrupted');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    const dir2 = tmp(); const open = make({ dir: dir2 }).e.propose('ollama').status.card!.id;
    const next = make({ dir: dir2 });
    expect(next.e.get().state).toBe('idle'); expect(next.e.decide({ id: open, approved: true }).ok).toBe(false); expect(next.exec).not.toHaveBeenCalled();
  });
});

describe('Setup Doctor and winget', () => {
  const quiet = { probe: { fetch: (async () => { throw new Error('refused'); }) as unknown as typeof fetch, gpu: async () => null, displayAdapters: async () => [], disk: async () => null, modelChoices: async () => ({ choices: [], engines: [], auto: { selectable: false } }) as never, registryEntries: () => [], driverFound: () => false },
    detect: { exists: () => false, readdir: () => [], pathDirs: [], registry: async () => ({ appPaths: {}, uninstall: [] }) }, listening: async () => false };
  // winget.exe is an App Execution Alias, which existsSync reports as missing on every ordinary PC (exists: () => false here).
  it('offers the install when winget is found by the installer\'s own lookup, and the web page when it is not', async () => {
    const fix = async (winget: string | null) => (await runSetupDoctor({}, { ...quiet, winget: () => winget })).findings.find((f) => f.id === 'no_engine')?.fix?.kind;
    expect(await fix('C:\\WindowsApps\\winget.exe')).toBe('command');
    expect(await fix(null)).toBe('download');
  });
});

describe('the install route', () => {
  it('answers the app only: a model, a tool or another client is refused', async () => {
    const router = new Router<ApiContext, ApiResult>();
    registerToolHubRoutes(router, { registry: { healthSnapshot: () => [], definitions: () => [] } as never, connectors: undefined, dataDir: null });
    const call = async (principal: unknown, method: 'GET' | 'POST', url: string, body?: unknown) => { const hit = router.match(method, url)!; return hit.handler({ principal, query: new URLSearchParams(), body } as never, hit.match); };
    for (const who of [undefined, { isTrustedHost: true, source: 'host_transport', isModelOrTool: true }, { isTrustedHost: false, source: 'http', isModelOrTool: false }]) {
      for (const p of ['/v1/setup/install', '/v1/setup/install/decide', '/v1/setup/install/cancel']) await expect(call(who, 'POST', p, { engine: 'ollama', approved: true })).rejects.toThrow(/only the Pandesh app/);
    }
    expect((await call({ isTrustedHost: true, source: 'host_transport', isModelOrTool: false }, 'GET', '/v1/setup/install')).body).toMatchObject({ state: 'idle' });
  });
});
