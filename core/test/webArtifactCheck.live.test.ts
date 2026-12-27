/**
 * Build checks against a real headless browser. Opt-in: PANDESH_LIVE_BROWSER=1 and Edge or Chrome on disk.
 * No internet needed: the pages are local files.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { runWorkspacePageInspection } from '../runtime/browserInspection';
import { checkWebArtifact, parseWebChecks, worksInOwnLook } from '../runtime/webArtifactCheck';

const live = process.env.PANDESH_LIVE_BROWSER === '1' && resolveHostBrowserBin() !== null;
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-build-check-'));
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));
const page = (name: string, html: string) => { fs.writeFileSync(path.join(ws, name), html); return name; };

describe.skipIf(!live)('build checks in a real browser', () => {
  it('passes a working calculator on known inputs', async () => {
    const file = page('calc.html', `<!doctype html><html><body>
      <input id="display" value="">
      ${['1', '2', '3', '+', '='].map((k) => `<button>${k}</button>`).join('')}
      <button id="clear">Clear</button>
      <script>
        const d = document.getElementById('display');
        document.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
          if (b.id === 'clear') d.value = '';
          else if (b.textContent === '=') { try { d.value = String(Function('return ' + d.value)()); } catch (e) { d.value = 'Error'; } }
          else d.value += b.textContent;
        }));
      </script></body></html>`);
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: file, checks: parseWebChecks([
      { name: '12+3=15', steps: ['1', '2', '+', '3', '='].map((k) => ({ action: 'click', locator: { role: 'button', name: k } })), expect: [{ locator: { css: '#display' }, valueIs: '15' }] },
    ]) });
    expect(r.loadErrors).toEqual([]);
    expect(r.checks[0]).toMatchObject({ passed: true });
    expect(r.passed).toBe(true);
    expect(r.controlsTried).toBe(6);
  }, 60_000);

  // Packaged app, 27 Dec 2026: three tick boxes that worked at once were mended for four minutes, because the check found its own tick in the storage.
  it('a page that remembers is tried from the first visit, a tick box is checked or not, and remembering can be tried', async () => {
    const boxes = (store: string) => `<!doctype html><html><body>${['dishes', 'laundry', 'bins'].map((n) => `<label><input type="checkbox" id="${n}"> ${n}</label>`).join('')}
      <script>const all = [...document.querySelectorAll('input')]; const old = JSON.parse(localStorage.getItem('chores') || '{}'); all.forEach((b) => { b.checked = !!old[b.id]; b.onchange = () => { ${store} }; });</script></body></html>`;
    const checks = parseWebChecks([
      { name: 'tick', steps: [{ action: 'click', locator: { css: '#dishes' } }], expect: [{ locator: { css: '#dishes:checked' } }, { locator: { css: '#dishes' }, valueIs: 'on', changes: true }] },
      { name: 'tick and untick', steps: [{ action: 'click', locator: { css: '#laundry' } }, { action: 'click', locator: { css: '#laundry' } }], expect: [{ locator: { css: '#laundry' }, valueIs: 'unchecked' }] },
      { name: 'remembers', steps: [{ action: 'click', locator: { css: '#bins' } }, { action: 'reload' }], expect: [{ locator: { css: '#bins' }, valueIs: 'checked' }] },
    ]);
    const good = await checkWebArtifact({ workspaceRoot: ws, relativePath: page('chores.html', boxes("localStorage.setItem('chores', JSON.stringify(Object.fromEntries(all.map((x) => [x.id, x.checked]))))")), checks });
    expect(good.checks.map((c) => [c.name, c.detail])).toEqual([['tick', 'passed'], ['tick and untick', 'passed'], ['remembers', 'passed']]); expect(good.passed).toBe(true);
    const forgets = await checkWebArtifact({ workspaceRoot: ws, relativePath: page('forgets.html', boxes('')), checks });
    expect(forgets.checks[2]).toMatchObject({ passed: false, detail: expect.stringMatching(/has value "unchecked", expected "checked"/) });
  }, 90_000);

  it('the picture shows all of a long page, a short page as the window, and a drawing without the empty window', async () => {
    const size = (file: string) => { const b = fs.readFileSync(file); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
    const long = page('long.html', '<!doctype html><html><body style="margin:0"><div style="height:1600px">comic</div></body></html>');
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: long, checks: [] });
    expect(size(r.screenshotPath!)).toEqual([1280, 1600]);
    const seen = async (name: string, text: string) => size((await runWorkspacePageInspection({ workspaceRoot: ws, relativePath: page(name, text) })).screenshotPath);
    expect(await seen('short.html', '<!doctype html><html><body>hello</body></html>')).toEqual([1280, 800]);
    expect(await seen('endless.html', '<!doctype html><html><body style="margin:0"><div style="height:9000px">list</div></body></html>')).toEqual([1280, 2400]);
    expect(await seen('snail.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600" viewBox="0 0 900 600"><rect width="900" height="600" fill="red"/></svg>')).toEqual([900, 600]);
  }, 90_000);

  it('catches a page that throws, a missing script and a dead button', async () => {
    const file = page('broken.html', `<!doctype html><html><body>
      <button id="start">Start</button><button id="save">Save</button><div id="score">0</div>
      <script src="missing.js"></script>
      <script>
        document.getElementById('start').onclick = () => { document.getElementById('score').textContent = food.length; };
        document.getElementById('save').onclick = () => {};
      </script></body></html>`);
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: file, checks: parseWebChecks([
      { name: 'start scores', steps: [{ action: 'click', selector: '#start' }], expect: [{ locator: { css: '#score' }, changes: true }] },
    ]) });
    expect(r.passed).toBe(false);
    expect(r.loadErrors.join(' ')).toMatch(/food is not defined/);
    expect(r.loadErrors.join(' ')).toMatch(/missing\.js/);
    expect(r.deadControls).toContain('Save');
    expect(r.checks[0].passed).toBe(false);
  }, 60_000);

  it('checks written as steps that follow each other: the second is tried after the first, and a button that does not go back still fails', async () => {
    const checks = () => parseWebChecks([{ name: 'evening', steps: [{ action: 'click', selector: '#b' }], expect: [{ textIncludes: 'Make it day' }] }, { name: 'back to day', steps: [{ action: 'click', selector: '#b' }], expect: [{ textIncludes: 'Make it evening' }] }]);
    const html = (next: string) => `<!doctype html><button id="b">Make it evening</button><script>let e = false; b.onclick = () => { e = ${next}; b.textContent = e ? 'Make it day' : 'Make it evening'; };</script>`;
    expect((await checkWebArtifact({ workspaceRoot: ws, relativePath: page('toggle.html', html('!e')), checks: checks() })).checks.map((c) => c.passed)).toEqual([true, true]);
    expect((await checkWebArtifact({ workspaceRoot: ws, relativePath: page('stuck.html', html('true')), checks: checks() })).checks.map((c) => c.passed)).toEqual([true, false]);
  }, 90_000);
  it('a fake solver fails a check that scrambles from a different state (the Rubik case)', async () => {
    // The "solver" replays the recorded scramble backwards, so a state reached by manual moves is never solved.
    const file = page('cube.html', `<!doctype html><html><body>
      <div id="state">solved</div><button id="move">Turn R</button><button id="scramble">Scramble</button><button id="solve">Solve</button>
      <script>
        let s = 0; let hist = [];
        const show = () => { document.getElementById('state').textContent = s % 4 === 0 ? 'solved' : 'scrambled ' + s; };
        document.getElementById('move').onclick = () => { s += 1; show(); };
        document.getElementById('scramble').onclick = () => { hist = [1, 1, 1]; s += 3; show(); };
        function solve() { const moves = hist.slice().reverse(); moves.forEach((m) => { s -= m; }); hist = []; show(); }
        document.getElementById('solve').onclick = solve;
      </script></body></html>`);
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: file, checks: parseWebChecks([
      { name: 'scramble then solve', steps: [{ action: 'click', selector: '#scramble' }, { action: 'click', selector: '#solve' }], expect: [{ locator: { css: '#state' }, textIncludes: 'solved' }, { locator: { css: '#state' }, textExcludes: 'scrambled' }] },
      { name: 'manual turn then solve', steps: [{ action: 'click', selector: '#move' }, { action: 'click', selector: '#solve' }], expect: [{ locator: { css: '#state' }, textExcludes: 'scrambled' }] },
    ]) });
    expect(r.stubSigns.join(' ')).toMatch(/reverses a recorded move list/);
    expect(r.checks.map((c) => c.passed)).toEqual([true, false]);
    expect(r.passed).toBe(false);
  }, 60_000);

  it('blocks requests to other sites and says so', async () => {
    const file = page('cdn.html', `<!doctype html><html><body><div id="t">hi</div>
      <script src="https://cdn.example.com/lib.js"></script></body></html>`);
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: file, checks: parseWebChecks([
      { name: 'text', steps: [], expect: [{ locator: { css: '#t' }, textIncludes: 'hi' }] },
    ]) });
    expect(r.externalBlocked.join(' ')).toMatch(/cdn\.example\.com/);
  }, 60_000);

  const GAME = (reset: string) => `<!doctype html><html><body><p>Score: <span id="score">0</span></p><canvas id="c" width="200" height="200"></canvas><script>
    const x = document.getElementById('c').getContext('2d'); let px = 5, dx = 0;
    function tick() { ${reset} px += dx; x.clearRect(0, 0, 200, 200); x.fillRect(px * 10, 50, 9, 9); setTimeout(tick, 80); }
    document.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') dx = 1; if (e.key === 'ArrowLeft') dx = -1; });
    tick();</script></body></html>`;
  const TRIVIAL = parseWebChecks([{ name: 'score shown', steps: [], expect: [{ textIncludes: 'Score: 0' }] }]);
  const look = (name: string, html: string, checks = TRIVIAL) => checkWebArtifact({ workspaceRoot: ws, relativePath: page(name, html), checks });

  it('a game that never moves fails although its own trivial check passes; the same game that moves passes', async () => {
    const stuck = await look('stuck.html', GAME('dx = 0;'));
    expect(stuck).toMatchObject({ reaction: 'none', passed: false, keyboard: 'no_reaction', checks: [{ passed: true }] });
    expect(await look('moves.html', GAME(''))).toMatchObject({ reaction: 'reacts', passed: true, keyboard: 'reacts' });
  }, 60_000);

  it('a board of plain cells is seen to work, its new-game button gets a second try, and the cells are named for the checks', async () => {
    const r = await look('board.html', `<!doctype html><html><head><style>.cell { width: 60px; height: 60px; cursor: pointer; }</style></head><body><p id="status">Your turn</p>
      <div id="b">${[0, 1, 2, 3].map((i) => `<div class="cell" data-index="${i}"></div>`).join('')}</div><button id="new">Encore</button><script>
      const cells = [...document.querySelectorAll('.cell')];
      cells.forEach((c) => c.addEventListener('click', () => { if (!c.textContent) c.textContent = 'X'; }));
      document.getElementById('new').addEventListener('click', () => cells.forEach((c) => { c.textContent = ''; }));</script></body></html>`,
    parseWebChecks([{ action: 'click', locator: { text: '0' }, expect: { textIncludes: 'X' } }]));
    expect(r).toMatchObject({ reaction: 'reacts', deadControls: [], passed: false, loadErrors: [] });
    expect(r.checks[0].detail).toMatch(/not found/);
    expect(r.elements).toContain('.cell[data-index="0"] (empty)');
    expect(r.elements).toContain('#new: "Encore"');
    expect(worksInOwnLook(r)).toBe(true);
  }, 60_000);

  it('does not fail pages whose answer is elsewhere, needs filled fields, is out of sight or is not wanted', async () => {
    const wrap = (body: string, script: string) => `<!doctype html><html><body><p>Score: 0</p>${body}<script>${script}</script></body></html>`;
    expect(await look('says.html', wrap('<button id="a">Hello</button>', "a.onclick = () => alert('hi');"))).toMatchObject({ reaction: 'reacts', deadControls: [], passed: true });
    expect(await look('sum.html', wrap('<input id="n" type="number"><button id="a">Go</button><p id="o"></p>', 'a.onclick = () => { if (n.value) o.textContent = n.value * 2; };'))).toMatchObject({ reaction: 'reacts', deadControls: [], passed: true });
    expect(await look('menu.html', wrap('<button id="a" style="display:none">Menu</button>', "a.addEventListener('click', () => { document.title = 'x'; }); document.addEventListener('click', () => {});"))).toMatchObject({ reaction: 'not_judged', passed: true });
    expect(await look('plain.html', wrap('<a href="other.html">Other</a>', 'document.title = 1;'))).toMatchObject({ reaction: 'static', passed: true });
    expect(await look('links.html', wrap('<a id="a" href="#end">Down</a><div style="height:3000px"></div><p id="end">End</p>', "a.addEventListener('click', (e) => { e.preventDefault(); document.getElementById('end').scrollIntoView(); });"))).toMatchObject({ reaction: 'reacts', passed: true });
    expect(await look('dead.html', wrap('<button id="a">Go</button>', 'a.onclick = () => {};'))).toMatchObject({ reaction: 'none', passed: false });
  }, 120_000);

  it('sees a 3D picture move, and one that only turns when it is dragged', async () => {
    const scene = (loop: string) => `<!doctype html><html><body style="margin:0"><canvas id="c" width="800" height="500"></canvas><script>
      const c = document.getElementById('c'), gl = c.getContext('webgl'); let a = 0;
      const draw = () => { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 800, 500); gl.clearColor(0, 0, .3, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.scissor(a % 700, 200, 90, 90); gl.clearColor(1, .5, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); };
      ${loop}</script></body></html>`;
    const moving = await checkWebArtifact({ workspaceRoot: ws, relativePath: page('train.html', scene("const go = () => { a += 3; draw(); requestAnimationFrame(go); }; go(); c.addEventListener('wheel', () => {}); addEventListener('keydown', () => {});")), checks: parseWebChecks([{ name: 'it moves', steps: [{ action: 'wait', ms: 500 }], expect: [{ changes: true }] }]) });
    expect(moving.checks[0]).toMatchObject({ passed: true }); expect(moving.passed).toBe(true); expect(moving.keyboard).toBe('animates');
    const turned = await checkWebArtifact({ workspaceRoot: ws, relativePath: page('turn.html', scene("draw(); let d = false; c.onpointerdown = () => { d = true; }; c.onpointerup = () => { d = false; }; c.onpointermove = (e) => { if (d) { a += Math.abs(e.movementX) + 1; draw(); } };")), checks: [] });
    expect(turned.loadErrors).toEqual([]); expect(turned.reaction).toBe('reacts');
    const dead = await checkWebArtifact({ workspaceRoot: ws, relativePath: page('still.html', scene('draw(); c.onpointerdown = () => {}; c.onpointermove = () => {};')), checks: [] });
    expect(dead).toMatchObject({ reaction: 'none', passed: false });
  }, 120_000);
});
