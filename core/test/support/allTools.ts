/**
 * Every tool Core registers: the capability adapters named in core/index.ts (a new one there is picked up here), and the native tools
 * of a chat turn. For tests that hold for all tools.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../../db/connection';
import { GovernedCapabilityRegistry } from '../../runtime/governedCapability';
import type { ModelToolDefinition } from '../../runtime/modelBackend';

const INDEX = path.join(__dirname, '..', '..', 'index.ts');

/** The adapters of core/index.ts, made with test options, with the source file of each. */
export async function allAdapters(db: CoreDatabase, dataDir: string): Promise<{ registry: GovernedCapabilityRegistry; files: Map<string, string>; skipped: string[] }> {
  const source = fs.readFileSync(INDEX, 'utf8');
  const body = source.slice(source.indexOf('function buildCapabilityRegistry('), source.indexOf('// Baked in at build time'));
  const registry = new GovernedCapabilityRegistry(); const files = new Map<string, string>(); const skipped: string[] = [];
  const nothing = { find: () => null, start: async () => ({ ok: false }) };
  const options = { db, dataDir, registry, connectors: new Map(), connectorRegistry: new Map(), scout: {}, services: nothing, browserBin: null, studioRoot: dataDir, outputDir: dataDir, downloadsDir: dataDir, previewDir: dataDir, inspectImage: async () => null, pcNow: async () => ({}), companionDevices: () => 0, scheduledRoutines: () => 0 };
  for (const name of new Set([...body.matchAll(/\b(create\w+Adapter)\(/g)].map((m) => m[1]))) {
    const from = new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '([^']+)'`).exec(source)?.[1];
    if (!from || name === 'createGithubCapabilityAdapter') { skipped.push(name); continue; }
    const mod = await import(path.join(path.dirname(INDEX), from)) as Record<string, (o?: unknown) => { definitions(): ModelToolDefinition[] }>;
    // The workspace adapter takes a runner, not options.
    const adapter = name === 'createWorkspaceCapabilityAdapter' ? mod[name]() : mod[name](options);
    registry.register(adapter as never);
    for (const d of adapter.definitions()) files.set(d.name, path.join(path.dirname(INDEX), `${from}.ts`));
  }
  return { registry, files, skipped };
}
