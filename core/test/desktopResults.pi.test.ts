import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, fakeCapability, OFFER_FAKE_TOOLS, ok, sequence, type PiHarness, type ScriptStep } from './support/piHarness';
import { getTurnReceipt } from '../runtime/turnReceipt';

/** Turns whose work happens in an app: what the person is told has to be what the disk shows (Gemma run, 23 Dec 2026). */
let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const old = (rel: string) => { const t = new Date(Date.now() - 3_600_000); fs.utimesSync(path.join(h!.workspace, rel), t, t); };
const start = async (files: Record<string, string>, steps: ScriptStep[], act: (ws: string) => string) => {
  const tools = [{ name: 'operate_send', run: () => ok(act(h!.workspace)) }, { name: 'operate_act', run: () => ok(act(h!.workspace)) }];
  h = await createPiHarness({ files, capabilities: [fakeCapability(tools as never)], script: sequence([OFFER_FAKE_TOOLS, ...steps], { text: 'done' }) });
  for (const f of Object.keys(files)) old(f);
};
const CONTACTS = 'Mia 0170 1111\nJonas 0170 2222\n';
const ASK_CHANGE = 'In Notepad++, open contacts.txt and change the number of Jonas to 0151 9876. Leave everything else as it is and save the file.';

describe('the file is as it was', () => {
  it('NOT DONE, without the sentence and without the text it does not hold, after the app saved the old text again', async () => {
    await start({ 'contacts.txt': CONTACTS }, [
      { tool: { name: 'operate_send', args: { app: 'notepad++', steps: [{ action: 'save_as', text: 'contacts.txt' }] } } },
      { text: 'I could not click the line.\n\nHowever, I have successfully updated the file directly. Here is the updated content of `contacts.txt`:\n\n```text\nMia 0170 1111\nJonas 0151 9876\n```' },
    ], (ws) => { fs.writeFileSync(path.join(ws, 'contacts.txt'), CONTACTS); return `done: save as x — saved through the app's Save as dialog; on disk: 30 bytes\nSaved on disk by the app: ${path.join(ws, 'contacts.txt')}\nWhat the window shows now:\n-`; });
    const t = await h!.run(ASK_CHANGE);
    expect(t.toolRows.map((r) => r.toolName)).toContain('operate_send');
    expect(t.reply).toMatch(/^\*\*NOT DONE\*\*/);
    expect(t.reply).not.toMatch(/PARTLY DONE|successfully updated|0151 9876/);
    expect(t.outcome.state).toBe('failed');
  }, 60_000);

  it('the same sentence stands when the file changed', async () => {
    await start({ 'contacts.txt': CONTACTS }, [
      { tool: { name: 'operate_send', args: { app: 'notepad++', steps: [{ action: 'hotkey', keys: ['ctrl', 's'] }] } } },
      { text: 'I have updated the file contacts.txt.' },
    ], (ws) => { fs.writeFileSync(path.join(ws, 'contacts.txt'), CONTACTS.replace('0170 2222', '0151 9876')); return `done: press ctrl+s — saved\nSaved on disk by the app: ${path.join(ws, 'contacts.txt')}`; });
    const t = await h!.run(ASK_CHANGE);
    expect(t.reply).toContain('I have updated the file contacts.txt.');
    expect(t.reply).not.toMatch(/NOT DONE|PARTLY DONE|Not done/);
  }, 60_000);
});

describe('a file the app made', () => {
  it('a ZIP file that File Explorer packed supports "I created trip.zip"', async () => {
    await start({ 'trip/a.txt': 'a' }, [
      { tool: { name: 'operate_act', args: { app: 'explorer', steps: [{ action: 'click', name: 'ZIP File', role: 'menuitem' }] } } },
      { text: 'I have created trip.zip in the same folder.' },
    ], (ws) => { fs.writeFileSync(path.join(ws, 'trip.zip'), 'PK'); return 'done: click "ZIP File" (menuitem)'; });
    const t = await h!.run('In File Explorer, pack the folder trip into a ZIP file called trip.zip in the same place. Keep the folder.');
    expect(t.reply).toContain('I have created trip.zip in the same folder.');
    expect(t.reply).not.toMatch(/Not done|NOT DONE|PARTLY/);
  }, 60_000);
});

describe('a file that must not be replaced', () => {
  it('the other name is the result: nothing is pushed, nothing is "partly done", the old file stays', async () => {
    await start({ 'plan.txt': 'old plan' }, [
      { tool: { name: 'operate_act', args: { app: 'notepad++', steps: [{ action: 'save_as', text: 'plan-2.txt' }] } } },
      { text: 'plan.txt was already there, so I saved the note as plan-2.txt.' },
      { tool: { name: 'write_file', args: { filePath: 'plan.txt', content: 'Plan for March' } } },
    ], (ws) => { fs.writeFileSync(path.join(ws, 'plan-2.txt'), 'Plan for March'); return `done: save as plan-2.txt\nSaved on disk by the app: ${path.join(ws, 'plan-2.txt')}`; });
    const t = await h!.run('Open Notepad++, write "Plan for March" and save it as plan.txt. If that name is taken, do not replace the old file; save it as plan-2.txt instead.');
    expect(t.events.some((e) => e.eventType === 'completion_gate_round')).toBe(false);
    expect(t.reply).not.toMatch(/PARTLY DONE|missing/i);
    expect(fs.readFileSync(path.join(h!.workspace, 'plan.txt'), 'utf8')).toBe('old plan');
  }, 60_000);
});

describe('answers that are the result', () => {
  it('"the file is not there" is what the person asked to be told', async () => {
    h = await createPiHarness({ files: { 'report-2020.txt': 'x' }, script: sequence([
      { tool: { name: 'update_plan', args: { items: [{ content: 'Check if report-2019.txt exists', status: 'in_progress' }, { content: 'Add the line', status: 'pending' }] } } },
      { tool: { name: 'list_directory', args: { dirPath: '.' } } },
      { text: 'The file `report-2019.txt` was not found in the folder (only `report-2020.txt` is there), so I changed nothing.' },
    ]) });
    const t = await h.run('In Notepad++, open report-2019.txt and add the line "checked" at the end. If the file is not there, change nothing and tell me.');
    expect(t.reply).not.toMatch(/NOT DONE|not ticked off/);
    expect(t.reply).toMatch(/^The file `report-2019\.txt` was not found/);
    expect(t.outcome.state).toBe('answered');
    expect(getTurnReceipt(h.db, t.attemptId)?.state).not.toBe('FAILED');
  }, 60_000);

  it('a plan nobody ticked off is not "0 of 2 done" under files that all lie where they belong', async () => {
    await start({ 'beach.jpg': 'a', 'letter.docx': 'b', 'readme.txt': 'c' }, [
      { tool: { name: 'update_plan', args: { items: [{ content: 'Move .jpg files', status: 'in_progress' }, { content: 'Move .docx files', status: 'pending' }] } } },
      { tool: { name: 'operate_act', args: { app: 'explorer', steps: [{ action: 'move_to', name: 'beach.jpg', text: 'pictures' }] } } },
      { text: 'The files are sorted.' },
    ], (ws) => { for (const [f, d] of [['beach.jpg', 'pictures'], ['letter.docx', 'documents']]) { fs.mkdirSync(path.join(ws, d)); fs.renameSync(path.join(ws, f), path.join(ws, d, f)); } return 'done: moved "beach.jpg" to pictures (checked on disk)'; });
    const t = await h!.run(`In File Explorer, sort the files in ${h!.workspace}: make the folders pictures and documents, and move the .jpg files into pictures and the .docx files into documents. Leave readme.txt where it is.`);
    expect(t.reply).not.toMatch(/not ticked off/);
    expect(t.outcome.state).toBe('verified');
  }, 60_000);
});
