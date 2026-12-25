import { afterAll, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { tableOfFiles, threeBuild } from '../runtime/tableOfFiles';

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'table-')); afterAll(() => fs.rmSync(d, { recursive: true, force: true }));
const packed = `"use strict";var THREE=(()=>{var nM={};x(nM,{OrbitControls:()=>jl,REVISION:()=>sM,WebGLRenderer:()=>q});var sM="170",hi={LEFT:0};return Wp(nM);})();`;

it('says what a packed three.js offers', () => {
  expect(threeBuild(packed)).toBe('three.js release 170, loaded with a normal script tag: then there is window.THREE; in it: THREE.OrbitControls');
  expect(threeBuild(`const REVISION = '169'; class WebGLRenderer {} export { REVISION, WebGLRenderer };`)).toMatch(/release 169, a module[\s\S]*no OrbitControls/);
  expect(threeBuild('function a(){}')).toBe('');
});
it('lists the folder with sizes, and an empty one is called empty', () => {
  expect(tableOfFiles(d)).toBe('THE OPEN FOLDER is empty.');
  fs.writeFileSync(path.join(d, 'notes.txt'), 'x'.repeat(120)); fs.mkdirSync(path.join(d, 'pics')); fs.writeFileSync(path.join(d, 'three.js'), packed + ' '.repeat(110_000)); fs.writeFileSync(path.join(d, '.hidden'), '');
  const t = tableOfFiles(d); expect(t).toContain('- notes.txt (120 bytes)'); expect(t).toContain('- pics/'); expect(t).toMatch(/- three\.js \(110 KB\): three\.js release 170/); expect(t).not.toContain('.hidden');
  expect(tableOfFiles(path.join(d, 'gone'))).toBe('');
});
