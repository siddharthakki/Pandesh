/**
 * Build 326: the small decisions Chat.tsx and Settings.tsx make about what is true on screen, kept pure so they can be
 * tested without a window (apps/desktop/test/uiV2ChatModel.test.ts).
 */

/** Something that belongs to the conversation it was made in (a pending "Sending…" bubble, a notice). */
export interface Scoped<T> { value: T; convId: string | null }

/**
 * What happens to a scoped item when the conversation on screen changes. It stays only while its own chat is open; the
 * one exception is a chat that had no id yet (a new chat) and has just been given one by the task that was started in it
 * (`adopt`, true when the running task's conversation is the new id): the item follows it.
 */
export function carryAcross<T>(item: Scoped<T> | null, prev: string | null, next: string | null, adopt = false): Scoped<T> | null {
  if (!item) return null;
  if (item.convId === next) return item;
  if (item.convId === null && prev === null && adopt) return { ...item, convId: next };
  return null;
}

/** The item's value only when it belongs to the chat on screen. */
export function visibleIn<T>(item: Scoped<T> | null, convId: string | null): T | null {
  return item && item.convId === convId ? item.value : null;
}

/**
 * Whether a host event ends the visible turn (clears the streamed reply and the pending bubble). A result or a stop always
 * does. An error does only when it is about the turn in progress (same attempt id) or when no turn is live; an error from
 * something else (a Core launcher outcome, a model-availability probe) must not wipe a reply that is still streaming.
 */
export function endsVisibleTurn(e: { kind: string; attemptId?: string | null }, now: { running: boolean; attemptId: string | null }): boolean {
  if (e.kind === 'result' || e.kind === 'cancelled') return true;
  if (e.kind !== 'error') return false;
  if (!now.running) return true;
  return Boolean(e.attemptId) && e.attemptId === now.attemptId;
}

/** After a failed send: put the text back in the composer only if the composer is still empty (never over newer typing). */
export function restoreAfterFailedSend(currentText: string, failedText: string): string {
  return currentText.trim() ? currentText : failedText;
}

/** The "Not sent" notice. When the text could not be put back it stays available here. */
export function notSentNotice(reason: string, failedText: string, restored: boolean): string {
  const shown = failedText.length > 400 ? `${failedText.slice(0, 400)}…` : failedText;
  return restored ? `Not sent: ${reason}` : `Not sent: ${reason} Your message was: ${shown}`;
}

/** An approval card belongs in a chat only when it is that chat's. A card with no recorded conversation is shown (as before). */
export function approvalBelongsHere(card: { conversationId?: string | null } | null | undefined, convId: string | null): boolean {
  if (!card) return false;
  if (!card.conversationId) return true;
  return card.conversationId === convId;
}

/**
 * The one line shown when a card that was on screen in this chat is gone and the person did not answer it here (it expired,
 * was replaced, was answered somewhere else, or its task stopped).
 */
export function cardGoneNotice(last: { approvalId: string; convId: string | null } | null, currentApprovalId: string | null, convId: string | null, decidedHere: ReadonlySet<string>): string | null {
  if (!last || last.convId !== convId) return null;
  if (currentApprovalId === last.approvalId) return null;
  if (decidedHere.has(last.approvalId)) return null;
  return 'That approval request is no longer waiting (it expired, was replaced, was answered somewhere else, or its task stopped).';
}

/**
 * Core's connection state in plain words, for "Pandesh Core is …" (Chat) and the Core line of the Health card (Settings).
 * Every state has an entry; a state this build does not know gets a safe default instead of its raw name.
 */
const CORE_STATE_WORDS: Record<string, string> = {
  starting: 'starting',
  connected: 'connected',
  ready: 'connected',
  reconnecting: 'reconnecting',
  disconnected: 'not connected',
  unavailable: 'not answering',
  authentication_failed: 'refusing this window (sign-in failed)',
  incompatible: 'a different version from this window',
  database_failed: 'not able to open its database',
  start_failed: 'not running (it could not start)',
  unknown: 'not known yet',
};
export function coreStateLine(state: string | null | undefined, detail?: string | null): string {
  const words = (state && Object.prototype.hasOwnProperty.call(CORE_STATE_WORDS, state) ? CORE_STATE_WORDS[state] : undefined) ?? 'not connected';
  return `${words}${detail ? ` — ${detail}` : ''}`;
}
