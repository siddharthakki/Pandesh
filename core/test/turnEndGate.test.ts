/** One look, one message, at most two rounds (turnEndGate.ts). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { bansOf, findings, gateMessage, runCompletionGate, type TurnNow } from '../runtime/turnEndGate';
import { LOOKUP_ONLY_TOOL } from '../runtime/replyReading';
import { claimedButMissing, filesWritten, type Call } from '../runtime/turnFacts';
import { fileOpener } from '../runtime/fileOpener';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createPiHarness, type PiHarness } from './support/piHarness';

const now = (over: Partial<TurnNow> = {}): TurnNow => ({
  requestText: 'Write the plan to plan.md', reply: 'All good.', incomplete: false, calls: [], offers: () => true, kind: 'action', actionWanted: true, makes: true, didWork: false,
  settledOtherwise: false, cannot: null, running: false, cutOff: false, planOpen: [], claimsWithoutTool: false, theOne: null, openFolder: null, evidence: [], deliverables: null, heldWrite: false, steps: [], plan: [], leftovers: [], copied: [], lost: null, tasks: [], claimedFiles: [], pages: [], ...over,
});
const missing = { expected: ['plan.md'], missing: ['plan.md'], present: [] };
describe('it looks for a reason before it supposes one', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  const why = { requestText: 'why was feb so bad', kind: 'answer' as const, actionWanted: false, makes: false, papersRead: true, reply: 'It was usage, not price. Likely culprits: a cold month, or guests.' };
  const ids = (over: Partial<TurnNow>) => findings(now({ ...why, ...over })).map((f) => f.id);
  it('sends it to the papers once, and only where there are some', () => {
    expect(ids({})).toEqual(['supposed']); expect(findings(now(why))[0].say).toContain('Likely culprits');
    expect(ids({ papersRead: false })).toEqual([]); expect(ids({ papersRead: false, requestText: 'why is my power bill so high in feb' })).toEqual(['supposed']);
    expect(ids({ calls: [{ tool: 'search_content', args: { query: 'feb' }, status: 'completed', result: {} }] as unknown as Call[] })).toEqual([]);
    const three = ['a.csv', 'b.txt', 'c.txt'].map((filePath) => ({ tool: 'read_file', args: { filePath }, status: 'completed', result: {} })) as unknown as Call[];
    expect(ids({ calls: three })).toEqual([]); expect(findings(now({ ...why, calls: three, unseen: () => ['doctor.txt: 4 June twisted my knee'] }))[0].say).toContain('- doctor.txt: 4 June twisted my knee');
    expect(ids({ didWork: true })).toEqual([]); expect(ids({ offers: () => false })).toEqual([]); expect(ids({ reply: 'Your notes say it: the heater ran all month.' })).toEqual([]);
  });
  it('the note beside the bill is found and becomes the answer', async () => {
    let n = 0;
    h = await createPiHarness({ files: { 'power.csv': 'month,kWh\nJan,410\nFeb,655\n', 'notes.txt': 'feb: electric heater in the bathroom, the radiator was broken\n' }, script: () => {
      n += 1;
      if (n === 1) return { tool: { name: 'read_file', args: { filePath: 'power.csv' } } };
      if (n === 2) return { text: 'February took 655 kWh, 245 more than January. That is probably down to a cold month.' };
      if (n === 3) return { tool: { name: 'search_content', args: { query: 'feb' } } };
      return { text: 'February took 655 kWh because the electric heater ran in the bathroom: your notes.txt says the radiator was broken.' };
    } });
    const t = await h.run('why is feb so high in my power list');
    expect(t.reply).toContain('electric heater'); expect(t.reply).not.toContain('probably');
    expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
  }, 90_000);
});
describe('it looks before it asks', () => {
  const ask = { requestText: 'which of the 2 offers is cheaper over 2 years?', kind: 'answer' as const, actionWanted: false, makes: false };
  const reasons = (over: Partial<TurnNow>) => findings(now({ ...ask, ...over })).map((f) => f.reason);
  it('"I do not have the offers, paste them" with nothing looked up is a finding, in both languages', () => {
    for (const reply of ["I don't have the offers yet. Send me both offers and I'll work out the total.", 'Nothing was attached, so I cannot compare them.', 'Welche Angebote meinst du? Mir liegen noch keine Angebote vor.']) expect(reasons({ reply }), reply).toEqual(['asked_without_looking']);
    expect(gateMessage(findings(now({ ...ask, reply: "I don't have the offers yet." })), now(ask))).toMatch(/list the open folder/);
  });
  it('not after a look, not for a text that was forgotten, and not for an answer', () => {
    const reply = "I don't have the offers yet. Send me both offers.";
    expect(reasons({ reply, calls: [{ tool: 'search_files', args: {}, status: 'completed', result: { content: [{ type: 'text', text: '[]' }] } }] as never })).toEqual([]);
    expect(reasons({ reply: 'Please paste the text here.', requestText: 'Translate this into German' })).toEqual([]);
    expect(reasons({ reply: 'Plan A costs 519.75 EUR over two years, plan B 599.76 EUR, so A is cheaper.' })).toEqual([]);
    expect(reasons({ reply, settledOtherwise: true })).toEqual([]); expect(reasons({ reply, offers: () => false })).toEqual([]);
  });
});
describe('a soup is no file', () => {
  const said = (requestText: string, reply: string) => findings(now({ requestText, reply, kind: 'answer', actionWanted: false, makes: false })).map((f) => f.reason);
  it('a thing of everyday life is not searched on the PC', () => {
    for (const q of ['Help, my lentil soup is way too salty!', 'My plant drops its leaves', 'The neighbours are loud at night', 'Mein Auto springt nicht an'])
      expect(said(q, 'Try this first. Tell me which one you have and send me the details.'), q).toEqual([]);
  });
  it('a paper of theirs still is', () => {
    for (const q of ['What does my rental contract say about pets?', 'Compare the two offers', 'Was steht in meinem Mietvertrag?', 'Add up the invoices'])
      expect(said(q, "I don't have it yet. Please paste it here."), q).toEqual(['asked_without_looking']);
  });
});
describe('an order is work until it is done', () => {
  it.each(['Pack the folder trip into trip.zip.', 'Add the line "Tea" to list.txt.', 'Lösche die Datei alt.txt.'])('"Should I proceed?" with nothing begun is a finding: %s', (requestText) => {
    expect(findings(now({ requestText, actionWanted: true, reply: 'Here is my plan. Should I proceed with this plan?' })).map((f) => f.reason)).toEqual(['asked_to_proceed']);
  });
  // Three ZIP runs of 2026-12-23 ended like this: the approval was asked for in words, and the step that brings the real card was never sent.
  it.each(['I will zip the folder.\n\nPlease approve the following action:\n**Action:** Zip folder `trip` to `trip.zip`.', 'I will use the menu of File Explorer.\n\n[Permission requested: I need your approval to operate File Explorer to perform these actions.]',
    "I'll start by opening it.\n\nOnce you approve, I will:\n1. Open File Explorer.\n2. Zip the folder.", 'Bitte bestätige die folgende Aktion: Ordner trip packen.'])('an approval asked for in words is a finding too: %s', (reply) => {
    const requestText = 'In File Explorer, pack the folder trip in C:\\work into a ZIP file called trip.zip in the same place. Keep the folder.';
    for (const kind of ['action', 'answer'] as const) expect(findings(now({ requestText, kind, reply })).map((f) => f.reason)).toEqual(['asked_for_approval_in_words']);
    for (const over of [{ settledOtherwise: true }, { requestText: 'How do I zip a folder?', kind: 'answer' as const, actionWanted: false }]) expect(findings(now({ requestText, reply, ...over })).map((f) => f.reason)).not.toContain('asked_for_approval_in_words');
  });
  it('but not when a rule or the person stopped it, or the message is a question', () => {
    const reply = 'Here is my plan. Should I proceed with this plan?';
    expect(findings(now({ requestText: 'Pack the folder trip into trip.zip.', actionWanted: true, settledOtherwise: true, reply }))).toEqual([]);
    expect(findings(now({ requestText: 'What is a ZIP file?', kind: 'answer', actionWanted: false, reply }))).toEqual([]);
  });
  it('"I am now appending the line" and the end of the turn: told that nothing runs, and once more when it only says it again', async () => {
    for (const reply of ['The total is 1,284.50 EUR. I am now appending the line to payments.txt and saving the changes.', 'Die Summe ist 1.284,50 EUR. Ich füge die Zeile jetzt in payments.txt ein.']) expect(findings(now({ requestText: 'Add the line to payments.txt.', reply })).map((f) => f.reason), reply).toEqual(['announced_next_step']);
    expect(findings(now({ requestText: 'Add the line to payments.txt.', reply: 'I am now adding the line.', calls: [wrote('payments.txt')], didWork: true })).map((f) => f.reason)).toEqual(['announced_next_step']);
    let n = 0; const h2 = await createPiHarness({ files: { 'payments.txt': 'Rent: 900\n' }, script: () => { n += 1; return n === 3 ? { tool: { name: 'write_file', args: { filePath: 'payments.txt', find: 'Rent: 900', replace: 'Rent: 900\nBoat: 45' } } } : { text: n > 3 ? 'The line is in payments.txt.' : 'I am now adding the line to payments.txt.' }; } });
    try { const t = await h2.run('Add the line "Boat: 45" to payments.txt.'); expect(fs.readFileSync(path.join(h2.workspace, 'payments.txt'), 'utf8')).toBe('Rent: 900\nBoat: 45\n'); expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(2); } finally { await h2.close(); }
  }, 60_000);
  it('the value the person gave was never written: it is named, whatever the model says it wrote', () => {
    const typed = (replace: string): Call => ({ tool: 'operate_send', args: { steps: [{ action: 'replace_text', find: 'Jonas 0170 2222', text: replace }], summary: 'I will change the number to 0151 9876.' }, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } });
    const at = (requestText: string, calls: Call[]) => findings(now({ requestText, reply: 'Changed and saved.', calls, didWork: true })).filter((f) => f.id === 'value_not_used').flatMap((f) => f.facts);
    const ASK = 'Open contacts.txt and change the number of Jonas to 0151 9876. Leave everything else as it is.';
    expect(at(ASK, [typed('Jonas 0170 9876')])).toEqual(['0151 9876']);
    for (const good of ['Jonas 0151 9876', 'Jonas 0151/9876', 'Jonas +49 151 9876']) expect(at(ASK, [typed(good)]), good).toEqual([]);
    expect(at('Die Telefonnummer stimmt nicht mehr, die neue ist 0731 555 0188.', [typed('<a href="tel:+497315550188">')])).toEqual([]);
    expect(at('Set the rent to 1,250.00 in the sheet.', [{ ...typed('x'), args: { value: 1250 } }])).toEqual([]);
    expect(at('Move the letters to 2026 and the bill of 12.05.2026 to paid.', [typed('x')])).toEqual([]);
    expect(at(ASK, [])).toEqual([]);
  });
  it('looked at the files and then said nothing: an order goes on, a question is answered from what was read', () => {
    for (const tool of ['search_content', 'find_files', 'list_reminders']) expect(LOOKUP_ONLY_TOOL.test(tool), tool).toBe(true);
    for (const tool of ['write_file', 'run_checks', 'open_local_file', 'gmail_send_draft', 'set_voice_engine']) expect(LOOKUP_ONLY_TOOL.test(tool), tool).toBe(false);
    const read: Call = { tool: 'search_content', args: { pattern: 'tel:' }, status: 'completed', result: { content: [{ type: 'text', text: '<p>0731</p>' }] } };
    expect(findings(now({ requestText: 'Die Nummer stimmt nicht, schreib die neue auf die Seite.', reply: '', incomplete: true, calls: [read] })).map((f) => f.reason)).toEqual(['no_reply']);
    expect(findings(now({ requestText: 'Which number is on the page?', kind: 'answer', actionWanted: false, reply: '', incomplete: true, calls: [read] }))).toEqual([]);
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
  it('rounds go on while steps get finished, and the same finding is said at most twice', async () => {
    const states = ['a.md', 'b.md', 'c.md', 'd.md'].map((_, i, all) => now({ deliverables: { expected: all, missing: all.slice(i), present: all.slice(0, i) }, calls: all.slice(0, i).map((f) => wrote(f)) }));
    expect(await run([...states, now({ calls: [wrote('d.md')] })], ['1', '2', '3', '4', '5'])).toMatchObject({ rounds: 4, end: 'done' });
    const page = (n: number) => now({ deliverables: missing, calls: Array.from({ length: n }, (_, i) => wrote(`other${i}.md`)) });
    expect((await run([page(0), page(1), page(2), page(3)], ['1', '2', '3', '4'])).sent).toHaveLength(2);
  });
  it('writing the same thing again is no progress', async () => {
    expect((await run([now({ deliverables: missing, calls: [wrote('x.md')] }), now({ deliverables: missing, calls: [wrote('x.md'), wrote('x.md')] })], ['1', '2', '3'])).sent).toHaveLength(1);
  });
  it('an answer cut off at the limit is asked for in parts, twice at most, and nothing else is said with it', async () => {
    const r = await run([now({ cutOff: true, incomplete: true, deliverables: missing })], ['', '', '']);
    expect(r.sent).toHaveLength(2); expect(r.sent[0]).toMatch(/first part now with write_file/); expect(r.sent[0]).not.toMatch(/Still missing on the disk/);
  });
  it('no round when it cannot be done, or when a job of this turn still runs', async () => {
    expect(await run([now({ cannot: 'this folder is read-only', deliverables: missing, reply: 'I will write it now.' })], ['x'])).toMatchObject({ rounds: 0, end: 'cannot' });
    expect(await run([now({ running: true, reply: 'I will write it now.' })], ['x'])).toMatchObject({ rounds: 0, end: 'running' });
  });
  it('open steps of the plan count for every tool, and not when the work is proven', () => {
    const t = { calls: [wrote('a.md')], reply: 'The first file is there.' };
    expect(ids(now({ ...t, planOpen: ['Write b.md'] }))).toEqual(['steps_open']); expect(ids(now(t))).toEqual([]);
    expect(ids(now({ ...t, planOpen: ['Write b.md'], reply: 'Shall I use the blue one or the red one for b.md?' }))).toEqual([]);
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
    const box = fs.mkdtempSync(path.join(os.tmpdir(), 'claimed-')); // a name with spaces (31 December 2026)
    try {
      fs.writeFileSync(path.join(box, 'mail to choir - friendly.md'), 'x');
      expect(claimedButMissing('I created the file mail to choir - friendly.md for you.', [], box)).toEqual([]);
      expect(claimedButMissing('I created `friendly.md` for you.', [], box)).toEqual(['friendly.md']);
    } finally { fs.rmSync(box, { recursive: true, force: true }); }
  });
  // Before the gate this turn had four messages for the one fact that nothing was written, and the first of them ordered notes.txt.
  it.each(['Create plan.md with three lines about bees', 'Compare all the files in this folder and write summary.md', 'Leg eine Datei plan.md mit drei Zeilen über Bienen an'])('a model that only says "Done" is asked once: %s', async (ask) => {
    h = await createPiHarness({ files: { 'a.txt': 'one', 'b.txt': 'two' }, script: () => ({ text: 'Done. I have saved it to notes.txt.' }) });
    const t = await h.run(ask);
    expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
    expect(fs.existsSync(path.join(h.workspace, 'notes.txt'))).toBe(false);
    expect(getTurnReceipt(h.db, t.attemptId)!.state).not.toBe('VERIFIED'); expect(t.reply).toMatch(/NOT DONE|PARTLY DONE|Not done/);
  }, 90_000);
  it('the model reads the page and then says nothing: the order goes on, it is not turned into advice', async () => {
    let n = 0;
    h = await createPiHarness({ files: { 'index.html': '<p>Telefon: 0731 555 0142</p>\n' }, script: (c) => {
      n += 1;
      if (n === 1) return { tool: { name: 'read_file', args: { filePath: 'index.html' } } };
      if (n === 2) return { text: '' };
      if (/Check by Pandesh/.test(JSON.stringify(c.messages.at(-1)))) return { tool: { name: 'write_file', args: { filePath: 'index.html', find: '0142', replace: '0188' } } };
      return { text: 'Die neue Nummer steht auf der Seite.' };
    } });
    const t = await h.run('Die Telefonnummer auf unserer Seite stimmt nicht mehr, die neue ist 0731 555 0188. Und schreib bitte dazu, dass wir im Januar Urlaub machen.');
    expect(t.events.filter((e) => e.eventType === 'completion_gate_round').map((e) => JSON.stringify(e.metadata))[0]).toContain('no_reply');
    expect(fs.readFileSync(path.join(h.workspace, 'index.html'), 'utf8')).toContain('0188');
  }, 60_000);
  it('"and open it": Pandesh opens the finished file itself, without asking the model again', async () => {
    vi.mocked(fileOpener.open!).mockClear();
    let step = 0; h = await createPiHarness({ script: () => (++step === 1 ? { tool: { name: 'write_file', args: { filePath: 'bees.md', content: '# Bees\nThey fly.' } } } : { text: 'bees.md is written.' }) });
    const t = await h.run('Write a note about bees to bees.md and open it');
    expect(t.modelCalls).toHaveLength(2); expect(vi.mocked(fileOpener.open!).mock.calls.map(([f]) => path.basename(f))).toEqual(['bees.md']);
    expect(t.reply).toContain('**Opened by Pandesh:** bees.md');
  }, 60_000);
  it('a file that was cut off at the length limit is written in parts', async () => {
    const seen: string[] = []; let n = 0;
    h = await createPiHarness({ script: (c) => {
      seen.push(JSON.stringify(c.messages.at(-1))); n += 1;
      if (n <= 2) return { text: n === 1 ? 'Here is the page: <html><body><h1>Bees' : '', cutOff: true };
      if (n === 3) return { tool: { name: 'write_file', args: { filePath: 'bees.md', content: '# Bees\nThey fly.' } } };
      return { text: 'bees.md is written.' };
    } });
    const t = await h.run('Write a long text about bees to bees.md');
    expect(seen.filter((s) => /first part now with write_file/.test(s))).toHaveLength(2);
    expect(fs.existsSync(path.join(h.workspace, 'bees.md'))).toBe(true); expect(t.reply).toContain('bees.md is written'); expect(t.modelCalls).toHaveLength(4);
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

describe('a look at what the program prints', () => {
  const look = { id: 'printed', toLookAt: true, say: 'This is what the program prints now.' };
  const run = async (next: string) => { let taken: string | null = null; let n = 0; const sent: string[] = [];
    await runCompletionGate({ look: async () => now({ didWork: true, reply: 'Your star is ready: star.stl.', calls: [wrote('plan.md')] }), send: async (m) => { sent.push(m); return next; }, take: (r) => { taken = r; }, record: () => undefined, stopped: () => false, toLookAt: async () => (n++ ? null : look) });
    return { taken, sent }; };
  it('found nothing: the answer from before stays', async () => { const r = await run('**ALL RIGHT.**'); expect(r.sent).toHaveLength(1); expect(r.sent[0]).toContain('reply only: ALL RIGHT'); expect(r.taken).toBeNull(); });
  it('found something: the new answer counts', async () => expect((await run('The wall was too thin; it is 1.2 mm now.')).taken).toBe('The wall was too thin; it is 1.2 mm now.'));
});
