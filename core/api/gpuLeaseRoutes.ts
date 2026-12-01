/**
 * GPU Lease Protocol v1.1 (InferenceLab) served by Core, plus host-only inference operations.
 *
 * - /v1/gpu/lease/*: any caller holding the Core bearer token (InferenceLab's gpu-lease.ps1 reads <dataDir>\core.token),
 *   but never a model or tool caller: a model cannot take or release GPU leases.
 * - /v1/inference/*: the Pandesh app or the host operator only (qualification script, later the UI).
 * Bodies use the snake_case field names gpu-lease.ps1 already sends and parses.
 */
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';
import { CoreError } from '../domain/errors';
import type { InferenceCoordinator, AcquireBody } from '../runtime/inference/inferenceCoordinator';

const PRIORITIES = new Set(['interactive', 'background', 'batch']);
const ok = (body: unknown): ApiResult => ({ status: 200, body });

function requireLeaseCaller(ctx: ApiContext): void {
  if (ctx.principal?.isModelOrTool || ctx.principal?.role === 'unknown') throw new CoreError('forbidden', 'GPU leases are for Pandesh and InferenceLab processes, not for models or tools');
}
function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
function obj(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CoreError('invalid_request', 'JSON object body required');
  return body as Record<string, unknown>;
}
function str(b: Record<string, unknown>, key: string, max = 120): string {
  const v = b[key];
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new CoreError('invalid_request', `${key} is required (string, at most ${max} characters)`);
  return v.trim();
}
function optStr(b: Record<string, unknown>, key: string): string | undefined {
  return typeof b[key] === 'string' && (b[key] as string).length <= 120 ? (b[key] as string) : undefined;
}
function int(b: Record<string, unknown>, key: string, min: number, max: number, fallback?: number): number {
  const v = b[key] ?? fallback;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new CoreError('invalid_request', `${key} must be a number between ${min} and ${max}`);
  return Math.round(v);
}

export function registerGpuLeaseRoutes(router: Router<ApiContext, ApiResult>, options: { coordinator: InferenceCoordinator }): void {
  const c = options.coordinator;

  router.post('/v1/gpu/lease/acquire', async (ctx) => {
    requireLeaseCaller(ctx);
    const b = obj(ctx.body);
    const priority = str(b, 'priority', 16);
    if (!PRIORITIES.has(priority)) throw new CoreError('invalid_request', 'priority must be interactive, background or batch');
    // Only the Pandesh app may claim interactive priority (it can preempt background holders).
    if (priority === 'interactive' && !ctx.principal?.isTrustedHost) throw new CoreError('forbidden', 'interactive priority is reserved for Pandesh itself');
    const body: AcquireBody = {
      holder: str(b, 'holder', 80), purpose: typeof b.purpose === 'string' ? b.purpose.slice(0, 200) : '',
      priority: priority as AcquireBody['priority'],
      expected_peak_vram_mib: int(b, 'expected_peak_vram_mib', 0, 262_144),
      expected_peak_ram_mib: b.expected_peak_ram_mib == null ? undefined : int(b, 'expected_peak_ram_mib', 0, 1_048_576),
      context: b.context == null ? undefined : int(b, 'context', 0, 1_048_576),
      max_duration_s: int(b, 'max_duration_s', 30, 6 * 3600, 1800),
      model_id: typeof b.model_id === 'string' ? b.model_id.slice(0, 200) : undefined,
      engine: typeof b.engine === 'string' ? b.engine.slice(0, 40) : undefined,
    };
    return ok(await c.acquire(body));
  });

  router.post('/v1/gpu/lease/renew', (ctx) => {
    requireLeaseCaller(ctx);
    const b = obj(ctx.body);
    return ok(c.renew({ lease_id: str(b, 'lease_id'), holder: str(b, 'holder', 80) }));
  });

  router.post('/v1/gpu/lease/release', async (ctx) => {
    requireLeaseCaller(ctx);
    const b = obj(ctx.body);
    return ok(await c.release({ lease_id: str(b, 'lease_id'), holder: str(b, 'holder', 80) }));
  });

  router.get('/v1/gpu/lease/status', async (ctx) => { requireLeaseCaller(ctx); return ok(await c.statusBody()); });
  router.get('/v1/gpu/lease/health', (ctx) => { requireLeaseCaller(ctx); return ok(c.healthBody()); });

  // ---- host-only operations (qualification, later the UI) ----
  router.get('/v1/inference/status', async (ctx) => { requireHost(ctx); return ok(await c.statusBody()); });

  router.post('/v1/inference/load', async (ctx) => {
    requireHost(ctx);
    const b = obj(ctx.body);
    return ok(await c.load(str(b, 'engine', 40), str(b, 'model', 200), { numCtx: b.num_ctx == null ? undefined : int(b, 'num_ctx', 512, 131_072), leaseId: optStr(b, 'lease_id') }));
  });

  router.post('/v1/inference/unload', async (ctx) => {
    requireHost(ctx);
    const b = obj(ctx.body);
    const r = await c.unloadVerified(str(b, 'engine', 40), str(b, 'model', 200), int(b, 'expected_mib', 0, 262_144, 0));
    return ok({ ...r.result, freed_mib: r.freedMiB });
  });

  router.post('/v1/inference/switch', async (ctx) => {
    requireHost(ctx);
    const b = obj(ctx.body);
    const to = obj(b.to);
    const from = b.from == null ? undefined : obj(b.from);
    return ok(await c.switchModel(
      from ? { engine: str(from, 'engine', 40), model: str(from, 'model', 200), vramMiB: int(from, 'vram_mib', 0, 262_144, 0), numCtx: from.num_ctx == null ? undefined : int(from, 'num_ctx', 512, 131_072) } : undefined,
      { engine: str(to, 'engine', 40), model: str(to, 'model', 200), numCtx: to.num_ctx == null ? undefined : int(to, 'num_ctx', 512, 131_072) },
      { leaseId: optStr(b, 'lease_id') },
    ));
  });

  router.post('/v1/inference/infer', async (ctx) => {
    requireHost(ctx);
    const b = obj(ctx.body);
    return ok(await c.infer(str(b, 'engine', 40), str(b, 'model', 200), str(b, 'prompt', 2000), { numCtx: b.num_ctx == null ? undefined : int(b, 'num_ctx', 512, 131_072), maxTokens: int(b, 'max_tokens', 1, 512, 32), leaseId: optStr(b, 'lease_id') }));
  });
}
