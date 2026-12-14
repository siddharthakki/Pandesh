/**
 * Ported to the production path from cancellationLifecycle.test.ts ("leaves no worker running once the attempt is cancelled",
 * which used an injected backend whose call only ends on abort) and runtimeExecutor.test.ts ("cancellation aborts the live
 * in-process model call"): the model call stalls, the user presses Stop through the real cancel route.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { isTerminalAttemptStatus } from '../domain/attemptTransitions';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

describe('Stop during a stalled model call (production path)', () => {
  it('ends the attempt as cancelled, aborts the model call, and leaves no work open or running', async () => {
    h = await createPiHarness({ script: () => ({ stall: true }) });
    const t = h.start('Tell me a long story about the project');
    await h.waitFor(() => h!.model.calls.length >= 1, 'the model call to start');
    expect(await h.stop(t.attemptId)).toBe(200);
    await t.running;
    const rec = h.collect(t.attemptId, t.conversationId);
    expect(rec.status).toBe('cancelled');
    expect(isTerminalAttemptStatus(rec.status)).toBe(true);
    await h.waitFor(() => h!.model.aborted >= 1, 'the stalled call to be dropped');
    expect(h.db.all("SELECT toolName FROM tool_invocations WHERE status IN ('pending', 'running')")).toEqual([]);
    expect(h.db.all("SELECT id FROM model_invocations WHERE attemptId = ? AND status IN ('pending', 'running')", [t.attemptId])).toEqual([]);
    // Nothing continues afterwards: no second model call, no assistant message invented for the stopped turn.
    const calls = h.model.calls.length;
    await new Promise((r) => setTimeout(r, 400));
    expect(h.model.calls.length).toBe(calls);
    expect(rec.reply).not.toMatch(/story/i);
  }, 60_000);
});
