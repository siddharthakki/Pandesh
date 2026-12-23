/**
 * Runs one computer-use task on a separate Windows desktop (Windows Sandbox), never on the person's own one.
 *
 *   node scripts/isolated-desktop/run.mjs scripts/isolated-desktop/tasks/editor-save.json
 *   node scripts/isolated-desktop/run.mjs <task.json> --model <name>   the same task with a model of this PC (uses the graphics card)
 *   node scripts/isolated-desktop/run.mjs --stop        closes a sandbox an earlier run left open (only that one)
 *
 * It starts a sandbox, waits for the task's result or the time limit, checks the files itself, and closes the sandbox it
 * started in every case. See README.md.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import * as http from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOME, RELAY_ROUTES, checkResults, fillWorkspace, makeWrong, modelOnServer, oldRuns, parseTask, runName, sandboxConfig } from './lib.mjs';
import { startRelay } from './relay-host.mjs';
import { createGate } from './card.mjs';
import { buildKit } from './kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ACTIVE = path.join(HOME, 'active.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function wsb(...args) {
  const r = spawnSync('wsb.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 90_000 });
  if (r.error) throw new Error(`Windows Sandbox's wsb.exe did not run: ${r.error.message}`);
  return { ok: r.status === 0, text: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}
const running = () => wsb('list').text.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi) ?? [];

/** Closes the sandbox with this id and says whether it is gone. No other sandbox is touched. */
async function close(id) {
  for (let i = 0; i < 5; i++) {
    if (!running().includes(id)) { fs.rmSync(ACTIVE, { force: true }); return true; }
    wsb('stop', '--id', id);
    await sleep(1500);
  }
  return !running().includes(id);
}

/**
 * Ends window processes this run opened, by id, and only when program and start time still match. The window of a session that
 * was signed out stays behind with about 400 MB (seen 2026-12-23).
 */
function endWindows(windows) {
  if (!windows.length) return [];
  const script = windows.map((w) => `$p = Get-Process -Id ${w.pid} -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'WindowsSandboxRemoteSession' -and $p.StartTime.ToUniversalTime().ToString('o') -eq '${w.started}') { Stop-Process -Id ${w.pid} -Confirm:$false; '${w.pid}' }`).join('\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue'\n${script}`, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return (r.stdout ?? '').match(/\d+/g) ?? [];
}

/** Opens the session's window and minimizes it at once, so the person's screen and keyboard stay theirs. */
function connect(id) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'connect.ps1'), '-Id', id], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return new Promise((resolve) => { let text = ''; child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', (d) => { text += d; }); child.on('close', (code) => {
    const m = /pid (\d+) started (\d{4}-[\dT:.-]+Z)/.exec(text);
    resolve({ ok: code === 0, text: text.trim(), window: m ? { pid: Number(m[1]), started: m[2] } : null });
  }); });
}

async function catchesWrong(task, made) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'isolated-desktop-wrong-'));
  try {
    fs.cpSync(made, copy, { recursive: true });
    await makeWrong(task.wrong, copy);
    return (await checkResults(task.check, copy, task.wrong.reply ?? 'done')).some((c) => !c.ok);
  } finally { fs.rmSync(copy, { recursive: true, force: true }); }
}

/**
 * A pretend model on 127.0.0.1; nothing is loaded. For the relay check it sends `count` lines, one every `everyMs`. For a
 * "model" task that brings its own script it speaks Ollama's /api/chat and gives the next scripted answer to each call that
 * offers tools: the whole way of a model run, without a model.
 */
async function pretendModel(script) {
  let next = 0;
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', async () => {
      const text = Buffer.concat(parts).toString('utf8');
      const body = text ? JSON.parse(text) : {};
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (!script) {
        for (let i = 0; i < (body.count ?? 1) && !res.destroyed; i++) { res.write(`{"n":${i}}\n`); if (body.everyMs) await sleep(body.everyMs); }
      } else if (req.url !== '/api/chat') res.write(JSON.stringify({ models: [], details: { format: 'gguf' }, response: '' }));
      else {
        const step = body.tools?.length ? script[next++] ?? { text: 'done' } : { text: 'ok' };
        // The task's folder has a new name in every run; the request the user makes names it.
        const folder = /[A-Z]:(?:\\\\[^"\\]+)+?\\\\pi-harness-\w+\\\\project/.exec(text)?.[0].replace(/\\\\/g, '\\') ?? '';
        const { tool, text: said = '' } = fillWorkspace(step, folder);
        const frame = (message, done) => res.write(`${JSON.stringify({ model: body.model, message: { role: 'assistant', content: '', ...message }, done, ...(done ? { done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);
        frame(tool ? { tool_calls: [{ function: { name: tool.name, arguments: tool.args } }] } : { content: said }, false);
        frame({}, true);
      }
      res.end();
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

async function main() {
  const arg = process.argv[2];
  if (arg === '--stop') {
    if (!fs.existsSync(ACTIVE)) { console.log('No sandbox of this tool is open.'); return 0; }
    const { id, windows = [] } = JSON.parse(fs.readFileSync(ACTIVE, 'utf8'));
    const gone = await close(id);
    endWindows(windows);
    console.log(gone ? `Closed ${id}.` : `${id} is still running.`);
    return gone ? 0 : 1;
  }
  if (!arg) { console.log('Usage: node scripts/isolated-desktop/run.mjs <task.json> | --stop'); return 2; }
  let stopped = false;
  const stop = () => { stopped = true; };
  process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGBREAK', stop);
  const at = process.argv.indexOf('--model');
  const { evidence, file } = await runTask(fs.readFileSync(arg, 'utf8'), { model: at > 0 ? process.argv[at + 1] : undefined, stopped: () => stopped });
  console.log(`${evidence.pass ? 'PASS' : 'FAIL'} ${evidence.task}${evidence.problem ? `: ${evidence.problem}` : ''}\nevidence: ${file}\nsandbox closed: ${evidence.sandboxClosed ?? 'none was started'}; ${Math.round(evidence.seconds.closed)} s`);
  if (evidence.sandboxClosed === false) console.log('Close it with: node scripts/isolated-desktop/run.mjs --stop');
  return evidence.pass ? 0 : 1;
}

/** Runs one task in a sandbox of its own and returns the evidence. `model` puts a model of this PC in place of the scripted answers. */
export async function runTask(text, { model, stopped = () => false } = {}) {
  let task = parseTask(text);
  if (model) {
    const { script, ...rest } = task;
    // A model thinks longer than a script: at least 15 minutes, and the pauses for the card count against it as well.
    task = parseTask(JSON.stringify({ ...rest, kind: 'model', model, timeLimitS: Math.max(900, task.timeLimitS) }));
  }
  if (running().length) throw new Error('A Windows Sandbox is already open. It may be yours, so nothing was started or closed.');

  const kit = await buildKit({ log: () => {} });
  const runs = path.join(HOME, 'runs');
  fs.mkdirSync(runs, { recursive: true });
  for (const old of oldRuns(fs.readdirSync(runs), 59)) fs.rmSync(path.join(runs, old), { recursive: true, force: true });
  const run = path.join(runs, runName(task.name));
  const input = path.join(run, 'in'); const output = path.join(run, 'out');
  fs.mkdirSync(path.join(input, 'relay'), { recursive: true }); fs.mkdirSync(output);
  fs.writeFileSync(path.join(input, 'task.json'), JSON.stringify(task, null, 2));

  const t0 = Date.now(); const at = {}; const mark = (k) => { at[k] = (Date.now() - t0) / 1000; };
  let id = null; let relay = null; let pretend = null; let result = null; let problem = null; let closed = false; const windows = []; let gate = null;
  try {
    if (task.kind === 'relay' || (task.kind === 'model' && task.script)) pretend = await pretendModel(task.script);
    const base = pretend ? `http://127.0.0.1:${pretend.address().port}` : null;
    const routes = !base ? RELAY_ROUTES : task.kind === 'relay' ? { ...RELAY_ROUTES, pretend: { base, routes: ['POST /api/chat'] } } : { ollama: { ...RELAY_ROUTES.ollama, base } };
    if (task.kind === 'model' && !pretend) gate = createGate({ log: (l) => fs.appendFileSync(path.join(run, 'relay.log'), `${new Date().toISOString()} card: ${l}\n`) });
    if (task.kind === 'model' || pretend) relay = startRelay({
      ...(gate ? { before: (stoppedCall) => gate.pass(() => stoppedCall() || stopped()) } : {}),
      requests: path.join(output, 'relay'), answers: path.join(input, 'relay'), models: [task.kind === 'relay' ? 'pretend' : modelOnServer(task.model)], routes,
      // The newest call carries the whole conversation so far, tool answers included: the best evidence of what went wrong.
      onRequest: (q) => { if (/\/chat/.test(q.path) && q.body.includes('"tools"')) fs.writeFileSync(path.join(run, 'last-model-call.json'), q.body); },
      log: (l) => fs.appendFileSync(path.join(run, 'relay.log'), `${new Date().toISOString()} ${l}\n`),
    });
    // The sandbox also ends itself, a little later than this program would end it.
    const logon = `C:\\pandesh\\kit\\logon.cmd ${task.timeLimitS + 120}`;
    const started = wsb('start', '--raw', '--config', sandboxConfig({ kit, input, output, command: logon }));
    id = started.text.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i)?.[0] ?? null;
    if (!id) throw new Error(`the sandbox did not start: ${started.text.slice(0, 300)}`);
    const remember = () => fs.writeFileSync(ACTIVE, JSON.stringify({ id, run, windows, startedAt: new Date(t0).toISOString() }));
    remember();
    mark('started');
    const shown = await connect(id);
    if (shown.window) { windows.push(shown.window); remember(); }
    if (!shown.ok) throw new Error(`the sandbox's desktop did not open: ${shown.text.slice(0, 300)}`);
    at.window = shown.text;
    mark('desktop');
    const file = path.join(output, 'result.json');
    const deadline = Date.now() + task.timeLimitS * 1000 + 60_000;
    let again = false;
    while (!fs.existsSync(file)) {
      if (!again && fs.existsSync(path.join(output, 'signed-out.txt'))) { // signed out once, for the English display language
        again = true;
        await sleep(4000);
        endWindows(windows); // the signed-out session's window
        const back = await connect(id);
        if (back.window) { windows.push(back.window); remember(); }
        if (!back.ok) throw new Error(`the sandbox's desktop did not open again: ${back.text.slice(0, 300)}`);
        mark('desktopInEnglish');
        // Windows Sandbox runs its logon command only at the first sign-in. This call returns when the task is over, so it is not waited
        // for; when it returns before the task began, the sign-in was not ready yet (a busy PC, twice on 2026-12-23), and it is sent again.
        const begun = () => { try { return (fs.readFileSync(path.join(output, 'guest.log'), 'utf8').match(/ task /g) ?? []).length > 1; } catch { return false; } };
        const begin = (left) => spawn('wsb.exe', ['exec', '--id', id, '--run-as', 'ExistingLogin', '--command', logon], { stdio: 'ignore', windowsHide: true })
          .on('error', () => undefined).on('close', () => { if (left && id && !problem && !begun() && !fs.existsSync(file)) setTimeout(() => { if (!result && !problem) begin(left - 1); }, 3000).unref(); });
        begin(10);
      }
      if (stopped()) throw new Error('stopped by the user');
      if (Date.now() > deadline) throw new Error(`no result within the time limit (${task.timeLimitS} s)`);
      await sleep(500);
    }
    result = JSON.parse(fs.readFileSync(file, 'utf8'));
    mark('result');
  } catch (e) { problem = e.message; } finally {
    relay?.stop();
    pretend?.closeAllConnections(); pretend?.close();
    if (id) { closed = await close(id); endWindows(windows); }
    mark('closed');
  }
  // The files are looked at here once more: a pass never rests on what the sandbox says about itself.
  const made = path.join(output, 'workspace');
  const checks = task.check ? await checkResults(task.check, made, result?.reply ?? '') : null;
  // A check that would also accept the task's deliberately wrong result proves nothing, so the run does not pass.
  const wrongCaught = task.wrong && fs.existsSync(made) ? await catchesWrong(task, made) : null;
  const pass = !problem && result?.ok === true && (!checks || checks.every((c) => c.ok)) && wrongCaught !== false;
  const evidence = { task: task.name, kind: task.kind, model: task.kind === 'model' ? (task.script ? 'pretend (scripted on the host)' : task.model) : null, pass, problem, checks, wrongResult: task.wrong ? { what: task.wrong.what, caught: wrongCaught } : null, seconds: at, sandboxClosed: id ? closed : null, relay: relay?.counts ?? null, card: gate?.stats ?? null, result };
  const file = path.join(run, 'evidence.json');
  fs.writeFileSync(file, JSON.stringify(evidence, null, 2));
  return { evidence, file };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main().catch((e) => { console.error(e.message); return 1; });
