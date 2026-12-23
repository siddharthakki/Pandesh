/**
 * What happens after Pandesh has run a page or game that was built this turn and something did not pass.
 *
 * Two different things can be wrong: the page, or the checks the model wrote for it. A working tic-tac-toe was handed to a bigger
 * model because its checks clicked on the text "0" of cells that are empty (2026-12-23). So when Pandesh's own look says the page
 * works, the checks are what is repaired, and if some still do not pass, one closed question decides whose fault it is.
 */
import { askLoadedModel, type AnswerCheckDeps } from './answerDelivered';
import { hardToReadIn } from './pageContrast';
import { worksInOwnLook, type WebArtifactReport } from './webArtifactCheck';

/** A page that was run, or the reason why it could not be. */
export interface RunPage { text: string; report: WebArtifactReport | null; checks: unknown }

const onlyChecksOpen = (p: RunPage): boolean => Boolean(p.report && !p.report.passed && worksInOwnLook(p.report));

/** What the model is asked to do next. */
export function nextRoundPrompt(pages: RunPage[]): string {
  const open = pages.filter((p) => !p.report?.passed);
  const seen = `Build check by Pandesh — Pandesh opened and ran what you built:\n${pages.map((p) => p.text).join('\n\n')}\n\n`;
  const last = 'Only then give the final answer, saying exactly what the checks proved and what still does not work.';
  if (open.length && open.every(onlyChecksOpen)) {
    return `${seen}The page works: it opens without errors and reacts to input. What is open are your checks. Do not rewrite the page for them${open.some((p) => hardToReadIn(p.text)) ? '; change in it only the colours that are named as hard to read' : ''}. Look at each check that did not pass: does it point to something that is on the page (see the list), does it take all the steps, does it expect the words the page really shows? Correct it and call verify_web_artifact again with behaviour checks for EVERY feature the user asked for, using known answers. Change the page only where a correct check shows that it does the wrong thing. ${last}`;
  }
  return `${seen}The user asked for a working product. Fix what fails now (rewrite the file with write_file), then call verify_web_artifact on it with behaviour checks for EVERY feature the user asked for, using known answers. ${last}`;
}

const JUDGE = 'You compare one automatic check with the page it was run on. Answer with exactly one word: PAGE or CHECK.';

/** Whether the page does not do what was asked for. Only a clear "PAGE" counts against a page that works in Pandesh's own look. */
export async function pageIsAtFault(deps: AnswerCheckDeps, request: string, page: RunPage): Promise<boolean> {
  if (!onlyChecksOpen(page)) return true;
  const failed = page.report!.checks.filter((c) => !c.passed);
  // No check that could be read: nothing speaks against the page.
  if (!failed.length) return false;
  const answer = await askLoadedModel(deps, [
    { role: 'system', content: JUDGE },
    { role: 'user', content: `The user asked for:\n<<<\n${request.trim().slice(0, 1_500)}\n>>>\n\nThe page opens without errors and reacts to input. What is on it:\n${page.report!.elements.join('\n')}\n\nThe checks as they were written:\n${JSON.stringify(page.checks ?? []).slice(0, 4_000)}\n\nThese did not pass:\n${failed.map((c) => `- ${c.name}: ${c.detail}`).join('\n').slice(0, 3_000)}\n\nDo they show that the page does not do what the user asked for (PAGE)? Or do they ask the wrong thing: an element that this page has in another form, too few steps, other words than the page uses (CHECK)? Answer PAGE or CHECK.` },
  ]);
  return /\bPAGE\b/i.test(answer ?? '') && !/\bCHECK\b/i.test(answer ?? '');
}

/** The line under the answer. A page that works is not called broken because a check was. */
export function buildNote(page: RunPage, atFault: boolean): string {
  if (page.report?.passed) return `**Checked by Pandesh (ran it):** ${page.text}`;
  if (atFault || !page.report) return `**Checked by Pandesh (ran it) — not working yet:** ${page.text}`;
  const open = page.report.checks.filter((c) => !c.passed).map((c) => `"${c.name}"`);
  const proved = page.report.checks.filter((c) => c.passed).map((c) => `"${c.name}"`);
  return `**Checked by Pandesh (ran it):** ${page.report.file} opens without errors and reacts to input.${proved.length ? ` Checked and right: ${proved.join(', ')}.` : ''} Not checked: ${open.length ? `${open.join(', ')} (the check did not fit the page)` : 'whether every feature you asked for is there'}. Please try that yourself.`;
}
