/**
 * What lies in the open folder, said before the work begins, and what a drawing library in it offers.
 *
 * Match of 25 December 2026, a planet in 3D with three.js in the folder: the model listed the folder and then looked into the packed file
 * twelve times, with twelve approval cards, to find out its version and whether the orbit controls are in it. Both can be read here at once.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const MOST = 24;
const EXTRAS = ['OrbitControls', 'GLTFLoader', 'EffectComposer', 'RenderPass', 'UnrealBloomPass', 'OutputPass', 'RoundedBoxGeometry', 'Sky', 'Water', 'FontLoader', 'TextGeometry', 'PointerLockControls'];

/** "three.js release 170, loaded with a script tag: then there is THREE with OrbitControls"; '' for any other file. */
export function threeBuild(text: string): string {
  if (!/\bREVISION\b/.test(text) || !/WebGLRenderer/.test(text)) return '';
  const name = /REVISION:\s*\(\)\s*=>\s*([\w$]+)/.exec(text)?.[1] ?? 'REVISION';
  const release = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}\\s*=\\s*["'](\\d{2,3})`).exec(text)?.[1];
  const module = /(?:^|[;}\s])export\s*\{/.test(text.slice(-20_000));
  const extras = EXTRAS.filter((e) => new RegExp(`(?<![\\w$])${e}(?![\\w$])`).test(text));
  return `three.js${release ? ` release ${release}` : ''}, ${module ? 'a module: import * as THREE from it in a <script type="module">; from a double-clicked page a browser does not load modules' : 'loaded with a normal script tag: then there is window.THREE'}${extras.length ? `; in it: ${extras.map((e) => (module ? e : `THREE.${e}`)).join(', ')}` : '; no OrbitControls or other extras in it'}`;
}

/** One fact for the model; '' when the folder is empty or cannot be read. */
export function tableOfFiles(root: string): string {
  let entries: fs.Dirent[]; try { entries = fs.readdirSync(root, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')); } catch { return ''; }
  if (!entries.length) return 'THE OPEN FOLDER is empty.';
  const lines = entries.slice(0, MOST).map((e) => {
    if (e.isDirectory()) return `- ${e.name}/`;
    let size = 0; try { size = fs.statSync(path.join(root, e.name)).size; } catch { /* gone */ }
    let about = ''; if (/\.(?:m|c)?js$/i.test(e.name) && size > 100_000 && size < 5_000_000) try { about = threeBuild(fs.readFileSync(path.join(root, e.name), 'utf8')); } catch { /* unread */ }
    return `- ${e.name} (${size < 2_000 ? `${size} bytes` : `${Math.round(size / 1000)} KB`})${about ? `: ${about}` : ''}`;
  });
  return `IN THE OPEN FOLDER NOW:\n${lines.join('\n')}${entries.length > MOST ? `\n- and ${entries.length - MOST} more` : ''}`;
}
