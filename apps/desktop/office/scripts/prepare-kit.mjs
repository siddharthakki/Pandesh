// Builds the office's model kit (public/kit, copied next to the built office by ../esbuild.mjs) from the free CC0 packs:
//   Kenney Furniture Kit, Quaternius Universal Base Characters [Standard], Quaternius Universal Animation Library [Standard].
// The packs themselves are not kept in git; unzip them into one folder (each into its own "x" subfolder, as below) and run:
//   node scripts/prepare-kit.mjs <packs folder>          (Windows; needs Blender: set BLENDER or have blender on PATH)
// Only what the office uses is kept, textures are cut to 512 px and the animation library to the clips it plays,
// so the kit stays small enough to live next to the code.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
if (!process.argv[2]) { console.error('usage: node scripts/prepare-kit.mjs <folder with the unzipped CC0 packs>'); process.exit(1); }
const ASSETS = path.resolve(process.argv[2]);
const OUT = path.join(ROOT, 'public', 'kit');
const BLENDER = process.env.BLENDER || 'blender';

const KENNEY = path.join(ASSETS, 'kenney-furniture-kit', 'x', 'Models', 'GLTF format');
// exactly the pieces the office places (Office.jsx, Details.jsx)
const FURNITURE = [
  'desk', 'chairDesk', 'computerKeyboard', 'computerMouse', 'loungeSofa', 'tableCoffee', 'kitchenCabinet', 'kitchenCoffeeMachine',
  'kitchenFridge', 'loungeChair', 'loungeChairRelax', 'coatRackStanding', 'pottedPlant', 'plantSmall1', 'plantSmall3',
];
// exactly the clips Human.jsx plays
const CLIPS = ['Walk_Loop', 'Jog_Fwd_Loop', 'Idle_Loop', 'Sitting_Talking_Loop', 'Sitting_Idle_Loop', 'Idle_Talking_Loop', 'Interact', 'Hit_Head'];
const UAL = path.join(ASSETS, 'quaternius-animation-library', 'x', 'Universal Animation Library[Standard]', 'Unreal-Godot', 'UAL1_Standard.glb');
const UBC = path.join(ASSETS, 'quaternius-base-characters', 'x', 'Universal Base Characters[Standard]');
const BODY_DIR = path.join(UBC, 'Base Characters', 'Godot - UE');
const HAIR_DIR = path.join(UBC, 'Hairstyles', 'Origin at 0', 'glTF (Godot)');

const copy = (from, to) => {
  if (!fs.existsSync(from)) throw new Error(`missing ${from} (unzip the packs into ${ASSETS} first)`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (!fs.existsSync(to)) fs.copyFileSync(from, to);
};
// a .gltf plus the files it uses (buffers, base-colour textures); everything lands in one folder so shared textures are stored once
const copyGltf = (file, toDir) => {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  // the office camera is far away: normal and roughness maps add nothing but load time
  for (const m of j.materials ?? []) {
    delete m.normalTexture;
    if (m.pbrMetallicRoughness) delete m.pbrMetallicRoughness.metallicRoughnessTexture;
  }
  const used = new Set((j.materials ?? []).flatMap((m) => [m.pbrMetallicRoughness?.baseColorTexture?.index, m.emissiveTexture?.index])
    .filter((i) => i !== undefined).map((i) => j.textures[i].source));
  for (const [i, img] of (j.images ?? []).entries()) if (!used.has(i)) img.skip = true;
  for (const r of [...(j.buffers ?? []), ...(j.images ?? [])]) {
    if (r.skip) { delete r.skip; continue; } // never fetched: no material uses it
    if (!r.uri || r.uri.startsWith('data:')) continue;
    let name = decodeURIComponent(r.uri);
    // the pack points some textures at "X_png.png" while only "X.png" ships
    if (!fs.existsSync(path.join(path.dirname(file), name)) && name.endsWith('_png.png')) name = name.replace(/_png\.png$/, '.png');
    copy(path.join(path.dirname(file), name), path.join(toDir, name));
    r.uri = encodeURIComponent(name);
  }
  fs.mkdirSync(toDir, { recursive: true });
  fs.writeFileSync(path.join(toDir, path.basename(file)), JSON.stringify(j));
};
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} failed:\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};

fs.rmSync(OUT, { recursive: true, force: true });
const PEOPLE = path.join(OUT, 'people');
for (const n of FURNITURE) copy(path.join(KENNEY, `${n}.glb`), path.join(OUT, 'furniture', `${n}.glb`));
for (const b of ['Superhero_Male_FullBody', 'Superhero_Female_FullBody']) copyGltf(path.join(BODY_DIR, `${b}.gltf`), PEOPLE);
for (const h of fs.readdirSync(HAIR_DIR).filter((f) => f.endsWith('.gltf'))) copyGltf(path.join(HAIR_DIR, h), PEOPLE);
const anim = run(BLENDER, ['-b', '--factory-startup', '-P', path.join(HERE, 'trim_animations.py'), '--', UAL, path.join(PEOPLE, 'animations.glb'), CLIPS.join(',')]);
if (!/DONE/.test(anim)) throw new Error('animation trim did not finish');
const pngs = fs.readdirSync(PEOPLE).filter((f) => f.endsWith('.png')).map((f) => path.join(PEOPLE, f));
run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'resize-png.ps1'), '-Max', '512', ...pngs]);
copy(path.join(path.dirname(KENNEY), '..', 'License.txt'), path.join(OUT, 'LICENSE-kenney-furniture-kit.txt'));
copy(path.join(UBC, 'License_Standard.txt'), path.join(OUT, 'LICENSE-quaternius-characters.txt'));
copy(path.join(path.dirname(path.dirname(UAL)), 'License.txt'), path.join(OUT, 'LICENSE-quaternius-animations.txt'));

let n = 0, bytes = 0;
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { n++; bytes += fs.statSync(p).size; } } };
walk(OUT);
console.log(`kit ready: ${n} files, ${(bytes / 1048576).toFixed(1)} MB in ${OUT}`);
