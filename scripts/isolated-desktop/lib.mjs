/**
 * The parts of the isolated test desktop that decide something, without starting anything (tested in
 * core/test/isolatedDesktop.test.ts): the sandbox settings, which model calls the relay passes on, what a task file may say,
 * whether a task's result is really there, and which old run folders go.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** The one folder on the host this tool works in. Override with PANDESH_ISOLATED_DESKTOP_DIR. */
export const HOME = process.env.PANDESH_ISOLATED_DESKTOP_DIR || 'D:\\PandeshP0Dev\\isolated-desktop';
/** Where the three mapped folders appear inside the sandbox. */
export const GUEST = { kit: 'C:\\pandesh\\kit', in: 'C:\\pandesh\\in', out: 'C:\\pandesh\\out' };

const xmlText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The Windows Sandbox settings of a run. No network, no graphics card, no clipboard, printer, microphone or camera; the kit
 * and the run's input are read-only; `out` is the only folder the sandbox can write to.
 */
export function sandboxConfig({ kit, input, output, memoryMb = 6144, command }) {
  for (const [name, p] of Object.entries({ kit, input, output })) if (!path.win32.isAbsolute(String(p ?? ''))) throw new Error(`${name} must be a full Windows path`);
  const map = (host, guest, readOnly) => `<MappedFolder><HostFolder>${xmlText(host)}</HostFolder><SandboxFolder>${xmlText(guest)}</SandboxFolder><ReadOnly>${readOnly}</ReadOnly></MappedFolder>`;
  const off = ['VGpu', 'Networking', 'ClipboardRedirection', 'PrinterRedirection', 'AudioInput', 'VideoInput'].map((k) => `<${k}>Disable</${k}>`).join('');
  return `<Configuration>${off}<MemoryInMB>${Math.max(4096, Math.floor(memoryMb))}</MemoryInMB><MappedFolders>${map(kit, GUEST.kit, true)}${map(input, GUEST.in, true)}${map(output, GUEST.out, false)}</MappedFolders><LogonCommand><Command>${xmlText(command)}</Command></LogonCommand></Configuration>`;
}

// ---- The model relay -------------------------------------------------------------------------------------------------

/** What may pass to the host's model server. Nothing that downloads, deletes, copies, creates or uploads a model. */
export const RELAY_ROUTES = {
  ollama: { base: 'http://127.0.0.1:11434', routes: ['GET /api/version', 'GET /api/tags', 'GET /api/ps', 'POST /api/show', 'POST /api/chat', 'POST /api/generate'] },
  gateway: { base: 'http://127.0.0.1:18090', routes: ['GET /v1/models', 'POST /v1/chat/completions'] },
};
export const RELAY_MAX_BODY = 48 * 1024 * 1024;
export const RELAY_ID = /^[a-z0-9]{8,40}$/;

/**
 * Whether one request from the sandbox may go to the model server, and to which address. `models` is the list the run
 * allows: a call that names another model is refused, so a run can never load a second model on the card.
 */
export function relayDecision(request, { models = [], routes = RELAY_ROUTES } = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!request || typeof request !== 'object') return no('not a request');
  const { id, target, method, path: route, body = '' } = request;
  if (typeof id !== 'string' || !RELAY_ID.test(id)) return no('bad id');
  const server = Object.hasOwn(routes, String(target)) ? routes[target] : null;
  if (!server) return no('unknown model server');
  if (!server.routes.includes(`${method} ${route}`)) return no(`${String(method).slice(0, 10)} ${String(route).slice(0, 80)} is not on the list`);
  if (typeof body !== 'string' || body.length > RELAY_MAX_BODY) return no('the body is too large');
  if (method === 'POST') {
    let parsed;
    try { parsed = JSON.parse(body); } catch { return no('the body is not JSON'); }
    const model = parsed?.model ?? parsed?.name;
    if (typeof model !== 'string' || !models.includes(model)) return no(`the model "${String(model).slice(0, 80)}" is not allowed in this run`);
  }
  return { ok: true, url: `${server.base}${route}` };
}

// ---- Task files --------------------------------------------------------------------------------------------------------

export const TASK_KINDS = ['driver', 'scripted', 'model', 'livetest', 'relay'];

/** Reads and checks a task file. Throws with a plain sentence when something is wrong. */
export function parseTask(text) {
  let t;
  try { t = JSON.parse(text); } catch (e) { throw new Error(`the task file is not JSON: ${e.message}`); }
  const need = (ok, what) => { if (!ok) throw new Error(`task file: ${what}`); };
  need(t && typeof t === 'object' && !Array.isArray(t), 'must be one JSON object');
  need(/^[a-z0-9][a-z0-9-]{1,40}$/.test(t.name ?? ''), '"name" must be lower-case letters, digits and dashes');
  need(TASK_KINDS.includes(t.kind), `"kind" must be one of ${TASK_KINDS.join(', ')}`);
  const limit = t.timeLimitS ?? 300;
  need(Number.isInteger(limit) && limit >= 30 && limit <= 3600, '"timeLimitS" must be 30 to 3600 seconds');
  if (t.kind === 'scripted' || t.kind === 'model') need(typeof t.request === 'string' && t.request.trim(), '"request" (what the user asks) is missing');
  if (t.kind === 'scripted') need(Array.isArray(t.script) && t.script.length > 0, '"script" (what the pretend model answers) is missing');
  if (t.kind === 'model') need(typeof t.model === 'string' && t.model, '"model" is missing');
  if (t.kind === 'livetest') need(/^[A-Za-z0-9]+$/.test(t.test ?? ''), '"test" (the live test file\'s name without .live.test.ts) is missing');
  // A task without a check on the real result could only report what the model said about itself.
  if (t.kind === 'scripted' || t.kind === 'model') need(Array.isArray(t.check) && t.check.length > 0, '"check" (what must be true on disk afterwards) is missing');
  for (const rel of [...Object.keys(t.files ?? {}), ...(t.check ?? []).map((c) => c?.file)]) need(insideName(rel), `"${rel}" must be a file name inside the task's folder`);
  for (const c of t.check ?? []) need(['equals', 'contains', 'exists'].some((k) => Object.hasOwn(c, k)), `the check on "${c.file}" needs equals, contains or exists`);
  return { ...t, timeLimitS: limit };
}

function insideName(rel) {
  return typeof rel === 'string' && rel !== '' && !path.win32.isAbsolute(rel) && !rel.includes(':') && !rel.split(/[\\/]/).includes('..');
}

/** Looks at the files themselves: one line per check, with what was found. Line ends are compared as one kind. */
export function checkResults(checks, root) {
  const plain = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  return (checks ?? []).map((c) => {
    const full = path.join(root, c.file);
    const there = fs.existsSync(full);
    if (Object.hasOwn(c, 'exists')) return { file: c.file, ok: there === c.exists, found: there ? 'exists' : 'missing' };
    if (!there || !fs.statSync(full).isFile()) return { file: c.file, ok: false, found: 'missing' };
    const text = plain(fs.readFileSync(full, 'utf8'));
    const ok = Object.hasOwn(c, 'equals') ? text === plain(c.equals) : text.includes(plain(c.contains));
    return { file: c.file, ok, found: text.slice(0, 200) };
  });
}

/** Puts the task folder's real path where a script or request says {{workspace}}. */
export function fillWorkspace(value, workspace) {
  if (typeof value === 'string') return value.split('{{workspace}}').join(workspace);
  if (Array.isArray(value)) return value.map((v) => fillWorkspace(v, workspace));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillWorkspace(v, workspace)]));
  return value;
}

// ---- Run folders -------------------------------------------------------------------------------------------------------

export const RUN_NAME = /^\d{8}-\d{6}-[a-z0-9-]+$/;
export function runName(task, at = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}-${task}`;
}
/** Which run folders go: everything but the newest `keep`. Names this tool did not make are never returned. */
export function oldRuns(names, keep = 10) {
  return names.filter((n) => RUN_NAME.test(n)).sort().reverse().slice(keep);
}
