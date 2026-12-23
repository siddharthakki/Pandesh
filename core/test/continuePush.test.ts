import { afterEach, describe, expect, it } from 'vitest';
import { announcesNextStep, asksAReader, clearlyTalk } from '../runtime/continuePush';
import { afterToolResult, createPiHarness, type PiHarness, type TurnRecord } from './support/piHarness';

/** Core pushed the model on, and it made files and ran commands nobody had asked for (Build 343, Strata, 22 Dec 2026). */
let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const PUSH = /Check by Pandesh: the request is not finished/;
/** The first reply; after Core's push the model tries the tool, and then says what it was told. */
async function pushed(ask: string, reply: string, tool: { name: string; args: Record<string, unknown> }): Promise<{ t: TurnRecord; told: string; files: string[] }> {
  let told = ''; let tried = false;
  h = await createPiHarness({
    answer: 'approve',
    script: (call) => {
      const last = JSON.stringify(call.messages[call.messages.length - 1]?.content ?? '');
      if (!tried && PUSH.test(last)) { tried = true; return { tool }; }
      if (tried) { told ||= afterToolResult(call) ?? ''; return { text: 'With one worker the steps run one after the other: backup, index, report.' }; }
      return { text: reply };
    },
  });
  const t = await h.run(ask);
  return { t, told, files: h.workspaceFiles() };
}
const types = (t: TurnRecord) => t.events.map((e) => e.eventType);
const pushedFor = (t: TurnRecord) => t.events.filter((e) => e.eventType === 'completion_gate_round').flatMap((e) => (e.metadata as { findings: string[] }).findings);

describe('a push by Core does nothing the person did not ask for', () => {
  it('"I have only one worker" about a plan: no command runs, no file is made, no card', async () => {
    const { t, told, files } = await pushed('I have only one worker.', 'Then it is one after the other. I am starting the backup now.', { name: 'write_file', args: { filePath: 'backup_manifest.csv', content: 'x' } });
    expect(pushedFor(t)).toHaveLength(1);
    expect(types(t)).toContain('unasked_action_refused');
    expect(told).toMatch(/not as an order/);
    expect(files).toEqual([]); expect(t.approvals).toEqual([]);
    expect(t.reply).toContain('one after the other');
  }, 60_000);

  it('a reply that claims a file for a plan: none is made afterwards', async () => {
    const { t, files } = await pushed('Plan backup, then file indexing, then report generation.', 'Created `index.md` with the plan.', { name: 'write_file', args: { filePath: 'index.md', content: '# Index' } });
    expect(pushedFor(t)).toEqual(['claimed_file_missing']);
    expect(files).toEqual([]);
  }, 60_000);

  it('a finished answer that ends on an offer is left alone', async () => {
    const note = 'Shopping list\n- Flax seed\n- Oat milk\n\nIf you meant a note for someone else, tell me the wording and I\'ll draft that instead.';
    h = await createPiHarness({ script: () => ({ text: note }) });
    const t = await h.run('Give me a list for vegan baking.');
    expect(pushedFor(t)).toEqual([]);
    expect(t.reply).toBe(note);
  }, 60_000);

  it('what was ordered is still carried out after the push', async () => {
    const { t, files } = await pushed('Write the plan to plan.md', 'Good. I will now create the file.', { name: 'write_file', args: { filePath: 'plan.md', content: '# Plan' } });
    expect(pushedFor(t)).toHaveLength(1);
    expect(types(t)).not.toContain('unasked_action_refused');
    expect(files).toContain('plan.md');
  }, 60_000);
});

const ORDERS = [
  // Not one of these ten starts with a verb a list would hold (review of #379).
  'I need a spreadsheet of my expenses', 'Turn this folder into a zip', 'Get my downloads folder tidy', 'Kannst du mir eine Datei mit den Terminen erstellen?', 'Bitte lege einen Ordner Rechnungen an', 'I want a reminder for the dentist tomorrow at 9',
  'The tests are failing, get them green', 'Play some music', 'bro the invoice is wrong, correct it', 'Extract the tables from report.pdf into excel',
  'Go ahead', 'Yes, do it', 'ok', 'Ja, mach das', 'now run the tests', 'Can you save this as a PDF?', 'Could you tidy my desktop?', 'Looks good. Send it.', 'Which files are old? Archive them.', 'make it blue', 'Is there a way you could rename these?',
  'Why don\'t you open it?', 'Give me a spreadsheet of my expenses', 'List the invoices in a file', 'Summarize this into notes.md', 'Show me the budget as a PDF', 'I have a bug in calc.py, sort it out', 'My report needs a new cover page', 'Same for March', 'Ich brauche eine Liste als Datei', 'Plan my week and put it in my calendar', 'Give me this summary every morning', 'Give me the news daily', 'Tell me tomorrow at 9 what is due',
];
const TALK = [
  'I have only one worker.', 'Plan backup, then file indexing, then report generation.', 'Give me a short shopping note.', 'Where is my file?', 'What should I cook tonight?', 'Should I rent or buy?', 'How do I write a CV?', 'Explain a build', 'Plan my week',
  'What if the first step fails?', 'Give me an acceptance checklist.', 'I only have 15 minutes.', 'How do I run the tests?', 'What does the build script do?', 'Is it safe to delete node_modules?', 'Can you explain how a mortgage works?', 'My PC is slow. What should I check first?', 'Wie spät ist es?', 'Give me the first two steps only.', 'Which is better for large spreadsheets?',
];
it.each(ORDERS)('may be an order, so it is pushed as before: %s', (q) => expect(clearlyTalk(q)).toBe(false));
it.each(TALK)('is clearly talk: %s', (q) => expect(clearlyTalk(q)).toBe(true));

it('asking the Research or Reviewer specialist is a lookup, the others may act', () => {
  expect(['research', 'reviewer', 'coding', 'operations'].map((agent) => asksAReader('delegate_to_agent', { agent }))).toEqual([true, true, false, false]);
});

it('an order without any known verb is carried out after the push', async () => {
  const { t, files } = await pushed('I need a spreadsheet of my expenses', 'Good. I will now create the file.', { name: 'write_file', args: { filePath: 'expenses.csv', content: 'Item,Amount' } });
  expect(types(t)).not.toContain('unasked_action_refused');
  expect(files).toContain('expenses.csv');
}, 60_000);

it('an announcement is one only when it does not wait for the person', () => {
  for (const s of ['Let me build the dashboard now, then verify it.', 'All data is there. I\'ll write the report next.', 'Next, I will run the check.']) expect(announcesNextStep(s), s).toBe(true);
  for (const s of ['Tell me the wording and I\'ll draft that instead.', 'If you like, I will create the file.', 'Once you confirm, I\'ll run it.', 'Shall I write it down?', 'Let me know what to change.', 'Would you like more? I\'ll add it then?']) expect(announcesNextStep(s), s).toBe(false);
});
