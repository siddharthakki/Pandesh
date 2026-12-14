/**
 * "Get a starter model" (first-run setup): pulls ONE catalog model into the local Ollama, with progress and cancel.
 *
 * Governance: the wizard shows the model and its size and the person clicks; that click (`approved: true` naming the
 * model) is the approval, recorded in `setup-download.json`. Only catalog models are accepted, so this is not a general
 * pull. The disk check (diskCheck.ts) runs first and again against the real layer sizes Ollama reports at the start of
 * the pull, as the governed capability (ollamaManagementCapability.ts) does.
 *
 * Integrity: Ollama verifies each layer's sha256 digest itself; Pandesh adds no checksum of its own.
 * Resume: `ollama pull` continues from the partial blobs it kept, so after a cancel, a failure or a restart the same call
 * continues where it stopped. A record that says "running" with no live job after a restart is shown as "interrupted".
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkDiskForDownload, requiredWithMargin } from './diskCheck';
import { findStarterModel } from './starterCatalog';
import { defaultOllamaUrl } from '../inference/gatewayConfig';
import { defaultFreeDiskBytes } from '../ollamaManagementCapability';
import { invalidateLocalModelInventory } from '../escalation';
import { clearModelAwarenessCache } from '../modelAwareness';

export type DownloadState = 'idle' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
export interface DownloadStatus {
  state: DownloadState; model: string | null; completedBytes: number; totalBytes: number; percent: number | null;
  message: string | null; startedAt: string | null; approvedAt: string | null;
}
export interface StartResult { started: boolean; reason?: string; status: DownloadStatus }

export interface DownloadDeps { fetch?: typeof fetch; freeDiskBytes?: () => number | null; baseUrl?: string; now?: () => Date }

const idle = (): DownloadStatus => ({ state: 'idle', model: null, completedBytes: 0, totalBytes: 0, percent: null, message: null, startedAt: null, approvedAt: null });

export class StarterDownload {
  private status: DownloadStatus = idle();
  private abort: AbortController | null = null;
  private job: Promise<void> | null = null;
  private readonly file: string | null;
  constructor(dataDir: string | null, private readonly deps: DownloadDeps = {}) {
    this.file = dataDir ? path.join(dataDir, 'setup-download.json') : null;
    const saved = this.read();
    // A record left "running" by a Core that is gone: the pull is not running now, but it can be continued.
    if (saved) this.status = saved.state === 'running' ? { ...saved, state: 'interrupted', message: 'The download was interrupted. Continue and it picks up where it stopped.' } : saved;
  }

  private read(): DownloadStatus | null { try { return this.file ? JSON.parse(fs.readFileSync(this.file, 'utf8')) as DownloadStatus : null; } catch { return null; } }
  private save(): void { try { if (this.file) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.status)); } } catch { /* the record is a convenience */ } }
  private set(patch: Partial<DownloadStatus>): void { this.status = { ...this.status, ...patch }; this.save(); }
  get(): DownloadStatus { return { ...this.status }; }
  /** Test seam: waits for the running pull to end. */
  async idle(): Promise<void> { await this.job; }

  /** Starts the pull. Nothing downloads unless `approved` is true and the model is in the catalog. */
  start(input: { model: string; approved: boolean }): StartResult {
    const refuse = (reason: string): StartResult => ({ started: false, reason, status: this.get() });
    if (input.approved !== true) return refuse('Nothing downloads until you click to approve it.');
    const model = findStarterModel(String(input.model ?? ''));
    if (!model) return refuse('That model is not in the starter list.');
    if (this.status.state === 'running') return refuse('A download is already running.');
    let free: number | null = null;
    try { free = (this.deps.freeDiskBytes ?? defaultFreeDiskBytes)(); } catch { free = null; }
    const disk = checkDiskForDownload(free, model.sizeBytes);
    if (!disk.ok) { this.set({ state: 'failed', model: model.name, message: disk.reason ?? 'Not enough free disk space.', completedBytes: 0, totalBytes: model.sizeBytes, percent: null }); return refuse(disk.reason ?? 'Not enough free disk space.'); }
    const at = (this.deps.now ?? (() => new Date()))().toISOString();
    this.abort = new AbortController();
    this.set({ state: 'running', model: model.name, completedBytes: 0, totalBytes: model.sizeBytes, percent: 0, message: null, startedAt: at, approvedAt: at });
    this.job = this.run(model.name, free as number, this.abort.signal).catch(() => undefined);
    return { started: true, status: this.get() };
  }

  cancel(): DownloadStatus {
    if (this.status.state === 'running') { this.abort?.abort(); this.set({ state: 'cancelled', message: 'Stopped. Continue later and it picks up where it stopped.' }); }
    return this.get();
  }

  private async run(model: string, free: number, signal: AbortSignal): Promise<void> {
    const fetcher = this.deps.fetch ?? fetch;
    const base = (this.deps.baseUrl ?? defaultOllamaUrl()).replace(/\/$/, '');
    const layers = new Map<string, { total: number; completed: number }>();
    const fail = (message: string) => { if (this.status.state === 'running') this.set({ state: 'failed', message }); };
    try {
      const res = await fetcher(`${base}/api/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal });
      if (!res.ok || !res.body) { fail(`The model engine refused the download (${res.status}).`); return; }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let error = '';
      const onEvent = (ev: Record<string, unknown>): string | null => {
        if (typeof ev.error === 'string' && ev.error.trim()) error = ev.error.trim();
        if (typeof ev.total === 'number' && ev.total > 0) {
          const key = typeof ev.digest === 'string' && ev.digest ? ev.digest : `layer-${layers.size}`;
          layers.set(key, { total: Math.max(layers.get(key)?.total ?? 0, ev.total), completed: typeof ev.completed === 'number' ? ev.completed : layers.get(key)?.completed ?? 0 });
          const total = [...layers.values()].reduce((s, l) => s + l.total, 0);
          const completed = [...layers.values()].reduce((s, l) => s + l.completed, 0);
          // Real layer sizes replace the catalog estimate; the disk check is made again against them.
          if (total > 0 && requiredWithMargin(total) > free) return `The model engine reports this download is ${(total / 1024 ** 3).toFixed(1)} GB, which does not fit with the safety margin in the ${(free / 1024 ** 3).toFixed(1)} GB that are free. It was stopped. Free some space first.`;
          this.set({ completedBytes: completed, totalBytes: total, percent: Math.min(100, Math.round((completed / total) * 100)) });
        }
        return null;
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let ev: Record<string, unknown>; try { ev = JSON.parse(line); } catch { continue; }
          const stop = onEvent(ev);
          if (stop) { await reader.cancel().catch(() => undefined); fail(stop); return; }
        }
      }
      if (error) { fail(`The model engine could not download it: ${error.slice(0, 200)}`); return; }
      if (this.status.state !== 'running') return;
      invalidateLocalModelInventory(); clearModelAwarenessCache();
      this.set({ state: 'done', percent: 100, message: 'Downloaded. The model engine checked it as it downloaded.' });
    } catch (err) {
      if (signal.aborted) return; // cancel() already recorded it
      fail(`The download stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
