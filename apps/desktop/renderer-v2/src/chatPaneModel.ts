/**
 * Whether the chat's Activity pane is open (pure; tested in apps/desktop/test/chatPaneModel.test.ts).
 *
 * Owner 2026-12-18 ("permission cards are not coming in this window ... face palm"): in the narrow layout (the panda's
 * panel, capsules) the pane overlays the whole chat, and it opened by itself on any request running over 8 s - including
 * one waiting for the owner's OK - so it covered the Allow / Don't allow bar. A pending decision always wins: it never
 * opens the pane by itself, and in the narrow layout it closes the pane, even one the owner opened.
 */
export interface AsideInput {
  /** The owner opened the pane himself. */
  forcedOpen: boolean;
  /** The request has run a while (the pane may open by itself). */
  longRun: boolean;
  /** The last task did not finish (the pane may open by itself). */
  failedRun: boolean;
  /** The owner closed the pane for this task. */
  closedForThisTask: boolean;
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
  const byItself = !i.decisionPending && (i.longRun || i.failedRun) && !i.closedForThisTask;
  return i.forcedOpen || byItself;
}
