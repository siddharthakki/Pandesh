/**
 * What the person says while a task runs belongs to the task: the checks at the end judge the request as it stands then, a later round hears it,
 * nothing that was done is done again, and a run that is being stopped takes nothing in.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, type PiHarness, type ScriptedModelCall, type ScriptedReply } from './support/piHarness';
import { saidWhileRunning } from '../domain/requestChanges';
import { collectHandover, renderHandover } from '../runtime/jobHandover';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const write = (filePath: string, content: string): ScriptedReply => ({ tool: { name: 'write_file', args: { filePath, content } } });
const heard = (call: ScriptedModelCall, words: string) => call.messages.some((m) => m.role === 'user' && JSON.stringify(m.content).includes(words));
const THREE = 'Create apples.txt with the word red, create pears.txt with the word green, and create plums.txt with the word blue.';

/** The first file is written, then the person speaks, then the rest of the script runs. */
async function changed(ask: string, words: string, correction: boolean, after: Array<ScriptedReply>, first: ScriptedReply = write('apples.txt', 'red')) {
  let said: Promise<Record<string, unknown>> | null = null; let n = 0; const seen: ScriptedModelCall[] = [];
  h = await createPiHarness({ script: (call) => {
    seen.push(call); n += 1;
    if (n === 1) return first;
    if (!said) { said = h!.post(`/v1/attempts/${id}/steer`, { text: words, correction }); return { tool: { name: 'calculate', args: { expression: '1+1' } } }; }
    return after[n - 3] ?? { text: 'Everything is written.' };
  } });
  let id = '';
  const t = h.start(ask); id = t.attemptId;
  await t.running;
  return { turn: h.collect(t.attemptId, t.conversationId), answer: await said!, seen, conversationId: t.conversationId };
}
const ledgerOf = (turn: { events: Array<{ eventType: string; metadata: Record<string, unknown> }> }) => turn.events.filter((e) => e.eventType === 'deliverable_ledger').pop()?.metadata as { expected: string[]; missing: string[]; present: string[] } | undefined;

describe('a change while the task runs', () => {
  it('a renamed result is not called missing under its old name, and the new name is asked for', async () => {
    const { turn, answer, seen } = await changed(THREE, 'the blue one should be called damsons.txt instead', true, [write('pears.txt', 'green'), write('damsons.txt', 'blue')]);
    expect(answer).toMatchObject({ accepted: true, mode: 'steered' });
    expect(seen.some((c) => heard(c, 'damsons.txt instead'))).toBe(true);
    expect(turn.status).toBe('completed');
    expect(ledgerOf(turn)?.missing ?? []).toEqual([]);
    expect(turn.reply).not.toMatch(/plums\.txt/);
    expect(turn.toolRows.filter((r) => r.toolName === 'write_file' && r.argsSummary.includes('apples.txt'))).toHaveLength(1);
  });

  it('what the change does not touch is still asked for', async () => {
    const { turn } = await changed(THREE, 'actually the pears should be yellow, not green', true, [write('pears.txt', 'yellow')]);
    expect(ledgerOf(turn)?.missing).toEqual(['plums.txt']);
  });

  it('a file that is asked for on the way is asked for at the end too', async () => {
    const { turn } = await changed(THREE, 'Also create figs.txt with the word brown.', false, [write('pears.txt', 'green'), write('plums.txt', 'blue')]);
    expect(ledgerOf(turn)?.missing).toEqual(['figs.txt']);
  });

  it('an amount the person names on the way is no amount without a source', async () => {
    const { turn } = await changed('Read bill.txt and tell me what is left of my 500 EUR.', 'I meant 640.50 EUR, not 500', true, [{ text: 'From your 640.50 EUR, 590.50 EUR are left after the 50.00 EUR bill.' }], write('note.txt', 'Rent 30.00 EUR, power 20.00 EUR, together 50.00 EUR'));
    expect(turn.reply).not.toMatch(/Checked by Pandesh — amounts/);
  });

  it('stands on record with the task, once and by pointer, and a later round hears it', async () => {
    const { turn, conversationId } = await changed(THREE, 'the blue one should be called damsons.txt instead', true, [write('pears.txt', 'green'), write('damsons.txt', 'blue')]);
    expect(saidWhileRunning(h!.db, [turn.attemptId])).toEqual([{ text: 'the blue one should be called damsons.txt instead', correction: true }]);
    expect(h!.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM conversation_messages WHERE conversationId = ? AND content LIKE '%damsons.txt instead%'", [conversationId])!.n).toBe(1);
    expect(turn.events.find((e) => e.eventType === 'attempt_corrected')?.metadata.messageId).toBeTruthy();
    const told = renderHandover(collectHandover(h!.db, turn.attemptId), { purpose: 'round' });
    expect(told).toContain('SAID BY THE PERSON WHILE IT RAN'); expect(told).toContain('damsons.txt instead');
    expect(told.indexOf('GOAL')).toBeLessThan(told.indexOf('SAID BY THE PERSON'));
  });

  it('is not taken by a run that is being stopped, so it is not lost in it', async () => {
    let id = ''; let answer: Promise<Record<string, unknown>> | null = null;
    h = await createPiHarness({ script: () => ({ stall: true }) });
    const t = h.start(THREE); id = t.attemptId;
    await h.waitFor(() => h!.model.calls.length > 0, 'the first model call');
    h.db.run("UPDATE attempts SET cancelRequestedAt = ? WHERE id = ?", [new Date().toISOString(), id]);
    answer = h.post(`/v1/attempts/${id}/steer`, { text: 'actually only the apples', correction: true });
    expect(await answer).toMatchObject({ accepted: false, reason: 'That task is being stopped.' });
    expect(saidWhileRunning(h.db, [id])).toEqual([]);
    await h.stop(id); await t.running;
  });
});
