/**
 * Private-data boundary for cloud chat turns (audit 2026-11-12, SEC-2).
 *
 * A chat that runs on a cloud model (picked before the chat, or handed over after an approved offer) used to receive
 * everything a local turn receives: whatever its tools returned (files, Gmail, Calendar, memory, the personal
 * overview), the contents of files read earlier in the chat, the folder's project notes and the earlier local turns of
 * the conversation. The owner's rule: a private document read during a cloud conversation must never become an
 * unexamined external disclosure.
 *
 * Containment is fail closed:
 *  - only tools on CLOUD_SAFE_TOOLS are offered or executed on a cloud turn. They return public web results,
 *    arithmetic, dates or Core bookkeeping, never local content. Every other tool, including a new one nobody has
 *    classified yet, is withheld;
 *  - earlier turns that did not run on a cloud model are withheld from the cloud model's history;
 *  - the private context sections (earlier reads, Gmail previews, home place, project notes, personal section,
 *    journal) are not added on a cloud turn (enforced at their call sites in piAgentEngine.ts).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Tools whose results contain no local private data.
 * - calculate, resolve_time: arithmetic and date resolution on the model's own arguments.
 * - web_research, request_search_permission: public web search, approval-gated per query.
 * - update_task_outcome: Core's record of this turn's own objective, written from the model's arguments.
 * - request_tools: adds tools (only from this same list on a cloud turn).
 */
export const CLOUD_SAFE_TOOLS: ReadonlySet<string> = new Set([
  'calculate',
  'resolve_time',
  'web_research',
  'request_search_permission',
  'update_task_outcome',
  // The turn's visible step list: echoes the model's own arguments back, reads nothing local.
  'update_plan',
  'request_tools',
]);

export function isCloudSafeTool(name: string): boolean {
  return CLOUD_SAFE_TOOLS.has(name);
}

/**
 * Build 249 (cloud intelligence + governed local execution): local tools that only WRITE into, or OPEN from, the folder
 * the person chose for the chat. They read nothing back: the cloud model gets cloudOutputReceipt() (what happened and
 * the path relative to that folder), never file contents or the local reason. Their approval cards are unchanged, and
 * they are offered only when a folder is chosen. Every reading tool stays withheld.
 */
export const CLOUD_LOCAL_OUTPUT_TOOLS: ReadonlySet<string> = new Set(['write_file', 'open_local_file']);

/** A tool a cloud turn may use: the safe list always, the output tools only in a chosen folder. */
export function isCloudAllowedTool(name: string, opts: { workspace: boolean } = { workspace: false }): boolean {
  return CLOUD_SAFE_TOOLS.has(name) || (opts.workspace && CLOUD_LOCAL_OUTPUT_TOOLS.has(name));
}

/**
 * Build 322 (owner 2026-12-12, "I have free cloud models and want to test the harness"): a scratch instance may let a
 * cloud model work freely in ONE test folder, to judge Pandesh as a harness apart from the local model. Honoured only when
 * PANDESH_CLOUD_HARNESS_TEST_FOLDER names the folder chosen for the chat AND Core runs on a fixed scratch port
 * (KARKEDIKHA_CORE_PORT, which production never sets). Production never sets either variable, so it is unchanged.
 * PC use stays off: desktop and browser control, voice, Google accounts, memory, personal context and standing
 * instructions are not on this list, and the history and personal-context boundaries are not touched.
 */
export const CLOUD_HARNESS_TEST_TOOLS: ReadonlySet<string> = new Set([
  // files in the test folder
  'read_file', 'write_file', 'list_directory', 'find_files', 'search_files', 'search_content', 'copy_file', 'move_file',
  'file_hash', 'find_duplicate_files', 'propose_file_change', 'propose_text_edit',
  // documents
  'create_office_document', 'document_read', 'document_ocr', 'export_document_pdf',
  // coding and shell (inside the folder)
  'run_command', 'run_check', 'run_checks',
  // web and conversation
  'governed_research', 'get_weather', 'get_city_time', 'download_file', 'ask_user', 'answer', 'finish',
  'declare_execution_plan', 'execution_plan_status',
]);

/** The harness-test folder when this turn may use it (see CLOUD_HARNESS_TEST_TOOLS), else null. */
export function cloudHarnessTestFolder(env: Record<string, string | undefined>, workspace: string | null | undefined): string | null {
  const folder = env.PANDESH_CLOUD_HARNESS_TEST_FOLDER?.trim();
  const port = env.KARKEDIKHA_CORE_PORT?.trim();
  if (!folder || !workspace || !port || port === '3030') return null;
  const prodData = env.LOCALAPPDATA ? path.resolve(env.LOCALAPPDATA, 'KarkeDikha').toLowerCase() : null;
  const dataDir = env.KARKEDIKHA_DESKTOP_DATA_DIR ? path.resolve(env.KARKEDIKHA_DESKTOP_DATA_DIR).toLowerCase() : null;
  if (prodData && dataDir && (dataDir === prodData || dataDir.startsWith(prodData + path.sep))) return null;
  const resolved = path.resolve(folder);
  if (prodData && resolved.toLowerCase().startsWith(prodData + path.sep)) return null;
  return resolved.toLowerCase() === path.resolve(workspace).toLowerCase() ? resolved : null;
}

const PATH_ARG = /path|dir|folder|cwd|root|destination|target|output|source|file/i;
const COMMAND_ARG = /^(command|commands|script|args|argv|cmd)$/i;
const ABS_IN_TEXT =/(?:[A-Za-z]:[\\/]|\\\\)[^\s'"<>|;,)]*/g;

/** Why a harness-test tool call is refused (a path outside the test folder), or null when it may run. */
export function harnessTestPathRefusal(folder: string, args: unknown): string | null {
  const a = (args && typeof args === 'object') ? args as Record<string, unknown> : {};
  const inside = (p: string) => {
    const full = path.resolve(folder, p);
    const rel = path.relative(folder, full);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel) && insideChosenFolder(folder, rel) !== null);
  };
  for (const [key, value] of Object.entries(a)) {
    const values = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : typeof value === 'string' ? [value] : [];
    for (const v of values) {
      if (PATH_ARG.test(key) && v.trim() && !/^https?:\/\//i.test(v) && !inside(v.trim())) return `${key} ${v} is outside the test folder`;
      if (COMMAND_ARG.test(key)) {
        for (const m of v.matchAll(ABS_IN_TEXT)) {
          const named = m[0].replace(/[.:]+$/, '');
          if (named.length > 3 && !inside(named)) return `${key} names ${named}, outside the test folder`;
        }
      }
    }
  }
  return null;
}

/** The turn fact for a harness-test cloud turn. */
export function cloudHarnessTestFact(label: string): string {
  return `TEST FOLDER: this chat runs on ${label}, a cloud model, in a test folder. Work freely inside that folder: read, write, list, search, move and copy files, create and read documents, write code and run commands and tests there (paths relative to the folder). Desktop control, voice, email, calendar, memory and the user's personal data are not available in this chat.`;
}

/** The path relative to the chosen folder, or null when it is outside it (a cloud turn never writes or opens there). */
export function insideChosenFolder(workspace: string, target: string): string | null {
  if (!workspace || !target) return null;
  const full = path.resolve(workspace, target);
  const rel = path.relative(path.resolve(workspace), full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  // Build 249 (review): canonical containment. A junction or symlink inside the folder must not lead out of it, so
  // the deepest part of the path that exists is resolved on disk and checked against the folder's own real path.
  // A folder that does not exist (yet) has nothing on disk that could lead out of it.
  if (!fs.existsSync(path.resolve(workspace))) return rel.split(path.sep).join('/');
  try {
    const realRoot = fs.realpathSync.native(path.resolve(workspace));
    let probe = full;
    while (!fs.existsSync(probe)) {
      const up = path.dirname(probe);
      if (up === probe) return null;
      probe = up;
    }
    const realRel = path.relative(realRoot, fs.realpathSync.native(probe));
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) return null;
  } catch {
    return null;
  }
  return rel.split(path.sep).join('/');
}

/**
 * Build 249 (review): files a cloud chat may open on the user's screen. Programs and scripts it wrote are never
 * started for it (opening one runs it with the user's rights); documents, pages, images and text open as usual.
 */
const RUNNABLE_EXTENSIONS = new Set([
  'exe', 'com', 'bat', 'cmd', 'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'js', 'jse', 'mjs', 'cjs', 'wsf', 'wsh', 'hta', 'msi', 'msp',
  'msc', 'scr', 'pif', 'cpl', 'lnk', 'url', 'reg', 'inf', 'jar', 'py', 'pyw', 'sh', 'appref-ms', 'application', 'gadget', 'dll', 'sys',
]);

export function cloudMayOpen(relPath: string): boolean {
  const ext = /\.([^./\\]+)$/.exec(relPath.toLowerCase())?.[1];
  return !ext || !RUNNABLE_EXTENSIONS.has(ext);
}

/**
 * What a cloud model is told after a local output tool ran: done or not, and the relative path. Never the tool's own
 * text (it can quote local files, earlier content or local paths); the full result stays in Core's records on this PC.
 */
export function cloudOutputReceipt(tool: string, relPath: string, result: { isError?: boolean; text?: string }, bytes?: number): string {
  const declined = /declin|reject|not approved|denied|the person said no/i.test(result.text ?? '');
  if (tool === 'write_file') {
    if (!result.isError) return `WRITTEN on this PC: ${relPath}${typeof bytes === 'number' ? ` (${bytes} bytes)` : ''}. Its contents stay on this PC.`;
    return declined ? `NOT WRITTEN: the user declined writing ${relPath}. Tell them it was not written.` : `NOT WRITTEN: ${relPath} could not be written (the reason stays on this PC). Tell the user it was not written.`;
  }
  if (!result.isError) return `OPENED on the user's screen: ${relPath}.`;
  return declined ? `NOT OPENED: the user declined opening ${relPath}.` : `NOT OPENED: ${relPath} could not be opened (the reason stays on this PC).`;
}

/** Splits a tool list into what a cloud turn may use and what it withholds. */
export function partitionCloudTools<T extends { name: string }>(tools: readonly T[], opts: { workspace: boolean } = { workspace: false }): { allowed: T[]; withheld: string[] } {
  const allowed: T[] = [];
  const withheld: string[] = [];
  for (const t of tools) {
    if (isCloudAllowedTool(t.name, opts)) allowed.push(t);
    else withheld.push(t.name);
  }
  return { allowed, withheld };
}

/** Providers whose turns already ran on a cloud model; anything else (Ollama, Hermes, unknown) counts as local. */
export function isCloudProvider(provider: string | null | undefined): boolean {
  if (!provider) return false;
  return provider !== 'ollama' && provider !== 'hermes' && provider !== 'opencode';
}

/**
 * The part of the history a cloud turn may see, decided by each message's origin (verification of #78, rounds 1-2:
 * cutting by time or at local replies let local text through):
 *  - an assistant message is kept only when it is linked to a model call that ran on a cloud model
 *    (`isCloudInvocation(modelInvocationId)`). Replies Core composed itself (project answers, status answers, folder
 *    listings), routine and background posts, and appended messages carry no such link and are withheld;
 *  - a user message is kept only when the next message is a kept cloud reply, so a local request, an unanswered
 *    message and anything typed for the local model stay on this PC.
 * Everything else is withheld: fail closed.
 */
export function cloudVisibleHistory<T extends { role: string; modelInvocationId?: string | null }>(
  messages: readonly T[],
  isCloudInvocation: (modelInvocationId: string) => boolean,
): { kept: T[]; withheld: number } {
  const cloudReply = messages.map((m) => m.role === 'assistant' && Boolean(m.modelInvocationId) && isCloudInvocation(String(m.modelInvocationId)));
  const kept = messages.filter((m, i) => cloudReply[i] || (m.role === 'user' && cloudReply[i + 1] === true));
  return { kept, withheld: messages.length - kept.length };
}

/**
 * Replaces local paths in text bound for a cloud model: the selected folder becomes "the selected folder" and the home
 * folder "~". Both spellings (backslash and slash) and any letter case of a Windows path are matched.
 */
export function scrubLocalPaths(text: string, paths: { workspace?: string | null; home?: string | null }): string {
  let out = text;
  const replaceAll = (target: string | null | undefined, by: string) => {
    if (!target || target.length < 3) return;
    const variants = new Set([target, target.replace(/\\/g, '/'), target.replace(/\//g, '\\'), target.replace(/\\/g, '\\\\')]);
    for (const v of variants) {
      const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'gi'), by);
    }
  };
  replaceAll(paths.workspace?.replace(/[\\/]+$/, ''), 'the selected folder');
  replaceAll(paths.home?.replace(/[\\/]+$/, ''), '~');
  return out;
}

/** The turn fact that tells the cloud model what it cannot see, so it says so instead of guessing. */
export function cloudBoundaryFact(label: string, input: { withheldTools: number; withheldHistory: number; canWriteChosenFolder?: boolean }): string {
  const parts = [
    `PRIVATE DATA BOUNDARY: this chat runs on ${label}, a cloud model, not on this PC. Pandesh does not send the user's files, folders, earlier attachments, email, calendar, memory, tasks or reminders to cloud models, so tools that read them are not available in this chat.`,
    ...(input.canWriteChosenFolder ? ['You CAN create files in the folder the user chose for this chat with write_file (paths relative to that folder, full content each time; the user approves each write) and open a finished page there with open_local_file. You only get a receipt back, never file contents, so write complete files instead of reading and patching.'] : []),
    'If the request needs any of that, say plainly that it needs a local model and that the user can switch to one; do not guess the content.',
  ];
  if (input.withheldHistory > 0) parts.push(`Earlier parts of this conversation ran on the local model and are not shared with ${label}.`);
  return parts.join(' ');
}
