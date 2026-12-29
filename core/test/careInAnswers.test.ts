import { expect, it } from 'vitest';
import { allergyFact, textForOthersFact } from '../runtime/careInAnswers';
import { buildNote, type RunPage } from '../runtime/webCheckRounds';
import { formatWebArtifactReport } from '../runtime/webArtifactCheck';

it('an allergy anywhere in the talk is kept in mind, in both languages; food alone is none', () => {
  for (const t of ['And please no nuts, one child has an allergy.', 'one must not have nuts', 'Is there a gluten-free cake?', 'Mein Sohn hat eine Nussallergie, er ist allergisch', 'Sie verträgt keine Milch']) expect(allergyFact(['Hello', t]), t).toContain('marzipan');
  for (const t of ['What do I cook on Saturday?', 'Buy nuts and milk', 'The alley is dark']) expect(allergyFact([t]), t).toBeNull();
});
it('a text for other people holds nothing invented; a question about mails is none', () => {
  for (const t of ['And now a short message for the helpers that I can send in our group.', 'Write a letter to my landlord', 'Schreib eine nette Einladung für die Nachbarn', 'Draft an email to the school']) expect(textForOthersFact(t), t).toContain('no promise');
  for (const t of ['Did I get an email from the bank?', 'What is a letter of intent?', 'How many messages are unread?']) expect(textForOthersFact(t), t).toBeNull();
});

const page = (over: Record<string, unknown> = {}): RunPage => {
  const report = { file: 'plan.html', passed: true, loadErrors: [], reaction: 'static', keyboard: 'not_tried', checks: [], deadControls: [], quietControls: [], stubSigns: [], controlsTried: 0, externalBlocked: [], elements: [], unreadChecks: 0, screenshotPath: 'C:\\Temp\\x.png', ...over };
  return { file: 'plan.html', report, text: formatWebArtifactReport(report as never) } as never;
};
it('under a page that is only read stands no record of the check; under one that is used a short one, without the path of a picture', () => {
  expect(buildNote(page(), false)).toBe('');
  const used = buildNote(page({ reaction: 'reacts', controlsTried: 3, checks: [{ name: 'the sum is right', passed: true }] }), false);
  expect(used).toMatch(/^\*\*Checked by Pandesh \(ran it\):\*\* PASSED/); expect(used).toContain('the sum is right'); expect(used).not.toMatch(/Screenshot|C:\\|No errors while/);
});
