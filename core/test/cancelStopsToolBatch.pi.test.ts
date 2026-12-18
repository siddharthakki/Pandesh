/**
 * Live acceptance L34 (Build 335): the model returned a batch of 6 write_file calls; the owner's cancel took 481 ms to land and
 * 3 writes still STARTED after the cancel request. A cancel must stop every further side-effect tool at once: the check sits
 * immediately before each call starts (the abort signal or the attempt's durable cancelRequestedAt).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { requestCancelAttempt } from '../domain/attempts';
import { OFFER_FAKE_TOOLS, createPiHarness, fakeCapability, ok, sequence, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const batch = (tool: string) => ({ tools: [1, 2, 3, 4, 5, 6].map((i) => ({ name: tool, args: { value: `file-${i}` } })) });

describe('a cancel stops a batch of tool calls (production path)', () => {
  for (const [label, risk, answer] of [['read-only calls', 'read_only', 'none'], ['consequential (write) calls', 'consequential', 'approve']] as const) {
    it(`${label}: once the cancel is requested after the first call, no later call of the batch starts`, async () => {
      let attemptId = '';
      const startedAfterCancel: number[] = [];
      let cancelledAt = -1;
      const cap = fakeCapability([{
        name: 'fake_batch_tool', risk,
        run: (_args, n) => {
          if (cancelledAt >= 0) startedAfterCancel.push(n);
          if (n === 1) { requestCancelAttempt(h!.db, attemptId, { actor: 'test' }); cancelledAt = n; } // the owner's Stop lands in the database only
          return ok('ok');
        },
      }]);
      h = await createPiHarness({ capabilities: [cap], answer, script: sequence([OFFER_FAKE_TOOLS, batch('fake_batch_tool'), { text: 'all done' }]) });
      const t = h.start('Write the six files in the project folder');
      attemptId = t.attemptId;
      await t.running;
      const rec = h.collect(t.attemptId, t.conversationId);

      expect(cap.callsTo('fake_batch_tool')).toHaveLength(1); // only the call that was already running
      expect(startedAfterCancel).toEqual([]);
      expect(rec.status).toBe('cancelled');
      // the refused calls left no running work and no invented success
      expect(h.db.all("SELECT toolName FROM tool_invocations WHERE attemptId = ? AND status IN ('pending', 'running')", [t.attemptId])).toEqual([]);
      expect(h.db.all("SELECT toolName FROM tool_invocations WHERE attemptId = ? AND toolName = 'fake_batch_tool' AND status = 'succeeded'", [t.attemptId]).length).toBeLessThanOrEqual(1);
      expect(rec.events.some((e) => e.eventType === 'tool_refused_cancel_requested')).toBe(true);
    }, 60_000);
  }

  it('without a cancel the whole batch runs (the check changes nothing otherwise)', async () => {
    const cap = fakeCapability([{ name: 'fake_batch_tool', risk: 'read_only' }]);
    h = await createPiHarness({ capabilities: [cap], answer: 'none', script: sequence([OFFER_FAKE_TOOLS, batch('fake_batch_tool'), { text: 'all done' }]) });
    const t = await h.run('Read the six values in the project folder');
    expect(cap.callsTo('fake_batch_tool')).toHaveLength(6);
    expect(t.status).toBe('completed');
  }, 60_000);
});
