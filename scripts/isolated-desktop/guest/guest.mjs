/**
 * Runs one task inside the Windows Sandbox. Started by the sandbox's logon command; reads C:\pandesh\in\task.json and leaves
 * everything it found in C:\pandesh\out. The last thing it writes is result.json: while that is missing, the run is not over.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { CuaDriverClient, createOperatorCapabilityAdapter } from '../../../core/runtime/operatorCapability';
import { createLocalVisionInspector } from '../../../core/runtime/localVisionInspector';
import { createPiHarness, sequence } from '../../../core/test/support/piHarness';
import { GUEST, checkResults, fillWorkspace, parseTask } from '../lib.mjs';
import { startGuestRelay } from '../relay-guest.mjs';
import { lastAsked } from '../../../core/runtime/pictures/newPicture';

const out = (name) => path.win32.join(GUEST.out, name);
const log = (line) => fs.appendFileSync(out('guest.log'), `${new Date().toISOString()} ${line}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DRIVER = `${GUEST.kit}\\driver\\cua-driver.exe`;

function powershell(script, timeout = 60_000) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue'; ${script}`, 'utf16le').toString('base64')], { encoding: 'utf8', timeout, windowsHide: true });
  return { ok: r.status === 0, text: `${r.stdout ?? ''}${r.status === 0 ? '' : r.stderr ?? ''}`.trim() };
}

function screenshot(name) {
  const r = powershell(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $p=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($p).CopyFromScreen(0,0,0,0,$p.Size); $p.Save('${out(name)}')`);
  log(`screenshot ${name}: ${r.ok ? 'saved' : r.text.slice(0, 300)}`);
}

/** The sandbox comes without an editor: Notepad++ from the kit goes where a user installs programs, with a Start menu entry. */
function installEditor() {
  const from = `${GUEST.kit}\\notepad++`;
  if (!fs.existsSync(from)) { log('no editor in the kit'); return; }
  const to = path.join(process.env.LOCALAPPDATA, 'Programs', 'Notepad++');
  fs.cpSync(from, to, { recursive: true });
  const link = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Notepad++.lnk');
  const r = powershell(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${link}'); $s.TargetPath='${to}\\notepad++.exe'; $s.Save()`);
  process.env.Path = `${process.env.Path ?? process.env.PATH};${to}`; // found by name, also before the Start menu has listed it
  log(`editor ready ${r.ok ? '' : r.text}`);
}

/**
 * Pandesh's window titles and button names are English, and the sandbox starts in the language of the Windows image it is
 * made from. English is installed next to it. It is chosen for this throwaway account and counts from the next sign-in, so
 * the account signs out once; the host then opens the desktop again.
 */
function signOutForEnglish() {
  if (fs.existsSync(out('signed-out.txt')) || /^en/i.test(powershell('(Get-UICulture).Name').text)) return false;
  const r = powershell('Set-WinUILanguageOverride -Language en-US; Set-WinUserLanguageList en-US -Force');
  log(`English chosen: ${r.ok ? 'yes' : r.text.slice(0, 300)}`);
  fs.writeFileSync(out('signed-out.txt'), '');
  spawnSync('shutdown.exe', ['/l'], { stdio: 'ignore' });
  return true;
}

/**
 * The person's own window: a File Explorer window that Pandesh has nothing to do with, in front when the task starts. Apps
 * then work behind it, as on a real desktop, and it must still be there, unchanged, at the end.
 */
async function personsWindow(driver) {
  const rows = async () => ((await driver.call('list_windows', { app: 'explorer' })).structured.windows ?? []).filter((w) => /^Musi[ck]\b/.test(String(w.title ?? '')));
  spawn('explorer.exe', [path.join(os.homedir(), 'Music')], { stdio: 'ignore' }).on('error', () => undefined);
  let win;
  for (let i = 0; i < 40 && !win; i++) { await sleep(250); win = (await rows())[0]; }
  if (!win) throw new Error('the stand-in for the person\'s window did not open');
  await driver.call('bring_to_front', { pid: Number(win.pid), window_id: win.window_id });
  return async () => (await rows()).some((w) => w.window_id === win.window_id && w.title === win.title && !w.minimized);
}

// ---- The kinds of task ---------------------------------------------------------------------------------------------------

/**
 * The driver alone: open the editor, read its window, type one line, read the window again, take a picture. Notepad++ does not
 * give its text to UI Automation; its status bar says how many characters the document holds, before (0) and after.
 */
async function driverTask() {
  const line = 'Typed on the isolated desktop.';
  const driver = new CuaDriverClient(DRIVER);
  const steps = [];
  const call = async (name, args) => { const t = Date.now(); const r = await driver.call(name, args); steps.push({ tool: name, ms: Date.now() - t, error: r.isError, text: r.text.slice(0, 1500) }); return r; };
  try {
    const opened = await call('launch_app', { name: 'notepad++', creates_new_application_instance: true });
    const pid = Number(opened.structured.pid ?? 0);
    let win;
    for (let i = 0; i < 40 && !win; i++) { await sleep(250); win = ((await driver.call('list_windows', { app: 'notepad++' })).structured.windows ?? []).find((w) => /Notepad\+\+/.test(String(w.title ?? ''))); }
    if (!win) throw new Error('the editor showed no window');
    const at = { pid: Number(win.pid ?? pid), window_id: win.window_id };
    const before = await call('get_window_state', at);
    await call('type_text', { ...at, text: line, delivery_mode: 'foreground' });
    await sleep(500);
    const after = await call('get_window_state', at);
    screenshot('screen.png');
    const title = ((await driver.call('list_windows', { app: 'notepad++' })).structured.windows ?? []).map((w) => String(w.title ?? ''));
    fs.writeFileSync(out('window-before.txt'), before.text); fs.writeFileSync(out('window-after.txt'), after.text);
    return { ok: /length: 0\b/.test(before.text) && new RegExp(`length: ${line.length}\\b`).test(after.text), title, steps };
  } catch (e) { return { ok: false, error: e.message, steps }; } finally { driver.stop(); }
}

/** The task's own web pages on 127.0.0.1 inside the sandbox. What a form sends is written to received.json in the task's folder. */
async function website(pages, workspace) {
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      const page = String(req.url).split('?')[0];
      if (req.method === 'POST') {
        const file = path.join(workspace, 'received.json');
        const sent = Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString('utf8')));
        const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
        fs.writeFileSync(file, JSON.stringify([...before, sent]));
        const row = ([k, v]) => `<p>${k}: ${String(v).replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>`;
        res.end(`<!doctype html><title>Thank you</title><h1>Thank you, this has arrived</h1>${Object.entries(sent).map(row).join('')}`);
      } else if (Object.hasOwn(pages, page)) res.end(pages[page]);
      else { res.statusCode = 404; res.end('<!doctype html><title>Not found</title>Not found'); }
    });
  });
  await new Promise((r) => server.listen(8765, '127.0.0.1', r));
  return server;
}

/** One whole Pandesh turn with the real engine and the operator tools; the model is scripted, or the host's through the relay. */
async function turnTask(task) {
  const driver = new CuaDriverClient(DRIVER);
  // Every call to the driver with its time: a slow step is found here, not guessed.
  const ask = driver.call.bind(driver); const times = [];
  driver.call = async (name, args, ...more) => { const from = Date.now(); let r; try { r = await ask(name, args, ...more); return r; } finally { times.push({ at: from, ms: Date.now() - from, name, args: JSON.stringify(args).slice(0, 200), error: r?.isError ?? true, text: String(r?.text ?? '').slice(0, 200), keys: Object.keys(r?.structured ?? {}) }); fs.writeFileSync(out('driver-times.json'), JSON.stringify(times)); } };
  const relay = task.kind === 'model' ? await startGuestRelay({ requests: out('relay'), answers: path.win32.join(GUEST.in, 'relay'), target: task.server ?? 'ollama' }) : null;
  // A model of llama-swap is reached as in the app, by its own address; nothing is loaded in Ollama then.
  const gateway = relay && /^llama-swap#/.test(task.model) ? await startGuestRelay({ requests: out('relay'), answers: path.win32.join(GUEST.in, 'relay'), target: 'gateway' }) : null;
  if (gateway) process.env.PANDESH_LLAMA_SWAP_URL = gateway.url;
  // As in the app: the model of the turn also looks at pictures of windows ("look" steps), through the same relay.
  const operator = createOperatorCapabilityAdapter({ driver, dataDir: path.join(os.tmpdir(), 'pandesh-operator'), ...(relay ? { inspectImage: createLocalVisionInspector({ baseUrl: relay.url }) } : {}), lastAsked: (conversation) => (h ? lastAsked(h.db, conversation) : '') });
  let h;
  let answer; // set below: the script names the task's folder, which exists only once the harness runs
  h = await createPiHarness({
    capabilities: [operator], files: task.files, turnTimeoutMs: (task.timeLimitS - 20) * 1000,
    script: (c) => answer(c),
    ...(relay ? { realModel: { url: relay.url, model: task.model } } : {}),
  });
  const site = task.site ? await website(task.site, h.workspace) : null;
  answer = sequence(fillWorkspace(task.script ?? [], h.workspace));
  try {
    const untouched = await personsWindow(driver);
    const started = Date.now();
    const turn = await h.run(fillWorkspace(task.request, h.workspace)).catch((e) => ({ status: 'not finished', reply: '', error: e.message, toolRows: [], approvals: [], outcome: {}, modelCalls: [] }));
    screenshot('screen.png');
    const checks = await checkResults(task.check, h.workspace, turn.reply);
    // A right file is half of it when the person named the app (2026-12-23: two notes were changed behind Notepad++ and passed).
    if (task.inApp) checks.push({ file: '(in the app)', ok: turn.toolRows.some((t) => /^operate_(?:act|send)$/.test(t.toolName) && t.status === 'succeeded'), found: [...new Set(turn.toolRows.map((t) => t.toolName))].join(', ') });
    const personsWindowUntouched = await untouched();
    fs.cpSync(h.workspace, out('workspace'), { recursive: true });
    const { modelCalls, events, ...rest } = turn;
    fs.writeFileSync(out('turn.json'), JSON.stringify({ ...rest, seconds: (Date.now() - started) / 1000, modelCalls: modelCalls.length, toldTheModel: modelCalls.map((c) => c.messages.at(-1)) }, null, 2));
    return { ok: checks.every((c) => c.ok) && personsWindowUntouched, checks, personsWindowUntouched, status: turn.status, seconds: (Date.now() - started) / 1000, tools: turn.toolRows.map((t) => `${t.toolName}: ${t.status}`), cards: turn.approvals.length, reply: turn.reply.slice(0, 2000), ...(turn.error ? { error: turn.error } : {}) };
  } finally { driver.stop(); await h.close(); await relay?.close(); await gateway?.close(); site?.closeAllConnections(); site?.close(); }
}

/** One of the repository's own live tests, unchanged. */
function liveTest(task) {
  const work = path.join(os.homedir(), 'Documents', 'pandesh-live'); fs.mkdirSync(work, { recursive: true });
  const r = spawnSync(process.execPath, [`${GUEST.kit}\\bundle\\live-${task.test}.cjs`], {
    encoding: 'utf8', timeout: (task.timeLimitS - 20) * 1000, windowsHide: true,
    env: { ...process.env, ...task.env, CU_ISOLATED_DESKTOP: '1', KARKEDIKHA_CUA_DRIVER_BIN: DRIVER, PANDESH_LIVE_WORKSPACE: work, PANDESH_LIVE_NOTEPAD_DIR: work, LIVE_RESULT: out('live.json') },
  });
  fs.writeFileSync(out('live.log'), `${r.stdout ?? ''}\n${r.stderr ?? ''}`);
  screenshot('screen.png');
  const tests = fs.existsSync(out('live.json')) ? JSON.parse(fs.readFileSync(out('live.json'), 'utf8')) : [];
  return { ok: tests.length > 0 && tests.every((t) => t.state === 'passed'), tests, ...(r.error ? { error: r.error.message } : {}) };
}

/** The relay without a model: how fast, does it stream, what does it refuse. The host answers with a pretend model (run.mjs). */
async function relayTask() {
  const relay = await startGuestRelay({ requests: out('relay'), answers: path.win32.join(GUEST.in, 'relay'), target: 'pretend' });
  const real = await startGuestRelay({ requests: out('relay'), answers: path.win32.join(GUEST.in, 'relay'), target: 'ollama' });
  const chat = async (body, onPiece = () => {}) => {
    const started = Date.now(); const pieces = [];
    const res = await fetch(`${relay.url}/api/chat`, { method: 'POST', body: JSON.stringify(body) });
    let text = '';
    for await (const c of res.body) { pieces.push(Date.now() - started); text += Buffer.from(c).toString('utf8'); onPiece(); }
    return { status: res.status, pieces, text, totalMs: Date.now() - started };
  };
  try {
    const small = []; for (let i = 0; i < 20; i++) small.push((await chat({ model: 'pretend', count: 1, everyMs: 0 })).totalMs);
    const stream = await chat({ model: 'pretend', count: 100, everyMs: 20 });
    const large = await chat({ model: 'pretend', count: 1, everyMs: 0, picture: 'x'.repeat(4 * 1024 * 1024) });
    const other = await chat({ model: 'another-model' });
    const pull = await fetch(`${relay.url}/api/pull`, { method: 'POST', body: '{"model":"pretend"}' });
    const version = await fetch(`${real.url}/api/version`).then(async (r) => ({ status: r.status, text: (await r.text()).slice(0, 100) }));
    const stop = new AbortController(); setTimeout(() => stop.abort(), 500);
    await fetch(`${relay.url}/api/chat`, { method: 'POST', signal: stop.signal, body: JSON.stringify({ model: 'pretend', count: 1000, everyMs: 20 }) }).then((r) => r.text()).catch(() => undefined);
    await sleep(1000);
    const lines = stream.text.trim().split('\n').length;
    small.sort((a, b) => a - b);
    return {
      ok: lines === 100 && stream.pieces.length > 20 && large.status === 200 && other.status === 403 && pull.status === 403,
      roundTripMs: { median: small[10], worst: small[19] },
      stream: { lines, pieces: stream.pieces.length, firstMs: stream.pieces[0], totalMs: stream.totalMs },
      fourMegabytesMs: large.totalMs, otherModel: other.status, download: pull.status, realModelServer: version,
    };
  } finally { await relay.close(); await real.close(); }
}

// ---- Start -----------------------------------------------------------------------------------------------------------------

async function main() {
  // The Windows Sandbox account, and only that: on any other desktop this program does nothing.
  if (os.userInfo().username !== 'WDAGUtilityAccount' || !fs.existsSync(`${GUEST.in}\\task.json`)) { console.error('This runs only inside the Windows Sandbox.'); process.exit(2); }
  process.env.CU_ISOLATED_DESKTOP = '1';
  const started = Date.now();
  const finish = (result) => {
    log(`finished: ${result.ok ? 'ok' : 'not ok'}`);
    fs.writeFileSync(out('result.part'), JSON.stringify({ ...result, guestSeconds: (Date.now() - started) / 1000 }, null, 2));
    fs.renameSync(out('result.part'), out('result.json'));
    process.exit(0);
  };
  process.on('uncaughtException', (e) => finish({ ok: false, error: String(e?.stack ?? e).slice(0, 3000) }));
  let result;
  try {
    const task = parseTask(fs.readFileSync(`${GUEST.in}\\task.json`, 'utf8'));
    log(`task ${task.name} (${task.kind}); Windows ${os.release()}; language ${powershell('(Get-UICulture).Name').text}`);
    if (task.language !== 'as-is' && signOutForEnglish()) { await sleep(60_000); throw new Error('the sign-out for English did not happen'); }
    installEditor();
    result = task.kind === 'driver' ? await driverTask() : task.kind === 'relay' ? await relayTask() : task.kind === 'livetest' ? liveTest(task) : await turnTask(task);
  } catch (e) { result = { ok: false, error: String(e?.stack ?? e).slice(0, 3000) }; }
  finish(result);
}
void main();
