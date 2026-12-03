import { describe, expect, it } from 'vitest';
import { formatWebArtifactReport, parseWebChecks, stubSigns, type WebArtifactReport } from '../runtime/webArtifactCheck';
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

  it('a page with no behaviour check is NOT VERIFIED, and warnings do not decide the verdict', () => {
    const base: WebArtifactReport = { file: 'snake.html', passed: false, loadErrors: [], externalBlocked: [], deadControls: ['Export'], quietControls: [], controlsTried: 3, keyboard: 'reacts', stubSigns: [], checks: [], pageTextSample: '' };
    expect(formatWebArtifactReport(base)).toMatch(/^NOT VERIFIED: snake\.html[\s\S]*Warning — controls that changed nothing[\s\S]*requested features themselves are NOT verified/);
    const failed = { ...base, loadErrors: ['uncaught error: ReferenceError: food is not defined (line 12)'] };
    expect(formatWebArtifactReport(failed)).toMatch(/^FAILED: snake\.html[\s\S]*food is not defined/);
  });
});
