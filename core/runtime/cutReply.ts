/**
 * What the model is told when its reply ran into the token limit after a tool call (2026-12-23).
 *
 * Before: the transport reported such a reply like any other with calls. The calls ran, and nobody noticed that the text or the calls
 * behind them were lost: the model took them for sent.
 */

interface AssistantLike { role?: string; content?: Array<{ type?: string; id?: string }> }
export interface CutCall { finishReason?: string; incompleteToolCalls?: string[] }

const notice = (dropped: readonly string[]): string => `[Pandesh: your reply was cut off here at its length limit. ${dropped.length ? `A call to ${dropped.join(', ')} broke off in the middle and was not run. ` : ''}Anything you wrote or called after this point did not arrive. The calls with a result are done; do not repeat them. Send what is missing now in smaller parts, one call at a time (a long file: first its beginning, then the rest with further edits).]`;

/** Watches the replies of a turn and puts the notice under the last result of one that was cut. */
export function createCutReplyNotice(lastCall: () => CutCall | undefined): {
  onReply(message: unknown): void;
  /** True when the notice was added. `result` is the object the loop keeps, whatever the tool or a refusal put into it. */
  onResult(callId: unknown, result: unknown): boolean;
} {
  let under: { callId: string; text: string } | null = null;
  return {
    onReply(message) {
      const m = message as AssistantLike;
      if (m?.role !== 'assistant') return;
      const id = (m.content ?? []).filter((c) => c.type === 'toolCall').at(-1)?.id;
      const call = lastCall();
      under = id && call?.finishReason === 'length' ? { callId: String(id), text: notice(call.incompleteToolCalls ?? []) } : null;
    },
    onResult(callId, result) {
      if (!under || String(callId) !== under.callId) return false;
      const { text } = under;
      under = null;
      const parts = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content;
      const last = Array.isArray(parts) ? parts.filter((p) => typeof p?.text === 'string').at(-1) : undefined;
      if (!last) return false;
      last.text = `${last.text}\n\n${text}`;
      return true;
    },
  };
}
