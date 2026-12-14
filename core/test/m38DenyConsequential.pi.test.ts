/**
 * Ported to the production path from m38SaathKarCapabilityLoop.test.ts ("denying performs zero mutations and feeds an honest
 * denial back into the same conversation"). Same outcome, asserted on the real executor -> Pi engine (no injected backend).
 * The original stays until the legacy loops are retired.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { OFFER_FAKE_TOOLS, afterToolResult, createPiHarness, fakeCapability, sequence, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const ask = 'Save the note "should not happen" in the project folder';
// A sequence counts its calls: build a fresh one per test.
const script = () => sequence([OFFER_FAKE_TOOLS, { tool: { name: 'fake_write', args: { value: 'should not happen' } } }, (c) => ({ text: `The tool said: ${afterToolResult(c)}` })]);

describe('a denied consequential call (production path)', () => {
  it('performs zero mutations, records the rejection, and tells the user honestly', async () => {
    const cap = fakeCapability([{ name: 'fake_write', risk: 'consequential' }]);
    h = await createPiHarness({ capabilities: [cap], script: script(), answer: 'reject' });
    const t = await h.run(ask);
    expect(cap.callsTo('fake_write')).toHaveLength(0); // zero mutations
    expect(t.approvals).toMatchObject([{ toolName: 'fake_write', status: 'rejected', resolution: 'rejected' }]);
    expect(t.toolRows.find((r) => r.toolName === 'fake_write')?.status).toBe('failed');
    expect(t.status).toBe('completed');
    expect(t.reply).toMatch(/declined/i);
    expect(t.outcome).toMatchObject({ passed: false, state: 'failed', cause: 'tool_failed' });
  });

  it('runs the call exactly once when the user approves it', async () => {
    const cap = fakeCapability([{ name: 'fake_write', risk: 'consequential' }]);
    h = await createPiHarness({ capabilities: [cap], script: script(), answer: 'approve' });
    const t = await h.run(ask);
    expect(cap.callsTo('fake_write')).toHaveLength(1);
    expect(t.approvals).toMatchObject([{ toolName: 'fake_write', status: 'approved' }]);
    expect(t.toolRows.find((r) => r.toolName === 'fake_write')?.status).toBe('succeeded');
    expect(t.status).toBe('completed');
  });

  it('a read-only call needs no card at all', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only' }]);
    h = await createPiHarness({ capabilities: [cap], answer: 'none', script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'fake_read', args: { value: 'a' } } }, (c) => ({ text: `Read: ${afterToolResult(c)}` })]) });
    const t = await h.run('Read the value a in the project folder');
    expect(cap.callsTo('fake_read')).toHaveLength(1);
    expect(t.approvals).toEqual([]);
  });
});
