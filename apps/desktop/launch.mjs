import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { debugPortReport, existingHostHints, hostLaunch, launchResult, requestedDebugPort } from './launch-lib.mjs';

const desktopRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(desktopRoot, '..', '..');

function run(command, args, cwd = repoRoot) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
    env: process.env,
    shell: false,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

if (!fs.existsSync(path.join(repoRoot, 'out-core', 'core.js'))) {
  run(process.execPath, [path.join(repoRoot, 'esbuild.core.js')]);
}

run(process.execPath, [path.join(desktopRoot, 'esbuild.mjs')]);

const electronPkg = path.join(desktopRoot, 'node_modules', 'electron');
if (!fs.existsSync(electronPkg)) {
  run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install'], desktopRoot);
}

const electronBin = process.platform === 'win32'
  ? path.join(desktopRoot, 'node_modules', 'electron', 'dist', 'electron.exe')
  : path.join(desktopRoot, 'node_modules', '.bin', 'electron');
if (!fs.existsSync(electronBin)) {
  console.error(`Electron binary not found at ${electronBin}`);
  process.exit(1);
}

const logDir = path.join(repoRoot, '.tmp');
fs.mkdirSync(logDir, { recursive: true });
const logPath = path.join(logDir, 'desktop-host.log');
const dataDir = process.env.KARKEDIKHA_DESKTOP_DATA_DIR
  ?? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'KarkeDikha', 'desktop');
fs.mkdirSync(path.join(dataDir, 'electron-profile'), { recursive: true });

let debugPort;
try {
  debugPort = requestedDebugPort(process.env);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
// The host's own record of its window, in this launch's data folder. It is the only thing that confirms a launch.
const windowStateFile = path.join(dataDir, 'window-state.json');
const launchRecordFile = path.join(logDir, 'desktop-launch.json');

function isProcessRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Diagnostic only: a debug page that answers does not say which data folder it serves or that a window is visible.
async function probeCdpPage() {
  if (!debugPort) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${debugPort}/json`, { signal: AbortSignal.timeout(600) });
    if (!res.ok) return false;
    const list = await res.json();
    return Array.isArray(list) && list.some((t) => t.type === 'page' && typeof t.url === 'string' && t.url.includes('renderer/v2/index.html'));
  } catch {
    return false;
  }
}

function spawnElectronProcess() {
  const launch = hostLaunch(process.env, debugPort);
  const env = {
    ...launch.env,
    KARKEDIKHA_DESKTOP_PRODUCT_ROOT: repoRoot,
    KARKEDIKHA_DESKTOP_CORE_PATH: path.join(repoRoot, 'out-core', 'core.js'),
    KARKEDIKHA_DESKTOP_NODE: process.execPath,
    KARKEDIKHA_DESKTOP_DATA_DIR: dataDir,
    KARKEDIKHA_DESKTOP_EVIDENCE: path.join(repoRoot, '.tmp', 'desktop-slice-evidence.jsonl'),
    KARKEDIKHA_DESKTOP_HOST_LOG: logPath,
    KARKEDIKHA_MODEL_ROUTING_POLICY: 'local-only',
  };

  const child = spawn(electronBin, [...launch.switches, desktopRoot], {
    cwd: repoRoot,
    detached: true,
    stdio: 'ignore',
    env,
    windowsHide: false,
  });
  child.unref();
  return child.pid;
}

async function main() {
  const isForeground = process.argv.includes('--foreground') || process.env.KARKEDIKHA_DESKTOP_FOREGROUND === '1';

  // A host already running on this data folder answers a second start by showing its window; the process started
  // here then exits. Otherwise the process started here becomes the host. Either way it is started exactly once.
  const hintPids = existingHostHints({
    windowState: readJson(windowStateFile),
    launchRecord: readJson(launchRecordFile),
    dataDir,
    isRunning: isProcessRunning,
  });
  const sinceMs = Date.now();
  const spawnedPid = spawnElectronProcess();

  const deadline = sinceMs + 10000;
  let result;
  do {
    await new Promise((r) => setTimeout(r, 250));
    result = launchResult({
      state: readJson(windowStateFile),
      sinceMs,
      spawnedPid,
      hintPids,
      isRunning: isProcessRunning,
    });
  } while (!result.confirmed && Date.now() < deadline);
  const debug = debugPortReport(debugPort, await probeCdpPage());

  if (!result.confirmed) {
    console.error(`Failed to confirm a visible Pandesh window within 10s. Check host log at: ${logPath}`);
    console.error(debug);
    process.exit(1);
  }

  if (result.kind === 'launched') {
    fs.writeFileSync(
      launchRecordFile,
      JSON.stringify({ pid: result.pid, logPath, dataDir, startedAt: new Date(sinceMs).toISOString() }, null, 2),
    );
    console.log(`Pandesh launched, window visible (pid=${result.pid})`);
  } else {
    console.log(`Pandesh already running, window visible (pid=${result.pid})`);
  }
  console.log(`Launch command: npm run desktop:launch`);
  console.log(`Host log: ${logPath}`);
  console.log(debug);

  if (isForeground) {
    while (isProcessRunning(result.pid)) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
