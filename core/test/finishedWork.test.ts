/**
 * Finished work is not talked down, and a false "done" is still caught. Both directions from the runs of 23 Dec 2026: five requests were done and
 * the person was told they were not, because a refused step on the way, a tool missing from a list of names, a question taken for something to
 * build, or an explanation taken for a promise decided. The end state decides, from each tool's own read-back.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { leadStatusLine, withholdUnsupportedActionClaims, WROTE_NOTHING_NEW } from '../runtime/actionClaims';
import { auditPromises } from '../runtime/assistantStatus';
import { messageGroups } from '../runtime/chatToolSelection';
import { asksToBeTold, classifyRequestKind, remindsAtATime, requestNeeds } from '../runtime/makeIntent';
import { evaluateTurnOutcome, fileProvenBy, judgeTurn, madeGoodLater, type CallVerification, type TurnToolCall } from '../runtime/turnOutcome';
import { createPiHarness, sequence, type PiHarness } from './support/piHarness';

const BOX = path.join(os.tmpdir(), 'finished-work'); const at = (name: string) => path.join(BOX, name);
const file = (name: string, covers?: boolean): CallVerification => ({ ok: true, checks: [{ name: 'file_exists', ok: true, detail: at(name) }], ...(covers === undefined ? {} : { coversObjective: covers }) });
const row = (covers?: boolean): CallVerification => ({ ok: true, checks: [{ name: 'row_exists', ok: true }], ...(covers === undefined ? {} : { coversObjective: covers }) });
const done = (tool: string, args: object, verification?: CallVerification, text = 'ok'): TurnToolCall => ({ tool, args, status: 'completed', result: { content: [{ type: 'text', text }], ...(verification ? { details: { verification } } : {}) } });
const no = (tool: string, args: object, text = 'NOT DONE, and no approval was asked: the user wants a PDF, not an Office file.'): TurnToolCall => ({ tool, args, status: 'failed', result: { isError: true, content: [{ type: 'text', text }] } });
const judge = (calls: TurnToolCall[], extra: Partial<Parameters<typeof judgeTurn>[0]> = {}) => judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0, ...extra });
const lead = (calls: TurnToolCall[], reply: string) => { const o = evaluateTurnOutcome(calls); const j = judge(calls); return leadStatusLine({ reply, verdict: o.verdict, reason: o.reason, failed: o.failed, refused: o.refused, withheldCount: 0, state: j.state, cause: j.cause, stateReason: j.reason }); };

describe('the end state decides', () => {
  const pdf = { output: at('packing.pdf') };
  it('a refused step on the way to a file that is there now', () => {
    const calls = [no('create_office_document', pdf), no('export_document_pdf', pdf, 'NOT DONE, and no approval was asked: the content is only a placeholder ("Item 1", "Item 2").'), done('export_document_pdf', pdf, file('packing.pdf'))];
    expect(evaluateTurnOutcome(calls).verdict).toBe('verified'); expect(judge(calls).state).toBe('executed_unverified'); expect(lead(calls, 'I have created your packing list.')).toBeNull();
  });
  it('the same file asked for once more: it stands', () => {
    const blocks = [{ type: 'paragraph', text: 'Dear Ms Holm,' }]; const there = 'NOT DONE: "output": "letter to you.docx" already exists and was left unchanged; pass overwrite=true only if the person asked to replace it.';
    const made = done('create_office_document', { output: at('letter to you.docx'), blocks }, file('letter to you.docx', true));
    const calls = [made, no('create_office_document', { output: 'letter to you.docx', blocks }, there)];
    expect(judge(calls).state).toBe('verified'); expect(evaluateTurnOutcome(calls).verdict).toBe('verified');
    // Another text for it never went in, and a file that was there before is not the one asked for.
    expect(judge([made, no('create_office_document', { output: at('letter to you.docx'), blocks: [{ type: 'paragraph', text: 'Dear all,' }] }, there)]).state).toBe('partial');
    expect(judge([calls[1]]).state).toBe('blocked');
  });
  it('a tool nobody has heard of counts by its own read-back', () => {
    const calls = [no('create_office_document', { output: at('a.epub') }), done('make_booklet', { target: at('a.epub') }, file('a.epub', true))];
    expect(madeGoodLater(calls, 0)).toBe(true); expect(fileProvenBy(calls[1])).toBe(at('a.epub'));
    const bare = [calls[0], done('make_booklet', { target: at('a.epub') })]; expect(madeGoodLater(bare, 0)).toBe(false); // it only says so
  });
  it('there as before is not made: a call that found the text there already proves no work', () => {
    const same = done('write_file', { filePath: at('notes.txt') }, file('notes.txt', true), 'UNCHANGED: notes.txt already contains exactly this text, so nothing was written.');
    expect(fileProvenBy(same)).toBeNull(); expect(madeGoodLater([no('export_notes', { output: at('notes.txt') }), same], 0)).toBe(false);
    expect(judge([same], { unchangedFiles: ['notes.txt'] })).toMatchObject({ state: 'partial', cause: 'verification_failed' });
  });
  it('a reminder that was refused for its time and then stored', () => {
    const calls = [no('create_reminder', { title: 'Call mum' }, 'NOT DONE: the time is in the past'), done('create_reminder', { title: 'call mum' }, row(true))];
    expect(judge(calls)).toMatchObject({ state: 'verified', refused: [] }); expect(lead(calls, 'Done, I set the reminder.')).toBeNull();
  });
  it('a small change that found nothing, in a page this turn wrote and that ran and passed after it', () => {
    const page = { filePath: at('fw.html') }; const lost = no('write_file', { ...page, find: 'a', replace: 'b' }, 'NOT WRITTEN: the find text is not in the file. edit_anchor_not_found in fw.html');
    const whole = done('write_file', { ...page, content: '<p>x</p>' }, file('fw.html', true)); const passed = (t: string) => done('verify_web_artifact', { path: 'fw.html' }, undefined, t);
    expect(madeGoodLater([whole, lost, passed('PASSED: fw.html (opened and run)')], 1)).toBe(true);
    expect(madeGoodLater([whole, lost, passed('FAILED: fw.html (opened and run)')], 1)).toBe(false);
    expect(madeGoodLater([whole, lost], 1)).toBe(false);
    // The change was the order itself: the page was there before.
    expect(madeGoodLater([lost, passed('PASSED: fw.html')], 0)).toBe(false);
  });
  it('a change that was held back or sent without its new text, and then went in', () => {
    const at1 = { filePath: at('engine.ts'), find: 'export function a() {', replace: 'export function parts() {\n  return all;\n}\nexport function a() {' }; const put = (args: object) => done('write_file', args, undefined, 'Successfully wrote file: engine.ts');
    const held = no('write_file', at1, "NOT WRITTEN YET: the content must come from the user's documents"); const half = no('write_file', { filePath: at('engine.ts'), find: 'x' }, 'NOT WRITTEN: find was given without replace.');
    const calls = [held, put(at1), half, put({ filePath: at('engine.ts'), find: 'x', replace: 'y' })]; expect([madeGoodLater(calls, 0), madeGoodLater(calls, 2)]).toEqual([true, true]); expect(judge(calls).reason ?? '').not.toMatch(/reported a failure/);
    // Another change in the same file, or the change in another file, says nothing about it.
    expect(madeGoodLater([held, put({ ...at1, replace: 'export function other() {}' })], 0)).toBe(false); expect(madeGoodLater([held, put({ ...at1, filePath: at('b.ts') })], 0)).toBe(false);
    expect(judge([held, put({ ...at1, replace: 'export function other() {}' })]).state).not.toBe('verified');
  });
  it('one of two things is there: partly done, never "the requested work did not happen"', () => {
    const calls = [done('export_document_pdf', pdf, file('packing.pdf', true)), no('gmail_create_draft', { to: 'x' }, 'NOT DONE: the draft permission is not granted')];
    expect(lead(calls, 'I created the PDF and the draft.')).toMatch(/^\*\*PARTLY DONE\*\*.*gmail_create_draft did not happen/); expect(judge(calls).state).toBe('partial');
  });

  it.each<[string, TurnToolCall[]]>([
    ['only the placeholder was tried', [no('create_office_document', pdf), no('export_document_pdf', pdf, 'NOT DONE: only a placeholder ("Item 1" to "Item 5")')]],
    ['another file is there', [no('create_office_document', pdf), done('export_document_pdf', { output: at('other.pdf') }, file('other.pdf'))]],
    ['the file is there but was not made: it was opened', [no('export_document_pdf', pdf), done('open_local_file', { path: at('packing.pdf') }, row(true))]],
    ['the later read-back does not hold', [no('export_document_pdf', pdf), done('export_document_pdf', pdf, { ok: false, checks: [{ name: 'file_exists', ok: false, detail: at('packing.pdf') }], detail: 'gone' })]],
    ['it is not what was asked', [no('export_document_pdf', pdf), done('export_document_pdf', pdf, file('packing.pdf', false))]],
    ['the person said no', [no('export_document_pdf', pdf, 'NOT DONE: the user declined it'), done('make_booklet', pdf, file('packing.pdf', true))]],
    ['sending it is not making it', [no('send_to_phone', { file: at('packing.pdf') }, 'NOT DONE: no phone is connected'), done('export_document_pdf', pdf, file('packing.pdf'))]],
    ['one change of a file does not stand for another', [no('office_app_edit', { file: at('a.xlsx') }, 'NOT DONE: no such sheet'), done('office_app_edit', { file: at('a.xlsx') }, file('a.xlsx'))].slice(0, 1)],
    ['another reminder is there', [no('create_reminder', { title: 'Call mum' }, 'NOT DONE: no time'), done('create_reminder', { title: 'Water the plants' }, row(true))]],
  ])('still not done: %s', (_n, calls) => { expect(madeGoodLater(calls, 0)).toBe(false); expect(judge(calls).state).not.toBe('verified'); });

  it('a list that was not there is not replaced by an invented one', () => {
    expect(judge([done('write_file', { filePath: at('prices.md') }, file('prices.md', true))], { inputsNotFound: ['prices.pdf'] })).toMatchObject({ state: 'blocked', cause: 'input_not_found' });
  });
});

describe('claims are read against what the tools proved', () => {
  const kept = (text: string, tools: string[], made: string[] = []) => withholdUnsupportedActionClaims(text, tools, { madeDocuments: made }).withheld.length === 0;
  it.each(['I have saved the PDF attachment from the latest invoice email into D:\\box\\invoices.', "I've saved the PDF attachment into the folder D:\\box\\invoices.", 'INV-7.pdf has been saved.', 'I have downloaded the PDF for you.', 'I converted the table into a PDF.', 'The file has been created.'])('stands: %s', (s) => expect(kept(s, ['some_new_tool'], ['INV-7.pdf'])).toBe(true));
  it.each(['I saved both PDF files.', 'I saved three PDF files.', 'I saved INV-8.pdf.', 'I have deleted the file.', 'I have updated the file.', 'I created the folder invoices and the file.', 'I have printed the file.'])('does not: %s', (s) => expect(kept(s, ['some_new_tool'], ['INV-7.pdf'])).toBe(false));
  it('without proof nothing changes', () => { expect(kept('I have saved the PDF attachment.', ['gmail_search'])).toBe(false); expect(kept('I saved two attachments.', ['some_new_tool'], ['a.pdf', 'b.pdf'])).toBe(true); });
  it('a file that already had this text was not updated, and is there', () => {
    expect(kept('I have updated notes.txt with the new date.', [WROTE_NOTHING_NEW])).toBe(false); expect(kept('The text is saved in notes.txt.', [WROTE_NOTHING_NEW])).toBe(true); expect(kept('I have updated notes.txt.', ['write_file', WROTE_NOTHING_NEW])).toBe(true);
    expect(withholdUnsupportedActionClaims('I have updated notes.txt.', [WROTE_NOTHING_NEW]).text).not.toContain(':unchanged');
  });
  it('"I have forgotten it" without the tool is caught, and stands with it', () => {
    expect(kept('I have forgotten your seat preference.', ['memory_recall'])).toBe(false); expect(kept('I have forgotten your seat preference.', ['memory_forget'])).toBe(true);
  });
});

describe('an explanation is not a promise', () => {
  const audit = (reply: string) => auditPromises(reply, { activeWorker: false, canNotify: true, notifyStatement: '' });
  it.each(['A note is kept for later.\n\nA reminder is tied to a time, and I will notify you when that time arrives (e.g. at 10:00).', '* **Reminders** are for acting: I will alert you at the set time.', 'A scheduled task runs in the background at the time you choose.'])('%s', (r) => expect(audit(r)).toBeNull());
  it.each(["I'm building it now. I will notify you when it is done.", 'A reminder is an alert. The build is running and I will let you know when it is finished.', 'I will let you know when that time arrives.', 'A task is queued: I will tell you when the report is ready.'])('still corrected: %s', (r) => expect(audit(r)).toMatch(/^Correction/));
});

describe('something not to be forgotten at a time is a reminder', () => {
  const OFFERS = (m: string) => [...messageGroups(m)].filter((g) => g === 'reminders' || g === 'memory');
  it.each(["Can you make sure I don't forget to call mum on Sunday at 6pm?", "Don't let me forget the bins tomorrow morning.", "I can't forget to pay the rent on Friday, help me.", 'Please see to it that I do not forget the dentist at 14:30.', 'Nicht vergessen: Sonntag 18 Uhr Mama anrufen', 'Ich darf morgen den Müll nicht vergessen.', 'Lass mich bitte am Freitag die Miete nicht vergessen.'])('%s', (m) => {
    expect(remindsAtATime(m)).toBe(true); expect(OFFERS(m)).toEqual(['reminders']); expect(classifyRequestKind(m)).toBe('action'); expect(requestNeeds(m)).toEqual(['reminder']);
  });
  it.each(["Don't forget that my flight is at 6pm on Friday.", 'Vergiss nicht, dass ich am Montag Geburtstag habe.', 'Remember that I like the aisle seat.', 'Forget my seat preference.', "Make sure I don't forget how much I like tea.", 'How do I stop forgetting names?', 'I forgot my keys on Monday.'])('not: %s', (m) => expect(remindsAtATime(m)).toBe(false));
});

describe('a question for a number is answered with the number', () => {
  it.each(['Collect all invoices from the garden shop since May and give me the sum.', 'How much did I pay the plumber this year?', 'Look up the last three bills and add them up.', 'Rechne die Rechnungen vom Gärtner zusammen und sag mir die Summe.'])('told: %s', (m) => expect(asksToBeTold(m)).toBe(true));
  it.each(['Try buuilding agai', 'go ahead', 'Build me a page that gives me the sum.', 'Write the total into total.txt.', 'Set a reminder for 5 pm.'])('not: %s', (m) => expect(asksToBeTold(m)).toBe(false));
  it('a look-up that failed on the way does not make the answer a failure', () => {
    expect(judge([], { requestKind: 'answer', answeredFromLookups: true, otherFailed: ['gmail_collect_documents'] }).state).toBe('answered'); expect(judge([], { requestKind: 'answer', otherFailed: ['gmail_collect_documents'] }).state).toBe('failed');
  });
});

describe('whole turns', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  const record = (status: string) => ({ tool: { name: 'update_task_outcome', args: { objective: 'Add up the bills', status, successCriteria: ['the sum is told'] } } });
  const setup = async (steps: Parameters<typeof sequence>[0]) => { h = await createPiHarness({ script: sequence(steps, { text: 'The three bills add up to 60.00 EUR.' }) }); fs.writeFileSync(path.join(h.workspace, 'bills.txt'), 'a 10\nb 20\nc 30\n'); return h; };
  const unfinished = (t: { events: Array<{ eventType: string }> }) => t.events.filter((e) => e.eventType === 'turn_unfinished').length;

  it('a sum with a task record left "in progress": answered, not "nothing was built", no second model', async () => {
    await setup([record('in_progress'), { tool: { name: 'read_file', args: { filePath: 'bills.txt' } } }]); const t = await h!.run('Look at bills.txt and give me the sum.');
    expect(t.status).toBe('completed'); expect(unfinished(t)).toBe(0); expect(t.reply).toBe('The three bills add up to 60.00 EUR.');
  }, 90_000);
  it('nothing was looked at: the record still says it is unfinished', async () => {
    await setup([record('in_progress')]); const t = await h!.run('Look up the bills and give me the sum.'); expect(unfinished(t)).toBe(1);
  }, 90_000);
});

describe('a Blender project is read back by the tool itself (ship in a bottle, 2026-12-24)', () => {
  it('"verified after saving" stands after blender_run, and not after a tool that reads nothing back', () => {
    const said = 'Both files were verified after saving: all objects are present.';
    expect(withholdUnsupportedActionClaims(said, ['blender_run']).withheld).toEqual([]); expect(withholdUnsupportedActionClaims(said, ['open_local_file']).withheld).toHaveLength(1);
  });
});

it('a rule that Pandesh has just taken over is no empty promise; anything else still is', () => {
  const facts = { activeWorker: false, canNotify: false, notifyStatement: '' };
  const said = "Noted. From now on I'll run it after every change before calling a job here done, and send the work back if it fails.";
  expect(auditPromises(said, { ...facts, ruleKept: true })).toBeNull(); expect(auditPromises(`${said} I'm starting the build now.`, { ...facts, ruleKept: true })).toMatch(/nothing is running/);
});

it('an undo with a receipt that is not there, then the undo that worked: nothing is missing', () => {
  const undo = (text: string, ok: boolean) => ({ tool: 'undo_last_change', status: 'completed', args: {}, result: { content: [{ type: 'text', text }], details: { success: ok }, ...(ok ? {} : { isError: true }) } }) as unknown as TurnToolCall;
  const wrong = undo('NOT UNDONE: there is no receipt rcpt_x.', false); const done = undo('UNDONE: list.xlsx is back.', true); const kept = undo('NOT UNDONE (receipt rcpt_a): list.xlsx was changed since. Nothing was changed.', false);
  expect(madeGoodLater([wrong, done], 0)).toBe(true); expect(madeGoodLater([wrong], 0)).toBe(false); expect(madeGoodLater([wrong, kept], 0)).toBe(false); expect(madeGoodLater([kept, done], 0)).toBe(false);
});
