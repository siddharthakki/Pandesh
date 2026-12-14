/**
 * Build 291: Pandesh starts Voice Studio when speech needs it, and can restart it.
 *
 * Owner 2026-12-06: "Yesterday it couldn't open Voice Studio. Pandesh should be able to open, run or restart software as
 * and when needed." After the 2026-12-05 reboot nothing started Voice Studio again, so every reply fell back to Piper.
 *
 * Voice Studio is started the same way as any service Pandesh may start (Build 288 ensureLocalService): only when the owner
 * registered it once in Settings (Software & Services, or the one-click "Let Pandesh start Voice Studio" in Settings →
 * Voice). Core starts it and owns the process, so Stop and Restart work from Settings too. Pandesh never runs anything
 * the owner did not register.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ensureLocalService, type EnsureResult } from '../../../../core/runtime/ensureLocalService';
import { findIntegrationHome } from '../../../../core/shared/localIntegrations';
import type { VoiceStudioConfig } from './voiceStudioTts';

/** The project-ports calls the service needs (CoreClient implements them). */
export interface VoiceStudioCore {
  listProjectPorts(): Promise<{ workloads: Array<{ id: string; label: string; folder: string; assignedPort: number; supportsLifecycle: boolean }> }>;
  configureProjectPort(input: { label: string; folder: string; kind: 'inference'; preferredPort: number; launchCommand: { command: string; args: string[] } }): Promise<{ id: string; label: string; assignedPort: number }>;
  startProjectPort(id: string): Promise<{ started: boolean; reason?: string }>;
  restartProjectPort(id: string): Promise<{ restarted: boolean; reason?: string }>;
}

export const VOICE_STUDIO_MATCH = /voice ?studio|omnivoice/i;
export const VOICE_STUDIO_LAUNCHER = 'start-voicestudio.ps1';
/**
 * The Voice Studio folder on this PC (the one with start-voicestudio.ps1), or null. Found through the local-integration
 * settings (PANDESH_VOICESTUDIO_HOME, local-integrations.json) or the developer layout on any drive; never a fixed path.
 */
export function detectVoiceStudioHome(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync, driveRoots?: string[]): string | null {
  return findIntegrationHome('voicestudio', VOICE_STUDIO_LAUNCHER, { env, exists, driveRoots });
}

/** The command Core runs: the launcher stays in the foreground so Core owns the backend's process tree. */
export function voiceStudioLaunchCommand(home: string): { command: string; args: string[] } {
  return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(home, VOICE_STUDIO_LAUNCHER), '-Foreground'] };
}

export function portOf(baseUrl: string): number {
  try { const u = new URL(baseUrl); return Number(u.port) || (u.protocol === 'https:' ? 443 : 80); } catch { return 3900; }
}

export type VoiceStudioState = 'unknown' | 'ready' | 'starting' | 'not_registered' | 'failed';

export interface VoiceStudioStatus {
  state: VoiceStudioState;
  /** One sentence the owner can act on. */
  detail: string;
  /** The registered service (Settings → Software & Services), when there is one. */
  registeredId: string | null;
  /** Voice Studio's folder on this PC, when found (offered for the one-click setup). */
  home: string | null;
  checkedAt: string | null;
}

export class VoiceStudioService {
  private status: VoiceStudioStatus = { state: 'unknown', detail: '', registeredId: null, home: null, checkedAt: null };

  constructor(private readonly deps: {
    config: () => VoiceStudioConfig;
    probe: (config: VoiceStudioConfig) => Promise<boolean>;
    core: () => VoiceStudioCore | null;
    env?: NodeJS.ProcessEnv;
    exists?: (p: string) => boolean;
    log?: (line: string) => void;
    timeoutMs?: number;
    sleep?: (ms: number) => Promise<void>;
  }) {}

  getStatus(): VoiceStudioStatus { return { ...this.status, home: this.status.home ?? detectVoiceStudioHome(this.deps.env, this.deps.exists) }; }

  private set(state: VoiceStudioState, detail: string, registeredId = this.status.registeredId): void {
    this.status = { state, detail, registeredId, home: detectVoiceStudioHome(this.deps.env, this.deps.exists), checkedAt: new Date().toISOString() };
  }

  private async findRegistered(): Promise<{ id: string; label: string } | null> {
    const core = this.deps.core();
    if (!core) return null;
    const { workloads } = await core.listProjectPorts();
    const port = portOf(this.deps.config().baseUrl);
    const w = workloads.find((x) => x.supportsLifecycle && (VOICE_STUDIO_MATCH.test(x.label) || VOICE_STUDIO_MATCH.test(path.basename(x.folder)) || x.assignedPort === port && VOICE_STUDIO_MATCH.test(x.folder)));
    return w ? { id: w.id, label: w.label } : null;
  }

  /**
   * Voice Studio answering, or started and answering within the timeout (cold start ~30 s to listen; the voice model
   * itself loads on the first request). Two callers at once start it once.
   */
  async ensure(reason: string): Promise<EnsureResult> {
    const config = this.deps.config();
    if (this.status.state !== 'ready') this.set('starting', `Checking Voice Studio (${reason})`);
    const r = await ensureLocalService('voice-studio', {
      healthy: () => this.deps.probe(config),
      find: async () => { const w = await this.findRegistered().catch(() => null); if (w) this.status.registeredId = w.id; return w; },
      start: async (id) => { this.set('starting', 'Starting Voice Studio…', id); this.deps.log?.(`voice studio: starting registered service ${id} (${reason})`); return this.deps.core()!.startProjectPort(id); },
      timeoutMs: this.deps.timeoutMs ?? 120_000,
      pollMs: 2_000,
      ...(this.deps.sleep ? { sleep: this.deps.sleep } : {}),
    });
    if (r.ok) {
      this.set('ready', r.started ? 'Voice Studio was not running; Pandesh started it.' : 'Voice Studio is running.');
      if (r.started) this.deps.log?.(`voice studio: started and answering (${reason})`);
    } else if (r.step === 'not_registered') {
      this.set('not_registered', this.getStatus().home
        ? 'Voice Studio is not running, and Pandesh is not allowed to start it yet. Settings → Voice → "Let Pandesh start Voice Studio" (one click).'
        : 'Voice Studio is not running and is not registered. Add it in Settings → Software & Services with its start command.');
    } else {
      this.set('failed', r.step === 'start_failed' ? `Starting Voice Studio failed: ${r.detail}` : `Voice Studio was started but did not answer within ${Math.round((this.deps.timeoutMs ?? 120_000) / 1000)} s.`);
    }
    if (!r.ok) this.deps.log?.(`voice studio: ensure (${reason}) failed at ${r.step}: ${r.detail}`);
    return r;
  }

  /** Settings → Voice one click: registers the detected Voice Studio folder so Pandesh may start it. */
  async register(): Promise<VoiceStudioStatus> {
    const core = this.deps.core();
    if (!core) throw new Error('Pandesh Core is not connected yet');
    const existing = await this.findRegistered();
    if (existing) { this.status.registeredId = existing.id; return this.getStatus(); }
    const home = detectVoiceStudioHome(this.deps.env, this.deps.exists);
    if (!home) throw new Error(`Voice Studio's start script (${VOICE_STUDIO_LAUNCHER}) was not found. Set PANDESH_VOICESTUDIO_HOME or add it in Settings → Software & Services.`);
    const w = await core.configureProjectPort({ label: 'Voice Studio', folder: home, kind: 'inference', preferredPort: portOf(this.deps.config().baseUrl), launchCommand: voiceStudioLaunchCommand(home) });
    this.deps.log?.(`voice studio: registered ${w.id} (${home}, port ${w.assignedPort})`);
    this.set(this.status.state === 'ready' ? 'ready' : 'unknown', 'Pandesh may now start Voice Studio when speech needs it.', w.id);
    return this.getStatus();
  }

  /** Stop + start (Core waits for the port to be free), then wait until it answers. */
  async restart(): Promise<VoiceStudioStatus> {
    const core = this.deps.core();
    if (!core) throw new Error('Pandesh Core is not connected yet');
    const w = await this.findRegistered();
    if (!w) { this.set('not_registered', 'Voice Studio is not registered, so Pandesh cannot restart it. Settings → Voice → "Let Pandesh start Voice Studio".', null); return this.getStatus(); }
    this.set('starting', 'Restarting Voice Studio…', w.id);
    const r = await core.restartProjectPort(w.id);
    if (!r.restarted) { this.set('failed', `Restart failed: ${r.reason ?? 'unknown reason'}`, w.id); return this.getStatus(); }
    await this.ensure('restart');
    return this.getStatus();
  }
}
