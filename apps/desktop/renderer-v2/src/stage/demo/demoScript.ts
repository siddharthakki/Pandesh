/**
 * Scripted demo scenes for the Stage. Each one dispatches exactly the events Pandesh will send for real (heard / say /
 * read / card / task / hands / mood), so the demo doubles as the reference for the Core adapter.
 */
import type { StageController } from '../stageModel';
import type { StageCard } from '../stageTypes';
import { posterArt, sceneArt, spreadsheetArt } from './demoArt';
import { DEMO_IDS as N } from './demoGraph';

export type DemoScene = 'home' | 'code' | 'delegate' | 'image' | 'scene' | 'apps' | 'all';
export const DEMO_SCENES: Array<{ id: DemoScene; label: string }> = [
  { id: 'all', label: 'All scenes' },
  { id: 'home', label: 'Mail + files' },
  { id: 'code', label: 'Fix a failing test' },
  { id: 'delegate', label: 'Delegate to coders' },
  { id: 'image', label: 'Make a poster' },
  { id: 'scene', label: '3D scene' },
  { id: 'apps', label: 'Drive Windows apps' },
];

export interface DemoRun { cancel(): void; done: Promise<void>; /** Decision cards wait for this (or time out to the spoken answer). */ answer(cardId: string, actionId: string): void }

export function runDemo(c: StageController, scene: DemoScene = 'all'): DemoRun {
  let cancelled = false;
  const timers = new Set<number>();
  const intervals = new Set<number>();
  let answerFn: ((a: { card: string; action: string }) => void) | null = null;
  const wait = (ms: number) => new Promise<void>((res, rej) => {
    const t = window.setTimeout(() => { timers.delete(t); if (cancelled) rej(new Error('cancelled')); else res(); }, ms);
    timers.add(t);
  });
  const d = c.dispatch;
  const card = (cd: StageCard) => d({ type: 'card', card: cd });
  const read = (...ids: string[]) => d({ type: 'read', nodeIds: ids });
  const task = (id: string, title: string, state: 'running' | 'done' | 'failed', progress?: string) => d({ type: 'task', task: { id, title, state, progress } });

  async function hear(text: string): Promise<void> {
    d({ type: 'say', text: '' });
    d({ type: 'mood', mood: 'listening' });
    const words = text.split(' ');
    for (let i = 1; i <= words.length; i++) {
      d({ type: 'heard', text: words.slice(0, i).join(' ') });
      d({ type: 'level', value: 0.25 + Math.random() * 0.45 });
      await wait(165);
    }
    d({ type: 'level', value: 0 });
    await wait(250);
  }

  async function speak(text: string): Promise<void> {
    d({ type: 'mood', mood: 'speaking' });
    const words = text.split(' ');
    const lv = window.setInterval(() => d({ type: 'level', value: 0.35 + 0.35 * Math.abs(Math.sin(performance.now() / 95)) * (0.6 + Math.random() * 0.4) }), 40);
    intervals.add(lv);
    try {
      for (let i = 1; i <= words.length; i++) {
        d({ type: 'say', text: words.slice(0, i).join(' ') });
        const w = words[i - 1];
        await wait(200 + (w.endsWith(',') ? 150 : /[.?!]$/.test(w) ? 300 : 0));
      }
    } finally { window.clearInterval(lv); intervals.delete(lv); d({ type: 'level', value: 0 }); }
  }

  const think = (ms: number) => { d({ type: 'mood', mood: 'thinking' }); return wait(ms); };

  /** Show a decision card and wait for a click, or after `ms` take `spoken` as the owner's spoken answer. */
  async function ask(cd: StageCard, spoken: { action: string; words: string }, ms = 5200): Promise<string> {
    card(cd);
    d({ type: 'mood', mood: 'listening' });
    const clicked = await Promise.race([
      new Promise<{ card: string; action: string }>((res) => { answerFn = (a) => { if (a.card === cd.id) res(a); }; }),
      wait(ms).then(() => null),
    ]);
    answerFn = null;
    if (!clicked) await hear(spoken.words);
    d({ type: 'uncard', id: cd.id });
    return clicked?.action ?? spoken.action;
  }

  async function clear(): Promise<void> {
    for (const cd of c.getState().cards) d({ type: 'uncard', id: cd.id });
    d({ type: 'say', text: '' }); d({ type: 'heard', text: '' }); d({ type: 'hands', target: null }); d({ type: 'mood', mood: 'idle' });
    await wait(900);
  }

  // ------------------------------------------------------------------ scenes

  async function home(): Promise<void> {
    await hear('Hey Pandesh, did the landlord answer about the heating?');
    await think(300); read(N.mailSkill, N.landlord);
    await wait(700); read(N.heatingThread, N.heatingReply);
    await wait(800);
    card({ id: 'h-mail', kind: 'mail', meta: 'Gmail · today 08:14', title: 'Re: Heating repair', body: 'Hi! The plumber can come on Saturday at 10:00. Please let me know if that works for you. — R. Verma', sourceNodeId: N.heatingReply });
    await speak('Yes. Your landlord replied this morning: the plumber can come on Saturday at ten.');
    read(N.plumberVisit);
    card({ id: 'h-cal', kind: 'calendar', meta: 'Calendar · Saturday', title: 'Saturday is free until 13:00', body: 'Nothing else booked in the morning.', sourceNodeId: N.plumberVisit });
    await speak('Your Saturday morning is free. Shall I tell him that works?');
    const a = await ask({ id: 'h-ask', kind: 'decision', meta: 'Needs you', title: 'Send this reply?', body: '“Saturday at 10:00 works, thank you. I will be home.”', sourceNodeId: N.landlord, actions: [{ id: 'send', label: 'Send', primary: true }, { id: 'edit', label: 'Change it' }] }, { action: 'send', words: 'Yes, send it.' });
    if (a === 'edit') { await speak('Okay, I left it as a draft for you.'); return; }
    card({ id: 'h-sent', kind: 'mail', meta: 'Gmail · sent just now', title: 'Reply sent to R. Verma', body: 'Saturday at 10:00 works, thank you. I will be home.', sourceNodeId: N.heatingReply });
    await speak('Sent.');
    await hear('Thanks. And file this month’s invoices.');
    await speak('On it.');
    d({ type: 'mood', mood: 'working' });
    task('t-files', 'File this month’s invoices', 'running', '0 of 3');
    d({ type: 'hands', target: 'File Explorer · Downloads' });
    read(N.filesSkill, N.downloads, N.fileTask);
    for (let i = 0; i < 3; i++) { await wait(1000); read(N.invoices[i], N.invoicesFolder); task('t-files', 'File this month’s invoices', 'running', `${i + 1} of 3`); }
    await wait(600);
    d({ type: 'hands', target: null });
    task('t-files', 'File this month’s invoices', 'done', '3 of 3');
    card({ id: 'h-done', kind: 'file', meta: 'Files · Invoices 2026', title: '3 invoices filed', body: 'Electricity, Internet and Phone moved from Downloads to Documents › Invoices 2026 › December.', sourceNodeId: N.invoicesFolder });
    await speak('Done. Three invoices are in your December folder.');
  }

  async function code(): Promise<void> {
    await hear('The login test is failing since this morning. Can you fix it?');
    await think(300); read(N.repo, N.gitTask);
    await wait(700); read(N.loginTest);
    task('t-test', 'Run auth tests', 'running', '1 file');
    await wait(1200);
    task('t-test', 'Run auth tests', 'failed', '11 of 12');
    card({ id: 'c-fail', kind: 'code', meta: 'Tests · auth.test.ts', title: '1 test failing', sourceNodeId: N.loginTest, body: [
      '✗ rejects an expired token', '  expected 401, received 200', '  at auth.test.ts:48', '✓ 11 other tests pass'].join('\n') });
    await speak('One test fails: an expired token still gets in. Let me look at the login route.');
    await think(400); read(N.loginRoute);
    await wait(900);
    d({ type: 'mood', mood: 'working' });
    d({ type: 'hands', target: 'VS Code · core/api/auth.ts' });
    read(N.vscode, N.loginRoute);
    task('t-fix', 'Fix the token check', 'running', 'editing');
    await wait(1300);
    card({ id: 'c-diff', kind: 'code', meta: 'core/api/auth.ts · line 31', title: 'The check compared the wrong date', sourceNodeId: N.loginRoute, body: [
      ' const token = parseToken(header);', '- if (token.issuedAt > Date.now()) return deny();', '+ if (token.expiresAt <= Date.now()) return deny();', ' return allow(token.user);'].join('\n') });
    task('t-fix', 'Fix the token check', 'running', 'running tests');
    read(N.loginTest);
    await wait(1500);
    task('t-fix', 'Fix the token check', 'done', '12 of 12 pass');
    d({ type: 'hands', target: null });
    await speak('Fixed. It checked when the token was issued instead of when it expires. All twelve tests pass now.');
    const a = await ask({ id: 'c-ask', kind: 'decision', meta: 'Needs you', title: 'Commit and open a pull request?', body: 'Branch fix/expired-token · 1 file · +1 −1', sourceNodeId: N.repo, actions: [{ id: 'pr', label: 'Open PR', primary: true }, { id: 'no', label: 'Not yet' }] }, { action: 'pr', words: 'Yes, open the PR.' });
    if (a !== 'pr') { await speak('Okay, the change stays on the branch.'); return; }
    task('t-pr', 'Open pull request', 'running');
    await wait(1100);
    task('t-pr', 'Open pull request', 'done', 'CI running');
    card({ id: 'c-pr', kind: 'web', meta: 'GitHub · just now', title: 'Pull request opened: Fix expired-token check', body: 'CI is running. I will tell you when it is green.', sourceNodeId: N.repo });
    await speak('The pull request is open. I will tell you when the checks are green.');
  }

  async function delegate(): Promise<void> {
    await hear('Delegate a dark mode for the settings page to the coding workers, and keep me posted.');
    await think(300); read(N.repo, N.settingsPage);
    await wait(700); read(N.opencode, N.claudeCode);
    await speak('Sure. OpenCode will build it on the local model, then Claude Code reviews it before you merge.');
    d({ type: 'mood', mood: 'working' });
    task('w-build', 'OpenCode · dark mode page', 'running', 'planning');
    card({ id: 'd-plan', kind: 'task', meta: 'OpenCode worker · started', title: 'Plan: dark mode for Settings', body: '1. Theme tokens  2. Toggle in Settings  3. Remember the choice  4. Tests', sourceNodeId: N.opencode });
    const steps = ['tokens', 'toggle', 'saving choice', 'tests 9 of 14', 'tests 14 of 14'];
    for (const s of steps) { await wait(1000); task('w-build', 'OpenCode · dark mode page', 'running', s); read(N.settingsPage); }
    task('w-build', 'OpenCode · dark mode page', 'done', '4 files');
    card({ id: 'd-diff', kind: 'code', meta: 'OpenCode · branch feat/dark-mode', title: 'Built: 4 files, 14 tests pass', sourceNodeId: N.settingsPage, body: [
      '+ const theme = useTheme();', '+ <Toggle label="Dark mode" checked={theme.dark}', '+   onChange={theme.setDark} />', '+ settings.set("theme", dark ? "dark" : "light");', '✓ 14 tests pass'].join('\n') });
    task('w-review', 'Claude Code · review', 'running', 'reading diff');
    read(N.claudeCode);
    await speak('The build is done. The review is running now.');
    d({ type: 'mood', mood: 'working' });
    await wait(1400); task('w-review', 'Claude Code · review', 'running', '2 notes');
    await wait(1200); task('w-review', 'Claude Code · review', 'done', 'approved with 1 fix');
    card({ id: 'd-review', kind: 'text', meta: 'Claude Code · review', title: 'Approved after one fix', body: 'The toggle had no keyboard focus style; OpenCode added it. Ready for you to try.', sourceNodeId: N.claudeCode });
    await speak('Reviewed and approved after one small accessibility fix. It is ready for you to try.');
  }

  async function image(): Promise<void> {
    await hear('Make a poster for Saturday’s garden party.');
    await think(300); read(N.gardenNote);
    await wait(600); read(N.imageStudio);
    await speak('Making four drafts from your party plan: Saturday, six pm, string lights.');
    d({ type: 'mood', mood: 'working' });
    task('i-gen', 'Image Studio · 4 drafts', 'running', '0 of 4');
    for (let i = 0; i < 4; i++) {
      await wait(1100);
      task('i-gen', 'Image Studio · 4 drafts', 'running', `${i + 1} of 4`);
      if (i % 2 === 1) card({ id: `i-${i}`, kind: 'image', meta: `Image Studio · draft ${i + 1}`, title: i === 1 ? 'Warm dusk' : 'Night lights', imageUrl: posterArt(i), sourceNodeId: N.imageStudio });
    }
    task('i-gen', 'Image Studio · 4 drafts', 'done', '4 of 4');
    await speak('Here are my two favourites. Which one?');
    const a = await ask({ id: 'i-ask', kind: 'decision', meta: 'Needs you', title: 'Use which poster?', actions: [{ id: 'warm', label: 'Warm dusk', primary: true }, { id: 'night', label: 'Night lights' }] }, { action: 'warm', words: 'The warm one.' });
    card({ id: 'i-final', kind: 'image', meta: 'Saved · Pictures › Garden party', title: 'Poster saved', imageUrl: posterArt(a === 'warm' ? 1 : 3), sourceNodeId: N.gardenNote });
    await speak('Saved to your Pictures folder. Want me to share it with the party chat?');
  }

  async function scene3d(): Promise<void> {
    await hear('Show me my living room with the new sofa.');
    await think(300); read(N.livingRoom, N.sofaPhoto);
    await wait(600); read(N.workshop3d);
    await speak('Putting the teal sofa from your downloads into your living room scene.');
    d({ type: 'mood', mood: 'working' });
    task('s-build', 'Workshop 3D · living room', 'running', 'measuring sofa');
    await wait(1100); task('s-build', 'Workshop 3D · living room', 'running', 'placing');
    await wait(1100); task('s-build', 'Workshop 3D · living room', 'running', 'lighting');
    await wait(1000); task('s-build', 'Workshop 3D · living room', 'done', 'ready');
    card({ id: 's-view', kind: 'image', meta: 'Workshop 3D · living room', title: 'New sofa, against the window wall', body: 'It fits with 40 cm to spare. Drag to walk around in the Workshop.', imageUrl: sceneArt(), sourceNodeId: N.livingRoom, actions: [{ id: 'open', label: 'Walk around', primary: true }] });
    await speak('It fits, with forty centimetres to spare. Open the scene to walk around it.');
  }

  async function apps(): Promise<void> {
    await hear('Open Excel and add this month’s electricity bill to the budget.');
    await think(300); read(N.budget, N.invoices[0]);
    await speak('The bill is eighty four euros twenty. Opening your budget.');
    d({ type: 'mood', mood: 'working' });
    d({ type: 'hands', target: 'Excel · Budget.xlsx' });
    read(N.excel, N.budget);
    task('a-xl', 'Add electricity to Budget.xlsx', 'running', 'opening');
    card({ id: 'a-open', kind: 'app', meta: 'Opened · Excel', title: 'Budget.xlsx', body: 'Sheet “2026”, December rows.', sourceNodeId: N.excel });
    await wait(1200); task('a-xl', 'Add electricity to Budget.xlsx', 'running', 'typing row');
    await wait(1300); task('a-xl', 'Add electricity to Budget.xlsx', 'running', 'saving');
    await wait(900);
    d({ type: 'uncard', id: 'a-open' });
    card({ id: 'a-row', kind: 'app', meta: 'Excel · checked on screen', title: 'Row added: Electricity · 84.20', imageUrl: spreadsheetArt(), sourceNodeId: N.budget });
    task('a-xl', 'Add electricity to Budget.xlsx', 'done', 'saved');
    d({ type: 'hands', target: null });
    await speak('Added and saved. I checked the row on screen.');
    await hear('Turn on night light, and play some focus music.');
    d({ type: 'mood', mood: 'working' });
    d({ type: 'hands', target: 'Settings · Display' });
    read(N.winSettings);
    task('a-night', 'Night light on', 'running');
    await wait(1300);
    task('a-night', 'Night light on', 'done');
    d({ type: 'hands', target: 'Spotify · Focus' });
    read(N.spotify);
    task('a-music', 'Play focus music', 'running');
    await wait(1300);
    task('a-music', 'Play focus music', 'done', 'Deep Focus');
    d({ type: 'hands', target: null });
    card({ id: 'a-done', kind: 'app', meta: 'Settings · Spotify', title: 'Night light on · playing Deep Focus', body: 'Volume 30 %. Say “pause” any time.', sourceNodeId: N.spotify });
    await speak('Night light is on, and Deep Focus is playing.');
  }

  const SCENES: Record<Exclude<DemoScene, 'all'>, () => Promise<void>> = { home, code, delegate, image, scene: scene3d, apps };

  async function script(): Promise<void> {
    d({ type: 'model', label: 'Gemma 26B · local' });
    await wait(800);
    d({ type: 'wake' });
    await wait(600);
    const list = scene === 'all' ? (['home', 'code', 'delegate', 'image', 'scene', 'apps'] as const) : [scene];
    for (const s of list) { await SCENES[s](); await wait(2600); if (list.length > 1) await clear(); }
    d({ type: 'mood', mood: 'idle' });
  }

  const done = script().catch(() => undefined);
  return {
    done,
    cancel() { cancelled = true; for (const t of timers) window.clearTimeout(t); timers.clear(); for (const i of intervals) window.clearInterval(i); intervals.clear(); },
    answer(cardId, actionId) { answerFn?.({ card: cardId, action: actionId }); },
  };
}
