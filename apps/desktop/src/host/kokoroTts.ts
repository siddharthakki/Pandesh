/**
 * Build 291: Kokoro v1.0 (82M, Apache-2.0) as a local CPU speech engine with British voices (bm_george, bm_lewis,
 * bm_daniel, bm_fable). Owner's spec 2026-12-06: deep, warm British male; CPU first so the language model keeps the
 * graphics card; first audio in 1-2 s.
 *
 * Reuses what is already on this PC: the system Python with `kokoro_onnx` and the Kokoro model files (by default the
 * HyperFrames TTS cache). Nothing is downloaded. One long-lived worker (scripts/kokoro-worker.py) loads the model once,
 * runs below normal priority, and stops after 10 idle minutes. Measured 2026-12-06 on the 5900X with the 27B model on
 * the GPU: ~1.2 s for a first sentence, real-time factor ~0.28, ~1.25 GB RAM.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';

export const KOKORO_DEFAULT_VOICE = 'bm_lewis';
/** The British voices offered in Settings (Kokoro's other languages are left out on purpose). */
export const KOKORO_BRITISH_VOICES = ['bm_lewis', 'bm_george', 'bm_daniel', 'bm_fable', 'bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily'] as const;

export interface KokoroPaths { python: string; worker: string; model: string; voices: string }

/** Where the worker, the model and the Python live; env overrides first. */
export function kokoroPaths(productRoot: string, env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): KokoroPaths {
  const cache = path.join(os.homedir(), '.cache', 'hyperframes', 'tts');
  const workerCandidates = [
    path.join(productRoot, 'runtime', 'kokoro-worker.py'),
    path.join(__dirname, '..', 'scripts', 'kokoro-worker.py'),
    path.join(__dirname, '..', '..', 'scripts', 'kokoro-worker.py'),
    path.join(productRoot, 'apps', 'desktop', 'scripts', 'kokoro-worker.py'),
  ];
  return {
    python: env.PANDESH_KOKORO_PYTHON?.trim() || 'python',
    worker: workerCandidates.find((p) => exists(p)) ?? workerCandidates[0],
    model: env.PANDESH_KOKORO_MODEL?.trim() || path.join(cache, 'models', 'kokoro-v1.0.onnx'),
    voices: env.PANDESH_KOKORO_VOICES?.trim() || path.join(cache, 'voices', 'voices-v1.0.bin'),
  };
}

/** Ready when the files exist (the Python packages are checked when the worker starts). Blocker says what is missing. */
export function probeKokoro(paths: KokoroPaths, exists: (p: string) => boolean = fs.existsSync): { ready: boolean; blocker: string } {
  for (const [what, p] of [['the Kokoro worker script', paths.worker], ['the Kokoro model', paths.model], ['the Kokoro voices file', paths.voices]] as const) {
    if (!exists(p)) return { ready: false, blocker: `${what} is missing (${p})` };
  }
  return { ready: true, blocker: '' };
}

/** "bm_lewis" or a blend "bm_lewis:0.6,bm_george:0.4"; anything else falls back to the default voice. */
export function parseKokoroVoice(value: unknown): string {
  const v = typeof value === 'string' ? value.trim() : '';
  if (/^[a-z]{2}_[a-z]+(?::(?:0|1)?\.?\d+)?(?:,[a-z]{2}_[a-z]+(?::(?:0|1)?\.?\d+)?){0,3}$/.test(v)) return v;
  return KOKORO_DEFAULT_VOICE;
}

type Pending = { resolve: (r: { ms: number; seconds: number }) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class KokoroTtsEngine {
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | null = null;
  private stderrTail: string[] = [];
  /** Engine start time paid by the last request (0 when it was already warm). */
  lastStartMs = 0;

  constructor(private readonly options: {
    paths: KokoroPaths;
    outDir: string;
    threads?: number;
    idleMs?: number;
    log?: (line: string) => void;
    spawnFn?: typeof spawn;
  }) {}

  get running(): boolean { return Boolean(this.child && this.child.exitCode === null); }

  private log(line: string): void { this.options.log?.(`kokoro: ${line}`); }

  /** Starts the worker (once) and waits for its "ready" line. */
  async warm(): Promise<void> {
    if (this.running && !this.starting) return;
    this.starting ??= this.start().finally(() => { this.starting = null; });
    await this.starting;
  }

  private start(): Promise<void> {
    const { paths } = this.options;
    const probe = probeKokoro(paths);
    if (!probe.ready) return Promise.reject(new Error(probe.blocker));
    const threads = this.options.threads ?? Math.max(4, Math.min(8, os.cpus().length >> 1));
    const begin = Date.now();
    const child = (this.options.spawnFn ?? spawn)(paths.python, ['-I', paths.worker, paths.model, paths.voices, String(threads)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CUDA_VISIBLE_DEVICES: '', PYTHONIOENCODING: 'utf-8' },
    });
    this.child = child;
    this.stderrTail = [];
    try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
    child.stderr?.on('data', (b: Buffer) => {
      for (const l of b.toString('utf8').split(/\r?\n/).filter(Boolean)) { this.stderrTail.push(l); if (this.stderrTail.length > 20) this.stderrTail.shift(); }
    });
    return new Promise<void>((resolve, reject) => {
      let ready = false;
      const timer = setTimeout(() => { if (!ready) { reject(new Error('Kokoro did not become ready within 60 s')); void this.stop(); } }, 60_000);
      const rl = readline.createInterface({ input: child.stdout! });
      rl.on('line', (line) => {
        let msg: { ready?: boolean; error?: string; id?: number; ok?: boolean; ms?: number; seconds?: number };
        try { msg = JSON.parse(line); } catch { return; }
        if (!ready && msg.ready !== undefined) {
          ready = true; clearTimeout(timer);
          if (msg.ready) { this.lastStartMs = Date.now() - begin; this.log(`ready pid=${child.pid} in ${this.lastStartMs}ms (threads=${threads})`); resolve(); }
          else { reject(new Error(`Kokoro could not start: ${msg.error ?? 'unknown reason'}`)); }
          return;
        }
        const p = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
        if (!p) return;
        this.pending.delete(msg.id!); clearTimeout(p.timer);
        if (msg.ok) p.resolve({ ms: msg.ms ?? 0, seconds: msg.seconds ?? 0 }); else p.reject(new Error(`Kokoro: ${msg.error ?? 'failed'}`));
      });
      child.once('error', (err) => { clearTimeout(timer); if (!ready) reject(new Error(`Kokoro could not start (${paths.python}): ${err.message}`)); });
      child.once('exit', (code) => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        const why = `Kokoro exited (code ${code})${this.stderrTail.length ? `: ${this.stderrTail.slice(-2).join(' | ')}` : ''}`;
        if (!ready) reject(new Error(why)); else this.log(why);
        for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(why)); this.pending.delete(id); }
      });
    });
  }

  /** One WAV for `text` in `voice` at `speed` (0.7-1.3). Starts the worker on first use. */
  async synthesize(text: string, voice: string, speed = 1): Promise<{ wav: Buffer; ms: number; seconds: number; startMs: number }> {
    const input = text.trim();
    if (!input) throw new Error('speech text is required');
    const wasRunning = this.running;
    await this.warm();
    const startMs = wasRunning ? 0 : this.lastStartMs;
    this.armIdle();
    fs.mkdirSync(this.options.outDir, { recursive: true });
    const id = this.nextId++;
    const out = path.join(this.options.outDir, `kokoro-${process.pid}-${id}.wav`);
    const result = await new Promise<{ ms: number; seconds: number }>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Kokoro took longer than 60 s')); }, 60_000);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin!.write(`${JSON.stringify({ id, text: input.slice(0, 2000), voice: parseKokoroVoice(voice), speed: Math.min(1.3, Math.max(0.7, speed)), out })}\n`);
    });
    try {
      return { wav: fs.readFileSync(out), ...result, startMs };
    } finally {
      fs.rmSync(out, { force: true });
    }
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { this.log('idle 10 min: stopping'); void this.stop(); }, this.options.idleMs ?? 600_000);
    this.idleTimer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || !child.pid) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    else child.kill('SIGKILL');
  }
}
