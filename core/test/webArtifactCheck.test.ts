import { describe, expect, it } from 'vitest';
import { browserDidNotStart, formatWebArtifactReport, parseWebChecks, passesBuildCheck, reactionOf, stubSigns, unreadWebChecks, worksInOwnLook, type WebArtifactReport } from '../runtime/webArtifactCheck';
import { buildNote, needsWork, pageFinding, pageIsAtFault, type RunPage } from '../runtime/webCheckRounds';
import { BUILD_WEB_REQUEST } from '../runtime/makeIntent';
import { groupsForText } from '../runtime/chatToolSelection';

describe('which requests are web builds', () => {
  it('selects the browser tools for pages, sites and games to build, not for other requests', () => {
    for (const ask of ['build a snake game', 'make me a simple calculator page', 'create a website for my bakery', 'write rubik_cube.html', 'code a playable tetris game', 'build me a little to-do list app'])
      expect(BUILD_WEB_REQUEST.test(ask), ask).toBe(true);
    for (const ask of ['what is a game engine?', 'summarise this page of notes', 'open paint and draw a house', 'remind me to buy milk'])
      expect(BUILD_WEB_REQUEST.test(ask), ask).toBe(false);
    expect(groupsForText('build a snake game').has('browser')).toBe(true);
  });
});

describe('build checks for web pages and games (Build 255)', () => {
  it('flags stand-in signs in the source, including a solver that only reverses the scramble', () => {
    const rubik = `<script>
      let history = [];
      function scramble() { for (let i = 0; i < 20; i++) { const m = rand(); apply(m); history.push(m); } }
      function solve() { const moves = history.slice().reverse().map(inverse); moves.forEach(apply); }
    </script>`;
    expect(stubSigns(rubik).join(' ')).toMatch(/reverses a recorded move list/);
    expect(stubSigns('<script>function onExport() {}\n// TODO wire up\n</script>').join(' ')).toMatch(/TODO.*|empty functions: onExport/);
    expect(stubSigns('<script>alert("Multiplayer coming soon")</script>').join(' ')).toMatch(/not implemented|not available/);
    expect(stubSigns('<script>function add(a, b) { return a + b; }</script>')).toEqual([]);
  });

  it('keeps only well-formed checks with at least one expectation', () => {
    const checks = parseWebChecks([
      { name: '2+3', steps: [{ action: 'click', locator: { role: 'button', name: '2' } }, { action: 'rm -rf' }], expect: [{ locator: { css: '#display' }, textIncludes: '5' }] },
      { name: 'no expectations', steps: [{ action: 'click', selector: '#x' }], expect: [] },
      { name: 'page changes', steps: [{ action: 'key', key: 'ArrowRight' }], expect: [{ changes: true }] },
      'junk',
    ]);
    expect(checks.map((c) => c.name)).toEqual(['2+3', 'page changes']);
    expect(checks[0].steps).toHaveLength(1);
    // Live 2026-12-03 (local 26B model): the expectation written inside the locator, the name as "description".
    const lifted = parseWebChecks([{ description: 'score goes up', steps: [{ action: 'key', key: 'ArrowRight' }], expect: [{ locator: { textIncludes: 'Score: 1' }, visible: true }, { locator: { css: '#score', textExcludes: 'NaN' } }] }]);
    expect(lifted[0].name).toBe('score goes up');
    expect(lifted[0].expect[0]).toEqual({ textIncludes: 'Score: 1', visible: true });
    expect(lifted[0].expect[1]).toEqual({ locator: { css: '#score' }, textExcludes: 'NaN' });
  });

  it('a page with no behaviour check opens without errors and is no failure, and warnings do not decide the verdict', () => {
    const base: WebArtifactReport = { file: 'snake.html', passed: false, loadErrors: [], externalBlocked: [], deadControls: ['Export'], quietControls: [], controlsTried: 3, keyboard: 'reacts', stubSigns: [], reaction: 'reacts', unreadChecks: 0, elements: [], checks: [], pageTextSample: '' };
    expect(formatWebArtifactReport(base)).toMatch(/^OPENS WITHOUT ERRORS: snake\.html[\s\S]*Warning — controls that changed nothing[\s\S]*every requested feature works was not tried/);
    const failed = { ...base, loadErrors: ['uncaught error: ReferenceError: food is not defined (line 12)'] };
    expect(formatWebArtifactReport(failed)).toMatch(/^FAILED: snake\.html[\s\S]*food is not defined/);
  });
});

const REPORT: WebArtifactReport = { file: 'board.html', passed: false, loadErrors: [], externalBlocked: [], deadControls: [], quietControls: [], controlsTried: 1, keyboard: 'none', stubSigns: [], reaction: 'reacts', unreadChecks: 0, elements: ['#status: "Your turn"', '.cell[data-index="0"] (empty)', 'button: "New game"'], checks: [], pageTextSample: '' };
const OK_CHECK = { name: 'the title is there', passed: true, detail: 'passed' };
const OPEN_CHECK = { name: 'X is set', passed: false, detail: 'step click failed: locator not found: text "0"' };

describe('a page that answers no input is not a working game (everyday run 2026-12-23)', () => {
  it('fails although every check of the model passed', () => {
    const reaction = reactionOf({ kinds: 1, outOfSight: false, controls: 0, still: true, reacted: false });
    expect(reaction).toBe('none');
    expect(passesBuildCheck({ loadErrors: [], reaction, checks: [OK_CHECK] })).toBe(false);
    expect(formatWebArtifactReport({ ...REPORT, reaction, checks: [OK_CHECK] })).toMatch(/^FAILED: board\.html[\s\S]*does not react/);
    expect(passesBuildCheck({ loadErrors: [], reaction: 'reacts', checks: [OK_CHECK] })).toBe(true);
  });

  it('is not said of a page where it could not be seen', () => {
    // Nothing to answer; moves by itself; a phone menu on a wide screen; a framework that listens for everything.
    expect(reactionOf({ kinds: 0, outOfSight: false, controls: 0, still: true, reacted: false })).toBe('static');
    expect(reactionOf({ kinds: 2, outOfSight: false, controls: 0, still: false, reacted: false })).toBe('not_judged');
    expect(reactionOf({ kinds: 1, outOfSight: true, controls: 0, still: true, reacted: false })).toBe('not_judged');
    expect(reactionOf({ kinds: 16, outOfSight: false, controls: 0, still: true, reacted: false })).toBe('not_judged');
    expect(reactionOf({ kinds: 16, outOfSight: false, controls: 3, still: true, reacted: false })).toBe('none');
    expect(passesBuildCheck({ loadErrors: [], reaction: 'static', checks: [OK_CHECK] })).toBe(true);
  });
});

it('a page to read passes when it opens cleanly; one with a dead button or an unread check does not', () => {
  const read = { ...REPORT, reaction: 'static' as const, controlsTried: 0, checks: [], unreadChecks: 0 };
  expect(passesBuildCheck(read)).toBe(true); expect(formatWebArtifactReport({ ...read, passed: true })).toMatch(/^PASSED[\s\S]*A page to read/);
  for (const over of [{ deadControls: ['Save'] }, { unreadChecks: 1 }, { loadErrors: ['x'] }, { stubSigns: ['TODO'] }, { reaction: 'reacts' as const }]) expect(passesBuildCheck({ ...read, ...over })).toBe(false);
});

describe('a wrong check is repaired or judged; the work is not handed over for it (everyday run 2026-12-23)', () => {
  it('reads a check with one step and one expectation written without lists, and counts what it cannot read', () => {
    const raw = [{ action: 'click', locator: { role: 'button', name: 'New game' }, expect: { visible: true } }, { action: 'click', selector: '#a', expect: { textIncludes: 'X' } }, { steps: { action: 'key', key: 'Enter' }, expect: [{ changes: true }] }, { name: 'nothing expected' }];
    const checks = parseWebChecks(raw);
    expect(checks).toHaveLength(3);
    expect(checks[0]).toMatchObject({ steps: [{ action: 'click', locator: { role: 'button', name: 'New game' } }], expect: [{ visible: true }] });
    expect(checks[2].steps).toMatchObject([{ action: 'key', key: 'Enter' }]);
    expect(unreadWebChecks(raw)).toBe(1);
    const text = formatWebArtifactReport({ ...REPORT, unreadChecks: 1 });
    expect(text).toMatch(/1 check\(s\) could not be read/);
    expect(text).not.toMatch(/No behaviour checks were given/);
    expect(text).toMatch(/can point to[\s\S]*\.cell\[data-index="0"\]/);
  });

  const run = (over: Partial<WebArtifactReport>): RunPage => { const report = { ...REPORT, ...over }; return { report, text: formatWebArtifactReport(report), checks: [{ name: 'X is set' }] }; };

  it('asks for better checks when the page works, for a better page when it does not', () => {
    expect(pageFinding([run({ checks: [OPEN_CHECK] })])).toMatch(/The page works[\s\S]*Do not rewrite the page for them/);
    for (const broken of [{ loadErrors: ['uncaught error'] }, { reaction: 'none' as const }, { deadControls: ['Play'] }, { stubSigns: ['TODO'] }]) {
      expect(worksInOwnLook({ ...REPORT, ...broken })).toBe(false);
      expect(pageFinding([run({ checks: [OPEN_CHECK] }), run({ ...broken, checks: [OPEN_CHECK] })])).toMatch(/Fix what fails now \(rewrite the file/);
    }
  });

  it('decides with one closed question whose fault an open check is; only a clear answer counts against the page', async () => {
    const asked: string[] = [];
    const deps = (answer: string) => ({ baseUrl: 'http://127.0.0.1:9', model: 'm', fetchImpl: (async (url: string, init?: { body?: string }) => {
      if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [{ name: 'm', context_length: 8192 }] }));
      asked.push(String(init?.body)); return new Response(JSON.stringify({ message: { content: answer } }));
    }) as unknown as typeof fetch });
    const open = run({ checks: [OK_CHECK, OPEN_CHECK] });
    expect(await pageIsAtFault(deps('CHECK'), 'a tic-tac-toe', open)).toBe(false);
    expect(await pageIsAtFault(deps('PAGE'), 'a tic-tac-toe', open)).toBe(true);
    expect(await pageIsAtFault(deps(''), 'a tic-tac-toe', open)).toBe(false);
    expect(asked[0]).toMatch(/a tic-tac-toe[\s\S]*data-index[\s\S]*locator not found/);
    // Nothing is asked when the page itself fails, or when there is no check that could speak against it.
    asked.length = 0;
    expect(await pageIsAtFault(deps('CHECK'), 'x', run({ reaction: 'none', checks: [OK_CHECK] }))).toBe(true);
    expect(await pageIsAtFault(deps('CHECK'), 'x', { report: null, text: 'could not be run', checks: [] })).toBe(true);
    expect(await pageIsAtFault(deps('PAGE'), 'x', run({ unreadChecks: 2 }))).toBe(false);
    // Match 8: a warning that "may be fine", and a browser of Pandesh's own that did not start, are nothing against the page.
    expect(await pageIsAtFault(deps('PAGE'), 'x', run({ deadControls: ['Export'], checks: [] }))).toBe(false);
    expect(await pageIsAtFault(deps('PAGE'), 'x', { report: null, text: '', checks: [], notRun: true })).toBe(false);
    // The test window was too slow for the wait: that is not the page.
    const slow = { ...OPEN_CHECK, name: 'it stops by itself', detail: 'step wait failed: only 19 of the 45 seconds went by for the page, because it draws slowly' };
    expect(await pageIsAtFault(deps('PAGE'), 'x', run({ checks: [OK_CHECK, slow] }))).toBe(false);
    expect(buildNote(run({ checks: [OK_CHECK, slow] }), false)).toMatch(/Not checked: "it stops by itself" \(my test window is too slow to wait that long\)/);
    expect(asked).toEqual([]);
    expect(await pageIsAtFault(deps('PAGE'), 'x', run({ checks: [slow, OPEN_CHECK] }))).toBe(true);
  });

  it('says under the answer what was seen and what was not, and calls only a broken page broken', () => {
    const open = run({ checks: [OK_CHECK, OPEN_CHECK] });
    expect(buildNote(open, false)).toMatch(/opens without errors and reacts to input\. Checked and right: "the title is there"\. Not checked: "X is set"/);
    expect(buildNote(open, false)).not.toMatch(/not working/);
    expect(buildNote(open, true)).toMatch(/not working yet/);
    expect(buildNote(run({ deadControls: ['Export'], checks: [] }), false)).toMatch(/opens without errors and reacts to input\. Nothing visible happened on: "Export"\./);
    const notRun = { file: 'a.html', report: null, text: '', checks: [], notRun: true as const };
    expect(buildNote(notRun, false)).toMatch(/did not start, so a\.html is saved but was not tried/); expect(needsWork(notRun)).toBe(false);
    expect(browserDidNotStart(new Error('browser debug port did not become ready: fetch failed'))).toBe(true); expect(browserDidNotStart(new Error('page evaluation failed'))).toBe(false);
    expect(buildNote(run({ passed: true, checks: [OK_CHECK] }), false)).toMatch(/^\*\*Checked by Pandesh \(ran it\):\*\* PASSED/);
  });
});
