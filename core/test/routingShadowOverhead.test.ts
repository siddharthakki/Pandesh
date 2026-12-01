/**
 * Build 242 (reviewer, #168): the added cost of shadow mode on a submit, measured on the real submission path.
 *
 * Gated: runs only with ROUTING_OVERHEAD=1. It times what /v1/submit does for an Auto turn after the Ollama catalog read
 * (which is the same in every mode): measuredRoutingInputFor (task signals, attachment lookup, GPU view) and the submit
 * transaction (routeModel with the measured path, request + attempt rows, the model_selection_decided event).
 * 'off' and 'shadow' alternate submit by submit over the same synthetic prompts, so drift affects both equally.
 *
 *   ROUTING_OVERHEAD=1 [ROUTING_OVERHEAD_DB=<a scratch core.db to copy>] [ROUTING_OVERHEAD_N=400]
 *   [ROUTING_OVERHEAD_OUT=<folder>] [ROUTING_OVERHEAD_ORACLE=coordinator [ROUTING_OVERHEAD_CACHE_MS=0]]
 *   npx vitest run core/test/routingShadowOverhead.test.ts
 *
 * ROUTING_OVERHEAD_ORACLE=coordinator gives shadow Build 241's InferenceCoordinator as the fit oracle (lease mode observe)
 * with the real InferenceLab status command (read-only: nvidia-smi, process list, Ollama /api/ps). With the cache at 0
 * the reader never serves a cached read on its own. Shadow uses only a read the coordinator already holds;
 * ROUTING_OVERHEAD_PRIME=1 makes one (untimed) before every pair, as a recent turn's load admission would.
 * ROUTING_OVERHEAD_COMPARE=on measures 'on' against off instead of shadow (on reads the machine, bounded at 1.5 s).
 *
 * ROUTING_OVERHEAD_DB is copied to a temp folder first; the source is never opened. Prints timings only, no prompt text.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
import { measuredRoutingInputFor } from '../runtime/routing/measuredRoutingInput';
import { isMemorySaveIntent } from '../runtime/piAgentEngine';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import type { FitOracle } from '../runtime/routing/routingSnapshot';

const G12 = 'gemma4:12b';
const G26 = 'gemma4:26b-a4b-it-qat';
const Q27 = 'qwen3.8:27b-mtp-q4_K_M';
const CANDIDATES = [G26, Q27, G12];
const catalog = { reachable: true, models: CANDIDATES };
const enabled = process.env.ROUTING_OVERHEAD === '1';

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const stats = (xs: number[]) => ({ n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), mean: xs.reduce((a, b) => a + b, 0) / xs.length });
const ms = (x: number) => `${x.toFixed(3)} ms`;

describe.skipIf(!enabled)('shadow-mode overhead on the submit path (Build 242, gated)', () => {
  it('measures off vs shadow per submit', async () => {
    const prompts = (JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'routing-qualification', 'prompts.json'), 'utf8')) as { prompts: { text: string }[] }).prompts.map((p) => p.text);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-overhead-'));
    const dbPath = path.join(dir, 'core.db');
    const source = process.env.ROUTING_OVERHEAD_DB;
    if (source) fs.copyFileSync(source, dbPath);
    const db = openCoreDatabase(dbPath).db;
    const n = Number(process.env.ROUTING_OVERHEAD_N ?? '400');
    const useCoordinator = process.env.ROUTING_OVERHEAD_ORACLE === 'coordinator';
    const cacheMs = Number(process.env.ROUTING_OVERHEAD_CACHE_MS ?? '0');
    const coordinator = useCoordinator
      ? new InferenceCoordinator({ db, mode: 'observe', engines: {}, coreBusy: () => false, status: new InferenceLabStatusReader({ cacheMs }) })
      : undefined;
    const oracle: FitOracle | undefined = coordinator;
    const prime = process.env.ROUTING_OVERHEAD_PRIME === '1';
    const compare: 'shadow' | 'on' = process.env.ROUTING_OVERHEAD_COMPARE === 'on' ? 'on' : 'shadow';
    const warmup = useCoordinator ? 3 : 40;
    let withFitView = 0;
    const times: Record<'off' | 'shadow', { total: number[]; routing: number[]; eventBytes: number[] }> = {
      off: { total: [], routing: [], eventBytes: [] },
      shadow: { total: [], routing: [], eventBytes: [] },
    };
    const recorded = { off: 0, shadow: 0 };
    let k = 0;
    try {
      for (let i = 0; i < warmup + n; i += 1) {
        // Alternate the order inside each pair so neither mode always runs second.
        const order: Array<'off' | 'shadow'> = i % 2 === 0 ? ['off', 'shadow'] : ['shadow', 'off'];
        if (prime && coordinator) await coordinator.statusBody();
        for (const mode of order) {
          const text = prompts[k % prompts.length];
          k += 1;
          const conversationId = createConversation(db, { mode: 'baat_kar', actor: 'overhead' }).id;
          const t0 = performance.now();
          const measuredRouting = await measuredRoutingInputFor({ db, text, hasWorkspace: true, memorySave: isMemorySaveIntent(text), candidates: CANDIDATES, mode: mode === 'shadow' ? compare : mode, ...(oracle ? { oracle } : {}) });
          const t1 = performance.now();
          const r = db.transaction(() => submitRequest(db, {
            clientId: 'overhead-client', currentMessage: text, requestedMode: 'baat_kar', conversationId, capability: { hasWorkspace: true, gitCapable: true },
            correlationId: `overhead-${k}`, toolPermissionPolicy: {}, installedModelsCatalog: catalog, ...(measuredRouting ? { measuredRouting } : {}),
          }));
          const t2 = performance.now();
          if (i < warmup) continue;
          if (measuredRouting?.snapshot?.fit) withFitView += 1;
          const ev = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'model_selection_decided'", [r.attempt!.id]);
          times[mode].total.push(t2 - t0);
          times[mode].routing.push(t1 - t0);
          times[mode].eventBytes.push(Buffer.byteLength(ev?.metadata ?? ''));
          if (JSON.parse(ev?.metadata ?? '{}').measuredRouting !== undefined) recorded[mode] += 1;
        }
      }
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const off = stats(times.off.total);
    const shadow = stats(times.shadow.total);
    const paired = times.shadow.total.map((t, i) => t - times.off.total[i]);
    const added = stats(paired);
    const lines = [
      `# ${compare === 'on' ? "'on'" : 'Shadow'}-mode overhead per submit (Build 242); rows named shadow are ${compare}`,
      ``,
      `- Database: ${source ? 'copy of a scratch core.db' : 'fresh migrated core.db'}; ${n} submits per mode after ${warmup} warm-up pairs; off/shadow alternate.`,
      `- Fit oracle: ${useCoordinator ? `Build 241 InferenceCoordinator (observe), real InferenceLab status command, reader cache ${cacheMs} ms, ${prime ? 'a status read held before every pair (untimed)' : 'no status read held'}; ${withFitView}/${n} ${compare} submits got a fit view within the 1.5 s budget` : 'none registered (main without 241)'}.`,
      `- Timed: measured-routing input (task signals + GPU view) + the submit transaction (routeModel, request/attempt rows, model_selection_decided event). The Ollama catalog read is the same in both modes and not timed.`,
      ``,
      `| | p50 | p95 | p99 | mean |`,
      `|---|---|---|---|---|`,
      `| off: submit | ${ms(off.p50)} | ${ms(off.p95)} | ${ms(off.p99)} | ${ms(off.mean)} |`,
      `| shadow: submit | ${ms(shadow.p50)} | ${ms(shadow.p95)} | ${ms(shadow.p99)} | ${ms(shadow.mean)} |`,
      `| shadow − off (percentile of each mode) | ${ms(shadow.p50 - off.p50)} | ${ms(shadow.p95 - off.p95)} | ${ms(shadow.p99 - off.p99)} | ${ms(shadow.mean - off.mean)} |`,
      `| shadow − off (paired, per submit pair; tails include both submits' write jitter) | ${ms(added.p50)} | ${ms(added.p95)} | ${ms(added.p99)} | ${ms(added.mean)} |`,
      `| shadow: measured input alone | ${ms(stats(times.shadow.routing).p50)} | ${ms(stats(times.shadow.routing).p95)} | ${ms(stats(times.shadow.routing).p99)} | ${ms(stats(times.shadow.routing).mean)} |`,
      ``,
      `- model_selection_decided metadata: off p50 ${pct(times.off.eventBytes, 50)} B, shadow p50 ${pct(times.shadow.eventBytes, 50)} B (+${pct(times.shadow.eventBytes, 50) - pct(times.off.eventBytes, 50)} B per Auto submit).`,
    ];
    const report = `${lines.join('\n')}\n`;
    console.log(report);
    if (process.env.ROUTING_OVERHEAD_OUT) {
      fs.mkdirSync(process.env.ROUTING_OVERHEAD_OUT, { recursive: true });
      fs.writeFileSync(path.join(process.env.ROUTING_OVERHEAD_OUT, 'shadow-overhead.md'), report);
      fs.writeFileSync(path.join(process.env.ROUTING_OVERHEAD_OUT, 'shadow-overhead.json'), JSON.stringify({ n, warmup, off, shadow, added, eventBytes: { off: stats(times.off.eventBytes), shadow: stats(times.shadow.eventBytes) } }, null, 2));
    }
    expect(times.shadow.total.length).toBe(n);
    // Shadow records the measured decision on every submit; off never does.
    expect(recorded).toEqual({ off: 0, shadow: n });
  }, 600_000);
});
