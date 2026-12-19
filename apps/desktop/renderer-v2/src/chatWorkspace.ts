/** Phase 0 workspace isolation: the chat surfaces that keep their own conversation. */
export type ChatWorkspace = 'main' | 'companion' | `capsule:${string}`;

/**
 * Whether a chat in `workspace` takes the host's selected conversation from this snapshot. Only a selection its own
 * window made, said explicitly; a snapshot that does not say (an older host, a reply to another call) is not followed,
 * except by the main window before it has any conversation of its own (what was selected when the app started).
 */
export function followsSelection(selectedBy: ChatWorkspace | undefined, workspace: ChatWorkspace, hasOwn: boolean): boolean {
  if (selectedBy === workspace) return true;
  // Room #506/#507: never a selection another window made (the panda's or a capsule's chat leaked into the main window).
  return workspace === 'main' && !hasOwn && (selectedBy === undefined || selectedBy === 'main');
}

/**
 * The conversation a window shows when nothing opened one explicitly: its own remembered one; with none, a NEW chat
 * (null). Only the main window, before it has one of its own, starts on the host's selection, and only when no other
 * window made it (owner 2026-12-18: a message typed in a new window landed in another window's fresh chat).
 */
export function windowConversation(own: string | null | undefined, workspace: ChatWorkspace, selected: string | null, selectedBy: ChatWorkspace | undefined): string | null {
  if (own !== undefined) return own;
  return workspace === 'main' && (selectedBy === undefined || selectedBy === 'main') ? selected : null;
}
