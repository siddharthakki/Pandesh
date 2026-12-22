/**
 * What this PC offers right now, in one place: installed apps, apps with an open window, connected accounts, models on disk
 * and loaded, and which of Pandesh's tools cannot run. Every fact says when it was read and whether that is still recent.
 *
 * Nothing here is a new probe where one existed: it joins appNames, the model picker's own list (modelChoices.ts), the connector records and the tools' own
 * health. Names only. No window titles (they name documents and people), no account addresses, no paths, no file contents, and
 * nothing is stored on disk.
 */
import type { CoreDatabase } from '../db/connection';
import type { ConnectorId } from '../shared/wireTypes';
import type { ConnectorAdapter } from './connectors/connectorCapability';
import { listConnectorStatuses } from '../domain/connectors';
import { appList, isOpenable, type AppList } from './appNames';
import { listModelChoices, type ModelChoices } from './modelChoices';
import { runPowerShellScript } from './windowsShellExec';

export interface PcFact<T> { value: T | null; readAt: number | null; goodForMs: number; error?: string }
/** One local engine; `loaded` is null when it does not say what is loaded, which is not the same as nothing. */
export interface EngineModels { engine: string; answers: boolean; loaded: string[] | null; available: string[] }
export interface PcNow {
  apps: PcFact<string[]>;
  openApps: PcFact<string[]>;
  accounts: PcFact<Array<{ service: string; connected: boolean }>>;
  models: PcFact<EngineModels[]>;
  tools: PcFact<{ total: number; notUsable: Array<{ capability: string; why: string }> }>;
}

/** The registry's own view, structurally, so this file needs no registry. */
export interface ToolHealth { total: number; health: Record<string, { state: string; reason?: string }> }
export interface PcNowDeps {
  db?: CoreDatabase;
  connectors?: Map<ConnectorId, ConnectorAdapter>;
  toolHealth?: () => ToolHealth;
  apps?: () => Promise<AppList>;
  models?: () => Promise<Pick<ModelChoices, 'at' | 'engines' | 'choices'>>;
  runScript?: typeof runPowerShellScript;
  now?: () => number;
}

// The program's own name, never the window title.
const OPEN_APPS_SCRIPT = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
@(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -ne 'TextInputHost' } | ForEach-Object { if ($_.ProcessName -eq 'ApplicationFrameHost') { 'a Store app' } elseif ($_.Description) { $_.Description } else { $_.ProcessName } } | Sort-Object -Unique) | ConvertTo-Json -Compress`;

async function fact<T>(goodForMs: number, now: () => number, read: () => Promise<{ value: T; readAt?: number }>): Promise<PcFact<T>> {
  try { const r = await read(); return { value: r.value, readAt: r.readAt ?? now(), goodForMs }; } catch (err) {
    return { value: null, readAt: null, goodForMs, error: String((err as Error)?.message ?? err).slice(0, 160) };
  }
}

export async function collectPcNow(deps: PcNowDeps = {}): Promise<PcNow> {
  const now = deps.now ?? Date.now;
  const run = deps.runScript ?? runPowerShellScript;
  const [apps, openApps, accounts, models, tools] = await Promise.all([
    fact(30 * 60_000, now, async () => { const l = await (deps.apps ?? appList)(); return { value: [...new Set(l.entries.filter(isOpenable).map((e) => e.name))].sort((a, b) => a.localeCompare(b)), readAt: l.readAt }; }),
    fact(60_000, now, async () => {
      const r = await run(OPEN_APPS_SCRIPT, { timeoutMs: 15_000 });
      if (!r.succeeded) throw new Error('Windows did not list the open apps');
      const list = JSON.parse(r.output.trim() || '[]') as string | string[];
      return { value: (Array.isArray(list) ? list : [list]).filter(Boolean) };
    }),
    fact(5 * 60_000, now, async () => {
      if (!deps.db || !deps.connectors) throw new Error('not known in this run');
      return { value: listConnectorStatuses(deps.db, deps.connectors).map((s) => ({ service: s.id, connected: s.state === 'connected' })) };
    }),
    fact(60_000, now, async () => {
      // The same list the model picker shows, so every configured engine counts, not only Ollama.
      const c = await (deps.models ?? (() => listModelChoices()))();
      if (!c.engines.length) throw new Error('no local engine is configured');
      return {
        value: c.engines.map((e) => ({
          engine: e.label || e.id, answers: e.reachable, loaded: e.reachable && e.residency !== 'unknown' ? [...e.loaded] : null,
          available: c.choices.filter((m) => m.engine === e.id && m.code !== 'not_servable').map((m) => m.model),
        })),
        readAt: Date.parse(c.at) || undefined,
      };
    }),
    fact(60_000, now, async () => {
      if (!deps.toolHealth) throw new Error('not known in this run');
      const t = deps.toolHealth();
      return { value: { total: t.total, notUsable: Object.entries(t.health).filter(([, h]) => h.state !== 'available' && h.state !== 'degraded').map(([capability, h]) => ({ capability, why: h.reason ?? h.state.replace(/_/g, ' ') })) } };
    }),
  ]);
  return { apps, openApps, accounts, models, tools };
}

/** 'recent' within the time the fact is good for, 'old' after it, 'not known' when it could not be read. */
export function freshness(f: PcFact<unknown>, now = Date.now()): string {
  if (f.readAt === null) return `not known${f.error ? `: ${f.error}` : ''}`;
  const s = Math.max(0, Math.round((now - f.readAt) / 1000));
  const age = s < 5 ? 'read just now' : s < 120 ? `read ${s} s ago` : `read ${Math.round(s / 60)} min ago`;
  return s * 1000 > f.goodForMs ? `${age}, may be out of date` : age;
}

export function renderPcNow(p: PcNow, now = Date.now()): string {
  const line = <T>(label: string, f: PcFact<T>, show: (v: T) => string) => `- ${label} (${freshness(f, now)})${f.value === null ? '' : `: ${show(f.value)}`}`;
  const some = (names: string[], max: number) => (names.length ? names.slice(0, max).join(', ') + (names.length > max ? ` and ${names.length - max} more` : '') : 'none');
  return ['This PC right now:',
    line('Apps with an open window', p.openApps, (v) => some(v, 30)),
    line('Installed apps', p.apps, (v) => `${v.length}: ${some(v, 120)}`),
    line('Accounts', p.accounts, (v) => `connected: ${some(v.filter((a) => a.connected).map((a) => a.service), 20)}; not connected: ${some(v.filter((a) => !a.connected).map((a) => a.service), 20)}`),
    line('Local models', p.models, (v) => v.map((e) => (e.answers ? `${e.engine}: loaded: ${e.loaded ? some(e.loaded, 10) : 'not known'}, available: ${some(e.available, 40)}` : `${e.engine}: not known (it does not answer)`)).join('; ')),
    line('Pandesh tools', p.tools, (v) => `${v.total} in all; cannot run now: ${v.notUsable.length ? v.notUsable.map((n) => `${n.capability} (${n.why})`).join('; ') : 'none'}`),
  ].join('\n');
}
