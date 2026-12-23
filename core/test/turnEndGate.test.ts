/** One look, one message, at most two rounds (turnEndGate.ts). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { bansOf, findings, gateMessage, runCompletionGate, type TurnNow } from '../runtime/turnEndGate';
import { claimedButMissing, filesWritten, type Call } from '../runtime/turnFacts';
import { fileOpener } from '../runtime/fileOpener';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createPiHarness, type PiHarness } from './support/piHarness';

const now = (over: Partial<TurnNow> = {}): TurnNow => ({
  requestText: 'Write the plan to plan.md', reply: 'All good.', incomplete: false, calls: [], offers: () => true, kind: 'action', actionWanted: true, makes: true, didWork: false,
  settledOtherwise: false, claimsWithoutTool: false, theOne: null, openFolder: null, evidence: [], deliverables: null, heldWrite: false, steps: [], plan: [], leftovers: [], lost: null, tasks: [], claimedFiles: [], pages: [], ...over,
});
const missing = { expected: ['plan.md'], missing: ['plan.md'], present: [] };
describe('an order is work until it is done', () => {
  it.each(['Pack the folder trip into trip.zip.', 'Add the line "Tea" to list.txt.', 'Lösche die Datei alt.txt.'])('"Should I proceed?" with nothing begun is a finding: %s', (requestText) => {
    expect(findings(now({ requestText, actionWanted: true, reply: 'Here is my plan. Should I proceed with this plan?' })).map((f) => f.reason)).toEqual(['asked_to_proceed']);
  });
  it('but not when a rule or the person stopped it, or the message is a question', () => {
    const reply = 'Here is my plan. Should I proceed with this plan?';
    expect(findings(now({ requestText: 'Pack the folder trip into trip.zip.', actionWanted: true, settledOtherwise: true, reply }))).toEqual([]);
    expect(findings(now({ requestText: 'What is a ZIP file?', kind: 'answer', actionWanted: false, reply }))).toEqual([]);
  });
  it('lines a file lost are named, so that they can be put back', () => {
    const [f] = findings(now({ kind: 'answer', requestText: 'Add a line to pay.txt.', actionWanted: true, lost: { file: 'C:/x/pay.txt', lines: ['Rent: 900'] } }));
    expect(f.id).toBe('lines_lost'); expect(f.say).toContain('"Rent: 900"');
  });
});

const ids = (t: TurnNow) => findings(t).map((f) => f.id);
const wrote = (file: string): Call => ({ tool: 'write_file', args: { filePath: file }, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } });

describe('all checks look at one snapshot', () => {
  it('nothing written, said four ways, is one finding with the file the person named', () => {
    expect(ids(now({ reply: 'Done. I have saved it to notes.txt.', claimsWithoutTool: true, claimedFiles: ['notes.txt'], deliverables: missing, heldWrite: true }))).toEqual(['output_missing']);
  });
  it('a file only the reply names is never ordered beside the one that was asked for', () => {
    const t = now({ claimedFiles: ['notes.txt'], deliverables: missing, calls: [wrote('x.md')] });
    expect(gateMessage(findings(t), t)).not.toContain('notes.txt');
  });
  it('a question stands before any work; asking whether to go on with what was ordered does not', () => {
    expect(ids(now({ reply: 'Which plan do you mean, the one for March or for April?', deliverables: missing }))).toEqual([]);
    expect(ids(now({ reply: 'Shall I go ahead and write it?', deliverables: missing }))).toEqual(['output_missing']);
  });
  it('a refusal by the person, a rule or a missing input is no gap to close', () => { expect(ids(now({ settledOtherwise: true, deliverables: missing }))).toEqual([]); });
  it('after talk nothing that makes something is asked for', () => {
    const t = now({ kind: 'answer', actionWanted: false, reply: 'I will create the overview now.', deliverables: missing, claimedFiles: ['a.md'] });
    expect(ids(t)).not.toContain('output_missing'); expect(gateMessage(findings(t), t)).toMatch(/create, change, run, open and send nothing/);
  });
  it('several gaps are one message, the most important first, with the words and the "do nots" of the person', () => {
    const request = `Change the phone number everywhere. ${'It is an old site with many pages. '.repeat(25)}Do not touch the imprint. Schreib es nur auf Deutsch.`;
    const t = now({ requestText: request, calls: [wrote('a.html')], deliverables: missing, tasks: ['the date of "call Rosa"'], evidence: [{ what: 'the linked file', text: 'ROW 1' }], leftovers: [{ file: 'b.html', line: 3, value: { text: '089 1', kind: 'phone' } } as never] });
    t.calls; const m = gateMessage(findings({ ...t, calls: [...t.calls, { tool: 'add_task', status: 'completed' }] }), t);
    expect(m.match(/The request, in the user's words/g)).toHaveLength(1);
    expect(['1. ', '2. ', '3. ', '4. '].map((n) => m.indexOf(`\n${n}`)).every((x, i, a) => x > (a[i - 1] ?? 0))).toBe(true);
    expect(m).toContain('ROW 1'); expect(m).toContain('"Do not touch the imprint." "Schreib es nur auf Deutsch."');
  });
  it('finds the do-nots in both languages', () => { expect(bansOf('Mach die Seite schöner. Lass das Logo so, und ändere keine Preise. Thanks!')).toEqual(['Lass das Logo so, und ändere keine Preise.']); });
});

describe('the rounds', () => {
  const run = async (states: TurnNow[], replies: string[]) => {
    let i = 0; const sent: string[] = []; let reply = states[0].reply;
    const r = await runCompletionGate({ look: async () => ({ ...states[Math.min(i, states.length - 1)], reply }), send: async (m) => { sent.push(m); i += 1; return replies[sent.length - 1] ?? ''; }, take: (x) => { reply = x; }, record: () => {}, stopped: () => false });
    return { ...r, sent, reply };
  };
  it('a new reply without a new fact is no progress: one round', async () => { expect((await run([now({ deliverables: missing })], ['Now it is really done.', 'Yes.'])).sent).toHaveLength(1); });
  it('a second round when the first one moved something, never a third', async () => {
    const two = { expected: ['a.md', 'b.md', 'c.md'], missing: ['b.md', 'c.md'], present: ['a.md'] };
    expect((await run([now({ deliverables: two }), now({ deliverables: { ...two, missing: ['c.md'] }, calls: [wrote('b.md')] }), now({ deliverables: two, calls: [wrote('b.md'), wrote('x.md')] })], ['one', 'two', 'three'])).sent).toHaveLength(2);
  });
  it('nothing open: no message', async () => { expect(await run([now({ calls: [wrote('plan.md')] })], [])).toMatchObject({ rounds: 0, sent: [] }); });
  it('a fragment or a written-out call does not replace a full answer', async () => {
    const full = `The plan is this. ${'One step after the other. '.repeat(12)}`;
    expect((await run([now({ reply: full, deliverables: missing })], ['ok'])).reply).toBe(full);
    expect((await run([now({ reply: full, deliverables: missing })], [`{"path": "plan.md", "content": "${'x'.repeat(300)}"}`])).reply).toBe(full);
  });
});

describe('the facts', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  it('files come from the calls and the disk, never from the reply', () => {
    expect(filesWritten([wrote('a.md'), { ...wrote('b.md'), status: 'failed' }], 'C:/w').map((f) => path.basename(f))).toEqual(['a.md']);
    expect(claimedButMissing('I created `nowhere-at-all.md` for you.', [], process.cwd())).toEqual(['nowhere-at-all.md']);
  });
  // Before the gate this turn had four messages for the one fact that nothing was written, and the first of them ordered notes.txt.
  it.each(['Create plan.md with three lines about bees', 'Compare all the files in this folder and write summary.md', 'Leg eine Datei plan.md mit drei Zeilen über Bienen an'])('a model that only says "Done" is asked once: %s', async (ask) => {
    h = await createPiHarness({ files: { 'a.txt': 'one', 'b.txt': 'two' }, script: () => ({ text: 'Done. I have saved it to notes.txt.' }) });
    const t = await h.run(ask);
    expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
    expect(fs.existsSync(path.join(h.workspace, 'notes.txt'))).toBe(false);
    expect(getTurnReceipt(h.db, t.attemptId)!.state).not.toBe('VERIFIED'); expect(t.reply).toMatch(/NOT DONE|PARTLY DONE|Not done/);
  }, 90_000);
  it('"and open it": Pandesh opens the finished file itself, without asking the model again', async () => {
    vi.mocked(fileOpener.open!).mockClear();
    let step = 0; h = await createPiHarness({ script: () => (++step === 1 ? { tool: { name: 'write_file', args: { filePath: 'bees.md', content: '# Bees\nThey fly.' } } } : { text: 'bees.md is written.' }) });
    const t = await h.run('Write a note about bees to bees.md and open it');
    expect(t.modelCalls).toHaveLength(2); expect(vi.mocked(fileOpener.open!).mock.calls.map(([f]) => path.basename(f))).toEqual(['bees.md']);
    expect(t.reply).toContain('**Opened by Pandesh:** bees.md');
  }, 60_000);
  it('the reply says a gap once', async () => {
    h = await createPiHarness({ script: () => ({ text: 'Done. I have saved it.' }) });
    const t = await h.run('Create plan.md with three lines about bees');
    expect(t.reply).toMatch(/^\*\*NOT DONE/); expect(t.reply.match(/plan\.md/g)).toHaveLength(1);
  }, 60_000);
  it('a folder comparison: Core reads the files and says in the same message what else is missing', async () => {
    const seen: string[] = [];
    h = await createPiHarness({ files: { 'a.txt': 'ALPHA 11', 'b.txt': 'BETA 22' }, script: (c) => {
      const last = JSON.stringify(c.messages.at(-1)); seen.push(last);
      if (/Check by Pandesh: the request is not finished/.test(last)) return { tool: { name: 'write_file', args: { filePath: 'summary.md', content: 'a.txt says ALPHA 11, b.txt says BETA 22.' } } };
      return { text: seen.length === 1 ? 'Both files look fine.' : 'I compared a.txt (ALPHA 11) and b.txt (BETA 22) and wrote summary.md.' };
    } });
    const t = await h.run('Compare all the files in this folder and write summary.md');
    const asked = seen.filter((s) => /Check by Pandesh/.test(s));
    expect(asked).toHaveLength(1); expect(asked[0]).toMatch(/ALPHA 11[\s\S]*BETA 22/); expect(asked[0]).toContain('summary.md');
    expect(t.reply).toContain('wrote summary.md'); expect(t.modelCalls).toHaveLength(3);
  }, 90_000);
});
