/**
 * Whether the chat's Activity pane is open (pure; tested in apps/desktop/test/chatPaneModel.test.ts).
 *
 * Conversation first: the pane is closed until the person asks for it. It never opens by itself, whatever a task does.
 *
 * Owner 2026-12-18 ("permission cards are not coming in this window ... face palm"): where the pane overlays the chat
 * (the panda's panel, capsules, a cramped window) it covered the Allow / Don't allow buttons. A pending decision always
 * wins there: the pane stays closed, even one the owner opened.
 */
export interface AsideInput {
  /** The owner opened the pane himself. */
  forcedOpen: boolean;
  /** There is anything to show. */
  hasContent: boolean;
  /** An approval for this chat is waiting. */
  decisionPending: boolean;
  /** The pane overlays the chat (panda panel, capsule, cramped window). */
  overlays: boolean;
}

export function asideOpen(i: AsideInput): boolean {
  if (!i.hasContent) return false;
  if (i.decisionPending && i.overlays) return false;
  return i.forcedOpen;
}
