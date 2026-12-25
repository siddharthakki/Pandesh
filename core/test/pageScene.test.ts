/** What of a 3D page can be seen when it opens is measured in the scene (pageScene.ts). The browser part is opt-in: PANDESH_LIVE_BROWSER=1. */
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { momentsOf, writeSheets, type Moment } from '../runtime/pageMoments';
import { sceneLine } from '../runtime/pageScene';
import { FIRST_VERSION_NOTE, LOOKS_RULE } from '../runtime/ownLook';

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-scene-')); afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));
describe('what a 3D page hides', () => {
  it('is one line in the report, goes along with the sheet of pictures, and the maker is told to name its things', () => {
    expect(sceneLine([])).toBe(''); expect(sceneLine(['cat: only 4 % of it can be seen', 'cook: only 9 %'])).toMatch(/first camera: cat: only 4 %[^;]*; cook/);
    const m = (when: string, hidden?: string[]): Moment => ({ when, text: '', picture: { width: 64, height: 40, data: Buffer.alloc(64 * 40 * 4, 90) }, ...(hidden ? { hidden } : {}) });
    expect(writeSheets(ws, 'a.html', [m('1', ['cat: hidden']), m('2')])[0].hidden).toEqual(['cat: hidden']); expect(writeSheets(ws, 'a.html', [m('1'), m('2')])[0].hidden).toBeUndefined();
    expect(LOOKS_RULE).toMatch(/cook\.name/); expect(FIRST_VERSION_NOTE).toMatch(/end this step/);
  });
  it.skipIf(process.env.PANDESH_LIVE_BROWSER !== '1' || !resolveHostBrowserBin())('counts it in a real browser: behind a sign, outside the picture, and nothing of what is in view', async () => {
    fs.copyFileSync(path.join(path.dirname(createRequire(import.meta.url).resolve('three')), 'three.cjs'), path.join(ws, 'three.js'));
    fs.writeFileSync(path.join(ws, 'scene.html'), `<!doctype html><body style="margin:0"><script>var exports = {}, module = { exports };</script><script src="three.js"></script><script>var THREE = Object.assign(window, { THREE: exports }).THREE;
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, .1, 100), r = new THREE.WebGLRenderer(); r.setSize(innerWidth, innerHeight); document.body.append(r.domElement); camera.position.z = 10; scene.background = new THREE.Color(0x88aacc);
      const add = (name, s, x, z, more) => { const g = new THREE.Group(), m = new THREE.Mesh(new THREE.BoxGeometry(s, s, .5), new THREE.MeshBasicMaterial({ color: 0xcc4422, ...more })); g.name = name; g.add(m); g.position.set(x, 0, z); scene.add(g); };
      add('cat', 1, 0, 0); add('sign', 2.5, 0, 3); add('cook', 1, 3, 0); add('bird', 1, 40, 0); add('fish', 1, -3, 0); add('glass', 2, -3, 1, { transparent: true, opacity: .2 });
      let n = 0; (function frame() { scene.children[2].rotation.y = Math.sin(n++ / 40) / 9; r.render(scene, camera); requestAnimationFrame(frame); })();</script></body>`);
    const [first] = await momentsOf({ workspaceRoot: ws, relativePath: 'scene.html', times: [900] });
    expect(first.hidden).toEqual(['cat: only 0 % of it can be seen when the page opens, in front of it: sign', 'bird: only 0 % of it can be seen when the page opens, it lies mostly outside the picture']);
  }, 60_000);
});
