import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const users = (call: unknown): string[] => ((call as { messages?: Array<{ role: string; content: unknown }> }).messages ?? []).filter((m) => m.role === 'user').map((m) => String(m.content));
const times = (list: string[], words: string) => list.filter((t) => t.includes(words)).length;

describe('two messages sent quickly one after the other', () => {
  it('each turn answers its own: the first does not see the second, the second has its own only once', async () => {
    h = await createPiHarness({ script: () => ({ text: 'Fine.' }) });
    const one = h.start('Hello there, good morning', { noFolder: true });
    const two = h.start('Which colours does a rainbow have?', { noFolder: true, conversationId: one.conversationId });
    // The harness puts each message into the chat once more than the app does.
    h.db.run('DELETE FROM conversation_messages WHERE conversationId = ? AND id NOT IN (SELECT userMessageId FROM conversation_turns WHERE userMessageId IS NOT NULL)', [one.conversationId]);
    await Promise.all([one.running, two.running]);
    const calls = h.model.calls.map(users).filter((u) => u.length);
    const first = calls.find((u) => u.at(-1)!.includes('Hello there')); const second = calls.find((u) => u.at(-1)!.includes('rainbow'));
    expect(first, JSON.stringify(calls)).toBeDefined(); expect(second).toBeDefined();
    // The last message carries the state of the turn, which may name the other one as still running; what counts is the chat before it.
    const before = (u: string[]) => u.slice(0, -1);
    expect(times(first!, 'rainbow')).toBe(0); expect(times(before(first!), 'Hello there')).toBe(0);
    expect(times(before(second!), 'rainbow')).toBe(0); expect(times(before(second!), 'Hello there')).toBe(1);
  });
});
