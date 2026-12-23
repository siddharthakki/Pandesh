/** Text that cannot be read: the sums, the line about it, and that it goes back to the model once. The page's own part: pageContrast.live.test.ts. */
import { afterEach, describe, expect, it } from 'vitest';
import { contrastOf, hardToReadIn, hardToReadLine, seenColours, unreadableTexts, type TextOnPage } from '../runtime/pageContrast';
import { formatWebArtifactReport, passesBuildCheck, worksInOwnLook, type WebArtifactReport } from '../runtime/webArtifactCheck';
import { pageFinding } from '../runtime/webCheckRounds';
import { createBrowserCapabilityAdapter } from '../runtime/browserCapability';
import { writeDesign } from '../runtime/workshopDesignWriter';
import { createPiHarness, fakeCapability, ok, OFFER_FAKE_TOOLS, sequence, type PiHarness, type ScriptStep } from './support/piHarness';

const WHITE = [255, 255, 255] as [number, number, number];
const text = (over: Partial<TextOnPage>): TextOnPage => ({ selector: '#go', text: 'Start', fill: [255, 255, 255, 1], base: WHITE, layers: [], ...over });
const PALE = [{ selector: '#go', text: 'Start', color: '#ffffff', background: '#ffdd00', contrast: 1.32 }];

describe('the sums', () => {
  it('match the known values of WCAG', () => {
    expect(contrastOf([0, 0, 0], WHITE)).toBeCloseTo(21, 5);
    expect(contrastOf([118, 118, 118], WHITE)).toBeCloseTo(4.54, 2);
    expect(contrastOf(WHITE, WHITE)).toBe(1);
  });
  it('3.0 is the limit: just under it is named, just above it is not', () => {
    expect(unreadableTexts([text({ fill: [149, 149, 149, 1] }), text({ selector: '#ok', fill: [148, 148, 148, 1] })]).map((t) => [t.selector, t.contrast])).toEqual([['#go', 2.99]]);
  });
  it('half-transparent layers are added up, and the opacity of a box counts for all in it', () => {
    expect(seenColours(text({ fill: [0, 0, 0, 1], layers: [{ color: [0, 0, 0, 1], opacity: 1 }, { color: [255, 255, 255, 0.5], opacity: 1 }] }))).toEqual({ text: [0, 0, 0], background: [127.5, 127.5, 127.5] });
    const faded = seenColours(text({ fill: [0, 0, 0, 1], layers: [{ color: [200, 0, 0, 1], opacity: 0.5 }] }));
    expect(faded).toEqual({ text: [127.5, 127.5, 127.5], background: [227.5, 127.5, 127.5] });
  });
  it('twenty equal buttons are one thing to repair', () => {
    expect(unreadableTexts(Array.from({ length: 20 }, (_, i) => text({ text: `Cell ${i}` })))).toHaveLength(1);
  });
});

describe('the report', () => {
  const report = { file: 'a.html', passed: true, loadErrors: [], externalBlocked: [], deadControls: [], quietControls: [], controlsTried: 1, keyboard: 'none', stubSigns: [], reaction: 'reacts', unreadChecks: 0, elements: ['#go: "Start"'], checks: [{ name: 'starts', passed: true, detail: '' }], pageTextSample: '', unreadable: PALE } as WebArtifactReport;
  it('names selector, both colours and value, and a working page stays a working page', () => {
    expect(passesBuildCheck(report)).toBe(true); expect(worksInOwnLook(report)).toBe(true);
    const said = formatWebArtifactReport(report);
    expect(said).toMatch(/^PASSED/); expect(hardToReadIn(said)).toContain('#go "Start" is #ffffff on #ffdd00, contrast 1.32');
    expect(hardToReadIn(formatWebArtifactReport({ ...report, unreadable: [] }))).toBe('');
  });
  it('"do not rewrite the page" leaves room for the colours', () => {
    const open = { ...report, passed: false, checks: [{ name: 'starts', passed: false, detail: 'x' }] };
    const prompt = (r: WebArtifactReport) => pageFinding([{ text: formatWebArtifactReport(r), report: r, checks: [] }]);
    expect(prompt(open)).toMatch(/Do not rewrite the page for them; change in it only the colours/);
    expect(prompt({ ...open, unreadable: [] })).toMatch(/Do not rewrite the page for them\. /);
  });
});

describe('the design writer', () => {
  const PAGE = '<!DOCTYPE html><html><head><title>Boats</title><style>#go{background:#fd0;color:#fff}</style></head><body><h1>Boats for hire</h1><button id="go">Start</button></body></html>';
  const FIX = JSON.stringify({ replacements: [{ find: 'color:#fff', replace: 'color:#222' }] });
  const write = async (answers: string[], look: (html: string) => typeof PALE | null) => {
    const asked: string[] = [];
    const fetchImpl = (async (_u: string, init: { body: string }) => { asked.push(JSON.parse(init.body).messages.at(-1).content); return new Response(JSON.stringify({ message: { content: answers[asked.length - 1] ?? answers.at(-1) } })); }) as unknown as typeof fetch;
    return { made: await writeDesign('a page', { model: 'm', ollamaUrl: 'http://127.0.0.1:9', fetchImpl, look: async (html) => look(html) }), asked };
  };
  const pale = (html: string) => (html.includes('color:#fff') ? PALE : []);
  it('has the colours changed once, as a small edit', async () => {
    const { made, asked } = await write([PAGE, FIX], pale);
    expect(made).toMatchObject({ ok: true, html: PAGE.replace('color:#fff', 'color:#222'), warnings: [] });
    expect(asked).toHaveLength(2); expect(asked[1]).toContain('#go "Start" is #ffffff on #ffdd00');
  });
  it('keeps the page and says what stays when the repair does not help or loses something', async () => {
    for (const answer of [JSON.stringify({ replacements: [{ find: '#fd0', replace: '#fe0' }] }), JSON.stringify({ replacements: [{ find: 'color:#fff', replace: 'color:#222' }, { find: 'Boats for hire', replace: '' }] })]) {
      const { made, asked } = await write([PAGE, answer], pale);
      expect(made).toMatchObject({ ok: true, html: PAGE, warnings: [expect.stringContaining('contrast 1.32')] }); expect(asked).toHaveLength(2);
    }
  });
  it('asks nothing more when all can be read or the page could not be looked at', async () => {
    for (const look of [() => [], () => null]) expect((await write([PAGE], look)).asked).toHaveLength(1);
  });
});

describe('a whole turn', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  const GAME = '<!DOCTYPE html><html><body><button id="go" style="background:#fd0;color:#fff">Start</button></body></html>';
  let ran = 0;
  const LINE = hardToReadLine(PALE);
  const verify = { tool: { name: 'verify_web_artifact', args: { path: 'game.html' } } };
  const turn = async (afterFix: string, steps: ScriptStep[]) => {
    const seen: string[] = [];
    const note = (s: ScriptStep): ScriptStep => (call, i) => { seen.push(JSON.stringify(call.messages)); return typeof s === 'function' ? s(call, i) : s; };
    h = await createPiHarness({
      capabilities: [{ ...fakeCapability([{ name: 'verify_web_artifact', risk: 'workspace-read', run: (_a, n) => { ran = n; return ok(`PASSED: game.html\n- No errors while loading or using it.${n === 1 ? `\n${LINE}` : afterFix}`); } }]), replayable: (tool) => createBrowserCapabilityAdapter({ browserBin: null }).replayable!(tool) }],
      script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'write_file', args: { filePath: 'game.html', content: GAME } } }, verify, { text: 'The game is in game.html.' }, ...steps].map(note), note({ text: 'The game is in game.html.' })),
    });
    const t = await h.run('Build me a small game with a start button in game.html');
    return { t, sent: t.events.filter((e) => e.eventType === 'completion_gate_round' && (e.metadata as { findings: string[] }).findings.includes('text_unreadable')).length, told: seen.filter((s) => s.includes('Text on the page cannot be read')).length };
  };
  const repair = { tool: { name: 'write_file', args: { filePath: 'game.html', find: 'color:#fff', replace: 'color:#222' } } };
  it('goes back once although the page passed, and nothing is said when it is right then', async () => {
    const { t, sent } = await turn('', [repair, verify, { text: 'The game is ready in game.html.' }]);
    expect(sent).toBe(1); expect(t.reply).toContain('The game is ready'); expect(t.reply).not.toMatch(/Hard to read/);
  }, 90_000);
  it('a page that was changed is run again, not answered from the first run', async () => {
    await turn('', [repair, verify, { text: 'The game is ready in game.html.' }]);
    expect(ran).toBe(2);
  }, 90_000);
  it('what stays is named in the reply, once, and the page is not called broken', async () => {
    const { t, sent } = await turn(`\n${LINE}`, [repair, verify, { text: 'The game is ready in game.html.' }]);
    expect(sent).toBe(1); expect(t.reply.match(/Hard to read/g)).toHaveLength(1); expect(t.reply).toContain('contrast 1.32'); expect(t.reply).not.toMatch(/not working/i);
  }, 90_000);
});
