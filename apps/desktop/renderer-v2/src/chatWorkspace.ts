/** Phase 0 workspace isolation: the chat surfaces that keep their own conversation. */
export type ChatWorkspace = 'main' | 'companion' | `capsule:${string}`;

/**
 * Whether a chat in `workspace` takes the host's selected conversation from this snapshot. Only a selection its own
 * window made, said explicitly; a snapshot that does not say (an older host, a reply to another call) is not followed,
 * except by the main window before it has any conversation of its own (what was selected when the app started).
 */
export function followsSelection(selectedBy: ChatWorkspace | undefined, workspace: ChatWorkspace, hasOwn: boolean): boolean {
  if (selectedBy === workspace) return true;
  return workspace === 'main' && !hasOwn;
}
