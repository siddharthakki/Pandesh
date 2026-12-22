/**
 * Phase 2c — Tools, Skills & MCP hub. A read-only projection of registries
 * that already exist; nothing new is registered or executed here except the
 * existing capability-inventory probe (which only checks, never changes).
 *
 * - Governed capabilities: GovernedCapabilityRegistry (definitions, risk,
 *   health).
 * - Native chat-engine tools: the selection map in chatToolSelection.ts.
 * - Agent × tool mapping: computed with the Phase 2b scope rules, so the hub
 *   shows exactly what Core would allow — not a second permission table.
 * - Skills: the built-in skill manifests.
 * - MCP: Core has no MCP server registry yet; reported as such.
 * - Evidence: real tool_invocations per tool, and capability-test runs (the
 *   capability inventory probe) with a durable history.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';
import { CoreError } from '../domain/errors';
import type { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { BASE_TOOLS, NATIVE_GROUP } from '../runtime/chatToolSelection';
import { ALWAYS_ALLOWED, deriveScope, isToolAllowed, listAgentDefinitions } from '../domain/agents';
import { BUILTIN_SKILLS } from '../platform/skills/builtinSkills';
import { probeCapabilityInventory, type InventoryProbeDeps } from '../runtime/capabilityInventory';
import { snapshotModels, skillModelContext } from '../runtime/modelAwareness';
import { checkModelChoice, listModelChoices } from '../runtime/modelChoices';
import { buildDashboard } from '../runtime/dashboard';
import { probeSetupReadiness } from '../runtime/setup/firstRunProbe';
import { runSetupDoctor } from '../runtime/setup/setupDoctorRun';
import { connectEngine } from '../runtime/setup/connectEngine';
import { EngineInstall } from '../runtime/setup/engineInstall';
import { StarterDownload } from '../runtime/setup/starterDownload';
import { pickStarterModels } from '../runtime/setup/starterCatalog';
import { loadUserSkills } from '../platform/skills/skillService';
import { AGENT_REACH_ALLOWED, readAgentReachConfig } from '../runtime/agentReachTool';
import { explorerAgentReach, explorerModels, explorerSkill } from '../runtime/capabilityExplorer';

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
const ok = (body: unknown): ApiResult => ({ status: 200, body });

export interface ToolHubOptions { registry: GovernedCapabilityRegistry; connectors: InventoryProbeDeps['connectors']; dataDir: string | null }

interface TestRun { at: string; working: number; unverified: number; unreachable: number; missing: number; notConnected: number; durationMs: number }

function historyPath(dataDir: string | null): string | null { return dataDir ? path.join(dataDir, 'capability-test-history.json') : null; }
function readHistory(dataDir: string | null): TestRun[] {
  const p = historyPath(dataDir);
  try { return p ? JSON.parse(fs.readFileSync(p, 'utf8')) as TestRun[] : []; } catch { return []; }
}

export function registerToolHubRoutes(router: Router<ApiContext, ApiResult>, options: ToolHubOptions): void {
  router.get('/v1/tools/hub', (ctx) => {
    requireHost(ctx);
    const health = options.registry.healthSnapshot();
    const governed = options.registry.definitions().map((d) => {
      const c = options.registry.classify(d.name);
      return { name: d.name, description: String(d.description ?? '').split(/\n|\. /)[0].slice(0, 200), capabilityId: c?.capabilityId ?? 'unknown', risk: c?.risk ?? 'unknown', executor: 'governed' as const };
    });
    const governedNames = new Set(governed.map((t) => t.name));
    const native = [...new Set([...BASE_TOOLS, ...Object.keys(NATIVE_GROUP)])].filter((n) => !governedNames.has(n)).sort()
      .map((name) => ({ name, description: '', capabilityId: 'chat_engine', risk: /^(write_|create_|update_|dismiss_|cancel_|schedule_|print_|send_|delegate_|dev_stor|record_|advance_|build_|wish_order|run_checks)/.test(name) ? 'consequential' : 'read_only', executor: 'native' as const, group: NATIVE_GROUP[name] ?? 'base' }));
    const tools = [...governed, ...native];

    const capabilities = Object.entries(health).map(([id, h]) => ({ id, health: h, tools: governed.filter((t) => t.capabilityId === id).map((t) => t.name) }));

    const agents = listAgentDefinitions(ctx.db).map((a) => {
      const scope = deriveScope(a, null);
      return { id: a.id, name: a.name, enabled: a.enabled, availability: a.availability, allowed: tools.map((t) => t.name).filter((n) => !ALWAYS_ALLOWED.has(n) && isToolAllowed(scope, n).allowed) };
    });

    const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
    const usage = ctx.db.all<{ toolName: string; status: string; n: number; last: string }>(
      'SELECT toolName, status, COUNT(*) AS n, MAX(startedAt) AS last FROM tool_invocations WHERE startedAt >= ? GROUP BY toolName, status', [since]);
    const usageByTool: Record<string, { total: number; byStatus: Record<string, number>; last: string }> = {};
    for (const u of usage) {
      const e = usageByTool[u.toolName] ??= { total: 0, byStatus: {}, last: u.last };
      e.total += u.n; e.byStatus[u.status] = u.n; if (u.last > e.last) e.last = u.last;
    }

    return ok({
      generatedAt: new Date().toISOString(),
      tools: tools.map((t) => ({ ...t, usage: usageByTool[t.name] ?? null })),
      capabilities,
      agents,
      skills: BUILTIN_SKILLS.map((s) => ({ id: s.id, name: s.name, description: s.description, kind: s.kind, source: s.source, trust: s.trust, version: s.version, requires: s.requires })),
      mcp: { servers: [], note: 'No MCP servers are registered with Core. A Core-side MCP registry is not part of this build; nothing is connected.' },
      testHistory: readHistory(options.dataDir),
    });
  });

  /**
   * The capability explorer: installed models (loaded, vision, tools), skills with what they need and their trust, and
   * Agent Reach. Read-only; installed, usable and authorized are kept apart (core/runtime/capabilityExplorer.ts).
   * `?model=` names the model the user selected so the explorer can mark it; the cloud case is `?cloud=1`.
   */
  /**
   * Build 249: every model a person could pick, on every configured local engine, each with Core's verdict. The desktop
   * builds its model menu from this, so it never offers a model Core would refuse. `?ref=` checks one reference.
   */
  router.get('/v1/models/choices', async (ctx) => {
    requireHost(ctx);
    const ref = ctx.query.get('ref');
    if (ref) return ok({ ref, ...(await checkModelChoice(ref)) });
    return ok(await listModelChoices());
  });

  /**
   * First-run setup (Priority 6): hardware, engines found, whether a usable model is chosen, workspace, computer control and
   * voice, with one verdict and one plain-language fix per problem. Read-only and bounded (each probe 2 s, in parallel).
   * `?model=` is the app's selected model, `?workspace=` its folder, `?voice=` the host's own speech check.
   */
  router.get('/v1/setup/readiness', async (ctx) => {
    requireHost(ctx);
    const voice = ctx.query.get('voice');
    return ok(await probeSetupReadiness({
      dataDir: options.dataDir, selectedModel: ctx.query.get('model') || null, workspaceFolder: ctx.query.get('workspace') || null,
      voice: voice === 'ready' || voice === 'missing' ? voice : 'unknown',
    }));
  });

  /** Setup Doctor: what is missing and a safe fix for each (read-only; fixes that install need the person's approval first). */
  router.get('/v1/setup/diagnosis', async (ctx) => {
    requireHost(ctx);
    const { findings, probe } = await runSetupDoctor({ dataDir: options.dataDir, selectedModel: ctx.query.get('model') || null, workspaceFolder: ctx.query.get('workspace') || null });
    return ok({ findings, tools: probe.tools, hardware: probe.readiness.hardware });
  });

  const downloads = new StarterDownload(options.dataDir);
  const body = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' ? ctx.body as Record<string, unknown> : {});

  /** Starter models that fit this PC (`?vramMb=&ramMb=&cpuOnly=1`), from core/runtime/setup/starterModels.json. */
  router.get('/v1/setup/starter-models', async (ctx) => {
    requireHost(ctx);
    const vram = Number(ctx.query.get('vramMb'));
    return ok({ models: pickStarterModels({ vramMb: Number.isFinite(vram) && vram > 0 ? vram : null, ramTotalMb: Number(ctx.query.get('ramMb')) || 0, cpuOnly: ctx.query.get('cpuOnly') === '1' }) });
  });

  /** Connects a local engine the probe found (loopback only; written to engines.json once, live without a restart when possible). */
  router.post('/v1/setup/engines', async (ctx) => {
    requireHost(ctx);
    if (!options.dataDir) throw new CoreError('invalid_request', 'no data folder to save the engine in');
    const b = body(ctx);
    return ok(connectEngine(options.dataDir, { id: String(b.id ?? ''), baseUrl: String(b.baseUrl ?? ''), label: typeof b.label === 'string' ? b.label : undefined, kind: typeof b.kind === 'string' ? b.kind : undefined }));
  });

  /** The starter-model download: start (needs the person's approval naming the model), read progress, cancel. */
  router.post('/v1/setup/download', async (ctx) => {
    requireHost(ctx);
    const b = body(ctx);
    return ok(downloads.start({ model: String(b.model ?? ''), approved: b.approved === true }));
  });
  router.get('/v1/setup/download', async (ctx) => { requireHost(ctx); return ok(downloads.get()); });
  router.post('/v1/setup/download/cancel', async (ctx) => { requireHost(ctx); return ok(downloads.cancel()); });

  /** The recommended engine's install: a card first, then the person's answer to exactly that card. Read progress, stop. */
  const installs = new EngineInstall(options.dataDir);
  router.post('/v1/setup/install', async (ctx) => { requireHost(ctx); return ok(installs.propose(String(body(ctx).engine ?? ''))); });
  router.post('/v1/setup/install/decide', async (ctx) => { requireHost(ctx); const b = body(ctx); return ok(installs.decide({ id: String(b.id ?? ''), approved: b.approved === true })); });
  router.get('/v1/setup/install', async (ctx) => { requireHost(ctx); return ok(installs.get()); });
  router.post('/v1/setup/install/cancel', async (ctx) => { requireHost(ctx); return ok(installs.cancel()); });

  /** Build 249: the dashboard's one read (engines, GPU, recent turns with model x engine and outcome, last 24 h). Read-only. */
  router.get('/v1/dashboard', async (ctx) => {
    requireHost(ctx);
    return ok(await buildDashboard(ctx.db));
  });

  router.get('/v1/tools/explorer', async (ctx) => {
    requireHost(ctx);
    const cloud = ctx.query.get('cloud') === '1';
    const snap = await snapshotModels({ selectedModel: ctx.query.get('model'), ...(cloud ? { provider: 'cloud' } : {}) });
    const abilities = skillModelContext(snap);
    const user = await loadUserSkills(options.dataDir ?? undefined);
    const skills = [...BUILTIN_SKILLS, ...(user?.registry.list() ?? [])].map((s) => explorerSkill(s, abilities));
    return ok({
      generatedAt: new Date().toISOString(),
      models: explorerModels(snap),
      skills,
      rejectedSkills: user?.report.rejected ?? [],
      skillsFolder: options.dataDir ? path.join(options.dataDir, 'skills') : null,
      agentReach: explorerAgentReach(readAgentReachConfig(options.dataDir ?? undefined) !== null, AGENT_REACH_ALLOWED),
    });
  });

  /** Runs the existing capability-inventory probe now (checks only) and records the outcome. */
  router.post('/v1/tools/test', async (ctx) => {
    requireHost(ctx);
    const t0 = Date.now();
    const inv = await probeCapabilityInventory({ db: ctx.db, connectors: options.connectors, probeWeb: false }, { refresh: true });
    const count = (s: string) => inv.items.filter((i) => i.status === s).length;
    const run: TestRun = { at: new Date().toISOString(), working: count('working'), unverified: count('installed_unverified'), unreachable: count('unreachable'), missing: count('missing'), notConnected: count('not_connected'), durationMs: Date.now() - t0 };
    const p = historyPath(options.dataDir);
    if (p) { try { fs.writeFileSync(p, JSON.stringify([run, ...readHistory(options.dataDir)].slice(0, 30))); } catch { /* history is a convenience */ } }
    return ok({ run, items: inv.items });
  });
}
