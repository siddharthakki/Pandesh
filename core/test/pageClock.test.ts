/** A long wait on a page is over quickly, and everything in between has happened. In a real browser: PANDESH_LIVE_BROWSER=1. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { browserOutputDir, evaluate, withInspectedPage, type CdpSession } from '../runtime/browserInspection';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { letPass, LONGEST_WAIT_MS } from '../runtime/pageClock';
import { checkWebArtifact } from '../runtime/webArtifactCheck';

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-clock-'));
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));
const live = process.env.PANDESH_LIVE_BROWSER === '1' && Boolean(resolveHostBrowserBin());

describe('a wait on a page', () => {
  it('a page without the clock is simply waited for, and the longest wait has a limit', async () => {
    const asked: string[] = []; const cdp = { send: async (_m: string, p: { expression: string }) => { asked.push(p.expression); return { result: { value: asked.length === 1 ? 61_000 : null } }; } } as unknown as CdpSession;
    expect(await letPass(cdp, 's', 61_000)).toBe(61_000); expect(asked[0]).toContain('__pdForward(61000');
    expect(await letPass(cdp, 's', 40)).toBe(40); expect(asked).toHaveLength(1);
    expect(LONGEST_WAIT_MS).toBe(180_000);
  });
  it.skipIf(!live)('runs timers, frames, promises and CSS forward together, in small steps, and then goes on as before', async () => {
    fs.writeFileSync(path.join(ws, 'a.html'), `<!doctype html><style>@keyframes m{to{margin-left:1000px}} #d{width:9px;height:9px;animation:m 100s linear}</style><div id="d"></div><script>
      window.s={big:0,frames:0,ticks:0,awaited:0,late:0,order:[]}; let last=performance.now(); const day=Date.now(), t0=performance.now();
      const f=(t)=>{ s.big=Math.max(s.big,t-last); last=t; s.frames++; requestAnimationFrame(f); }; requestAnimationFrame(f);
      const iv=setInterval(()=>{ s.ticks++; if(s.ticks===50) clearInterval(iv); },1000);
      (async()=>{ for(let i=0;i<20;i++){ await new Promise((r)=>setTimeout(r,2000)); s.awaited++; } })();
      setTimeout(()=>s.order.push('b'),5000); setTimeout(()=>s.order.push('a'),4000); const no=setTimeout(()=>s.order.push('never'),3000); clearTimeout(no);
      setTimeout(()=>{ s.late=1; },61500); setTimeout(()=>{ throw new Error('boom at 30'); },30000);
      window.read=()=>({...s,clock:performance.now()-t0,date:Date.now()-day,isDate:new Date() instanceof Date,year:new Date(2020,1,3).getFullYear(),left:parseFloat(getComputedStyle(d).marginLeft)});</script>`);
    const errors: string[] = [];
    const r = await withInspectedPage({ workspaceRoot: ws, relativePath: 'a.html', outputDir: browserOutputDir(ws), browserBin: resolveHostBrowserBin()!, viewportWidth: 800, viewportHeight: 600 } as never, undefined, async (cdp, id) => {
      const from = Date.now(); const went = await letPass(cdp, id, 60_000); const took = Date.now() - from; const a = await evaluate(cdp, id, 'read()') as Record<string, never>;
      await new Promise((x) => setTimeout(x, 2_500)); return { went, took, a, b: await evaluate(cdp, id, 'read()') as Record<string, never> };
    }, async (cdp) => { cdp.on('Runtime.exceptionThrown', (p) => errors.push(JSON.stringify(p))); });
    expect(r.went).toBe(60_000); expect(r.took).toBeLessThan(20_000);
    expect(r.a).toMatchObject({ ticks: 50, awaited: 20, late: 0, order: ['a', 'b'], isDate: true, year: 2020 });
    expect(r.a.big).toBeLessThan(200); expect(r.a.frames).toBeGreaterThan(1_500);
    expect(Math.abs(Number(r.a.clock) - Number(r.a.date))).toBeLessThan(60); expect(r.a.clock).toBeGreaterThanOrEqual(60_000);
    expect(Number(r.a.left) / 10).toBeGreaterThan(56); expect(Number(r.a.left) / 10).toBeLessThan(68);
    // Afterwards the page lives on at the normal speed, and a timer from before keeps its time.
    expect(r.b.late).toBe(1); expect(Number(r.b.clock) - Number(r.a.clock)).toBeLessThan(6_000); expect(r.b.frames).toBeGreaterThan(Number(r.a.frames));
    expect(errors.join()).toContain('boom at 30');
  }, 60_000);
  it.skipIf(!live)('"THE END" after 68 seconds is found by a check, and a wait that is too long says so', async () => {
    fs.writeFileSync(path.join(ws, 'film.html'), '<!doctype html><canvas id="c"></canvas><p id="e" hidden>THE END</p><script>const g=c.getContext("2d"),t0=performance.now();const f=(t)=>{g.fillRect((t-t0)/300,5,2,2);if(t-t0>68000)e.hidden=false;requestAnimationFrame(f)};requestAnimationFrame(f)</script>');
    const end = (ms: number) => ({ name: `end ${ms}`, steps: [{ action: 'wait' as const, ms }], expect: [{ locator: { css: '#e' }, visible: true }] });
    const r = await checkWebArtifact({ workspaceRoot: ws, relativePath: 'film.html', checks: [end(69_000), end(50_000), end(400_000)] });
    expect(r.checks.map((c) => c.passed)).toEqual([true, false, false]); expect(r.checks[2].detail).toContain('the longest wait is 180 s');
  }, 120_000);
});
