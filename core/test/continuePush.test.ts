import { afterEach, describe, expect, it } from 'vitest';
import { announcesNextStep, ordersOrAgrees } from '../runtime/continuePush';
import { afterToolResult, createPiHarness, type PiHarness, type TurnRecord } from './support/piHarness';

/** Core pushed the model on, and it made files and ran commands nobody had asked for (Build 343, Strata, 22 Dec 2026). */
let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const PUSH = /Your reply says that you will do something next|Continue now:|File check by Pandesh/;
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

describe('a push by Core does nothing the person did not ask for', () => {
  it('"I have only one worker" about a plan: no command runs, no file is made, no card', async () => {
    const { t, told, files } = await pushed('I have only one worker.', 'Then it is one after the other. I am starting the backup now.', { name: 'write_file', args: { filePath: 'backup_manifest.csv', content: 'x' } });
    expect(types(t)).toContain('announced_step_continued');
    expect(types(t)).toContain('unasked_action_refused');
    expect(told).toMatch(/did not ask/);
    expect(files).toEqual([]); expect(t.approvals).toEqual([]);
    expect(t.reply).toContain('one after the other');
  }, 60_000);

  it('a reply that claims a file for a plan: none is made afterwards', async () => {
    const { t, files } = await pushed('Plan backup, then file indexing, then report generation.', 'Created `index.md` with the plan.', { name: 'write_file', args: { filePath: 'index.md', content: '# Index' } });
    expect(types(t)).toContain('claimed_file_missing_recovery');
    expect(files).toEqual([]);
  }, 60_000);

  it('a finished answer that ends on an offer is left alone', async () => {
    const note = 'Shopping list\n- Flax seed\n- Oat milk\n\nIf you meant a note for someone else, tell me the wording and I\'ll draft that instead.';
    h = await createPiHarness({ script: () => ({ text: note }) });
    const t = await h.run('Give me a list for vegan baking.');
    expect(types(t)).not.toContain('announced_step_continued');
    expect(t.reply).toBe(note);
  }, 60_000);

  it('what was ordered is still carried out after the push', async () => {
    const { t, files } = await pushed('Write the plan to plan.md', 'Good. I will now create the file.', { name: 'write_file', args: { filePath: 'plan.md', content: '# Plan' } });
    expect(types(t)).toContain('announced_step_continued');
    expect(types(t)).not.toContain('unasked_action_refused');
    expect(files).toContain('plan.md');
  }, 60_000);
});

it('knows an order or a yes from a remark, a question and a wish for text', () => {
  for (const q of ['Go ahead', 'Yes, do it', 'ok', 'Continue', 'Ja, mach das', 'Weiter', 'now run the tests', 'Go ahead and build it', 'Please rename the file to x.md', 'Can you save this as a PDF?', 'Read notes.txt and then delete it', 'Looks good. Send it.', 'make it blue', 'Erstelle eine Datei mit den Zahlen'])
    expect(ordersOrAgrees(q), q).toBe(true);
  for (const q of ['I have only one worker.', 'Plan backup, then file indexing, then report generation.', 'Give me a short shopping note.', 'What if the first step fails?', 'Give me an acceptance checklist.', 'Actually stay with Windows 11.', 'How do I run the tests?', 'The test still fails', 'What does the build script do?', 'Why did you open that?', 'Is it safe to delete node_modules?', 'I only have 15 minutes.'])
    expect(ordersOrAgrees(q), q).toBe(false);
});

it('an announcement is one only when it does not wait for the person', () => {
  for (const s of ['Let me build the dashboard now, then verify it.', 'All data is there. I\'ll write the report next.', 'Next, I will run the check.']) expect(announcesNextStep(s), s).toBe(true);
  for (const s of ['Tell me the wording and I\'ll draft that instead.', 'If you like, I will create the file.', 'Once you confirm, I\'ll run it.', 'Shall I write it down?', 'Let me know what to change.', 'Would you like more? I\'ll add it then?']) expect(announcesNextStep(s), s).toBe(false);
});
