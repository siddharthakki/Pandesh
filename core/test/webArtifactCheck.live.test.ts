/**
 * Build checks against a real headless browser. Opt-in: PANDESH_LIVE_BROWSER=1 and Edge or Chrome on disk.
 * No internet needed: the pages are local files.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { checkWebArtifact, parseWebChecks } from '../runtime/webArtifactCheck';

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
});
