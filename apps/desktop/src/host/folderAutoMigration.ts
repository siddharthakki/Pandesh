/**
 * One-time offer to turn Auto on for the folders the person already authorized for reading and writing.
 *
 * Auto is a standing authorization that only a person can grant (Core's setFolderAuto asks the host to vouch for the
 * person). This module never grants anything by itself: it works out which folders to offer, remembers that the offer
 * was answered (a small file in the desktop's own data folder), and on "turn on" calls the same per-folder route the
 * folder menu uses. The offer is made at most once per profile: the flag is written before any folder is changed, so a
 * crash or a second click cannot make it repeat. Nothing here runs on a timer.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { folderAutoRefusal } from '../../../../core/domain/permissionModes';
import { readRecentWorkspaces, readWorkspaceRecord, sameFolder } from './workspaceAccess';

export const MIGRATION_FLAG_FILE = 'folder-auto-migration.json';

export type MigrationAnswer = 'turned_on' | 'not_now' | 'none_eligible';

export function migrationAnswered(dataDir: string): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, MIGRATION_FLAG_FILE), 'utf8')) as { answer?: unknown };
    return typeof raw.answer === 'string';
  } catch {
    return false;
  }
}

export function markMigrationAnswered(dataDir: string, answer: MigrationAnswer, now = new Date()): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, MIGRATION_FLAG_FILE), `${JSON.stringify({ answer, answeredAt: now.toISOString() }, null, 2)}\n`, 'utf8');
}

/**
 * A folder check plus Core's reason Auto would refuse the folder (a whole drive, the user folder, Windows or program
 * folders), so the folder card can show its Auto checkbox disabled with that reason. Only for folders that can be used.
 */
export function withAutoRefusal<T extends { state: string; folder: string }>(check: T, refusal: (folder: string) => string | null = folderAutoRefusal): T & { autoRefusal?: string } {
  if (check.state !== 'ok') return check;
  const why = refusal(check.folder);
  return why ? { ...check, autoRefusal: why } : check;
}

/** The folders the person authorized with write access: the current workspace and the recent ones. Newest first, no repeats. */
export function authorizedWriteFolders(dataDir: string): string[] {
  const out: string[] = [];
  const add = (folder: string) => { if (!out.some((f) => sameFolder(f, folder))) out.push(folder); };
  const current = readWorkspaceRecord(dataDir);
  if (current && current.access === 'read_write') add(current.folder);
  for (const r of readRecentWorkspaces(dataDir)) if (r.access === 'read_write') add(r.folder);
  return out;
}

/** The authorized folders that still lack Auto and that Auto would accept. */
export function eligibleFolders(authorized: string[], alreadyAuto: string[], refusal: (folder: string) => string | null): string[] {
  return authorized.filter((f) => !alreadyAuto.some((a) => sameFolder(a, f)) && !refusal(f));
}

export interface MigrationDeps {
  dataDir: string;
  /** True while "Stop everything" is on. */
  isStopped: () => Promise<boolean>;
  /** Folders that already have Auto on (Core's list). */
  autoFolders: () => Promise<string[]>;
  /** Core's own reason a folder cannot be Auto (folderAutoRefusal), or null. */
  refusal: (folder: string) => string | null;
  /** The existing person-verified route, one folder. */
  turnOn: (folder: string) => Promise<unknown>;
}

async function currentlyEligible(deps: MigrationDeps): Promise<string[]> {
  return eligibleFolders(authorizedWriteFolders(deps.dataDir), await deps.autoFolders(), deps.refusal);
}

/**
 * The folders to list on the card, or null when nothing should be shown: already answered, stopped (offered at the next
 * start), Core cannot be asked (nothing written, the next start tries again), or nothing eligible (flag set silently).
 */
export async function planMigration(deps: MigrationDeps): Promise<{ folders: string[] } | null> {
  if (migrationAnswered(deps.dataDir)) return null;
  try {
    if (await deps.isStopped()) return null;
    const folders = await currentlyEligible(deps);
    if (folders.length === 0) { markMigrationAnswered(deps.dataDir, 'none_eligible'); return null; }
    return { folders };
  } catch {
    return null;
  }
}

/**
 * The person's answer. The flag is written first, so an answer counts once. "Turn on" re-reads the folders itself and
 * never trusts a list from the window.
 */
export async function answerMigration(deps: MigrationDeps, turnOn: boolean): Promise<{ turnedOn: string[]; failed: Array<{ folder: string; error: string }> }> {
  const result = { turnedOn: [] as string[], failed: [] as Array<{ folder: string; error: string }> };
  if (migrationAnswered(deps.dataDir)) return result;
  markMigrationAnswered(deps.dataDir, turnOn ? 'turned_on' : 'not_now');
  if (!turnOn) return result;
  let folders: string[] = [];
  try { folders = await currentlyEligible(deps); } catch (err) { result.failed.push({ folder: '', error: (err as Error).message }); return result; }
  for (const folder of folders) {
    try { await deps.turnOn(folder); result.turnedOn.push(folder); } catch (err) { result.failed.push({ folder, error: (err as Error).message }); }
  }
  return result;
}
