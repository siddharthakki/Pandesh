/**
 * Builds the read-only kit the sandbox gets: Node, the cua-driver, an editor and Pandesh's own code as single files. Copies
 * only; nothing is installed or downloaded. Every program must carry a valid signature: the sandbox's own app control
 * blocks the others.
 *
 *   node scripts/isolated-desktop/kit.mjs
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOME } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const LIVE_TESTS = ['operatorExplorerFolders', 'operatorCapability', 'operatorBrowserExplorer', 'operatorExplorerMenu', 'operatorTypedLines'];

function signed(file) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-AuthenticodeSignature -LiteralPath '${file.replace(/'/g, "''")}').Status`], { encoding: 'utf8', windowsHide: true });
  return r.stdout.trim() === 'Valid';
}
function copyProgram(from, to) {
  if (!fs.existsSync(from)) throw new Error(`${from} is not on this PC`);
  if (!signed(from)) throw new Error(`${from} has no valid signature; the sandbox would block it`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // Windows can hold a program of the last sandbox for minutes after it closed; the same file need not be written again.
  if (fs.existsSync(to) && fs.statSync(to).size === fs.statSync(from).size && fs.readFileSync(to).equals(fs.readFileSync(from))) return;
  fs.copyFileSync(from, to);
}

/** Where Node would look for packages from here: a worktree has them in a folder above it. */
const packageFolders = (from) => { const out = []; for (let d = from; ; d = path.dirname(d)) { out.push(path.join(d, 'node_modules')); if (path.dirname(d) === d) return out.filter((p) => fs.existsSync(p)); } };

/** `source` is the checkout whose code goes in; the packages it needs are this checkout's. */
export async function buildKit({ log = console.log, source = repo, kit = path.join(HOME, 'kit'), liveTests = true } = {}) {
  copyProgram(process.execPath, path.join(kit, 'node', 'node.exe'));
  const driver = path.dirname(fs.realpathSync(path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe')));
  for (const f of fs.readdirSync(driver).filter((n) => n.endsWith('.exe'))) copyProgram(path.join(driver, f), path.join(kit, 'driver', f));
  // Notepad++ (GPL): the program folder only, never the person's settings (they are in AppData). No updater, no uninstaller.
  const npp = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Notepad++');
  if (fs.existsSync(npp)) {
    copyProgram(path.join(npp, 'notepad++.exe'), path.join(kit, 'notepad++', 'notepad++.exe'));
    for (const f of ['LICENSE', 'langs.model.xml', 'stylers.model.xml']) if (fs.existsSync(path.join(npp, f))) fs.copyFileSync(path.join(npp, f), path.join(kit, 'notepad++', f));
  } else log('Notepad++ is not installed: tasks that need an editor will fail.');

  const esbuild = createRequire(path.join(repo, 'package.json'))('esbuild');
  const { version } = JSON.parse(fs.readFileSync(path.join(source, 'apps', 'desktop', 'package.json'), 'utf8'));
  const common = {
    bundle: true, platform: 'node', format: 'cjs', target: 'node22', logLevel: 'error', absWorkingDir: source, nodePaths: packageFolders(repo),
    external: ['@xenova/transformers', 'onnxruntime-web', 'onnxruntime-node', 'sharp', '@aws-sdk/client-s3'],
    define: { __KARKEDIKHA_CORE_VERSION__: JSON.stringify(version) },
  };
  const bundle = path.join(kit, 'bundle');
  await esbuild.build({ ...common, entryPoints: { guest: path.join(source, 'scripts', 'isolated-desktop', 'guest', 'guest.mjs'), deadman: path.join(source, 'scripts', 'isolated-desktop', 'guest', 'deadman.mjs') }, outdir: bundle, outExtension: { '.js': '.cjs' } });
  for (const name of liveTests ? LIVE_TESTS : []) {
    await esbuild.build({
      ...common, outfile: path.join(bundle, `live-${name}.cjs`), alias: { vitest: path.join(here, 'guest', 'vitest-shim.mjs') },
      stdin: { resolveDir: source, loader: 'ts', contents: `import './core/test/${name}.live.test.ts';\nimport { run } from 'vitest';\nimport { writeFileSync } from 'node:fs';\nvoid (run as () => Promise<unknown>)().then((r) => { writeFileSync(process.env.LIVE_RESULT!, JSON.stringify(r, null, 2)); process.exit(0); });\n` },
    });
  }
  // The first command after logon: the timer that ends the sandbox from inside, then the task.
  fs.writeFileSync(path.join(kit, 'logon.cmd'), '@echo off\r\nstart "" /min C:\\pandesh\\kit\\node\\node.exe C:\\pandesh\\kit\\bundle\\deadman.cjs %1\r\nC:\\pandesh\\kit\\node\\node.exe C:\\pandesh\\kit\\bundle\\guest.cjs > C:\\pandesh\\out\\guest-console.log 2>&1\r\n');
  log(`kit ready in ${kit}`);
  return kit;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) buildKit().catch((e) => { console.error(e.message); process.exit(1); });
