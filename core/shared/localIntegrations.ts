/**
 * Where optional local integrations live on this PC (directive 2026-12-14, P3: no owner-specific directories in code paths).
 *
 * Pandesh works without any of these. Each integration is found, in order, from:
 *  1. its environment variable (PANDESH_<NAME>_HOME, or a legacy name listed below);
 *  2. `local-integrations.json` in the user's Pandesh config folder (%APPDATA%\Pandesh, or PANDESH_CONFIG_DIR), shaped
 *     `{ "inferencelab": "X:\\path", "voicestudio": "...", "imagestudio": "..." }`;
 *  3. the developer layout (`<drive>:\AI\InferenceLab`, `<drive>:\Projects\ImageGeneration`), probed on every fixed drive,
 *     so a PC that keeps them elsewhere only needs step 1 or 2.
 * Nothing here is a requirement: "not found" means the integration is not installed, and callers must say so plainly.
 * This file is the one place such layout conventions may appear (scripts/check-owner-assumptions.mjs enforces it).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type LocalIntegration = 'inferencelab' | 'voicestudio' | 'imagestudio' | 'scratch';

const ENV_NAMES: Record<LocalIntegration, string[]> = {
  inferencelab: ['PANDESH_INFERENCELAB_HOME'],
  voicestudio: ['PANDESH_VOICESTUDIO_HOME'],
  imagestudio: ['PANDESH_IMAGESTUDIO_HOME', 'KARKEDIKHA_IMAGE_STUDIO_ROOT'],
  scratch: ['PANDESH_SCRATCH_ROOT'],
};

/** Developer-layout folders below a drive root, tried on each fixed drive. */
const DRIVE_LAYOUT: Record<LocalIntegration, string[]> = {
  inferencelab: ['AI\\InferenceLab'],
  voicestudio: ['AI\\InferenceLab\\engines\\voicestudio'],
  imagestudio: ['Projects\\ImageGeneration'],
  /** The reusable isolated test slot; the Academy nightly pass runs only there. */
  scratch: ['PandeshP0Dev'],
};

export interface IntegrationProbe {
  env?: NodeJS.ProcessEnv;
  exists?: (p: string) => boolean;
  readFile?: (p: string) => string;
  /** Drive roots to try (default: the fixed drives present on this PC). */
  driveRoots?: string[];
  platform?: NodeJS.Platform;
}

/** The user's Pandesh config folder (not the data folder: it survives a data reset). */
export function pandeshConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PANDESH_CONFIG_DIR?.trim();
  if (override) return override;
  const appData = env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Pandesh');
}

/** Drive roots present on this PC (C:\ .. Z:\), cheap: one existsSync per letter. */
export function presentDriveRoots(exists: (p: string) => boolean = fs.existsSync, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32') return [];
  const roots: string[] = [];
  for (let c = 'C'.charCodeAt(0); c <= 'Z'.charCodeAt(0); c += 1) {
    const root = `${String.fromCharCode(c)}:\\`;
    try { if (exists(root)) roots.push(root); } catch { /* a drive that cannot be probed is skipped */ }
  }
  return roots;
}

function configuredPath(name: LocalIntegration, probe: IntegrationProbe): string | undefined {
  const env = probe.env ?? process.env;
  const file = path.join(pandeshConfigDir(env), 'local-integrations.json');
  try {
    const read = probe.readFile ?? ((p: string) => fs.readFileSync(p, 'utf8'));
    const parsed = JSON.parse(read(file)) as Record<string, unknown>;
    const value = parsed?.[name];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Candidate folders for an integration, most specific first (explicit settings, then the developer layout on each drive).
 * Callers check each candidate for the file they need, so a stale setting falls through to discovery.
 */
export function integrationCandidates(name: LocalIntegration, probe: IntegrationProbe = {}): string[] {
  const env = probe.env ?? process.env;
  const exists = probe.exists ?? fs.existsSync;
  const fromEnv = ENV_NAMES[name].map((k) => env[k]?.trim()).filter((x): x is string => Boolean(x));
  const fromConfig = configuredPath(name, probe);
  const roots = probe.driveRoots ?? presentDriveRoots(exists, probe.platform ?? process.platform);
  const fromLayout = roots.flatMap((root) => DRIVE_LAYOUT[name].map((rel) => path.win32.join(root, rel)));
  return [...new Set([...fromEnv, ...(fromConfig ? [fromConfig] : []), ...fromLayout])];
}

/**
 * Folders where people commonly keep code projects, on this PC: the user's source\repos, Projects and Documents\GitHub,
 * and a top-level Projects folder on every present drive. Only folders that exist are returned.
 */
export function commonProjectRoots(probe: IntegrationProbe & { isDir?: (p: string) => boolean } = {}): string[] {
  const env = probe.env ?? process.env;
  const exists = probe.exists ?? fs.existsSync;
  const isDir = probe.isDir ?? ((p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });
  const home = env.USERPROFILE?.trim() || os.homedir();
  const roots = probe.driveRoots ?? presentDriveRoots(exists, probe.platform ?? process.platform);
  const candidates = [
    path.join(home, 'source', 'repos'),
    path.join(home, 'Projects'),
    path.join(home, 'Documents', 'GitHub'),
    ...roots.map((root) => path.win32.join(root, 'Projects')),
  ];
  return [...new Set(candidates)].filter((p) => isDir(p));
}

/** The first candidate folder that contains `marker` (a relative file path), or null when the integration is not installed. */
export function findIntegrationHome(name: LocalIntegration, marker: string, probe: IntegrationProbe = {}): string | null {
  const exists = probe.exists ?? fs.existsSync;
  for (const dir of integrationCandidates(name, probe)) {
    try { if (exists(path.join(dir, marker))) return dir; } catch { /* unreadable candidate: try the next */ }
  }
  return null;
}
