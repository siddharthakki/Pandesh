/**
 * Chat permission modes (Ask / Auto / Plan Only) and standing authorizations.
 *
 * The mode is a per-conversation setting that Core freezes into every request at submission; a later change never
 * alters a turn that is already running. Authority never comes from the mode alone:
 *
 *  - Ask:       today's behaviour. Protected operations stop for the human.
 *  - Auto:      a protected operation proceeds without a card ONLY when an active, unexpired standing authorization that
 *               was in force when the turn started matches the actual tool, arguments, workspace and files on disk.
 *               Anything else is still reviewed. A model's opinion never authorizes anything.
 *  - Plan Only: no mutation of any kind, including tools that never ask for approval. Read-only work keeps its existing
 *               privacy and external-transfer consent.
 *
 * Every decision here is deterministic and reuses the existing approval record (`createApproval` with
 * `initialResolution`) and runtime-event audit trail; nothing executes from this module.
 */
import { JUDGED_COMMAND, openedPowershell } from './plainCommand';
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { CoreError } from './errors';
import { newId, nowIso } from './ids';
import { recordRuntimeEvent } from './runtimeEvents';
import { getAttemptContext } from './attemptContext';
import { classifyPrivacy } from './operatorPlan';
import { assertPersonDecision, approvalDecidedByPerson } from './personDecision';
import { isNonMutatingShellCommand } from './mutationPolicy';
import { onlyReadsWithPowerShell } from './powershellRead';
import { isCredentialFilePath } from '../platform/credentialStore';
import { fullAccessVerdict, modelLeavesThisPc, type BoundFile } from './fullAccess';
import { newPictureCopy, PICTURE_COPY_TOOLS } from './pictureCopies';
import { PUBLIC_WEB_AUTHORIZATION_ID, PUBLIC_WEB_CATEGORY, publicWebVerdict, type PublicWebFacts } from './publicWebRead';

export type PermissionMode = 'ask' | 'auto' | 'plan';
export const PERMISSION_MODES: readonly PermissionMode[] = ['ask', 'auto', 'plan'];
/** How much a mode lets happen without a card: a move up widens authority. */
const MODE_RANK: Record<PermissionMode, number> = { plan: 0, ask: 1, auto: 2 };

/** Actor recorded on approvals Core resolves itself under a permission mode. */
export const STANDING_AUTHORIZATION_ACTOR = 'core:standing_authorization';
export const PLAN_ONLY_ACTOR = 'core:permission_mode:plan_only';

/**
 * What a standing authorization can cover in Milestone 1. Deliberately narrow: no file edits (those stay with the
 * human or a frozen mission envelope), no network, no installs, no outbound messages, no money.
 */
export const AUTHORIZATION_CATEGORIES = {
  workspace_read_commands: 'Read-only commands in the trusted workspace: dir, git status/diff/log/show',
  workspace_validation: 'The package.json validation scripts pinned when you granted this (test, lint, typecheck, build, compile)',
  workspace_git_commit: 'git add and git commit inside the trusted workspace, only while the repository has no git hooks',
  workspace_inspect_page: 'Inspecting an HTML page that lives inside the trusted workspace',
  web_research_public: 'Public web searches whose query contains no personal or confidential data',
  desktop_test_window: 'Click, set text, type or read the controls of ONE dedicated test window whose title starts with PandeshTest (named when you grant this); nothing else on your screen, no key presses, no screenshots, no window list',
  read_user_folders: 'Read-only search and reading of file names and files inside your own Documents, Downloads and Desktop folders (nothing is written, moved or sent anywhere)',
} as const;
/** Build 262 grants that are not ticked per conversation: Auto on one folder, and read-only search of this PC. */
export type FolderScopedCategory = 'folder_auto' | 'read_pc' | 'full_access';
export type AuthorizationCategory = keyof typeof AUTHORIZATION_CATEGORIES | FolderScopedCategory | typeof MISSION_FILES_CATEGORY | typeof PUBLIC_WEB_CATEGORY;
/** One approval at mission start for file work inside the mission's folder (stored on the mission record, not a standing authorization). */
export const MISSION_FILES_CATEGORY = 'mission_files';

/** The only windows desktop control can be granted for: dedicated test windows, named exactly. */
export const DESKTOP_TEST_WINDOW_TITLE = /^PandeshTest[A-Za-z0-9 .-]{0,29}$/;
const WORKSPACE_CATEGORIES: readonly AuthorizationCategory[] = ['workspace_read_commands', 'workspace_validation', 'workspace_git_commit', 'workspace_inspect_page'];
const VALIDATION_SCRIPTS = ['test', 'lint', 'typecheck', 'build', 'compile'] as const;
/** The longest a standing authorization may last; the desktop offers shorter choices. */
export const MAX_AUTHORIZATION_MINUTES = 24 * 60;

export interface StandingAuthorization {
  id: string;
  conversationId: string;
  workspaceRoot: string | null;
  categories: AuthorizationCategory[];
  /** Facts Core read from disk at grant time; a later mismatch means the grant no longer applies. */
  pins: { npmScripts?: Record<string, string>; workspaceDigest?: string; windowTitle?: string; folder?: string };
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
}

/** The permission a request was submitted under. Frozen into the request and attempt context; never client-supplied. */
export interface FrozenPermission {
  mode: PermissionMode;
  /** Standing authorizations that were active when the turn started. Later grants never widen a running turn. */
  authorizationIds: string[];
  conversationId: string | null;
  frozenAt: string;
  /** Build 262: folder Auto and "search this PC" grants active when the turn started (any mode but Plan Only uses them). */
  folderAutoIds?: string[];
  readPcIds?: string[];
  /** The Full Access grant, frozen only on a turn a person started in the app (fullAccess.ts). */
  fullAccessIds?: string[];
  /**
   * Build 334: whether the confined command runner (low integrity, held inside the approved folder by Windows) was ready when
   * the turn started. Only ever set to true. With it, an Auto folder and a mission folder cover commands that the wording
   * rules used to escalate (deletes, moves, an unclear command); the spawn site still runs them confined or not at all.
   */
  confinedRunner?: boolean;
}

/** Build 334: what Core reports about the confined runner right now (set at boot; a cached answer, never a compile). */
let confinedRunnerProbe: () => boolean = () => false;
export function setConfinedRunnerProbe(probe: () => boolean): void { confinedRunnerProbe = probe; }
export function confinedRunnerFact(): boolean { try { return confinedRunnerProbe() === true; } catch { return false; } }
/** The tools that run a command line; the only ones a confined runner can hold. */
export const CONFINED_COMMAND_TOOLS: ReadonlySet<string> = new Set(['run_command', 'run_checks']);

const ASK: FrozenPermission = { mode: 'ask', authorizationIds: [], conversationId: null, frozenAt: '' };
/** Build 326: what a turn gets when its frozen context exists but cannot be read: nothing mutating runs. */
const UNREADABLE_CONTEXT_PERMISSION: FrozenPermission = { mode: 'plan', authorizationIds: [], conversationId: null, frozenAt: '' };

/** True only for "this identity has no frozen context at all" (a capability anchor, a routine); any other failure is a real fault. */
export function isContextMissing(err: unknown): boolean {
  return err instanceof CoreError && err.code === 'context_missing';
}

// ------------------------------------------------------------------ mode per conversation

export function getConversationPermissionMode(db: CoreDatabase, conversationId: string): PermissionMode {
  const row = db.get<{ mode: string }>('SELECT mode FROM conversation_permission_modes WHERE conversationId = ?', [conversationId]);
  return PERMISSION_MODES.includes(row?.mode as PermissionMode) ? (row!.mode as PermissionMode) : 'ask';
}

/**
 * Changes the mode for the conversation's NEXT turns. Leaving Auto also revokes the conversation's standing
 * authorizations, so the change narrows authority immediately and never leaves a grant behind.
 */
export function setConversationPermissionMode(db: CoreDatabase, conversationId: string, mode: PermissionMode, actor: string, hostVerified = false): { mode: PermissionMode; revoked: string[] } {
  if (!PERMISSION_MODES.includes(mode)) throw new CoreError('invalid_request', `permission mode '${String(mode)}' is invalid`);
  return db.transaction(() => {
    if (!db.get('SELECT id FROM conversations WHERE id = ?', [conversationId])) throw new CoreError('not_found', `conversation '${conversationId}' not found`);
    const previous = getConversationPermissionMode(db, conversationId);
    // Widening (Plan Only -> Ask -> Auto) is a person's decision on a device; anyone may narrow.
    if (MODE_RANK[mode] > MODE_RANK[previous]) assertPersonDecision(hostVerified, `Changing this chat to ${mode === 'auto' ? 'Auto' : 'Ask'}`);
    db.run(
      `INSERT INTO conversation_permission_modes (conversationId, mode, updatedAt, updatedBy) VALUES (?, ?, ?, ?)
       ON CONFLICT(conversationId) DO UPDATE SET mode = excluded.mode, updatedAt = excluded.updatedAt, updatedBy = excluded.updatedBy`,
      [conversationId, mode, nowIso(), actor],
    );
    const revoked = mode === 'auto' ? [] : listStandingAuthorizations(db, conversationId).filter((a) => isActive(a)).map((a) => revokeStandingAuthorization(db, a.id, actor, `mode changed to ${mode}`).id);
    recordRuntimeEvent(db, { domain: 'conversation', entityId: conversationId, eventType: 'permission_mode_changed', actor, metadata: { from: previous, to: mode, revoked } });
    return { mode, revoked };
  });
}

// ------------------------------------------------------------------ standing authorizations

function rowToAuthorization(row: Record<string, unknown>): StandingAuthorization {
  return {
    id: String(row.id),
    conversationId: String(row.conversationId),
    workspaceRoot: (row.workspaceRoot as string) ?? null,
    categories: JSON.parse(String(row.categoriesJson)) as AuthorizationCategory[],
    pins: JSON.parse(String(row.pinsJson ?? '{}')),
    createdAt: String(row.createdAt),
    createdBy: String(row.createdBy),
    expiresAt: String(row.expiresAt),
    revokedAt: (row.revokedAt as string) ?? null,
    revokedBy: (row.revokedBy as string) ?? null,
    revokeReason: (row.revokeReason as string) ?? null,
  };
}

export function isActive(auth: StandingAuthorization, nowMs = Date.now()): boolean {
  return !auth.revokedAt && Date.parse(auth.expiresAt) > nowMs;
}

export function getStandingAuthorization(db: CoreDatabase, id: string): StandingAuthorization {
  const row = db.get<Record<string, unknown>>('SELECT * FROM standing_authorizations WHERE id = ?', [id]);
  if (!row) throw new CoreError('not_found', `standing authorization '${id}' not found`);
  return rowToAuthorization(row);
}

export function listStandingAuthorizations(db: CoreDatabase, conversationId: string): StandingAuthorization[] {
  return db.all<Record<string, unknown>>('SELECT * FROM standing_authorizations WHERE conversationId = ? ORDER BY createdAt DESC', [conversationId]).map(rowToAuthorization);
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function readPackageScripts(workspaceRoot: string): Record<string, string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    return Object.fromEntries(Object.entries(parsed.scripts ?? {}).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  } catch {
    return {};
  }
}

/** The exact text npm would run for `script`, including its pre/post hooks. */
function scriptChainDigest(scripts: Record<string, string>, script: string): string | null {
  if (typeof scripts[script] !== 'string') return null;
  return sha256(JSON.stringify([scripts[`pre${script}`] ?? null, scripts[script], scripts[`post${script}`] ?? null]));
}

/** Above this many files (dependencies included) the workspace is too large to verify per action, so validation always asks. */
const WORKSPACE_DIGEST_MAX_ENTRIES = 50_000;

/**
 * Path, size and modification time of every file in the workspace except .git, INCLUDING node_modules: validation
 * scripts execute the workspace and its installed dependencies, so any change after the grant (a new test, a rewritten
 * config, a .npmrc, a changed package) means the grant no longer covers the run. Pandesh's own writes are also caught
 * from its file records. A symbolic link or junction points at content outside the pin, so it makes the workspace
 * unverifiable (null), as does exceeding the entry cap: validation then asks the human.
 */
function workspaceDigest(workspaceRoot: string): string | null {
  const hash = crypto.createHash('sha256');
  const stack = [''];
  let entries = 0;
  while (stack.length > 0) {
    const rel = stack.pop()!;
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(path.join(workspaceRoot, rel), { withFileTypes: true });
    } catch {
      return null;
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of dirents) {
      if (d.name === '.git') continue;
      if ((entries += 1) > WORKSPACE_DIGEST_MAX_ENTRIES) return null;
      if (d.isSymbolicLink()) return null;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        stack.push(r);
        hash.update(`d\0${r}\0`);
        continue;
      }
      try {
        const st = fs.lstatSync(path.join(workspaceRoot, r));
        hash.update(`f\0${r}\0${st.size}\0${st.mtimeMs}\0`);
      } catch {
        return null;
      }
    }
  }
  return hash.digest('hex');
}

/**
 * A node_modules folder in a parent of the workspace: Node and npm resolve packages and binaries from it, but it is not
 * part of the workspace pin, so a script could run code nobody checked.
 */
function dependenciesAboveWorkspace(workspaceRoot: string): string | null {
  let dir = path.dirname(path.resolve(workspaceRoot));
  for (;;) {
    const candidate = path.join(dir, 'node_modules');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The comparable spelling of a path: its nearest existing ancestor resolved by the OS (8.3 short names, junctions,
 * symbolic links, subst drives), the rest appended, case-folded. A file that no longer exists still resolves through
 * its folder.
 */
export function canonicalPathSpelling(p: string): string {
  const tail: string[] = [];
  let current = path.resolve(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...[...tail].reverse()).toLowerCase();
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p).toLowerCase();
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Whether Pandesh itself recorded writing a file under the workspace (including node_modules) since `sinceIso`.
 * Build 161 audit: the grant stores the canonical workspace path, a write record keeps the spelling it was given; a
 * lexical prefix test missed a write recorded through an 8.3 short name (GitHub's runners) or a junction, and the grant
 * then auto-authorized code Pandesh had just changed. Both sides are compared in their canonical spelling, and a match
 * under either spelling counts.
 */
function pandeshWroteUnder(db: CoreDatabase, workspaceRoot: string, sinceIso: string): boolean {
  const lexical = path.resolve(workspaceRoot).toLowerCase();
  const canonical = canonicalPathSpelling(workspaceRoot);
  const under = (p: string, root: string) => p === root || p.startsWith(root + path.sep);
  return db.all<{ absolutePath: string }>('SELECT absolutePath FROM artifacts WHERE createdAt >= ?', [sinceIso])
    .some((a) => under(path.resolve(a.absolutePath).toLowerCase(), lexical) || under(canonicalPathSpelling(a.absolutePath), canonical));
}

function canonicalDir(p: string): string | null {
  try {
    const real = fs.realpathSync.native(path.resolve(p));
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * Grants a standing authorization for one conversation. Core reads the workspace itself: the npm scripts that may run
 * are pinned by their exact text, so editing package.json afterwards voids the grant for those scripts.
 */
export function createStandingAuthorization(db: CoreDatabase, input: {
  conversationId: string;
  categories: string[];
  workspaceRoot?: string | null;
  expiresInMinutes: number;
  /** Only for desktop_test_window: the exact title of the dedicated test window (must start with PandeshTest). */
  windowTitle?: string | null;
  actor: string;
  /** The request came from a person in the Pandesh app (host transport). A standing grant is never created otherwise. */
  hostVerified?: boolean;
}): StandingAuthorization {
  assertPersonDecision(input.hostVerified, 'Creating a standing authorization');
  const categories = [...new Set(input.categories)];
  if (categories.length === 0) throw new CoreError('invalid_request', 'choose at least one thing to authorize');
  for (const c of categories) if (!Object.hasOwn(AUTHORIZATION_CATEGORIES, c)) throw new CoreError('invalid_request', `'${c}' is not something a standing authorization can cover`);
  const minutes = Number(input.expiresInMinutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_AUTHORIZATION_MINUTES) throw new CoreError('invalid_request', `expiry must be between 1 and ${MAX_AUTHORIZATION_MINUTES} minutes`);
  if (categories.includes('desktop_test_window')) {
    const title = String(input.windowTitle ?? '').trim();
    if (!DESKTOP_TEST_WINDOW_TITLE.test(title)) throw new CoreError('invalid_request', 'desktop control can only be authorized for a dedicated test window whose title starts with PandeshTest (letters, digits, space, dot, dash; at most 40 characters)');
  }
  const needsWorkspace = categories.some((c) => WORKSPACE_CATEGORIES.includes(c as AuthorizationCategory));
  let workspaceRoot: string | null = null;
  const pins: StandingAuthorization['pins'] = {};
  if (needsWorkspace) {
    workspaceRoot = input.workspaceRoot ? canonicalDir(input.workspaceRoot) : null;
    if (!workspaceRoot) throw new CoreError('invalid_request', 'workspace authorizations need an existing workspace folder');
    if (path.parse(workspaceRoot).root === workspaceRoot) throw new CoreError('invalid_request', 'a drive root cannot be a trusted workspace');
    if (categories.includes('workspace_validation')) {
      const scripts = readPackageScripts(workspaceRoot);
      pins.npmScripts = Object.fromEntries(VALIDATION_SCRIPTS.map((s) => [s, scriptChainDigest(scripts, s)]).filter(([, d]) => d)) as Record<string, string>;
      if (Object.keys(pins.npmScripts).length === 0) throw new CoreError('invalid_request', 'this workspace has no test, lint, typecheck, build or compile script to authorize');
      const digest = workspaceDigest(workspaceRoot);
      if (!digest) throw new CoreError('invalid_request', `Auto cannot verify what this workspace's scripts would run (more than ${WORKSPACE_DIGEST_MAX_ENTRIES} files including node_modules, a symbolic link or junction, or an unreadable folder), so npm scripts here keep asking you`);
      const above = dependenciesAboveWorkspace(workspaceRoot);
      if (above) throw new CoreError('invalid_request', `Auto cannot verify ${above}, which this workspace's scripts could load, so npm scripts here keep asking you`);
      pins.workspaceDigest = digest;
    }
  }
  if (categories.includes('desktop_test_window')) pins.windowTitle = String(input.windowTitle).trim();
  return db.transaction(() => {
    if (!db.get('SELECT id FROM conversations WHERE id = ?', [input.conversationId])) throw new CoreError('not_found', `conversation '${input.conversationId}' not found`);
    const id = newId('sauth');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + minutes * 60_000).toISOString();
    db.run(
      `INSERT INTO standing_authorizations (id, conversationId, workspaceRoot, categoriesJson, pinsJson, createdAt, createdBy, expiresAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.conversationId, workspaceRoot, JSON.stringify(categories), JSON.stringify(pins), now.toISOString(), input.actor, expiresAt],
    );
    recordRuntimeEvent(db, { domain: 'authorization', entityId: id, eventType: 'standing_authorization_granted', actor: input.actor, metadata: { conversationId: input.conversationId, categories, workspaceRoot, expiresAt, pinnedScripts: Object.keys(pins.npmScripts ?? {}) } });
    return getStandingAuthorization(db, id);
  });
}

// ------------------------------------------------------------------ remembered folder reads (Build 247)

/**
 * "Always allow reading this folder (90 days)": a person's answer on a folder-read card, kept in the same
 * standing_authorizations table under the category 'read_folder', pinned to the folder's REAL location.
 *
 * Live 2026-12-01 (production, 14 days): 133 of 201 approval cards expired unanswered and a folder approval lasted one
 * attempt, so the next turn asked again. Unlike the other standing grants these are not tied to one conversation or to
 * Auto mode (owner + reviewer decision 2026-12-01: conversation-scoped grants would recreate the problem), but they are
 * narrow: read-only tools (search, list, read) inside that folder, local turns only, never writes, never a cloud turn.
 * A one-time "Allow" never becomes one of these; only the explicit choice does. Revocable like any grant.
 */
export const FOLDER_READ_CATEGORY = 'read_folder';
export const FOLDER_READ_GRANT_DAYS = 90;
export const FOLDER_READ_REMEMBER = 'folder_read_90d';

export interface FolderReadGrant { id: string; folder: string; conversationId: string; createdAt: string; expiresAt: string }

/** Why a folder cannot be remembered (it may still be allowed once), or null. Drive roots and the home folder itself are too broad. */
export function folderReadGrantRefusal(folder: string, home: string = os.homedir()): string | null {
  const real = canonicalDir(folder);
  if (!real) return 'the folder does not exist';
  if (path.parse(real).root === real) return 'a whole drive cannot be remembered';
  const homeReal = canonicalDir(home);
  if (homeReal && path.relative(real, homeReal) === '') return 'your whole user folder cannot be remembered';
  return null;
}

export function createFolderReadGrants(db: CoreDatabase, input: { conversationId: string; folders: string[]; actor: string; approvalId: string; hostVerified?: boolean }): FolderReadGrant[] {
  assertPersonDecision(input.hostVerified, 'Remembering a folder');
  const created: FolderReadGrant[] = [];
  const now = new Date();
  const expiresAt = new Date(now.getTime() + FOLDER_READ_GRANT_DAYS * 24 * 60 * 60_000).toISOString();
  const existing = new Set(activeFolderReadGrants(db).map((g) => g.folder.toLowerCase()));
  for (const raw of [...new Set(input.folders)]) {
    if (folderReadGrantRefusal(raw)) continue;
    const folder = canonicalDir(raw)!;
    if (existing.has(folder.toLowerCase())) continue;
    const id = newId('sauth');
    db.run(
      `INSERT INTO standing_authorizations (id, conversationId, workspaceRoot, categoriesJson, pinsJson, createdAt, createdBy, expiresAt)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
      [id, input.conversationId, JSON.stringify([FOLDER_READ_CATEGORY]), JSON.stringify({ folder }), now.toISOString(), input.actor, expiresAt],
    );
    recordRuntimeEvent(db, { domain: 'authorization', entityId: id, eventType: 'standing_authorization_granted', actor: input.actor, metadata: { conversationId: input.conversationId, categories: [FOLDER_READ_CATEGORY], folder, expiresAt, approvalId: input.approvalId } });
    existing.add(folder.toLowerCase());
    created.push({ id, folder, conversationId: input.conversationId, createdAt: now.toISOString(), expiresAt });
  }
  return created;
}

/** Active remembered folders, from every conversation. A folder that now resolves elsewhere (a re-pointed junction) is dropped. */
export function activeFolderReadGrants(db: CoreDatabase, nowMs = Date.now()): FolderReadGrant[] {
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM standing_authorizations WHERE revokedAt IS NULL AND categoriesJson LIKE ? ORDER BY createdAt DESC`,
    [`%"${FOLDER_READ_CATEGORY}"%`],
  );
  const grants: FolderReadGrant[] = [];
  for (const row of rows) {
    const a = rowToAuthorization(row);
    if (!isActive(a, nowMs) || !(a.categories as string[]).includes(FOLDER_READ_CATEGORY) || !a.pins.folder) continue;
    const real = canonicalDir(a.pins.folder);
    if (!real || real.toLowerCase() !== a.pins.folder.toLowerCase()) continue;
    grants.push({ id: a.id, folder: a.pins.folder, conversationId: a.conversationId, createdAt: a.createdAt, expiresAt: a.expiresAt });
  }
  return grants;
}

export function revokeStandingAuthorization(db: CoreDatabase, id: string, actor: string, reason = 'revoked by the user'): StandingAuthorization {
  const current = getStandingAuthorization(db, id);
  if (current.revokedAt) return current;
  db.run('UPDATE standing_authorizations SET revokedAt = ?, revokedBy = ?, revokeReason = ? WHERE id = ?', [nowIso(), actor, reason.slice(0, 200), id]);
  recordRuntimeEvent(db, { domain: 'authorization', entityId: id, eventType: 'standing_authorization_revoked', actor, metadata: { conversationId: current.conversationId, reason } });
  return getStandingAuthorization(db, id);
}

// ------------------------------------------------------------------ Auto folders and "search this PC" (Build 262)

/**
 * Owner decision 2026-12-04: "auto mode and done. Pandesh can do anything in that folder", like Claude Code, Codex and Cline.
 * A folder set to Auto lets the file and command tools go without a card as long as every path they name, and the folder
 * they run in, is inside the folder's REAL location (a junction that leads elsewhere is not the folder). It lasts until the
 * person turns it off, applies to every conversation, and is frozen into each turn like the mode, so turning it on never
 * widens a running turn. Plan Only and a read-only folder still win. Still asks: anything outside the folder, sending,
 * purchases, calendar, cloud workers and delegation, installs, network and system commands, and permanent deletes.
 *
 * "Search this PC" is the read-only twin for requests that name no folder: searching and reading anywhere except Windows,
 * installed programs, app data, other people's profiles and system folders. It never covers a change.
 * Both are a person's decision on a device (assertPersonDecision) and every use is recorded as Core's approval.
 */
export const FOLDER_AUTO_CATEGORY = 'folder_auto';
export const READ_PC_CATEGORY = 'read_pc';
export const FULL_ACCESS_CATEGORY = 'full_access';
/** Stored outside any conversation, so switching a chat's mode never revokes them. */
const GLOBAL_GRANT_CONVERSATION = '*';
const UNTIL_TURNED_OFF = '9999-12-31T00:00:00.000Z';

export interface FolderScopedGrant { id: string; folder: string | null; createdAt: string; createdBy: string }

function scopedGrants(db: CoreDatabase, category: FolderScopedCategory, nowMs: number): FolderScopedGrant[] {
  const rows = db.all<Record<string, unknown>>(
    'SELECT * FROM standing_authorizations WHERE revokedAt IS NULL AND categoriesJson LIKE ? ORDER BY createdAt DESC',
    [`%"${category}"%`],
  );
  const out: FolderScopedGrant[] = [];
  for (const row of rows) {
    const a = rowToAuthorization(row);
    if (!isActive(a, nowMs) || !(a.categories as string[]).includes(category)) continue;
    if (category === FOLDER_AUTO_CATEGORY) {
      const real = a.pins.folder ? canonicalDir(a.pins.folder) : null;
      if (!real || real.toLowerCase() !== a.pins.folder!.toLowerCase()) continue; // moved or re-pointed: covers nothing
    }
    out.push({ id: a.id, folder: a.pins.folder ?? null, createdAt: a.createdAt, createdBy: a.createdBy });
  }
  return out;
}

export function activeFolderAutoGrants(db: CoreDatabase, nowMs = Date.now()): FolderScopedGrant[] {
  return scopedGrants(db, FOLDER_AUTO_CATEGORY, nowMs);
}
export function activeReadPcGrants(db: CoreDatabase, nowMs = Date.now()): FolderScopedGrant[] {
  return scopedGrants(db, READ_PC_CATEGORY, nowMs);
}
export function activeFullAccessGrants(db: CoreDatabase, nowMs = Date.now()): FolderScopedGrant[] {
  return scopedGrants(db, FULL_ACCESS_CATEGORY, nowMs);
}

export function underPath(p: string, base: string): boolean {
  const rel = path.relative(base.toLowerCase(), p.toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Null when every root may be searched under "search this PC"; otherwise why the first one may not. Judged on real paths.
 * Never: Windows, Program Files, ProgramData, the user's AppData, another person's profile, the recycle bin, system folders.
 */
export function outsideReadablePc(roots: string[], home: string = os.homedir()): string | null {
  if (roots.length === 0) return 'no folder was named';
  const env = process.env;
  const blocked = [env.SystemRoot || 'C:\\Windows', env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, path.join(home, 'AppData')]
    .filter((p): p is string => Boolean(p))
    .map((p) => realOrNull(p) ?? path.resolve(p));
  const homeReal = realOrNull(home) ?? path.resolve(home);
  const usersDir = path.dirname(homeReal);
  for (const root of roots) {
    if (!path.isAbsolute(root)) return 'a folder was not given as a full path';
    const real = realOrNull(root);
    if (!real) return 'a folder does not exist or cannot be resolved';
    if (blocked.some((b) => underPath(real, b))) return `${real} is a Windows, program or app-data folder`;
    if (/[\\/](?:\$recycle\.bin|system volume information)(?:[\\/]|$)/i.test(real)) return `${real} is a system folder`;
    if (underPath(real, usersDir) && !underPath(real, homeReal) && path.relative(usersDir.toLowerCase(), real.toLowerCase()) !== '') return `${real} belongs to another person on this PC`;
  }
  return null;
}

/** Why a folder cannot be set to Auto, or null. */
export function folderAutoRefusal(folder: string, home: string = os.homedir()): string | null {
  const real = canonicalDir(folder);
  if (!real) return 'the folder does not exist';
  if (path.parse(real).root === real) return 'a whole drive cannot be an Auto folder';
  const homeReal = canonicalDir(home);
  if (homeReal && path.relative(real, homeReal) === '') return 'your whole user folder cannot be an Auto folder';
  if (homeReal && underPath(homeReal, real)) return 'a folder that contains your user folder cannot be an Auto folder';
  const outside = outsideReadablePc([real], home);
  if (outside) return `Windows, program and app-data folders cannot be Auto folders (${outside})`;
  return null;
}

/** Turns Auto on or off for one folder. On is a person's decision on a device; anyone may turn it off. */
export function setFolderAuto(db: CoreDatabase, input: { folder: string; on: boolean; actor: string; hostVerified?: boolean; home?: string }): { on: boolean; folder: string; grant: FolderScopedGrant | null; revoked: string[] } {
  const real = canonicalDir(input.folder) ?? path.resolve(input.folder);
  const same = (g: FolderScopedGrant) => Boolean(g.folder && g.folder.toLowerCase() === real.toLowerCase());
  if (!input.on) {
    const revoked = activeFolderAutoGrants(db).filter(same).map((g) => revokeStandingAuthorization(db, g.id, input.actor, 'Auto turned off for this folder').id);
    return { on: false, folder: real, grant: null, revoked };
  }
  assertPersonDecision(input.hostVerified, 'Setting a folder to Auto');
  const refusal = folderAutoRefusal(input.folder, input.home);
  if (refusal) throw new CoreError('invalid_request', refusal);
  return db.transaction(() => {
    const existing = activeFolderAutoGrants(db).find(same);
    if (existing) return { on: true, folder: real, grant: existing, revoked: [] };
    const id = newId('sauth');
    const createdAt = nowIso();
    db.run(
      `INSERT INTO standing_authorizations (id, conversationId, workspaceRoot, categoriesJson, pinsJson, createdAt, createdBy, expiresAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, GLOBAL_GRANT_CONVERSATION, real, JSON.stringify([FOLDER_AUTO_CATEGORY]), JSON.stringify({ folder: real }), createdAt, input.actor, UNTIL_TURNED_OFF],
    );
    recordRuntimeEvent(db, { domain: 'authorization', entityId: id, eventType: 'standing_authorization_granted', actor: input.actor, metadata: { categories: [FOLDER_AUTO_CATEGORY], folder: real, expiresAt: UNTIL_TURNED_OFF } });
    return { on: true, folder: real, grant: { id, folder: real, createdAt, createdBy: input.actor }, revoked: [] };
  });
}

/** Turns "search this PC" on or off. On is a person's decision on a device; anyone may turn it off. */
export function setReadPc(db: CoreDatabase, input: { on: boolean; actor: string; hostVerified?: boolean }): { on: boolean; grant: FolderScopedGrant | null; revoked: string[] } {
  if (!input.on) {
    const revoked = activeReadPcGrants(db).map((g) => revokeStandingAuthorization(db, g.id, input.actor, '"Search this PC" turned off').id);
    return { on: false, grant: null, revoked };
  }
  assertPersonDecision(input.hostVerified, 'Letting Pandesh search this PC');
  return db.transaction(() => {
    const existing = activeReadPcGrants(db)[0];
    if (existing) return { on: true, grant: existing, revoked: [] };
    const id = newId('sauth');
    const createdAt = nowIso();
    db.run(
      `INSERT INTO standing_authorizations (id, conversationId, workspaceRoot, categoriesJson, pinsJson, createdAt, createdBy, expiresAt)
       VALUES (?, ?, NULL, ?, '{}', ?, ?, ?)`,
      [id, GLOBAL_GRANT_CONVERSATION, JSON.stringify([READ_PC_CATEGORY]), createdAt, input.actor, UNTIL_TURNED_OFF],
    );
    recordRuntimeEvent(db, { domain: 'authorization', entityId: id, eventType: 'standing_authorization_granted', actor: input.actor, metadata: { categories: [READ_PC_CATEGORY], expiresAt: UNTIL_TURNED_OFF } });
    return { on: true, grant: { id, folder: null, createdAt, createdBy: input.actor }, revoked: [] };
  });
}

/**
 * Turns Full Access on or off (fullAccess.ts says what it covers). On is a person's decision on a device; anyone may turn it off,
 * and that counts from the next step of a turn that is already running.
 */
export function setFullAccess(db: CoreDatabase, input: { on: boolean; actor: string; hostVerified?: boolean }): { on: boolean; grant: FolderScopedGrant | null; revoked: string[] } {
  if (!input.on) {
    const revoked = activeFullAccessGrants(db).map((g) => revokeStandingAuthorization(db, g.id, input.actor, 'Full Access turned off').id);
    return { on: false, grant: null, revoked };
  }
  assertPersonDecision(input.hostVerified, 'Turning on Full Access');
  return db.transaction(() => {
    const existing = activeFullAccessGrants(db)[0];
    if (existing) return { on: true, grant: existing, revoked: [] };
    const id = newId('sauth');
    const createdAt = nowIso();
    db.run(
      `INSERT INTO standing_authorizations (id, conversationId, workspaceRoot, categoriesJson, pinsJson, createdAt, createdBy, expiresAt)
       VALUES (?, ?, NULL, ?, '{}', ?, ?, ?)`,
      [id, GLOBAL_GRANT_CONVERSATION, JSON.stringify([FULL_ACCESS_CATEGORY]), createdAt, input.actor, UNTIL_TURNED_OFF],
    );
    recordRuntimeEvent(db, { domain: 'authorization', entityId: id, eventType: 'standing_authorization_granted', actor: input.actor, metadata: { categories: [FULL_ACCESS_CATEGORY], expiresAt: UNTIL_TURNED_OFF } });
    return { on: true, grant: { id, folder: null, createdAt, createdBy: input.actor }, revoked: [] };
  });
}

/**
 * The Full Access grant this turn may use right now, or null: frozen when a person started the turn, still on, and the turn runs
 * on a model on this PC. The model is read from Core's own record of the attempt; `localModelTurn` is the caller's own fact and
 * must agree (an unknown caller counts as not local).
 */
export function fullAccessGrantFor(db: CoreDatabase, attemptIds: Array<string | null | undefined>, localModelTurn: boolean | undefined, nowMs = Date.now(), permissionNow?: FrozenPermission): FolderScopedGrant | null {
  if (localModelTurn !== true) return null;
  const permission = permissionNow ?? frozenPermissionFor(db, attemptIds);
  if (permission.mode === 'plan' || !(permission.fullAccessIds ?? []).length) return null;
  for (const id of attemptIds) {
    if (!id) continue;
    try {
      const context = getAttemptContext(db, id);
      if (modelLeavesThisPc(context.selectedProvider, context.selectedModel)) return null;
    } catch (err) {
      if (!isContextMissing(err)) return null;
    }
  }
  return activeFullAccessGrants(db, nowMs).find((g) => permission.fullAccessIds!.includes(g.id)) ?? null;
}

/** The tools an Auto folder covers: they work on files in a folder or run a command there. */
export const FOLDER_AUTO_TOOLS: ReadonlySet<string> = new Set([
  'authorize_mission', 'write_file', 'move_file', 'copy_file', 'pdf_merge', 'pdf_extract_pages', 'pdf_annotate',
  'run_command', 'run_checks', 'workspace_validation', 'inspect_page', 'propose_file_change', 'propose_text_edit', 'file_modification',
]);

/**
 * What a mission's file permission covers: the Auto folder's file tools and nothing that runs a program. Commands
 * (run_command, run_checks, workspace_validation) and page inspection keep their own approval path until the runner can
 * hold a command inside the folder.
 */
export const MISSION_FILE_TOOLS: ReadonlySet<string> = new Set([
  'authorize_mission', 'write_file', 'move_file', 'copy_file', 'pdf_merge', 'pdf_extract_pages', 'pdf_annotate',
  'propose_file_change', 'propose_text_edit', 'file_modification',
]);

/**
 * NEW Office and PDF files under a mission's permission (the owner's yes of 2026-12-23). Only these tools, only these endings (no macros), and
 * only when the card the person approved said so: a permission given before says nothing about it and keeps asking.
 */
const NEW_DOCUMENT_TOOLS: Readonly<Record<string, RegExp>> = { create_office_document: /\.(?:docx|xlsx|pptx)$/i, export_document_pdf: /\.pdf$/i };
export const NEW_DOCUMENTS_LINE = 'They may also create new Office and PDF files there; changing or replacing one that exists still asks.';
/** For the card's summary: the card says it, so its approval covers it. */
export const newDocumentsIn = (cardText: string): { newDocuments?: true } => (cardText.includes(NEW_DOCUMENTS_LINE) ? { newDocuments: true } : {});
export function grantAllowsNewDocuments(db: CoreDatabase, approvalId: string | null | undefined): boolean {
  if (!approvalId) return false;
  try { return (JSON.parse(db.get<{ s: string }>('SELECT summary AS s FROM approvals WHERE id = ?', [approvalId])?.s ?? '{}') as { newDocuments?: unknown }).newDocuments === true; } catch { return false; }
}

/** The new document this call would make inside `folder`, or null when it is anything else: there already, elsewhere, reached through a link, another kind. */
function newDocumentIn(toolName: string, args: Record<string, unknown>, where: string, folder: string): string | null {
  const output = typeof args.output === 'string' ? args.output.trim() : '';
  if (!output || args.overwrite === true || !NEW_DOCUMENT_TOOLS[toolName].test(output)) return null;
  const file = path.resolve(where, output);
  // The spelled path is the real one: no link, no other name of a folder on the way.
  if (canonicalPathSpelling(file) !== file.toLowerCase() || !underPath(file.toLowerCase(), folder)) return null;
  try { fs.lstatSync(file); return null; } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return null; } // also a link that leads nowhere is "there"
  if (typeof args.source === 'string' && args.source.trim() && !underPath(canonicalPathSpelling(path.resolve(where, args.source.trim())), folder)) return null;
  return file;
}

export interface MissionFileGrant { missionId: string; approvalId: string; folder: string; expiresAt: string }

/**
 * The file permission of the mission this attempt is a step of, if it is in force right now. Every fact is read from Core's own
 * records at the moment of the call, never from the caller:
 *   - the attempt is the CURRENT child of a step that is running, in a mission that is running and not being cancelled, or a later try of
 *     that same child (the same request, taken up by a retry or another model): without this a second try asked again for what was allowed;
 *   - the mission carries an approval a person gave in the app (host-verified), still recorded as approved;
 *   - the permission has not been revoked (a mission that ends, fails or is cancelled revokes it) and has not expired;
 *   - the folder frozen at approval still resolves to the same real folder (moved or re-pointed: covers nothing).
 * A step's child of an interrupted mission gets nothing until the mission is running again.
 */
export function missionFileGrantFor(db: CoreDatabase, attemptIds: Array<string | null | undefined>, nowMs = Date.now()): MissionFileGrant | null {
  for (const attemptId of attemptIds) {
    if (!attemptId) continue;
    let row: { id: string; fileGrantApprovalId: string | null; fileGrantFolder: string | null; fileGrantExpiresAt: string | null } | undefined;
    try {
      row = db.get(
        `SELECT m.id, m.fileGrantApprovalId, m.fileGrantFolder, m.fileGrantExpiresAt FROM attempts t JOIN attempts c ON c.requestId = t.requestId AND c.rowid <= t.rowid
         JOIN mission_steps s ON s.childAttemptId = c.id JOIN missions m ON m.id = s.missionId
         WHERE t.id = ? AND s.status = 'running' AND m.status = 'running' AND m.cancelRequestedAt IS NULL AND m.fileGrantRevokedAt IS NULL`,
        [attemptId],
      );
    } catch { return null; } // a database from before missions
    if (!row?.fileGrantApprovalId || !row.fileGrantFolder || !row.fileGrantExpiresAt) continue;
    const expires = Date.parse(row.fileGrantExpiresAt);
    if (!Number.isFinite(expires) || expires <= nowMs) continue;
    const approval = db.get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', [row.fileGrantApprovalId]);
    if (approval?.status !== 'approved' || !approvalDecidedByPerson(db, row.fileGrantApprovalId)) continue;
    const real = canonicalDir(row.fileGrantFolder);
    if (!real || real.toLowerCase() !== row.fileGrantFolder.toLowerCase()) continue;
    return { missionId: row.id, approvalId: row.fileGrantApprovalId, folder: row.fileGrantFolder, expiresAt: row.fileGrantExpiresAt };
  }
  return null;
}

/** The real folder a mission's file permission is frozen on, or null when the folder does not exist. */
export function missionGrantFolder(folder: string): string | null {
  return canonicalDir(folder);
}

function decideMissionFiles(db: CoreDatabase, permission: FrozenPermission, input: { attemptIds: Array<string | null | undefined>; toolName: string; arguments: Record<string, unknown>; workspaceRoot?: string | null; confinedRunner?: boolean }, nowMs: number): PermissionDecision | null {
  const mode = permission.mode;
  // Build 334: a command in the mission's folder is covered only when the confined runner holds it there.
  const confined = permission.confinedRunner === true && input.confinedRunner !== false && CONFINED_COMMAND_TOOLS.has(input.toolName);
  const newDocument = Object.hasOwn(NEW_DOCUMENT_TOOLS, input.toolName);
  if (!MISSION_FILE_TOOLS.has(input.toolName) && !confined && !newDocument) return null;
  const args = input.arguments ?? {};
  if (args.alwaysAsk === true) return null;
  const grant = missionFileGrantFor(db, input.attemptIds, nowMs);
  if (!grant) return null;
  const root = input.workspaceRoot || (typeof args.workspaceRoot === 'string' ? args.workspaceRoot : null);
  const where = [args.workingDirectory, args.workspacePath].find((d): d is string => typeof d === 'string' && Boolean(d)) ?? root;
  if (!where || !path.isAbsolute(where)) return null;
  const folder = grant.folder.toLowerCase();
  if (!namedPaths(args, where).map(canonicalPathSpelling).every((p) => underPath(p, folder))) return null;
  if (newDocument) {
    if (!grantAllowsNewDocuments(db, grant.approvalId) || !newDocumentIn(input.toolName, args, where, folder)) return null;
    return { decision: 'auto_authorize', mode, authorizationId: grant.approvalId, category: MISSION_FILES_CATEGORY, reason: `a new document inside ${grant.folder}, which you approved once for mission ${grant.missionId} (${grant.approvalId}), until it ends or ${grant.expiresAt}` };
  }
  if (confined) {
    if (folderAutoEscalation(args, where, true)) return null; // the ordinary path asks, with its own reason
    return { decision: 'auto_authorize', mode, authorizationId: grant.approvalId, category: MISSION_FILES_CATEGORY, confinedFolder: grant.folder, reason: `command inside ${grant.folder}, which you approved once for mission ${grant.missionId} (${grant.approvalId}); it runs held inside that folder by Windows, until the mission ends or ${grant.expiresAt}` };
  }
  return { decision: 'auto_authorize', mode, authorizationId: grant.approvalId, category: MISSION_FILES_CATEGORY, reason: `file work inside ${grant.folder}, which you approved once for mission ${grant.missionId} (${grant.approvalId}), until it ends or ${grant.expiresAt}` };
}

/** Flags that send an install somewhere other than this folder's own environment (global, per-user, another prefix, target or directory). */
const INSTALL_ELSEWHERE_FLAG = /^(?:-g|--global|--location(?:=.*)?|--prefix(?:=.*)?|--cwd(?:=.*)?|-C|--dir(?:=.*)?|--user|--target(?:=.*)?|-t|--root(?:=.*)?|--system|--python(?:=.*)?|--break-system-packages)$/i;
const NODE_INSTALL = /^(?:npm|pnpm|yarn)\s+(?:install|i|add|ci)(?:\s|$)/i;
const PIP_INSTALL = /^(?:pip3?|(?:python3?|py)(?:\s+-3)?\s+-m\s+pip3?|uv\s+pip)\s+install(?:\s|$)/i;
const VENV_RUNNER = /^["']?\.?[/\\]?(?:\.venv|venv)[/\\](?:Scripts|bin)[/\\]/i;
const VENV_PIP_INSTALL = /^\S+?(?:python3?(?:\.exe)?\s+-m\s+pip3?|pip3?(?:\.exe)?)["']?\s+install(?:\s|$)/i;
const VENV_ACTIVATE = /^["']?\.?[/\\]?(?:\.venv|venv)[/\\]Scripts[/\\]activate(?:\.bat)?["']?$/i;

/**
 * Whether one command segment is a package install that lands inside the folder's own environment: npm/pnpm/yarn without
 * a global or redirecting flag (node_modules of the folder), or pip / uv pip when the command itself runs the folder's
 * virtual environment (its python or pip by path, or after activating it). A bare "pip install" in a fresh shell targets
 * the system Python even when a .venv folder exists, so it is not local.
 */
export function isProjectLocalInstall(segment: string, where: string, venvActive: boolean): boolean {
  if (/[\x60$()<>%^]/.test(segment)) return false; // substitution, redirection or expansion: not one plain install
  const tokens = segment.trim().split(/\s+/);
  if (tokens.slice(1).some((t) => INSTALL_ELSEWHERE_FLAG.test(t))) return false;
  if (NODE_INSTALL.test(segment.trim())) return true;
  const hasVenvDir = ['.venv', 'venv'].some((d) => { try { return fs.statSync(path.join(where, d)).isDirectory(); } catch { return false; } });
  if (!hasVenvDir) return false;
  const text = segment.trim();
  if (VENV_RUNNER.test(text)) return VENV_PIP_INSTALL.test(text);
  if (!PIP_INSTALL.test(text)) return false;
  return /^uv\s/i.test(text) || venvActive;
}

/** The command with its project-local install segments removed (they are covered by an Auto folder); the rest is still checked. */
function withoutLocalInstalls(command: string, where: string | null | undefined): string {
  if (!where) return command;
  let venvActive = false;
  const kept: string[] = [];
  for (const segment of command.split(/[;&|\n]+/)) {
    const text = segment.trim();
    if (!text) continue;
    if (VENV_ACTIVATE.test(text.replace(/^call\s+/i, ''))) { venvActive = true; continue; }
    if (isProjectLocalInstall(text, where, venvActive)) continue;
    kept.push(text);
  }
  return kept.join(' ; ');
}

/** An optional shell wrapper (cmd /c, powershell -Command) and quote or call operator before the command's own verb. */
const VERB_PREFIX = /^(?:(?:cmd(?:\.exe)?\s+\/[ck]|(?:powershell|pwsh)(?:\.exe)?(?:\s+-\w+)*?\s+-c(?:ommand)?)\s+)?["']?(?:&\s*)?/i;
const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

export function commandTokens(segment: string): string[] {
  return [...segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** A path that is clearly absolute (drive or UNC) and not inside the folder the command runs in. Relative paths are never judged here. */
function absoluteOutside(target: string, where: string | null | undefined): boolean {
  const t = target.replace(/^["']|["']$/g, '');
  if (!ABSOLUTE_PATH.test(t)) return false;
  if (!where) return true;
  return !underPath(canonicalPathSpelling(t), canonicalPathSpelling(where));
}

function gitDiscardReason(verbText: string): string | null {
  if (/^git\s+restore(?:\s|$)/i.test(verbText)) return 'git restore discards uncommitted changes';
  if (/^git\s+checkout\s+(?:\.|--)(?:\s|$)/i.test(verbText)) return 'git checkout . or -- discards uncommitted changes';
  return null;
}

/**
 * Build 334: the part of commandChangesOrMovesWork a confined runner cannot make safe: git restore and checkout . / -- throw
 * away uncommitted work INSIDE the folder, which Windows allows. Deleting, moving or writing outside the folder is refused by
 * Windows for a confined command, so those are not asked about.
 */
export function commandDiscardsGitChanges(command: string): string | null {
  for (const raw of command.split(/[;&|\n]+/)) {
    const reason = gitDiscardReason(raw.trim().replace(VERB_PREFIX, ''));
    if (reason) return reason;
  }
  return null;
}

/**
 * Build 326 (audit A8): command text an Auto folder must still ask about because it can destroy or move work, matched on the
 * command's own verb (not on a word in an argument). Not a parser: the first word of each ;/&/| segment, plus a redirect or
 * a write verb whose target is clearly an absolute path outside the folder. Deletes and git reset/clean are covered by the
 * ordinary delete pattern in folderAutoEscalation.
 */
export function commandChangesOrMovesWork(command: string, where?: string | null): string | null {
  for (const raw of command.split(/[;&|\n]+/)) {
    const seg = raw.trim();
    if (!seg) continue;
    const verbText = seg.replace(VERB_PREFIX, '');
    const discards = gitDiscardReason(verbText);
    if (discards) return discards;
    if (/^robocopy\s/i.test(verbText) && /\s\/(?:mir|purge)(?:\s|$)/i.test(verbText)) return 'robocopy /mir or /purge deletes files in the destination';
    if (/^(?:move-item|move|mv|mi)(?:\s|$)/i.test(verbText)) return 'moving files can displace or overwrite work';
    for (const m of seg.matchAll(/(?<![>\d])\d?>>?\s*(?:"([^"]+)"|'([^']+)'|(\S+))/g)) {
      if (absoluteOutside(m[1] ?? m[2] ?? m[3], where)) return 'writing to a path outside the folder';
    }
    const verb = /^(copy-item|copy|cp|xcopy|set-content|add-content|out-file)(?:\s|$)/i.exec(verbText)?.[1]?.toLowerCase();
    if (!verb) continue;
    const args = commandTokens(verbText).slice(1);
    if (verb === 'set-content' || verb === 'add-content' || verb === 'out-file') {
      if (args.some((a) => absoluteOutside(a, where))) return 'writing to a path outside the folder';
      continue;
    }
    // copy family: only the destination counts (copying a file IN from elsewhere is fine).
    const dest = args.findIndex((a) => /^-destination$/i.test(a));
    const positional = args.filter((a) => (verb === 'copy' || verb === 'xcopy' ? !/^\/[A-Za-z?]+(?::\S*)?$/.test(a) : !a.startsWith('-')));
    const target = dest >= 0 ? args[dest + 1] : positional[positional.length - 1];
    if (target && absoluteOutside(target, where)) return 'copying to a path outside the folder';
  }
  return null;
}

/** Words that hand the rest of a command line to another command (cmd /c, powershell -Command, for ... do, xargs, find -exec ...). */
const COMMAND_WRAPPERS = new Set(['call', 'start', 'npx', 'cmd', 'powershell', 'pwsh', 'xargs', 'sudo', 'exec', 'nohup', 'time', 'env', 'do', 'then', 'else', 'bash', 'sh', 'wsl', 'if', 'for', 'forfiles', '-exec', '-execdir', '-ok']);
const FORMAT_VERB = /^format$/;
/** PowerShell deletes with a method too: (Get-Item a).Delete(), [IO.File]::Delete('a'), ... | ForEach-Object Delete. */
const POWERSHELL_DELETE = /\b(?:powershell|pwsh)\b.*(?:\.|::|\bforeach-object\s+|%\s+)delete\b/i;
const DELETE_VERBS = /^(?:del|erase|rm|rmdir|rd|remove-item|ri)$/;
/** A word as a command name: no quotes or leading @, no folder, no .exe/.cmd/.bat/.com. */
const commandName = (word: string): string => word.replace(/^[@"'`]+|["'`]+$/g, '').toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd|bat|com)$/, '');

/**
 * Whether one of the given verbs (format, del, erase, rm, rmdir, rd, remove-item, ri) is used as a COMMAND and not as an argument
 * (npm run format, --format json, type rd.txt). A verb counts as the first word of a segment (after redirections and VAR=x), and
 * anywhere after a wrapper word, because a wrapper hands the rest of the line to another command.
 * Not a parser: when in doubt it says yes.
 */
function verbInCommandPosition(command: string, verbs: RegExp): boolean {
  for (const seg of command.split(/[;&|\n(){}`]+/)) {
    const tokens = seg.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    let first = true; // still looking for this segment's command word
    let all = false; // after a wrapper: every later word may be a command
    for (let i = 0; i < tokens.length; i++) {
      const name = commandName(tokens[i]);
      if (all) {
        // A quoted string after a wrapper is a command line of its own (cmd /c "del x").
        if (tokens[i].split(/\s+/).some((w) => verbs.test(commandName(w)))) return true;
        continue;
      }
      if (COMMAND_WRAPPERS.has(name) || (name === 'npm' && /^exec$/i.test(tokens[i + 1] ?? ''))) { all = true; continue; }
      if (!first) continue;
      if (/^\d*[<>]/.test(tokens[i])) { if (/^\d*[<>]+$/.test(tokens[i])) i++; continue; } // a leading redirection (>nul del x)
      if (/^[A-Za-z_]\w*=/.test(tokens[i])) continue; // VAR=value prefix: the command follows
      if (verbs.test(name)) return true;
      first = false;
    }
  }
  return false;
}

/** A word whose value only exists when the line runs: $x, ${x}, $env:X, %X%, !X!, %%f, %f. */
const RUNTIME_WORD = /^[@"'`(]*(?:\$|%|![A-Za-z_])/;

/**
 * Whether the text cannot say which command will run or what it will do (Room #347): the classifier above reads literal words, so
 * it has no answer for these and must not let them pass as harmless arguments. Such a command keeps the ordinary approval path.
 *   - text that is built and then run: Invoke-Expression/iex, eval, an encoded PowerShell command, $( ... ) and `...` substitution
 *   - a command line read from a pipe: ... | cmd, | powershell, | sh, | bash
 *   - a command word that is a variable: & $tool x, %TOOL% x, and any variable word after a wrapper (cmd /c %X%, for ... do %f)
 * An assignment ($x = 1, $env:CI='1') and a variable used as an ARGUMENT of a literal command (echo $x, npm test -- %NAME%) are clear.
 * This is not containment: a script the command starts can still do anything its own code says; that is the runner's job.
 */
export function commandIdentityUnclear(command: string): boolean {
  if (verbInCommandPosition(command, /^(?:iex|invoke-expression|eval)$/)) return true;
  if (/\b(?:powershell|pwsh)(?:\.exe)?\b[^|;&\n]*\s-e(?:c|nc\w*)?\s/i.test(command)) return true;
  // A script handed to node or python in quotes is text for that program, not for the shell (unless the shell fills something in): "$/" in a pattern was
  // taken for a variable that names the command. What such a script does is as open as that of a file, which is not asked about either.
  command = command.replace(/\b(node|python|python3|py)((?:\.exe)?(?:\s+--?[\w=-]+)*?\s+(?:-e|-p|-pe|--eval|--print|-c)\s+)"((?:[^"\\]|\\.)*)"/gi, (all, program: string, flags: string, script: string) => (/%\w+%|![A-Za-z_]\w*!/.test(script) ? all : `${program}${flags}""`));
  if (/\$\(|`[^`\n]+`/.test(command)) return true;
  if (/\|\s*(?:cmd|powershell|pwsh|bash|sh|wsl)(?:\.exe)?(?![\w.-])/i.test(command)) return true;
  for (const seg of command.split(/[;&|\n(){}]+/)) {
    const tokens = seg.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    let first = true;
    let all = false;
    for (let i = 0; i < tokens.length; i++) {
      if (all) { if (tokens[i].split(/\s+/).some((w) => RUNTIME_WORD.test(w))) return true; continue; }
      if (COMMAND_WRAPPERS.has(commandName(tokens[i]))) { all = true; continue; }
      if (!first) continue;
      if (/^\d*[<>]/.test(tokens[i])) { if (/^\d*[<>]+$/.test(tokens[i])) i++; continue; }
      if (/^[A-Za-z_]\w*=/.test(tokens[i])) continue;
      if (RUNTIME_WORD.test(tokens[i])) {
        if (/^\$[\w:{}.]+=/.test(tokens[i]) || /^[+\-*/]?=$/.test(tokens[i + 1] ?? '') || /^=/.test(tokens[i + 1] ?? '')) break; // an assignment, not a command
        return true;
      }
      first = false;
    }
  }
  return false;
}

/** The reason that can go away when the same thing is written plainly. */
export const UNCLEAR_COMMAND = 'which command runs is only decided when it runs: this asks, even in an Auto folder';

/**
 * What an Auto folder still asks about (owner rule: installs, network, sending, money, cloud always ask; deletes are permanent here).
 * Exception (B-17): a package install that lands inside the folder's own environment is covered; where is the folder the command runs in.
 * Build 334: with `confined` the command runs in the confined runner, which Windows holds inside the folder: an unclear command,
 * a delete and a move or write outside no longer ask (Windows refuses what leaves the folder). Installs, network and system
 * commands, git reset/clean/restore/checkout . and everything marked always-ask still ask exactly as before.
 */
export function folderAutoEscalation(args: Record<string, unknown>, where?: string | null, confined = false): string | null {
  if (args.alwaysAsk === true) return 'this action always asks';
  const settled = (args as Record<symbol, unknown>)[JUDGED_COMMAND];
  const rawCommand = typeof settled === 'string' ? settled : typeof args.command === 'string' ? args.command : Array.isArray(args.command) ? args.command.map(String).join(' ') : '';
  if (!rawCommand) return null;
  // PowerShell that only reads and counts is judged by what stands in it; every other PowerShell stays a wrapper whose content is unclear.
  const opened = confined ? { command: rawCommand, settled: rawCommand } : openedPowershell(rawCommand);
  const command = withoutLocalInstalls(opened.command, where);
  if (!confined && commandIdentityUnclear(opened.settled)) return UNCLEAR_COMMAND;
  if (/\b(?:git\s+(?:push|remote|fetch|pull|clone)|npm\s+(?:publish|install|i|ci|uninstall|add)|pnpm\s+(?:add|install|i)|yarn\s+(?:add|install)|pip3?\s+install|uv\s+(?:add|pip)|winget|choco|curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|start-bitstransfer|ssh|scp|shutdown|restart-computer|stop-computer|reg\s+(?:add|delete|import)|set-itemproperty|new-itemproperty|schtasks|sc\s+(?:create|delete|config))\b/i.test(command) || verbInCommandPosition(command, FORMAT_VERB)) {
    return 'installs, network and system commands always ask, even in an Auto folder';
  }
  if ((!confined && (verbInCommandPosition(command, DELETE_VERBS) || POWERSHELL_DELETE.test(command))) || /\bgit\s+(?:reset|clean)\b/i.test(command)) {
    return 'permanent deletes always ask, even in an Auto folder';
  }
  const moves = confined ? commandDiscardsGitChanges(command) : commandChangesOrMovesWork(command, where);
  if (moves) return `${moves}: this always asks, even in an Auto folder`;
  return null;
}

/**
 * Slice 332: whether this turn's workspace sits inside an Auto folder grant that was frozen into the request and is still active.
 * Not in Plan Only and not in a read-only workspace. Used only to give such a turn a longer step budget; it authorizes nothing.
 */
export function workspaceInFrozenAutoFolder(db: CoreDatabase, attemptIds: Array<string | null | undefined>, workspaceRoot: string | null | undefined, nowMs = Date.now()): boolean {
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) return false;
  const permission = frozenPermissionFor(db, attemptIds);
  if (permission.mode === 'plan' || (permission.folderAutoIds ?? []).length === 0) return false;
  if (frozenWorkspaceAccess(db, attemptIds) === 'read') return false;
  const where = canonicalPathSpelling(workspaceRoot);
  return activeFolderAutoGrants(db, nowMs).some((g) => permission.folderAutoIds!.includes(g.id) && Boolean(g.folder) && underPath(where, g.folder!.toLowerCase()));
}

/** Every folder and file the call names, resolved against where it runs. */
function namedPaths(args: Record<string, unknown>, where: string): string[] {
  const out = [where];
  const add = (v: unknown) => { if (typeof v === 'string' && v.trim() && !/^[a-z]+:\/\//i.test(v)) out.push(path.resolve(where, v.trim())); };
  for (const k of ['filePath', 'path', 'from', 'to', 'output', 'outputPath', 'destination', 'cwd', 'firstFile']) add(args[k]);
  for (const k of ['files', 'targetFiles', 'inputs', 'paths']) if (Array.isArray(args[k])) for (const v of args[k] as unknown[]) add(v);
  const nested = args.arguments;
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) for (const p of namedPaths(nested as Record<string, unknown>, where).slice(1)) out.push(p);
  return out;
}

const OFFICE_FILE_TOOLS: ReadonlySet<string> = new Set(['create_office_document', 'export_document_pdf', 'office_app_edit']);
/** Whether an Office or PDF call reads and writes only inside `folder`: each file it names, also a picture inside it, under its real name; and no file that can hold macros. */
function officeWorkIn(toolName: string, args: Record<string, unknown>, where: string, folder: string): boolean {
  const files: string[] = [];
  const look = (value: unknown, key: string, depth: number): void => {
    if (typeof value === 'string') { if (value.trim() && /^(?:output|source|file|filePath|path|src|image|picture|template)$/i.test(key)) files.push(value.trim()); return; }
    if (value && typeof value === 'object' && depth < 8) for (const [k, v] of Object.entries(value)) look(v, Array.isArray(value) ? key : k, depth + 1);
  };
  look(args, '', 0);
  const target = [args.output, args.source].find((f): f is string => typeof f === 'string' && Boolean(f.trim()));
  if (!target || !(toolName === 'export_document_pdf' ? /\.(?:pdf|md|txt)$/i : /\.(?:docx|xlsx|pptx)$/i).test(target.trim())) return false;
  return files.every((f) => {
    if (/^[a-z][a-z0-9+.-]+:\/\//i.test(f) || /\.(?:docm|dotm|xlsm|xltm|xlsb|xls|doc|ppt|pptm|potm|ppsm)$/i.test(f)) return false;
    const file = path.resolve(where, f); return canonicalPathSpelling(file) === file.toLowerCase() && underPath(file.toLowerCase(), folder);
  });
}

function decideFolderScoped(db: CoreDatabase, permission: FrozenPermission, input: { attemptIds: Array<string | null | undefined>; toolName: string; arguments: Record<string, unknown>; workspaceRoot?: string | null; confinedRunner?: boolean }, nowMs: number): PermissionDecision | null {
  const mode = permission.mode;
  const args = input.arguments ?? {};
  if (input.toolName === 'request_search_permission' && (permission.readPcIds ?? []).length > 0) {
    const roots = Array.isArray(args.proposedRoots) ? args.proposedRoots.map(String) : [];
    const grant = activeReadPcGrants(db, nowMs).find((g) => permission.readPcIds!.includes(g.id));
    if (grant && !outsideReadablePc(roots)) {
      return { decision: 'auto_authorize', mode, authorizationId: grant.id, category: 'read_pc', reason: `covered by "Search this PC" (${grant.id}): read-only, nothing is changed` };
    }
    return null;
  }
  if (PICTURE_COPY_TOOLS.has(input.toolName)) {
    // A changed copy of a picture: only where the new file lands counts, not where the chat runs or where the picture came from.
    const file = (permission.folderAutoIds ?? []).length ? newPictureCopy(args) : null;
    const real = file ? canonicalPathSpelling(file) : null;
    const grant = real ? activeFolderAutoGrants(db, nowMs).find((g) => permission.folderAutoIds!.includes(g.id) && Boolean(g.folder) && underPath(real, g.folder!.toLowerCase())) : undefined;
    return grant ? { decision: 'auto_authorize', mode, authorizationId: grant.id, category: 'folder_auto', reason: `a new picture inside the Auto folder ${grant.folder} (${grant.id}), which the person set until they turn it off; the original stays` } : null;
  }
  // A Word, Excel, PowerPoint or PDF file is a file in that folder like any other, also one that is changed: the version before is kept
  // (31 December 2026: a job waited for a yes to make budget.xlsx, and then for one to correct it, and nobody was there).
  const office = OFFICE_FILE_TOOLS.has(input.toolName);
  if ((permission.folderAutoIds ?? []).length === 0 || (!office && !FOLDER_AUTO_TOOLS.has(input.toolName))) return null;
  if (office && (args.alwaysAsk === true || frozenWorkspaceAccess(db, input.attemptIds) === 'read')) return null; // a chat that may only read asks, as before
  const root = input.workspaceRoot || (typeof args.workspaceRoot === 'string' ? args.workspaceRoot : null);
  const where = [args.workingDirectory, args.workspacePath].find((d): d is string => typeof d === 'string' && Boolean(d)) ?? root;
  // Build 334: a command line is held by the confined runner when it was ready at turn start (and the caller did not turn it off).
  const confined = permission.confinedRunner === true && input.confinedRunner !== false && CONFINED_COMMAND_TOOLS.has(input.toolName);
  if (folderAutoEscalation(args, where && path.isAbsolute(where) ? where : null, confined)) return null; // the ordinary path asks, with its own reason
  if (!where || !path.isAbsolute(where)) return null;
  const paths = namedPaths(args, where).map(canonicalPathSpelling);
  for (const grant of activeFolderAutoGrants(db, nowMs)) {
    if (!permission.folderAutoIds!.includes(grant.id) || !grant.folder) continue;
    const folder = grant.folder.toLowerCase();
    if (paths.every((p) => underPath(p, folder)) && (!office || officeWorkIn(input.toolName, args, where, folder))) {
      return { decision: 'auto_authorize', mode, authorizationId: grant.id, category: 'folder_auto', ...(confined ? { confinedFolder: grant.folder } : {}), reason: `inside the Auto folder ${grant.folder} (${grant.id}), which the person set until they turn it off${confined ? '; the command runs held inside that folder by Windows' : ''}` };
    }
  }
  return null;
}

// ------------------------------------------------------------------ freezing at submission

/** Keys a client may never set on a request's tool permission policy: Core derives them. */
const CORE_OWNED_POLICY_KEYS = ['permission', 'machineControlAuthorized', 'personOrigin'] as const;

/**
 * Builds the tool permission policy Core stores on a new request: whatever the client sent, minus every key that could
 * grant authority, plus the conversation's current mode and the authorizations active right now.
 */
export function freezeRequestPermission(db: CoreDatabase, input: {
  conversationId: string | null | undefined;
  clientPolicy: Record<string, unknown> | undefined;
  actor: string;
  /** A person typed or spoke this message in the app (the API's verified host transport). Only such a turn may carry Full Access. */
  personOrigin?: boolean;
  /** Build 334: whether the confined runner is ready (tests); defaults to what Core reports. */
  confinedRunner?: boolean;
}): { policy: Record<string, unknown>; permission: FrozenPermission; strippedKeys: string[] } {
  const clientPolicy = { ...(input.clientPolicy ?? {}) };
  const strippedKeys = CORE_OWNED_POLICY_KEYS.filter((k) => Object.hasOwn(clientPolicy, k));
  for (const k of strippedKeys) delete clientPolicy[k];
  // The folder's access level can only narrow a turn: anything but exactly 'read_write' is frozen as 'read'.
  if (Object.hasOwn(clientPolicy, 'workspaceAccess')) {
    clientPolicy.workspaceAccess = clientPolicy.workspaceAccess === 'read_write' ? 'read_write' : 'read';
  }
  // The internet switch can only narrow too: whatever stands there except exactly 'on' is frozen as 'off'.
  if (Object.hasOwn(clientPolicy, 'internet')) { if (clientPolicy.internet === 'on') delete clientPolicy.internet; else clientPolicy.internet = 'off'; }
  const conversationId = input.conversationId ?? null;
  const mode = conversationId ? getConversationPermissionMode(db, conversationId) : 'ask';
  const authorizationIds = conversationId && mode === 'auto'
    ? listStandingAuthorizations(db, conversationId).filter((a) => isActive(a)).map((a) => a.id)
    : [];
  const permission: FrozenPermission = {
    mode, authorizationIds, conversationId, frozenAt: nowIso(),
    folderAutoIds: mode === 'plan' ? [] : activeFolderAutoGrants(db).map((g) => g.id),
    readPcIds: activeReadPcGrants(db).map((g) => g.id),
    ...(input.personOrigin === true && mode !== 'plan' && activeFullAccessGrants(db).length ? { fullAccessIds: activeFullAccessGrants(db).map((g) => g.id) } : {}),
    ...((input.confinedRunner ?? confinedRunnerFact()) ? { confinedRunner: true } : {}),
  };
  return { policy: { ...clientPolicy, permission }, permission, strippedKeys };
}

/** The permission frozen on the first of these attempts that has one; anything without a frozen permission is Ask. */
export function frozenPermissionFor(db: CoreDatabase, attemptIds: Array<string | null | undefined>): FrozenPermission {
  for (const id of attemptIds) {
    if (!id) continue;
    try {
      const p = (getAttemptContext(db, id).approvalPolicy as Record<string, unknown> | undefined)?.permission as FrozenPermission | undefined;
      if (p && PERMISSION_MODES.includes(p.mode)) {
        const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
        return { ...ASK, ...p, authorizationIds: ids(p.authorizationIds), folderAutoIds: ids(p.folderAutoIds), readPcIds: ids(p.readPcIds), fullAccessIds: ids(p.fullAccessIds) };
      }
    } catch (err) {
      // No frozen context for this identity (e.g. a capability anchor): keep looking.
      // Build 326: a context that exists but cannot be read (malformed, mismatched, database error) is not "no context":
      // answer with the stricter mode (Plan Only: nothing mutating runs) instead of Ask, which would lose the Plan Only veto.
      if (!isContextMissing(err)) {
        console.error(`[permissionModes] frozen permission unreadable for attempt ${id}; treating it as Plan Only: ${err instanceof Error ? err.message : String(err)}`);
        return UNREADABLE_CONTEXT_PERMISSION;
      }
    }
  }
  return ASK;
}

// ------------------------------------------------------------------ deterministic action checks

/** Shell syntax that could chain, redirect, substitute or expand. Any of it means "not a single plain command". */
const SHELL_SYNTAX = /[;&|<>`$()%^!\r\n]|\{|\}/;

function tokens(command: string): string[] | null {
  const t = command.trim();
  if (!t || SHELL_SYNTAX.test(t)) return null;
  const out: string[] = [];
  for (const m of t.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

/** A relative path that stays inside the workspace (no drive, no root, no parent segments). */
function staysInside(p: string): boolean {
  // cmd.exe splits words at , ; and = as well as at spaces: "dir ,\\server\share" and "dir a,\\server\share" open the share.
  return p.split(/[,;=]/).every((part) => !/^[a-zA-Z]:|^[\\/]|^~/.test(part) && !part.split(/[\\/]/).includes('..'));
}

const GIT_REV = /^(?:[0-9a-f]{4,40}|HEAD(?:~\d{1,3})?)$/;

/** Git config keys whose value git runs (or that pull in more config). */
const GIT_EXEC_KEY = /^(?:core\.(?:hookspath|fsmonitor|pager|editor|sshcommand|askpass|gitproxy|alternaterefscommand)|pager\..+|sequence\.editor|diff\.external|diff\..+\.(?:textconv|command)|filter\..+\.(?:clean|smudge|process)|merge\..+\.driver|gpg\.(?:.+\.)?program|credential\..*helper|include\.path|includeif\..+\.path|uploadpack\.packobjectshook)$/;

function insideDir(p: string, root: string): boolean {
  const a = path.resolve(p).toLowerCase();
  const r = path.resolve(root).toLowerCase();
  return a === r || a.startsWith(r + path.sep);
}

function hooksIn(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((f) => !f.endsWith('.sample'));
  } catch {
    return false;
  }
}

/**
 * Whether git can run in the workspace without executing anything the workspace controls. Reads git's EFFECTIVE config
 * (system, global, repository and everything they include): a program configured by the repository, or by any config
 * file inside the workspace, refuses; a program from the user's own machine config (e.g. Git LFS) is trusted like any
 * installed tool unless it points into the workspace. Hooks (hooksPath or .git/hooks) refuse every git command, since
 * even `git status` can rewrite the index and fire one. Any failure to read the config refuses.
 */
function gitConfigIsPlain(workspaceRoot: string): { ok: boolean; reason?: string } {
  const gitDir = path.join(workspaceRoot, '.git');
  try {
    if (!fs.statSync(gitDir).isDirectory()) return { ok: false, reason: 'the workspace .git is not a plain directory' };
  } catch {
    return { ok: false, reason: 'the workspace is not a git repository' };
  }
  let listing: string;
  try {
    // -C, not cwd: Windows process lookup searches the child's working directory, which is workspace content.
    listing = cp.execFileSync('git', ['-C', workspaceRoot, 'config', '--list', '--show-scope', '--show-origin', '-z'], { encoding: 'utf8', timeout: 5_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return { ok: false, reason: 'the git configuration could not be read' };
  }
  const parts = listing.split('\0');
  let hooksPath: string | null = null;
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const scope = parts[i];
    const origin = parts[i + 1].replace(/^file:/, '');
    const nl = parts[i + 2].indexOf('\n');
    const key = (nl < 0 ? parts[i + 2] : parts[i + 2].slice(0, nl)).toLowerCase();
    const value = nl < 0 ? '' : parts[i + 2].slice(nl + 1);
    if (key === 'core.hookspath') hooksPath = value;
    if (!GIT_EXEC_KEY.test(key)) continue;
    const workspaceOwned = scope === 'local' || scope === 'worktree' || (parts[i + 1].startsWith('file:') && insideDir(origin, workspaceRoot));
    if (workspaceOwned) return { ok: false, reason: `the repository config sets ${key}, which runs or loads external programs` };
    const pointsInside = /(?:^|[\s'"=])\.{1,2}[\\/]/.test(value) || value.replace(/\\/g, '/').toLowerCase().includes(path.resolve(workspaceRoot).replace(/\\/g, '/').toLowerCase());
    if (pointsInside) return { ok: false, reason: `the git setting ${key} runs a program from inside the workspace` };
  }
  const hooksDir = hooksPath
    ? path.resolve(workspaceRoot, hooksPath.replace(/^~(?=[\\/])/, os.homedir()))
    : path.join(gitDir, 'hooks');
  if (hooksIn(hooksDir)) return { ok: false, reason: 'the repository has git hooks, which git would run' };
  return { ok: true };
}

/**
 * Windows cmd.exe looks for a command in the working directory before PATH, so a `git.bat` or `npm.cmd` in the
 * workspace would run instead of the real tool.
 */
export function shadowedInWorkspace(bin: string, workspaceRoot: string): string | null {
  if (process.platform !== 'win32') return null;
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC').toLowerCase().split(';').filter(Boolean);
  try {
    return fs.readdirSync(workspaceRoot).find((f) => exts.some((e) => f.toLowerCase() === bin + e)) ?? null;
  } catch {
    return `${bin} (workspace unreadable)`;
  }
}

type CommandMatch = { category: AuthorizationCategory; detail: string } | { category: null; reason: string };

/** Classifies one command line against the workspace categories. Unrecognised means unauthorized. */
export function classifyWorkspaceCommand(command: string, workspaceRoot: string, pins: StandingAuthorization['pins']): CommandMatch {
  const t = tokens(command);
  if (!t) return { category: null, reason: 'the command uses shell syntax (chaining, redirection, variables or substitution)' };
  const [exe, ...args] = t;
  const bin = exe.toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  if (bin === 'dir') {
    if (args.every((a) => /^\/[a-z]$/i.test(a) || staysInside(a))) return { category: 'workspace_read_commands', detail: 'dir' };
    return { category: null, reason: 'dir points outside the workspace' };
  }
  if (bin === 'git' || bin === 'npm') {
    const shadow = shadowedInWorkspace(bin, workspaceRoot);
    if (shadow) return { category: null, reason: `the workspace contains ${shadow}, which would run instead of ${bin}` };
  }
  if (bin === 'git') {
    const [sub, ...rest] = args;
    const plain = gitConfigIsPlain(workspaceRoot);
    if (!plain.ok) return { category: null, reason: plain.reason! };
    if (sub === 'status' && rest.every((a) => ['--short', '-s', '--porcelain', '-b', '--branch'].includes(a))) return { category: 'workspace_read_commands', detail: 'git status' };
    if (sub === 'diff' && rest.every((a) => ['--stat', '--cached', '--staged', '--name-only', '--name-status'].includes(a) || GIT_REV.test(a))) return { category: 'workspace_read_commands', detail: 'git diff' };
    if (sub === 'log' && rest.every((a) => ['--oneline', '--stat'].includes(a) || /^-n?\d{1,3}$/.test(a) || /^--max-count=\d{1,3}$/.test(a))) return { category: 'workspace_read_commands', detail: 'git log' };
    if (sub === 'show' && rest.every((a) => ['--stat', '--name-only'].includes(a) || GIT_REV.test(a))) return { category: 'workspace_read_commands', detail: 'git show' };
    if (sub === 'add' || sub === 'commit') {
      if (sub === 'add' && rest.length > 0 && rest.every((a) => a === '-A' || a === '--all' || (!a.startsWith('-') && staysInside(a)))) return { category: 'workspace_git_commit', detail: 'git add' };
      if (sub === 'commit' && rest.length === 2 && rest[0] === '-m' && rest[1].trim()) return { category: 'workspace_git_commit', detail: 'git commit -m' };
    }
    return { category: null, reason: `git ${sub ?? ''} with these arguments is not covered` };
  }
  if (bin === 'npm') {
    const script = args[0] === 'test' && args.length === 1 ? 'test' : args[0] === 'run' && args.length === 2 ? args[1] : null;
    if (!script || !(VALIDATION_SCRIPTS as readonly string[]).includes(script)) return { category: null, reason: 'only npm test or npm run test/lint/typecheck/build/compile without extra arguments is covered' };
    const pinned = pins.npmScripts?.[script];
    if (!pinned) return { category: null, reason: `the '${script}' script was not pinned when this authorization was granted` };
    if (scriptChainDigest(readPackageScripts(workspaceRoot), script) !== pinned) return { category: null, reason: `package.json '${script}' (or its pre/post script) changed since this authorization was granted` };
    const above = dependenciesAboveWorkspace(workspaceRoot);
    if (above) return { category: null, reason: `${above} is outside the pinned workspace, so '${script}' could run dependencies nobody checked` };
    if (!pins.workspaceDigest || workspaceDigest(workspaceRoot) !== pins.workspaceDigest) return { category: null, reason: `workspace files changed since this authorization was granted (installed dependencies included), or can no longer be verified, so '${script}' would run code you have not seen` };
    return { category: 'workspace_validation', detail: `npm ${script === 'test' ? 'test' : `run ${script}`}` };
  }
  return { category: null, reason: `'${exe}' is not a covered command` };
}

/**
 * Plain words for what Auto never covers. Each phrase stands for a rule in `alwaysEscalateReason` below (the tests
 * check that Core really escalates an example of each), so the assistant can state them without improvising.
 */
export const ALWAYS_ASKS_PHRASES: readonly string[] = [
  'sending email or any other message (WhatsApp, SMS, calls)',
  'purchases, payments and contracts',
  'deleting, removing or uninstalling anything',
  'writing or editing files',
  'calendar changes',
  'network, install and destructive commands (git push/pull/fetch/clone, npm or pip install, curl, wget)',
];

/** Short names for the categories, for one line of the prompt. Typed so a new category cannot be left out. */
const CATEGORY_SHORT_NAMES: Record<AuthorizationCategory, string> = {
  folder_auto: 'everything inside an Auto folder',
  read_pc: 'read-only search of this PC',
  full_access: 'ordinary work anywhere on this PC (Full Access)',
  mission_files: 'file work inside a mission\'s own folder',
  workspace_read_commands: 'read-only workspace commands',
  workspace_validation: 'the pinned validation scripts',
  workspace_git_commit: 'git add/commit in the workspace',
  workspace_inspect_page: 'inspecting a workspace HTML page',
  web_research_public: 'public web searches',
  public_web_read: 'reading public web pages',
  read_user_folders: 'read-only access to your Documents, Downloads and Desktop',
  desktop_test_window: 'clicking and typing in one dedicated test window',
};

export interface PermissionPromptState {
  mode: PermissionMode;
  /** Active standing authorizations frozen on this turn (empty unless Auto). */
  authorizations: Array<{ categories: string[]; expiresAt: string; workspaceRoot?: string | null }>;
  /** Build 262: Auto folders and "search this PC" frozen on this turn. */
  autoFolders?: string[];
  readPc?: boolean;
  /** Full Access is on and this turn may use it. */
  fullAccess?: boolean;
}

/** The mode this turn was frozen with and the authorizations it carries that are still active. */
export function permissionPromptState(db: CoreDatabase, attemptIds: Array<string | null | undefined>, nowMs = Date.now(), localModelTurn = false): PermissionPromptState {
  const frozen = frozenPermissionFor(db, attemptIds);
  // Only present when in force, so a turn without them looks exactly as before.
  const autoFolders = activeFolderAutoGrants(db, nowMs).filter((g) => frozen.folderAutoIds?.includes(g.id) && g.folder).map((g) => g.folder!);
  const readPc = activeReadPcGrants(db, nowMs).some((g) => frozen.readPcIds?.includes(g.id));
  const scoped = { ...(autoFolders.length ? { autoFolders } : {}), ...(readPc ? { readPc: true } : {}), ...(fullAccessGrantFor(db, attemptIds, localModelTurn, nowMs) ? { fullAccess: true } : {}) };
  if (frozen.mode !== 'auto') return { mode: frozen.mode, authorizations: [], ...scoped };
  const authorizations: PermissionPromptState['authorizations'] = [];
  for (const id of frozen.authorizationIds) {
    try {
      const auth = getStandingAuthorization(db, id);
      if (isActive(auth, nowMs)) authorizations.push({ categories: auth.categories, expiresAt: auth.expiresAt, workspaceRoot: auth.workspaceRoot });
    } catch {
      // A grant that no longer exists covers nothing.
    }
  }
  return { mode: 'auto', authorizations, ...scoped };
}

const FULL_ACCESS_PROMPT_LINE = 'FULL ACCESS is on (the user switched it on): do ordinary work without asking first. No card for: creating, changing, moving and copying files in ordinary folders on any drive (full paths work), searching and reading this PC, plain project commands in the selected folder (npm test, npm run x, node or python with a script file, pytest, git add and commit; join them with &&, pick a subfolder with workspacePath instead of cd, no redirects), opening apps and public websites, web searches, looking at the screen, and making documents, images, videos and 3D. Still a card: deleting, sending or posting anything, payments, calendar, signing in, installing programs or models, git push/pull, Windows settings, stopping programs, system and app-data folders, cloud models. Just call the tool; Core decides and shows a card when one is needed.';

/** One prompt line for Auto folders and "search this PC", or ''. */
function folderScopedPromptLine(current: PermissionPromptState, workspace?: string | null): string {
  const parts: string[] = [];
  if (current.fullAccess) parts.push(FULL_ACCESS_PROMPT_LINE);
  // Build 310: in the brief form only the Auto folders around the selected folder are listed (enforcement is in code either way); the full form lists all.
  const folders = workspace === undefined ? current.autoFolders : (current.autoFolders ?? []).filter((f) => !!workspace && (underPath(workspace, f) || underPath(f, workspace)));
  if (folders?.length) parts.push(`Auto folders (the user set these; inside them you may create, change, move, copy files and run commands without a card; installs, network commands, permanent deletes, sending and anything outside the folder still ask): ${folders.join('; ')}.`);
  if (current.readPc) parts.push('"Search this PC" is on: read-only search and reading anywhere on this PC except Windows, program, app-data and other people\'s folders needs no card.');
  return parts.length ? `\n${parts.join('\n')}` : '';
}

/** A message about approvals or modes ("we need an auto mode where I don't approve every time"). */
export function asksAboutPermissions(text: string): boolean {
  return /\b(?:auto(?:matic(?:ally)?)?|approv\w*|permissions?|modes?|plan only|ask(?:ing)? (?:me|first|every)|stop asking|every time|allow(?:ed|ing)?|authori[sz]\w*|grants?|revok\w*)\b/i.test(String(text ?? ''));
}

/**
 * The product facts the assistant needs when the user asks about approvals or an "auto mode": the three modes, what
 * Auto can cover, its limits, what always asks, where the switch is, and what is in force for this message. Built from
 * the constants Core enforces, so the answer is product truth rather than an improvised policy. With `brief`, one
 * line: the mode in force and that the others exist (the full facts cost ~350 tokens on every turn).
 */
export function permissionModesPromptSection(current: PermissionPromptState, formatTime: (iso: string) => string = (iso) => iso, options: { brief?: boolean; workspace?: string | null } = {}): string {
  if (options.brief && current.mode === 'ask') {
    return 'PERMISSION MODE: Ask permission (every protected action waits for the user\'s approval card). Other modes: Auto and Plan only; only the user switches them (permission menu next to the model menu); never invent other modes or rules.' + folderScopedPromptLine(current, options.brief ? (options.workspace ?? null) : undefined);
  }
  const categories = Object.values(AUTHORIZATION_CATEGORIES).map((text) => `"${text}"`).join('; ');
  const short = (c: string) => CATEGORY_SHORT_NAMES[c as AuthorizationCategory] ?? c;
  let now: string;
  if (current.mode === 'plan') now = 'Plan only.';
  else if (current.mode === 'ask') now = 'Ask permission.';
  else if (current.authorizations.length === 0) now = 'Auto, but nothing is granted, so everything still asks.';
  else {
    now = `Auto, covering ${current.authorizations.map((a) => `${a.categories.map(short).join(', ')}${a.workspaceRoot ? ` in ${a.workspaceRoot}` : ''} until ${formatTime(a.expiresAt)}`).join('; ')}. Everything else asks.`;
  }
  return `PANDESH PERMISSION MODES (product facts; use them for any question about approvals or an "auto mode", never improvise):
- Every conversation has one of three modes. Only the user switches it, with the permission menu next to the model menu at the message box (v2 and Classic interface). You cannot switch it, and never claim you did.
- Ask permission (the default): anything that changes something, goes online or leaves this PC waits for the user's approval card.
- Auto (governed): the user ticks what may run without a card in this conversation, for 1, 8 or 24 hours (never longer than ${MAX_AUTHORIZATION_MINUTES / 60} hours). Only these can be ticked: ${categories}. The workspace ones need a selected workspace folder and apply only inside it. The user can revoke Auto at any time (Revoke, or switch back to Ask), and it ends by itself when it expires. A change applies from the next message; a running task keeps the mode it started with.
- Even in Auto these always ask: ${ALWAYS_ASKS_PHRASES.join('; ')}; and anything that was not ticked.
- Plan only: Pandesh researches and plans; nothing is created, changed, sent or run.
- A read-only folder is a separate setting, not a mode: the user allowed reading there and nothing else. Only the folder menu next to the message box changes it ("Allow writing"). Auto does not; never suggest Auto, or any mode, for a read-only folder.
- This conversation, for this message: ${now}
- A folder can also be set to Auto by the user (folder menu next to the message box, until they turn it off): inside it, files and commands need no card; installs, network commands, permanent deletes, sending and anything outside it still ask. "Search this PC" (Settings) lets read-only searches run anywhere except Windows, program, app-data and other people's folders.
- When the user wants fewer approvals ("auto mode", "stop asking me every time"), explain Auto and Auto folders with these facts and say where the switches are. "Full Access" (the permission menu, or Settings) goes further: ordinary work on this PC without cards, for messages the user types or says themselves on a local model, until they turn it off; deleting, sending, paying, installing programs, Windows settings and cloud models still ask. There are no other modes or settings for this.${folderScopedPromptLine(current)}`;
}

/** Actions that always need the human, whatever the mode or authorization says (requirement: explicit approval). */
export function alwaysEscalateReason(toolName: string, args: Record<string, unknown>): string | null {
  const name = toolName.toLowerCase();
  if (/^gmail_(send|apply|undo|create_draft|create_task|task_next)/.test(name) || /send|email|whatsapp|sms|phone/.test(name)) return 'outbound messages always need your explicit approval';
  if (/purchase|payment|checkout|order|pay_|transfer|invoice|contract|subscribe/.test(name)) return 'purchases, payments and contracts always need your explicit approval';
  if (/delete|trash|remove|kill|terminate|stop_service|uninstall|format/.test(name)) return 'destructive operations always need your explicit approval';
  if (/^(propose_file_change|propose_text_edit|write_file|authorize_mission|print_test_page|print_file|delegate_to_opencode)$/.test(name)) return `${toolName} always needs your explicit approval (or a frozen mission envelope)`;
  // Owner rule "ask before cloud": sending a story and its repository to a cloud worker is never covered by Auto.
  if (name === 'dev_stories_cloud_dispatch') return 'starting a cloud worker always needs your explicit approval';
  if (/^calendar_/.test(name) && !/^calendar_(list|get|search|find)/.test(name)) return 'calendar changes always need your explicit approval';
  if (args.alwaysAsk === true) return 'destructive operations always need your explicit approval';
  const command = typeof args.command === 'string' ? args.command : '';
  if (command && /\b(git\s+(push|remote|fetch|pull|clone|reset|clean|checkout|rebase)|npm\s+(publish|install|i|ci|uninstall)|pip\s+install|curl|wget|invoke-webrequest|rm\s|del\s|rmdir|format|shutdown)\b/i.test(command)) {
    return 'network, install and destructive commands always need your explicit approval';
  }
  return null;
}

export interface PermissionDecision {
  decision: 'auto_authorize' | 'review' | 'deny';
  reason: string;
  mode: PermissionMode;
  authorizationId?: string;
  category?: AuthorizationCategory;
  /**
   * Build 334: set when this automatic approval relies on the confined runner. The command MUST then run confined, inside
   * this folder (which gets the Low label), or not run in a plain shell at all: the spawn site asks the person instead.
   */
  confinedFolder?: string;
  /** Full Access: the exact files this approval is about (scripts, lock files). If one changes before it runs, the approval does not stand. */
  boundFiles?: BoundFile[];
}

/** Public web reads without a card: only on a model on this PC, and not when PANDESH_ASK_WEB_READS=1 brings the cards back. */
export function publicWebReadsOpen(localModelTurn: boolean | undefined): boolean {
  return localModelTurn === true && process.env.PANDESH_ASK_WEB_READS !== '1';
}

/** Whether two decisions authorize the same thing: used right before running, after anything that took time. */
export function sameAuthority(a: PermissionDecision, b: PermissionDecision): boolean {
  const files = (d: PermissionDecision) => JSON.stringify((d.boundFiles ?? []).map((f) => [f.path.toLowerCase(), f.sha256]).sort());
  return b.decision === 'auto_authorize' && a.authorizationId === b.authorizationId && a.category === b.category && a.confinedFolder === b.confinedFolder && files(a) === files(b);
}

/**
 * The one decision for a protected action. `mutating` is the caller's own deterministic classification (dispatch risk
 * or the chat tool table); unknown actions must be passed as mutating.
 */
export function decidePermission(db: CoreDatabase, input: {
  attemptIds: Array<string | null | undefined>;
  toolName: string;
  arguments: Record<string, unknown>;
  mutating: boolean;
  workspaceRoot?: string | null;
  nowMs?: number;
  /** Build 334: `false` decides as if the confined runner did not exist (the spawn site could not confine this command). */
  confinedRunner?: boolean;
  /** Core-owned: the turn runs on a model on this PC. Full Access needs it; anything but true counts as not local. */
  localModelTurn?: boolean;
  /** Core-owned facts for reading the public web without a card (publicWebRead.ts). Absent: the web asks. */
  publicWeb?: PublicWebFacts | null;
  /** Core-owned: what is in force right now, for an action a person starts in the window without a turn (nothing was frozen for it). */
  permissionNow?: FrozenPermission;
}): PermissionDecision {
  const permission = input.permissionNow ?? frozenPermissionFor(db, input.attemptIds);
  const mode = permission.mode;
  // A read-only folder refuses before any mode is applied: not even an Auto authorization can change it.
  if (input.mutating && frozenWorkspaceAccess(db, input.attemptIds) === 'read') {
    const refusal = readOnlyWorkspaceRefusal(input.toolName, input.arguments, input.workspaceRoot ?? null);
    if (refusal) return { decision: 'deny', mode, reason: refusal };
  }
  if (mode === 'plan' && input.mutating) return { decision: 'deny', mode, reason: `Plan Only: ${input.toolName} would change something, so it was not done. Nothing was changed.` };
  // Owner 2026-12-20: reading the public web never asks, in any mode, on a model on this PC.
  if (input.publicWeb && publicWebReadsOpen(input.localModelTurn)) {
    const web = publicWebVerdict(input.toolName, input.arguments, input.publicWeb);
    if (web.covered) return { decision: 'auto_authorize', mode, authorizationId: PUBLIC_WEB_AUTHORIZATION_ID, category: PUBLIC_WEB_CATEGORY, reason: `Reading the public web needs no card: ${web.detail}` };
  }
  if (mode === 'plan') return { decision: 'review', mode, reason: 'Plan Only allows read-only work under its usual consent' };
  // Build 262: an Auto folder or "search this PC" (person's choice, frozen at turn start) covers its own scope in Ask or Auto.
  const scoped = decideFolderScoped(db, permission, input, input.nowMs ?? Date.now());
  if (scoped) return scoped;
  // Build 333: a mission's one approval for file work in its own folder (never a command), in Ask or Auto.
  const missionFiles = decideMissionFiles(db, permission, input, input.nowMs ?? Date.now());
  if (missionFiles) return missionFiles;
  // Full Access: the owner's one switch for ordinary work on this PC. Everything it does not name asks as before.
  const fullAccess = fullAccessGrantFor(db, input.attemptIds, input.localModelTurn, input.nowMs ?? Date.now(), input.permissionNow);
  if (fullAccess) {
    const verdict = fullAccessVerdict({ toolName: input.toolName, arguments: input.arguments, workspaceRoot: input.workspaceRoot ?? null, confinedReady: permission.confinedRunner === true && input.confinedRunner !== false });
    if (verdict.covered) {
      return {
        decision: 'auto_authorize', mode, authorizationId: fullAccess.id, category: FULL_ACCESS_CATEGORY,
        ...(verdict.confinedFolder ? { confinedFolder: verdict.confinedFolder } : {}), ...(verdict.boundFiles?.length ? { boundFiles: verdict.boundFiles } : {}),
        reason: `Full Access (${fullAccess.id}), which the person set until they turn it off: ${verdict.detail}`,
      };
    }
    if (mode !== 'auto') return { decision: 'review', mode, reason: `Full Access does not cover this: ${verdict.reason}` };
  }
  if (mode !== 'auto') return { decision: 'review', mode, reason: 'Ask mode: this needs your approval' };
  const escalate = alwaysEscalateReason(input.toolName, input.arguments);
  if (escalate) return { decision: 'review', mode, reason: escalate };
  const nowMs = input.nowMs ?? Date.now();
  let lastReason = 'no standing authorization was in force when this turn started';
  for (const id of permission.authorizationIds) {
    let auth: StandingAuthorization;
    try { auth = getStandingAuthorization(db, id); } catch { continue; }
    if (auth.revokedAt) { lastReason = `standing authorization ${id} was revoked`; continue; }
    if (Date.parse(auth.expiresAt) <= nowMs) { lastReason = `standing authorization ${id} expired at ${auth.expiresAt}`; continue; }
    if (permission.conversationId && auth.conversationId !== permission.conversationId) continue;
    const match = matchAuthorization(auth, input);
    if (match.category === 'workspace_validation' && auth.workspaceRoot && pandeshWroteUnder(db, auth.workspaceRoot, auth.createdAt)) {
      lastReason = 'Pandesh wrote files in this workspace since the authorization was granted, so the scripts would run code you have not seen';
      continue;
    }
    if (match.category) {
      return { decision: 'auto_authorize', mode, authorizationId: auth.id, category: match.category, reason: `covered by standing authorization ${auth.id} (${match.category}: ${match.detail}), valid until ${auth.expiresAt}` };
    }
    lastReason = match.reason;
  }
  return { decision: 'review', mode, reason: lastReason };
}

function sameDir(a: string, b: string): boolean {
  const ca = canonicalDir(a);
  const cb = canonicalDir(b);
  return Boolean(ca && cb && ca.toLowerCase() === cb.toLowerCase());
}

function matchAuthorization(auth: StandingAuthorization, input: { toolName: string; arguments: Record<string, unknown>; workspaceRoot?: string | null }): CommandMatch {
  const has = (c: AuthorizationCategory) => auth.categories.includes(c);
  if (input.toolName === 'run_command' || input.toolName === 'run_checks') {
    // run_checks names its own working directory; run_command runs in the dispatch workspace.
    const where = input.toolName === 'run_checks' ? String(input.arguments.workingDirectory ?? '') : input.workspaceRoot;
    if (!auth.workspaceRoot || !where || !sameDir(auth.workspaceRoot, where)) return { category: null, reason: 'the command does not run in the trusted workspace' };
    if (typeof input.arguments.cwd === 'string' && !sameDir(path.resolve(auth.workspaceRoot, input.arguments.cwd), auth.workspaceRoot)) return { category: null, reason: 'the command changes directory away from the workspace root' };
    const m = classifyWorkspaceCommand(String(input.arguments.command ?? ''), auth.workspaceRoot, auth.pins);
    if (m.category && !has(m.category)) return { category: null, reason: `${m.detail} needs '${m.category}', which this authorization does not include` };
    return m;
  }
  if (input.toolName === 'inspect_page') {
    if (!has('workspace_inspect_page')) return { category: null, reason: 'page inspection is not authorized' };
    const p = String(input.arguments.path ?? '');
    if (!auth.workspaceRoot || !input.workspaceRoot || !sameDir(auth.workspaceRoot, input.workspaceRoot)) return { category: null, reason: 'the page is not in the trusted workspace' };
    if (!p || /^[a-z]+:\/\//i.test(p) || !staysInside(p) || !/\.html?$/i.test(p)) return { category: null, reason: 'only a workspace-relative .html page is covered' };
    return { category: 'workspace_inspect_page', detail: p };
  }
  if (input.toolName === 'web_research' || input.toolName === 'governed_research') {
    if (!has('web_research_public')) return { category: null, reason: 'web research is not authorized' };
    const query = String(input.arguments.query ?? '');
    const privacy = classifyPrivacy(query, 'public_research');
    if (privacy.privacy !== 'public') return { category: null, reason: `the search query may contain private data (${privacy.reasons.join(', ')})` };
    return { category: 'web_research_public', detail: 'public query' };
  }
  if (input.toolName === 'desktop_act') {
    // One dedicated test window, named in the grant; click, set_text and type only (never key presses), never any other window.
    if (!has('desktop_test_window') || !auth.pins.windowTitle) return { category: null, reason: 'desktop control is not authorized' };
    const win = String(input.arguments.window ?? '').trim();
    const action = String(input.arguments.action ?? '');
    if (win !== auth.pins.windowTitle) return { category: null, reason: 'only the dedicated test window named in the authorization is covered' };
    if (!['click', 'set_text', 'type', 'read'].includes(action)) return { category: null, reason: `${action || 'this action'} is not covered by the test-window authorization` };
    return { category: 'desktop_test_window', detail: `${action} in ${win}` };
  }
  if (input.toolName === 'household_scan_obligations') {
    // Reads files in the owner's own folders and writes only Pandesh's own "proposed" records; mail is never covered.
    if (!has('read_user_folders')) return { category: null, reason: 'reading your own folders is not authorized' };
    const sources = Array.isArray(input.arguments.sources) ? input.arguments.sources.map(String) : [];
    if (sources.length > 0) return { category: null, reason: 'scanning mail is not covered by a folder authorization' };
    const folders = Array.isArray(input.arguments.folders) ? input.arguments.folders.map(String) : [];
    const outside = rootsOutsideUserFolders(folders);
    if (outside) return { category: null, reason: outside };
    return { category: 'read_user_folders', detail: 'a scan of your own Documents, Downloads or Desktop' };
  }
  if (input.toolName === 'request_search_permission') {
    if (!has('read_user_folders')) return { category: null, reason: 'reading your own folders is not authorized' };
    const roots = Array.isArray(input.arguments.proposedRoots) ? input.arguments.proposedRoots.map(String) : [];
    const outside = rootsOutsideUserFolders(roots);
    if (outside) return { category: null, reason: outside };
    return { category: 'read_user_folders', detail: 'your own Documents, Downloads or Desktop' };
  }
  return { category: null, reason: `${input.toolName} is not covered by any standing authorization` };
}

/** The folders read_user_folders covers: the signed-in user's own Documents, Downloads and Desktop (their real locations). */
export const USER_FOLDER_NAMES = ['Documents', 'Downloads', 'Desktop'] as const;

function realOrNull(p: string): string | null {
  try { return fs.realpathSync.native(p); } catch { return null; }
}

/**
 * Null when every root is one of the user's own Documents/Downloads/Desktop folders or inside one (judged on real paths, so a
 * junction or symbolic link that leaves them is outside); otherwise the reason the first root is not covered. Fail-closed:
 * a root that does not exist, a relative path, the home folder itself, another user's folder or AppData are all refused.
 */
export function rootsOutsideUserFolders(roots: string[], home: string = os.homedir()): string | null {
  if (roots.length === 0) return 'no folder was named';
  const bases = USER_FOLDER_NAMES.map((n) => realOrNull(path.join(home, n))).filter((b): b is string => Boolean(b));
  if (bases.length === 0) return 'your Documents, Downloads and Desktop folders could not be found';
  for (const root of roots) {
    if (!path.isAbsolute(root)) return 'a folder was not given as a full path';
    const real = realOrNull(root);
    if (!real) return 'a folder does not exist or cannot be resolved';
    const inside = bases.some((b) => {
      const rel = path.relative(b, real);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
    if (!inside) return 'only your own Documents, Downloads and Desktop are covered, not ' + path.basename(real);
  }
  return null;
}

/** Chat tools that only read (some still ask their own consent, e.g. web access). Anything not listed is a mutation. */
export const CHAT_READ_TOOLS: ReadonlySet<string> = new Set([
  'recall_execution', 'recall_conversation', 'personal_overview', 'search_second_brain', 'search_chats', 'find_anywhere', 'list_tasks',
  'get_system_info', 'list_system_drives', 'request_search_permission', 'find_project_roots', 'search_files', 'search_content', 'find_files', 'resolve_time',
  'dev_stories_status', 'list_reminders', 'list_commitments', 'list_scheduled_tasks', 'get_briefing_data', 'web_research', 'agent_reach',
  'find_duplicate_files', 'file_hash', 'list_directory', 'get_project_context', 'read_file', 'search_recent_projects', 'list_printers',
  'wish_status', 'calculate', 'money_calculator', 'get_route',
  // Reads what Windows lists as installed; opens a place in the Pandesh window (changes nothing, stops nothing).
  'find_installed_app', 'installed_programs', 'navigate_to',
  // Reads Core's own task and tool records.
  'activity_report',
  // Classified 2026-12-19 (core/test/chatToolClassification.test.ts): each only reads or looks up, none changes anything.
  // request_tools only widens which tool definitions are offered; open_in_my_browser shows an item the owner asked to see.
  'request_tools', 'open_in_my_browser', 'read_skill', 'find_skill', 'assess_skill_candidate', 'provider_readiness',
  'software_updates', 'listening_ports', 'recall_decisions', 'list_projects',
  // Only looks at a command this conversation started.
  'command_status',
  // A copy of a mail's PDF or picture in Pandesh's own folder, for the person to look at.
  'gmail_show_attachment',
]);
/** Pandesh's own record of what this turn did; it changes nothing outside the turn. */
export const CHAT_BOOKKEEPING_TOOLS: ReadonlySet<string> = new Set(['update_task_outcome', 'update_plan']);

/**
 * Plan Only's view of one chat tool call. `bridgeReadOnly` lists bridge tools (connectors, memory, capabilities) whose
 * own registry classifies them read-only. Unknown tools are mutations: fail closed.
 */
export function classifyChatToolCall(toolName: string, args: Record<string, unknown>, bridgeReadOnly: ReadonlySet<string>, workspaceRoot: string | null): 'read' | 'mutating' {
  if (CHAT_READ_TOOLS.has(toolName) || CHAT_BOOKKEEPING_TOOLS.has(toolName) || bridgeReadOnly.has(toolName)) return 'read';
  if (toolName === 'run_checks') {
    const dir = typeof args.workspacePath === 'string' && args.workspacePath ? args.workspacePath : workspaceRoot;
    if (!dir) return 'mutating';
    return isWorkspaceReadCommand(String(args.command ?? ''), dir) ? 'read' : 'mutating';
  }
  return 'mutating';
}

/**
 * Whether a command only reads inside the folder (B-17): either one of the exact strict forms above (dir, git status/diff/log/show,
 * with their config and hook checks), or an ordinary read-only program from the shared read-only list in mutationPolicy
 * (every segment, every argument: no redirect, no write flag, no pipe into a writer). The wider path never covers git (git can run
 * programs the repository configures; only the strict form checks that), a program a file in the folder would shadow
 * (cmd.exe runs ./cat.exe before the real one), or an argument that leaves the folder (reading a file elsewhere is not "in this folder").
 */
export function isWorkspaceReadCommand(command: string, dir: string): boolean {
  // cmd /c type "D:\\work\\a.md": one file, one word, nothing cmd.exe would act on.
  const shown = /^\s*cmd(?:\.exe)?\s+\/c\s+type\s+"([a-z]:[\\/][^"&|<>^%*?\r\n]+)"\s*$/i.exec(command)?.[1];
  if (shown) return !shown.split(/[\\/]/).includes('..') && insideDir(shown, dir) && !isCredentialFilePath(shown) && !shadowedInWorkspace('cmd', dir);
  if (classifyWorkspaceCommand(command, dir, {}).category === 'workspace_read_commands') return true;
  if (!shadowedInWorkspace('powershell', dir) && !shadowedInWorkspace('pwsh', dir) && onlyReadsWithPowerShell(command, dir, isCredentialFilePath)) return true;
  if (!isNonMutatingShellCommand(command)) return false;
  const segments = command.replace(/\d?>&\d/g, ' ').split(/[;|&\n]/).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return false;
  return segments.every((segment) => {
    const parts = segment.split(/\s+/);
    const program = parts[0].replace(/^["']|["']$/g, '').replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
    if (program === 'git' || shadowedInWorkspace(program, dir)) return false;
    return parts.slice(1).every((raw) => {
      const arg = raw.replace(/^["']|["']$/g, '');
      if (!arg || arg.startsWith('-') || /^\/[a-z]$/i.test(arg)) return true; // an option, not a path
      return !/%/.test(arg) && staysInside(arg);
    });
  });
}

/** Approval cards that only ask consent for read-only access or a public lookup; Plan Only keeps them as cards. */
export const READ_ONLY_CONSENT_TOOLS: ReadonlySet<string> = new Set(['request_search_permission', 'web_research', 'agent_reach']);

/**
 * Safety net for every approval site: in a Plan Only turn a mutation or delivery approval is recorded as already
 * rejected by Core, so no client can approve it. Returns the rejection to apply, or null.
 */
export function planOnlyApprovalVeto(db: CoreDatabase, input: { attemptId: string; kind: string; summary: Record<string, unknown> }): { reason: string } | null {
  if (input.kind !== 'mutation' && input.kind !== 'delivery') return null;
  if (READ_ONLY_CONSENT_TOOLS.has(String(input.summary.toolName ?? ''))) return null;
  const scope = typeof input.summary.scopeIdentity === 'string' ? input.summary.scopeIdentity : null;
  if (frozenPermissionFor(db, [scope, input.attemptId]).mode !== 'plan') return null;
  return { reason: `Plan Only: ${String(input.summary.toolName ?? input.kind)} would change something, so it was not done. Nothing was changed.` };
}

// ------------------------------------------------------------------ the workspace folder's access level

/**
 * How far the person let Pandesh into the selected folder, chosen when the folder became the workspace:
 *  - `read`:       open, list and search the files there. Nothing is written and no program is run, whatever the mode
 *                  or a standing authorization says (plain read commands such as dir and git status still run).
 *  - `read_write`: Pandesh may also ask to create and change files and run programs; each still needs the person's
 *                  approval card, or an authorization they granted.
 * The desktop sends it with every request that has a workspace, and Core freezes it with the request like the mode, so
 * a later change never alters a running turn. A request without it (older clients, routines) keeps today's behaviour.
 */
export type WorkspaceAccess = 'read' | 'read_write';
export const READ_ONLY_WORKSPACE_ACTOR = 'core:workspace_access:read_only';

/** Tools that create or change files, or run programs, in a folder. A read-only workspace refuses all of them. */
export const WORKSPACE_CHANGE_TOOLS: ReadonlySet<string> = new Set([
  'write_file', 'move_file', 'copy_file', 'delete_file', 'pdf_merge', 'pdf_extract_pages', 'pdf_annotate', 'propose_file_change', 'propose_text_edit', 'authorize_mission', 'run_command', 'run_checks',
  'workspace_validation', 'delegate_to_opencode', 'delegate_to_coding_agent', 'file_modification', 'picture_remove_background', 'picture_change',
]);

/**
 * The narrowest access frozen on any of these attempts: one layer that is read-only makes the action read-only.
 * Attempts without the key (older requests, routines, unknown ids) are read and write, as before.
 */
export function frozenWorkspaceAccess(db: CoreDatabase, attemptIds: Array<string | null | undefined>): WorkspaceAccess {
  for (const id of attemptIds) {
    if (!id) continue;
    try {
      if ((getAttemptContext(db, id).approvalPolicy as Record<string, unknown> | undefined)?.workspaceAccess === 'read') return 'read';
    } catch (err) {
      // No frozen context for this identity (e.g. a capability anchor): keep looking.
      // Build 326: a context that exists but cannot be read is not "no context": answer read-only so a read-only folder is never lost.
      if (!isContextMissing(err)) {
        console.error(`[permissionModes] workspace access unreadable for attempt ${id}; treating it as read-only: ${err instanceof Error ? err.message : String(err)}`);
        return 'read';
      }
    }
  }
  return 'read_write';
}

/**
 * Why this call may not run while the workspace is read-only, or null when it may (a tool that changes no file, or a
 * plain read command such as dir or git status).
 */
export function readOnlyWorkspaceRefusal(toolName: string, args: Record<string, unknown>, workspaceRoot: string | null): string | null {
  const targetFiles = Array.isArray(args.targetFiles) ? args.targetFiles.filter((f) => typeof f === 'string' && f) : [];
  if (!WORKSPACE_CHANGE_TOOLS.has(toolName) && targetFiles.length === 0) return null;
  if (toolName === 'run_command' || toolName === 'run_checks') {
    const command = String(args.command ?? '');
    const dir = [args.workingDirectory, args.workspacePath].find((d): d is string => typeof d === 'string' && Boolean(d)) ?? workspaceRoot;
    if (command && dir && isWorkspaceReadCommand(command, dir)) return null;
    return `Read-only folder: the person let Pandesh read this folder but not change it, so ${toolName} was not run. Nothing was changed. Only the person can allow changes, from the folder menu next to the message box.`;
  }
  return `Read-only folder: the person let Pandesh read this folder but not change it, so ${toolName} was not done. Nothing was changed. Only the person can allow changes, from the folder menu next to the message box.`;
}

/**
 * Safety net for every approval site, next to Plan Only's: while the turn's workspace is read-only, an approval to
 * change files, run a program or deliver a change is recorded as already rejected by Core, so no click can approve it.
 */
export function readOnlyWorkspaceApprovalVeto(db: CoreDatabase, input: { attemptId: string; kind: string; summary: Record<string, unknown> }): { reason: string } | null {
  if (input.kind !== 'mutation' && input.kind !== 'delivery') return null;
  const toolName = String(input.summary.toolName ?? '');
  if (READ_ONLY_CONSENT_TOOLS.has(toolName)) return null;
  const scope = typeof input.summary.scopeIdentity === 'string' ? input.summary.scopeIdentity : null;
  if (frozenWorkspaceAccess(db, [scope, input.attemptId]) !== 'read') return null;
  if (input.kind === 'delivery') return { reason: 'Read-only folder: delivering a change was not done, because the person let Pandesh read this folder but not change it. Nothing was changed.' };
  const reason = readOnlyWorkspaceRefusal(toolName || input.kind, input.summary, null);
  return reason ? { reason } : null;
}

/** Records that Core, not a person, authorized an action, with everything needed to audit why. */
export function recordPermissionDecision(db: CoreDatabase, input: { attemptId: string; toolName: string; arguments: Record<string, unknown>; decision: PermissionDecision; approvalId?: string | null }): void {
  recordRuntimeEvent(db, {
    domain: 'attempt',
    entityId: input.attemptId,
    eventType: input.decision.decision === 'auto_authorize' ? 'permission_auto_authorized' : input.decision.decision === 'deny' ? 'permission_mode_blocked' : 'permission_review_required',
    actor: input.decision.decision === 'deny' ? (input.decision.reason.startsWith('Read-only folder') ? READ_ONLY_WORKSPACE_ACTOR : PLAN_ONLY_ACTOR) : STANDING_AUTHORIZATION_ACTOR,
    metadata: {
      toolName: input.toolName,
      argumentsDigest: sha256(JSON.stringify(input.arguments ?? {})).slice(0, 32),
      mode: input.decision.mode,
      authorizationId: input.decision.authorizationId ?? null,
      category: input.decision.category ?? null,
      reason: input.decision.reason,
      approvalId: input.approvalId ?? null,
    },
  });
}
