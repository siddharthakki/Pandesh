/**
 * Installs ONE vetted model engine (Ollama) for the first-run setup, through the same winget path as pc_install_utility.
 *
 * Governance, in two calls so that nothing can run from a single click on something the person has not seen:
 *  1. `propose` writes nothing to the PC. It returns the card: what it is, who it comes from, its size, the exact command.
 *  2. `decide` names that card. Only `approved: true` for the current card runs the command shown on it, once.
 * The decision is recorded in `setup-install.json`. The route is host-only (core/api/toolHubRoutes.ts): no model or tool
 * can reach it.
 *
 * Honesty: "done" means the program was found on disk afterwards, never that winget said so. winget reports no reliable
 * percentage when it is not in a terminal, so there is none here; the record only says when it started.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createSanitizedChildEnvironment } from '../../security/childEnvironment';
import { resolveExecutable, wingetInstallArgs, type ExecResult } from '../capabilityInventory';
import { ENGINE_INSTALLERS } from './setupDoctor';
import { detectToolSync, OLLAMA_SPEC } from './toolDetect';

export type InstallState = 'idle' | 'proposed' | 'running' | 'done' | 'failed' | 'declined' | 'cancelled' | 'interrupted';
export type InstallCause = 'offline' | 'no_winget' | 'permission' | 'not_found_after' | 'timeout' | 'other';

export interface InstallCard { id: string; engine: string; label: string; description: string; packageId: string; source: string; size: string; command: string }
export interface InstallStatus {
  state: InstallState;
  card: InstallCard | null;
  cause: InstallCause | null;
  message: string | null;
  startedAt: string | null;
  approvedAt: string | null;
}
export interface InstallReply { ok: boolean; reason?: string; status: InstallStatus; /** Refused because the program is already on this PC. */ installed?: boolean }

export type InstallExec = (file: string, args: string[], timeoutMs: number, signal: AbortSignal) => Promise<ExecResult>;
export interface EngineInstallDeps {
  exec?: InstallExec;
  /** winget's path, or null when this PC has none. */
  winget?: () => string | null;
  /** Whether the engine's program is on this PC now. */
  installed?: (engine: string) => boolean;
  now?: () => Date;
  timeoutMs?: number;
}

/** A slow connection needs time for about 1 GB; a stuck install must still end. */
const INSTALL_TIMEOUT_MS = 60 * 60_000;
const PACKAGE_ID: Readonly<Record<string, string>> = { ollama: 'Ollama.Ollama' };

const defaultExec: InstallExec = (file, args, timeoutMs, signal) => new Promise((resolve) => {
  execFile(file, args, { timeout: timeoutMs, signal, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: createSanitizedChildEnvironment() }, (err, stdout, stderr) => {
    const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? Number((err as unknown as { code: number }).code) : null) : 0;
    resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr || (err ? err.message : '')) });
  });
});

const idle = (): InstallStatus => ({ state: 'idle', card: null, cause: null, message: null, startedAt: null, approvedAt: null });

/** Why winget failed, from its exit code (an HRESULT) and text. Unknown stays "other": never a guess shown as a fact. */
export function installCause(r: ExecResult): InstallCause {
  const hex = r.code === null ? '' : (r.code >>> 0).toString(16).padStart(8, '0');
  const text = `${r.stdout}\n${r.stderr}`;
  if (/^80072e|^80072f/.test(hex) || /InternetOpenUrl|0x80072e|0x80072f|name (?:could not be|not) resolved|no internet/i.test(text)) return 'offline';
  if (hex === '800704c7' || r.code === 1223 || /0x800704c7|canceled by the user|cancelled by the user/i.test(text)) return 'permission';
  return 'other';
}

const CAUSE_TEXT: Record<InstallCause, string> = {
  offline: 'The download could not reach the internet, so nothing was installed. Check your connection, then try again.',
  no_winget: 'Windows Package Manager (winget) was not found on this PC, so Pandesh cannot install it for you. Download it from ollama.com instead.',
  permission: 'Windows asked for permission and it was not given, so nothing was installed. Try again and choose Yes if you want it.',
  not_found_after: 'The installer finished, but Pandesh cannot find the program on this PC, so this is not marked as done. Restart the PC and check again, or install it from ollama.com.',
  timeout: 'The install took longer than an hour and was stopped. Try again on a faster connection, or install it from ollama.com.',
  other: 'The install did not finish.',
};

export class EngineInstall {
  private status: InstallStatus = idle();
  private abort: AbortController | null = null;
  private job: Promise<void> | null = null;
  private readonly file: string | null;

  constructor(dataDir: string | null, private readonly deps: EngineInstallDeps = {}) {
    this.file = dataDir ? path.join(dataDir, 'setup-install.json') : null;
    const saved = this.read();
    // A card is only good while the window that showed it is there; a running install belongs to a Core that is gone.
    if (saved?.state === 'running') this.status = { ...saved, state: 'interrupted', message: 'Pandesh closed while this was installing. Check again to see whether it finished, or start it once more.' };
    else if (saved && saved.state !== 'proposed') this.status = saved;
  }

  private read(): InstallStatus | null { try { return this.file ? JSON.parse(fs.readFileSync(this.file, 'utf8')) as InstallStatus : null; } catch { return null; } }
  private set(patch: Partial<InstallStatus>): void {
    this.status = { ...this.status, ...patch };
    try { if (this.file) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.status)); } } catch { /* the record is a convenience; the state in memory stands */ }
  }
  private installed(engine: string): boolean { return (this.deps.installed ?? (() => detectToolSync(OLLAMA_SPEC).found))(engine); }
  private winget(): string | null { return (this.deps.winget ?? (() => resolveExecutable(['winget'])))(); }

  get(): InstallStatus { return { ...this.status }; }
  /** Test seam: waits for the running install to end. */
  async idle(): Promise<void> { await this.job; }

  /** The card for this engine. Runs nothing. */
  propose(engine: string): InstallReply {
    const refuse = (reason: string): InstallReply => ({ ok: false, reason, status: this.get() });
    if (this.status.state === 'running') return refuse('An install is already running.');
    // Stopped, but winget has not exited yet: a second one next to it could install twice.
    if (this.job) return refuse('The last install is still stopping. Try again in a moment.');
    const inst = ENGINE_INSTALLERS.find((e) => e.id === engine);
    const packageId = inst ? PACKAGE_ID[inst.id] : undefined;
    if (!inst || !packageId) return refuse('That is not an engine Pandesh can install.');
    if (this.installed(engine)) return { ...refuse(`${inst.label} is already on this PC. Open it, then check again.`), installed: true };
    if (!this.winget()) { this.set({ ...idle(), state: 'failed', cause: 'no_winget', message: CAUSE_TEXT.no_winget }); return refuse(CAUSE_TEXT.no_winget); }
    this.set({ ...idle(), state: 'proposed', card: {
      id: randomUUID(), engine: inst.id, label: inst.label, description: inst.description, packageId, size: inst.size,
      source: 'Windows Package Manager (winget)', command: ['winget', ...wingetInstallArgs(packageId)].join(' '),
    } });
    return { ok: true, status: this.get() };
  }

  /** The person's answer to the card with this id. An old, unknown or already used id runs nothing. */
  decide(input: { id: string; approved: boolean }): InstallReply {
    const refuse = (reason: string): InstallReply => ({ ok: false, reason, status: this.get() });
    const card = this.status.card;
    if (this.status.state !== 'proposed' || !card || card.id !== input.id) return refuse('That install card is no longer current. Open it again.');
    if (input.approved !== true) { this.set({ state: 'declined', message: 'Nothing was installed.' }); return { ok: true, status: this.get() }; }
    const winget = this.winget();
    if (!winget) { this.set({ state: 'failed', cause: 'no_winget', message: CAUSE_TEXT.no_winget }); return refuse(CAUSE_TEXT.no_winget); }
    const at = (this.deps.now ?? (() => new Date()))().toISOString();
    this.abort = new AbortController();
    this.set({ state: 'running', startedAt: at, approvedAt: at, cause: null, message: null });
    this.job = this.run(winget, card, this.abort.signal).catch(() => undefined).finally(() => { this.job = null; });
    return { ok: true, status: this.get() };
  }

  /** Stops the download. If the installer itself had already begun, Windows may still finish it: "check again" tells. */
  cancel(): InstallStatus {
    if (this.status.state === 'running') { this.abort?.abort(); this.set({ state: 'cancelled', message: 'Stopped. If the installer had already opened, it may still finish on its own; check again to see.' }); }
    return this.get();
  }

  private async run(winget: string, card: InstallCard, signal: AbortSignal): Promise<void> {
    const timeoutMs = this.deps.timeoutMs ?? INSTALL_TIMEOUT_MS;
    const began = Date.now();
    let r: ExecResult;
    try { r = await (this.deps.exec ?? defaultExec)(winget, wingetInstallArgs(card.packageId), timeoutMs, signal); }
    catch (err) { r = { code: null, stdout: '', stderr: err instanceof Error ? err.message : String(err) }; }
    // This result belongs to this run only: a stopped run says nothing more, and never speaks for a later card.
    if (signal.aborted || this.status.state !== 'running' || this.status.card?.id !== card.id) return;
    if (this.installed(card.engine)) { this.set({ state: 'done', message: `${card.label} is installed. Pandesh found it on this PC.` }); return; }
    const cause: InstallCause = r.code === 0 ? 'not_found_after' : r.code === null && Date.now() - began >= timeoutMs ? 'timeout' : installCause(r);
    const said = cause === 'other' ? `${r.stdout}\n${r.stderr}`.split(/[\r\n]+/).map((l) => l.trim()).filter((l) => /[A-Za-z]{3}/.test(l)).pop()?.slice(0, 200) : undefined;
    this.set({ state: 'failed', cause, message: said ? `${CAUSE_TEXT.other} Windows Package Manager said: ${said}` : CAUSE_TEXT[cause] });
  }
}
