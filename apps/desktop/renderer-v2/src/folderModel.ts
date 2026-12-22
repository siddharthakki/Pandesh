/**
 * What the v2 window says about the workspace folder: the chip under the message box, its menu, and the card that asks
 * before a folder becomes the workspace. Pure functions over the host snapshot, shared by FolderControl and the tests.
 * The host checks and stores the choice (apps/desktop/src/host/workspaceAccess.ts); Core enforces a read-only folder.
 */

export type WorkspaceAccess = 'read' | 'read_write';

export interface WorkspaceView {
  folder: string;
  access: WorkspaceAccess;
  grantedAt: string | null;
  source: 'picker' | 'chat' | 'recent' | 'earlier_build';
}
export interface RecentWorkspace { folder: string; access: WorkspaceAccess; lastUsedAt: string }
export interface FolderCheck {
  folder: string;
  state: 'ok' | 'missing' | 'not_a_folder' | 'refused' | 'unreadable';
  reason?: string;
  warning?: string;
  /** Why Auto would refuse this folder (a whole drive, the user folder, a system folder). */
  autoRefusal?: string;
  readable: boolean;
  writable: boolean;
}
export interface FolderMention { folder: string; spelled: string; check: FolderCheck; rememberedAccess: WorkspaceAccess | null; needsWrite?: boolean }

/** A folder waiting for the person's answer: from the menu (no message) or named in a message that is held until then. */
export interface FolderProposal {
  folder: string;
  check: FolderCheck;
  source: 'picker' | 'chat' | 'recent';
  /** The held message (chat only): sent after the answer, or put back in the message box on Cancel. */
  message?: string;
  voiceTurnId?: string;
  read: boolean;
  write: boolean;
  /** "Work in this folder without asking each time (Auto)": ticked by default; it only takes effect with Write. */
  auto: boolean;
  /** The held message asks to create or change files: Write starts ticked and the card says why. */
  needsWrite?: boolean;
}

/** The last part of a path ("site-builder"), or the drive for a drive root ("D:"). */
export function folderName(folder: string): string {
  const trimmed = String(folder ?? '').replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : trimmed || folder;
}

export const ACCESS_LABEL: Record<WorkspaceAccess, string> = { read: 'Read only', read_write: 'Read and write' };

export function accessSentence(access: WorkspaceAccess): string {
  return access === 'read'
    ? 'Pandesh can open, list and search the files here. It does not change anything or run programs here.'
    : 'Pandesh can read the files here and ask to change them. Each change is shown to you for approval first.';
}

/** Build 262: whether the workspace folder is set to Auto (Core holds the grant; compared on the folder path). */
export function isAutoFolder(workspace: WorkspaceView | null | undefined, autoFolders: Array<{ folder: string }> | null | undefined): boolean {
  if (!workspace || workspace.access === 'read') return false;
  const key = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
  return (autoFolders ?? []).some((g) => key(g.folder) === key(workspace.folder));
}

export const AUTO_FOLDER_SENTENCE = 'Pandesh creates, changes, moves and copies files and runs commands here without asking. Installs into this project (npm packages, its own Python environment) are included. Global installs, network commands, permanent deletes, sending, and anything outside this folder still ask. Everything is logged. To let Windows hold commands inside the folder, Pandesh marks it with a Low integrity label; if Windows refuses, Pandesh asks for each command instead.';

/** The chip under the message box: the folder's name, and whether it is read-only or Auto. */
export function folderChip(workspace: WorkspaceView | null | undefined, auto = false): { label: string; title: string; readOnly: boolean; auto: boolean } {
  if (!workspace) return { label: 'No folder', title: 'No workspace folder: Pandesh can chat, but cannot open your files. Choose a folder.', readOnly: false, auto: false };
  const readOnly = workspace.access === 'read';
  const isAuto = auto && !readOnly;
  return {
    label: readOnly ? `${folderName(workspace.folder)} · read only` : isAuto ? `Auto · ${folderName(workspace.folder)}` : folderName(workspace.folder),
    title: `Workspace: ${workspace.folder} (${isAuto ? 'Auto: no approval cards inside this folder' : ACCESS_LABEL[workspace.access].toLowerCase()}). Click to change.`,
    readOnly,
    auto: isAuto,
  };
}

/** One line about where the current access came from, when it is worth saying. */
export function grantNote(workspace: WorkspaceView | null | undefined): string | null {
  if (!workspace) return null;
  if (workspace.source === 'earlier_build') return 'Chosen in an earlier version of Pandesh, where every folder got read and write access. Choose again to decide.';
  return null;
}

/** Recent folders for the menu: newest first, without the current one. */
export function recentChoices(recent: RecentWorkspace[] | null | undefined, current: WorkspaceView | null | undefined): RecentWorkspace[] {
  const key = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
  return (recent ?? []).filter((r) => !current || key(r.folder) !== key(current.folder));
}

/**
 * The card for a folder: Read is on (a workspace needs it), Write starts as the person last chose for this folder,
 * otherwise off: Pandesh asks for the least it needs and the person adds Write.
 */
export function proposalFor(check: FolderCheck, source: FolderProposal['source'], remembered: WorkspaceAccess | null, held?: { message: string; voiceTurnId?: string; needsWrite?: boolean }): FolderProposal {
  // A message that asks to create or change files cannot be carried out read-only: Write starts ticked (when the folder
  // can be written at all) and the card says so. The person can untick it; every change is still shown for approval.
  const needsWrite = Boolean(held?.needsWrite) && check.writable;
  return {
    folder: check.folder,
    check,
    source,
    ...(held ? { message: held.message, ...(held.voiceTurnId ? { voiceTurnId: held.voiceTurnId } : {}) } : {}),
    read: true,
    write: remembered === 'read_write' || needsWrite,
    auto: true,
    ...(needsWrite ? { needsWrite: true } : {}),
  };
}

/** What the card's buttons say: the main one sends the held message too; the second sends it without the folder. */
export function proposalActions(p: FolderProposal): { use: string; skip: string | null; cancel: string } {
  const usable = p.check.state === 'ok';
  if (p.message) return { use: usable ? 'Use this folder and send' : '', skip: 'Send without it', cancel: 'Edit message' };
  return { use: usable ? 'Use this folder' : '', skip: null, cancel: usable ? 'Cancel' : 'OK' };
}

export const AUTO_CHECKBOX_LABEL = 'Let Pandesh work in this folder without asking each time (Auto)';

/** The Auto checkbox on the folder card: ticked by default; off and explained when Auto refuses the folder or Write is off. */
export function autoCheckbox(p: FolderProposal): { checked: boolean; disabled: boolean; note: string | null } {
  if (p.check.autoRefusal) return { checked: false, disabled: true, note: `Auto is not available here: ${p.check.autoRefusal}.` };
  if (!p.write) return { checked: p.auto, disabled: true, note: 'Auto needs Write. Tick Write to use it.' };
  return { checked: p.auto, disabled: false, note: null };
}

/** Whether confirming the card also turns Auto on. */
export function wantsAuto(p: FolderProposal): boolean {
  return p.check.state === 'ok' && p.write && p.auto && !p.check.autoRefusal;
}

/** The one-time card that offers Auto for folders already authorized for reading and writing. */
export const AUTO_MIGRATION_TITLE = 'Turn on Auto for your folders?';
export const AUTO_MIGRATION_SENTENCE = 'Pandesh may run commands and change files inside these folders without asking each time. Deleting, sending things out and system changes still ask. To let Windows hold commands inside each folder, Pandesh marks the folder with a Low integrity label; if Windows refuses, Pandesh asks for each command instead. You can turn Auto off for any folder from the folder button under the message box.';

/** Why the main button is off, or null when it may be pressed. */
export function proposalProblem(p: FolderProposal): string | null {
  if (p.check.state !== 'ok') return p.check.reason ?? 'Pandesh cannot use this folder.';
  if (!p.read) return 'Pandesh needs Read to use a folder. Untick Write instead to keep it read-only.';
  return null;
}

/**
 * Full Access already covers files in other ordinary folders, so a message that names one goes out without the "Use this folder?"
 * card and the selected folder stays. Not without a folder that may be changed, in Plan only, or on a cloud model: there the card
 * still decides something.
 */
export function folderCardNotNeeded(s: { permission?: { fullAccess?: boolean; mode?: string } | null; workspace?: { access?: string } | null; provider?: string | null; model?: string | null } | null): boolean {
  return s?.permission?.fullAccess === true && s.permission.mode !== 'plan' && s.workspace?.access === 'read_write'
    && (s.provider ?? 'ollama') === 'ollama' && !/[:-]cloud$/i.test(s.model ?? '');
}
