/**
 * Phase 0 (Room #400, "multiple workspace isolation"): the main window and the desktop panda's panel are two chat
 * workspaces over one Core session, which has one selected conversation and at most one running turn. Each window
 * sends the conversation it shows; this decides what the host does before the message goes in, so a message always
 * lands in the conversation its window shows, and never steers a task running in the other window's chat.
 */
export type Workspace = 'main' | 'companion' | `capsule:${string}`;

export type SubmitPlan =
  | { kind: 'send' }
  | { kind: 'select'; conversationId: string }
  | { kind: 'new' }
  | { kind: 'refuse'; message: string };

/** The chat shows it after "Not sent:", and keeps the draft. */
export const OTHER_CHAT_BUSY = 'Pandesh is working in another chat right now. Send this again when that finishes, or stop that task first.';

/**
 * `requested`: the conversation the sending window shows (null: a new chat); undefined from an older page, which keeps
 * the old behaviour (whatever is selected). `running`: the conversation of the running turn, when busy.
 */
export function planSubmit(input: { requested: string | null | undefined; selected: string | null; busy: boolean; running: string | null }): SubmitPlan {
  const { requested, selected, busy, running } = input;
  if (requested === undefined) return { kind: 'send' };
  if (busy) return requested !== null && requested === running ? { kind: 'send' } : { kind: 'refuse', message: OTHER_CHAT_BUSY };
  if (requested === selected) return { kind: 'send' };
  return requested === null ? { kind: 'new' } : { kind: 'select', conversationId: requested };
}

/** A conversation id from a page: a short plain id, or null for a new chat; anything else is treated as not sent. */
export function requestedConversation(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)) return value;
  return undefined;
}

/**
 * Which window chose the host's selected conversation, kept across restarts beside it (the host restores the selection
 * itself). Without it, a restart after the panda's last chat handed that chat to the main window (P0.5 run).
 */
export const SELECTED_BY_FILE = 'selected-workspace.json';

export function readSelectedBy(dataDir: string, read: (file: string) => string): Workspace {
  try {
    const by = (JSON.parse(read(`${dataDir}/${SELECTED_BY_FILE}`)) as { by?: unknown }).by;
    if (by === 'companion') return 'companion';
    // A task capsule (host/capsuleWindows.ts): `capsule:<id>`, the id a short lowercase token; anything else is the main window.
    if (typeof by === 'string' && /^capsule:[a-z0-9]{8,16}$/.test(by)) return by as Workspace;
    return 'main';
  } catch { return 'main'; }
}
