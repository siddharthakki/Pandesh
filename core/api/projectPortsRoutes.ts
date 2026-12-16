/**
 * Project Ports: the compact screen for configured workloads only — folder,
 * assigned port, actual listener, status, Start/Stop and Change Port for
 * supported entries. Host-only routes (the Pandesh app), never exposed to
 * models or tools; the controller (`core/runtime/projectPorts.ts`) does the
 * real work by reusing the managed-service registry, ownership boundary and
 * live-listener evidence that already exist.
 */
import { CoreError } from '../domain/errors';
import { createProjectPortsController, sharedProjectPortsController, type ProjectPortsController, type ConfigureWorkloadInput, type WorkloadKind } from '../runtime/projectPorts';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
const ok = (body: unknown): ApiResult => ({ status: 200, body });

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

function notFound(err: unknown): never {
  throw new CoreError('not_found', err instanceof Error ? err.message : String(err));
}

export interface ProjectPortsRouteOptions { dataDir: string; controller?: ProjectPortsController }

export function registerProjectPortsRoutes(router: Router<ApiContext, ApiResult>, options: ProjectPortsRouteOptions): void {
  const controller = options.controller ?? sharedProjectPortsController(options.dataDir);

  router.get('/v1/project-ports', async (ctx) => {
    requireHost(ctx);
    return ok({ workloads: await controller.list() });
  });

  router.post('/v1/project-ports', async (ctx) => {
    requireHost(ctx);
    const b = asRecord(ctx.body);
    if (typeof b.label !== 'string' || !b.label.trim()) throw new CoreError('invalid_request', 'label is required');
    if (typeof b.folder !== 'string' || !b.folder.trim()) throw new CoreError('invalid_request', 'folder is required');
    if (b.kind !== 'dev' && b.kind !== 'compose' && b.kind !== 'inference') throw new CoreError('invalid_request', 'kind must be dev, compose or inference');
    const kind = b.kind as WorkloadKind;
    if (b.lifetime !== undefined && b.lifetime !== 'session' && b.lifetime !== 'persistent') throw new CoreError('invalid_request', 'lifetime must be session or persistent');
    const input: ConfigureWorkloadInput = {
      id: typeof b.id === 'string' && b.id ? b.id : undefined,
      label: b.label,
      folder: b.folder,
      kind,
      preferredPort: typeof b.preferredPort === 'number' ? b.preferredPort : undefined,
      launchCommand: (b.launchCommand as ConfigureWorkloadInput['launchCommand']) ?? null,
      launchConfig: (b.launchConfig as ConfigureWorkloadInput['launchConfig']) ?? null,
      lifetime: b.lifetime as ConfigureWorkloadInput['lifetime'],
    };
    try {
      return ok(await controller.configure(input));
    } catch (err) {
      throw new CoreError('invalid_request', err instanceof Error ? err.message : String(err));
    }
  });

  router.post('/v1/project-ports/:id/remove', (ctx, match) => {
    requireHost(ctx);
    controller.remove(match.params.id);
    return ok({ removed: true });
  });

  router.post('/v1/project-ports/:id/start', async (ctx, match) => {
    requireHost(ctx);
    try {
      return ok(await controller.start(match.params.id));
    } catch (err) {
      notFound(err);
    }
  });

  router.post('/v1/project-ports/:id/stop', async (ctx, match) => {
    requireHost(ctx);
    try {
      return ok(await controller.stop(match.params.id));
    } catch (err) {
      notFound(err);
    }
  });

  router.post('/v1/project-ports/:id/restart', async (ctx, match) => {
    requireHost(ctx);
    try {
      return ok(await controller.restart(match.params.id));
    } catch (err) {
      notFound(err);
    }
  });

  router.post('/v1/project-ports/:id/change-port/preview', async (ctx, match) => {
    requireHost(ctx);
    const b = asRecord(ctx.body);
    const targetPort = typeof b.port === 'number' ? b.port : undefined;
    try {
      return ok(await controller.previewChangePort(match.params.id, targetPort));
    } catch (err) {
      notFound(err);
    }
  });

  router.post('/v1/project-ports/:id/change-port/apply', async (ctx, match) => {
    requireHost(ctx);
    const b = asRecord(ctx.body);
    const targetPort = typeof b.port === 'number' ? b.port : undefined;
    try {
      return ok(await controller.applyChangePort(match.params.id, targetPort));
    } catch (err) {
      notFound(err);
    }
  });
}
