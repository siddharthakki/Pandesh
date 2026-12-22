/**
 * Full Access: one switch the owner turns on so Pandesh stops asking for ordinary work on this PC (owner 2026-12-22; rules agreed
 * with the reviewer in Room #557/#558).
 *
 * It is a standing authorization, not a fourth permission mode. Plan Only, a read-only folder, agent scopes and the machine and
 * input policies are decided before it and win. It is used only by a turn a person typed or spoke in the app that runs on a model
 * on this PC; the frozen grant is checked again on every call, so turning it off narrows a running turn at its next step.
 *
 * DEFAULT DENY. A tool that is not named here asks exactly as before, and so does a covered tool whose arguments leave the
 * covered area. This file only answers "may this exact call run without a card"; it never refuses anything.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isCredentialFilePath } from '../platform/credentialStore';
import { protectedWriteReason } from '../runtime/missionAuthorization';
import { resolvePublicWebUrl } from '../runtime/browserHostPolicy';
import { wholePcReadable } from '../runtime/wholePcRead';
import { canonicalPathSpelling, classifyWorkspaceCommand, commandTokens, folderAutoEscalation, folderAutoRefusal, isProjectLocalInstall, outsideReadablePc, shadowedInWorkspace, underPath } from './permissionModes';
import { classifyPrivacy } from './operatorPlan';

export interface BoundFile { path: string; sha256: string }
export type FullAccessVerdict =
  | { covered: true; detail: string; confinedFolder?: string; boundFiles?: BoundFile[] }
  | { covered: false; reason: string };

const no = (reason: string): FullAccessVerdict => ({ covered: false, reason });
const yes = (detail: string, more: { confinedFolder?: string; boundFiles?: BoundFile[] } = {}): FullAccessVerdict => ({ covered: true, detail, ...more });

/** Ollama's own cloud-hosted models pass through the local server; their names end in -cloud or :cloud. */
export function modelLeavesThisPc(provider: string | null | undefined, model: string | null | undefined): boolean {
  return Boolean(provider && provider !== 'ollama') || /[:-]cloud$/i.test(String(model ?? ''));
}

export function fileSha256(p: string): string | null {
  try { return fs.statSync(p).isFile() ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : null; } catch { return null; }
}

// ------------------------------------------------------------------ places

/** Files other programs run or obey without being asked: PowerShell profiles and modules, editor, hook and agent settings, package-manager settings. */
const RUNS_BY_ITSELF = /[\\/](?:windowspowershell|powershell|\.vscode|\.idea|\.husky|\.githooks|\.claude|\.cursor|\.codex|\.devcontainer|\.config)(?:[\\/]|$)|[\\/](?:\.envrc|\.npmrc|\.yarnrc|\.yarnrc\.yml|\.pnpmfile\.cjs|pip\.ini|\.gitconfig|\.gitmodules|desktop\.ini|autorun\.inf|\.mcp\.json)$/i;

/** Pandesh's own program: the running copy, the whole install around it (<install>\\runtime\\node.exe) and its rollback copies beside it. */
function insidePandesh(real: string): boolean {
  const running = canonicalPathSpelling(path.dirname(process.execPath));
  if (underPath(real, running)) return true;
  if (!/^(?:runtime|electron)$/.test(path.basename(running))) return false;
  const install = path.dirname(running);
  if (install === path.dirname(install)) return true;
  return underPath(real, install) || real.startsWith(`${install}-`);
}

/**
 * Null when a file may be created or changed here without asking; otherwise why not. Judged both as written and where the path
 * really lands (links, junctions, 8.3 names and mapped drives are followed), and only for a file inside an ordinary folder.
 */
export function outsideOrdinaryPlace(target: string): string | null {
  if (!/^[A-Za-z]:[\\/][^:]*$/.test(target)) return 'it is not a plain path on a drive of this PC';
  const written = path.resolve(target);
  const real = canonicalPathSpelling(written);
  if (!/^[a-z]:[\\/]/.test(real)) return 'it is on a network drive';
  const home = canonicalPathSpelling(os.homedir());
  for (const p of [written, real]) {
    if (!wholePcReadable(p, process.env, isCredentialFilePath)) return 'it is a system, app-data, credential or another person\'s place';
    const isProtected = protectedWriteReason(p);
    if (isProtected) return isProtected;
  }
  if (insidePandesh(real)) return 'it is inside Pandesh\'s own folder';
  if (RUNS_BY_ITSELF.test(real)) return 'Windows, PowerShell or an editor runs or obeys files there by itself';
  const parent = path.dirname(real);
  if (parent === path.parse(real).root.toLowerCase()) return 'it is directly on a drive, not in a folder';
  if (parent === home || real === home) return 'it is directly in your user folder';
  // The nearest folder that exists must be one Pandesh may work in (Windows, program and app-data folders are not).
  let existing = parent;
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  return outsideReadablePc([existing]);
}

// ------------------------------------------------------------------ commands

/** Programs that reach the network, change Windows, or stop other programs: a package.json script that uses one asks. */
const OUTSIDE_EFFECT = /(?:^|[\s"'&|;(\\/])(?:runas|netsh|icacls|takeown|cacls|taskkill|tskill|stop-process|kill|stop-service|start-service|set-service|restart-service|new-service|net1?\s+(?:stop|start|user|use|localgroup|share)|sc|reg|regedit|regsvr32|rundll32|msiexec|dism|sfc|bcdedit|diskpart|cipher|vssadmin|wmic|mklink|subst|fsutil|bitsadmin|certutil|certreq|mshta|cscript|wscript|set-executionpolicy|set-mppreference|add-mppreference|new-netfirewallrule|set-netfirewallrule|enable-psremoting|register-scheduledtask|new-psdrive|test-netconnection|new-object\s+(?:system\.)?net\.|ftp|sftp|telnet|ssh-keygen|rsync|rclone|gh|aws|az|gcloud|docker|podman|kubectl|ollama|wsl|npx\s+-|pipx|uvx|conda|mamba|poetry|cargo\s+(?:install|publish)|gem\s+install|go\s+(?:install|get)|dotnet\s+(?:tool|nuget|add)|npm\s+(?:create|init|exec|x|link|config|login|adduser|token|update|audit|dedupe|unpublish)|pnpm\s+(?:dlx|create|update|link|publish|config)|yarn\s+(?:dlx|create|global|link|publish|config|upgrade))(?:\.exe)?(?=[\s"'.)]|$)/i;
const SCRIPT_FILE = /\.(?:py|pyw|js|mjs|cjs|jsx|ts|mts|cts|tsx|ps1|psm1|bat|cmd|sh|rb|pl|php|lua|jar|exe|com|vbs|wsf)$/i;
const programName = (word: string): string => word.replace(/^[@"'(]+|["')]+$/g, '').replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();

const NODE_FLAGS = /^(?:-D|-S|-E|-O|--save|--save-dev|--save-exact|--save-optional|--dev|--exact|--no-audit|--no-fund|--prefer-offline|--offline|--ignore-scripts|--frozen-lockfile|--legacy-peer-deps|--silent|-s|--quiet|--no-progress)$/;
const NODE_PACKAGE = /^(?:@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~-][\w.~-]*(?:@[\w.^~<>=*+-]+)?$/i;
const PIP_FLAGS = /^(?:-q|--quiet|--no-input|--disable-pip-version-check|--require-hashes|--no-cache-dir)$/;
const PIP_PINNED_LINE = /^[A-Za-z0-9][\w.-]*(?:\[[\w,.-]+\])?==[\w.+!-]+(?:\s*;[^@]*)?(?:\s+--hash=sha256:[0-9a-f]{64})*$/;
const NODE_REGISTRY = /^https:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\//;

const read = (p: string): string | null => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

/** Null when a project-local install takes only ordinary registry packages under an existing manifest and lock file; otherwise why it asks. */
function installNeedsPerson(segment: string, folder: string, bind: (p: string) => void): string | null {
  const words = commandTokens(segment);
  const tool = programName(words[0] ?? '');
  if (tool === 'npm' || tool === 'pnpm' || tool === 'yarn') {
    if (['.npmrc', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', 'pnpm-workspace.yaml'].some((f) => fs.existsSync(path.join(folder, f)))) return 'this project has its own package-manager settings';
    const lockName = { npm: ['package-lock.json', 'npm-shrinkwrap.json'], pnpm: ['pnpm-lock.yaml'], yarn: ['yarn.lock'] }[tool].find((f) => fs.existsSync(path.join(folder, f)));
    const manifest = read(path.join(folder, 'package.json'));
    if (!manifest || !lockName) return 'the project has no package.json with a lock file';
    for (const w of words.slice(2)) {
      if (w.startsWith('-') ? !NODE_FLAGS.test(w) : (!NODE_PACKAGE.test(w) || /\.(?:tgz|tar|gz|zip)$/i.test(w))) return `"${w}" is not an ordinary package from the registry`;
    }
    let deps: Record<string, unknown>;
    try {
      const pkg = JSON.parse(manifest.replace(/^\uFEFF/, '')) as Record<string, Record<string, unknown> | undefined>;
      deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies };
    } catch { return 'package.json cannot be read'; }
    const odd = Object.entries(deps).find(([, v]) => /[:/\\]/.test(String(v)));
    if (odd) return `${odd[0]} does not come from the package registry`;
    const lock = read(path.join(folder, lockName)) ?? '';
    for (const m of lock.matchAll(/(?:"?resolved"?:?\s+|tarball:\s*)["']?([^"'\s,}]+)/g)) if (!NODE_REGISTRY.test(m[1])) return 'the lock file names a package outside the registry';
    if (/\btype:\s*git\b|git\+|codeload\.github\.com/i.test(lock)) return 'the lock file names a package outside the registry';
    bind(path.join(folder, 'package.json'));
    bind(path.join(folder, lockName));
    return null;
  }
  // Python: only a requirements file whose every line is an exact version is both manifest and lock.
  const rest = words.slice(words.findIndex((w) => w.toLowerCase() === 'install') + 1);
  const files: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '-r' || rest[i] === '--requirement') { files.push(rest[++i] ?? ''); continue; }
    if (!PIP_FLAGS.test(rest[i])) return 'only a requirements file with exact versions is covered';
  }
  if (files.length === 0) return 'only a requirements file with exact versions is covered';
  if (['pip.ini', 'pip.conf', 'uv.toml'].some((f) => fs.existsSync(path.join(folder, f)))) return 'this project has its own package-manager settings';
  for (const f of files) {
    const full = path.resolve(folder, f);
    const text = underPath(canonicalPathSpelling(full), canonicalPathSpelling(folder)) ? read(full) : null;
    if (text === null) return 'the requirements file is not in the project folder';
    const lines = text.replace(/^\uFEFF/, '').replace(/\\\r?\n/g, ' ').split(/\r?\n/).map((l) => l.replace(/(?:^|\s)#.*$/, '').trim()).filter(Boolean);
    if (lines.some((l) => !PIP_PINNED_LINE.test(l))) return 'the requirements file has a line without an exact version';
    bind(full);
  }
  return null;
}

const CLONE = /^git\s+clone(?:\s+--depth(?:\s+|=)\d{1,6})?(?:\s+--single-branch)?\s+(https:\/\/(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\/[\w.~-]+(?:\/[\w.~-]+)+?)\/?(?:\s+("[^"]+"|[^\s"]+))?$/i;

/** A plain clone from a known public host into a new folder inside the project folder. */
function cloneVerdict(command: string, where: string, folder: string): FullAccessVerdict | null {
  const text = command.trim();
  if (!/^git\s+clone\b/i.test(text)) return null;
  const m = CLONE.exec(text);
  if (!m) return no('only a plain https clone from GitHub, GitLab, Bitbucket or Codeberg is covered');
  const shadow = shadowedInWorkspace('git', where);
  if (shadow) return no(`the folder contains ${shadow}, which would run instead of git`);
  const dest = path.resolve(where, (m[2] ?? m[1].split('/').pop()!.replace(/\.git$/i, '')).replace(/"/g, ''));
  if (!underPath(canonicalPathSpelling(dest), canonicalPathSpelling(folder)) || canonicalPathSpelling(dest) === canonicalPathSpelling(where)) return no('the clone would not land in a new folder inside the project folder');
  const place = outsideOrdinaryPlace(dest);
  if (place) return no(place);
  try { if (fs.readdirSync(dest).length > 0) return no(`${path.basename(dest)} already exists and is not empty`); } catch (err: any) { if (err?.code !== 'ENOENT') return no(`${path.basename(dest)} already exists`); }
  return yes(`a clone from ${new URL(m[1]).hostname} into ${dest}`, { confinedFolder: folder });
}

/**
 * What a script of package.json may not contain when `npm test` or `npm run x` is covered: its text is what really runs. A best
 * effort on top of the confined runner (which stops changes outside the folder, not the network), so publishing and pushing ask.
 */
const SCRIPT_REACHES_OUT = /(?:^|[\s"'&|;(\\/])(?:git|gh|hub|glab|curl|wget|ssh|scp|sftp|ftp|rsync|rclone|aws|az|gcloud|firebase|vercel|netlify|wrangler|heroku|docker|podman|kubectl|helm|terraform|semantic-release|lerna|changeset|np|release-it|electron-builder|vsce|ovsx|twine|powershell|pwsh|cmd|wsl|bash|sh|start|reg|sc|net|schtasks|taskkill|winget|choco|msiexec|npx|pnpx|bunx|dlx)(?:\.exe|\.cmd)?(?=[\s"'&|;)]|$)|\b(?:publish|deploy|upload|unpublish)\b|\b(?:npm|pnpm|yarn)\s+(?!run\b|run-script\b|test\b|t\b)/i;
/** The only modules `python -m` runs without asking. */
const PYTHON_MODULES = /^(?:pytest|unittest|compileall|mypy|ruff|black|isort|flake8|pylint|coverage)$/;
const NODE_RUN_FLAGS = /^(?:-s|--silent|--if-present)$/;
/** One plain word: no cmd separator or escape can hide a second meaning in it. */
const PLAIN_WORD = /^[\w@./\\:+~#*?[\]=, -]+$/;

/** Splits `a && b` into words. Null when the line has anything cmd.exe could read differently: ^ % ! ; , = at a word's edge, a pipe, a redirect, a bracket, a new line, an odd quote. */
function plainSegments(command: string): string[][] | null {
  if (/[\^%!`$()<>{}|;\r\n\t\0]|&(?!&)|&&&/.test(command.replace(/&&/g, '\u0001').replace(/\u0001/g, ' '))) return null;
  const out: string[][] = [];
  for (const part of command.split('&&')) {
    const text = part.trim();
    if (!text) return null;
    const words: string[] = [];
    let rest = text;
    while (rest) {
      const m = /^(?:"([^"]*)"|([^\s"]+))(?=\s|$)/.exec(rest);
      if (!m) return null; // a quote in the middle of a word
      const word = m[1] ?? m[2];
      if (!word || !PLAIN_WORD.test(word) || /^[,;=]/.test(word)) return null;
      words.push(word);
      rest = rest.slice(m[0].length).trimStart();
    }
    out.push(words);
  }
  return out;
}

/** Why a word names something the command may not touch, or null. Files that would run are bound by their contents. */
function wordNeedsPerson(word: string, where: string, folderReal: string, bind: (p: string) => void): string | null {
  for (const part of new Set([word, word.replace(/^[^=]*=/, '')])) {
    if (!part || part.startsWith('-')) continue;
    if (/^[\\/]{2}/.test(part) || /[a-z][a-z0-9+.-]*:\/\//i.test(part)) return 'it names a network place';
    if (/^~/.test(part)) return 'it names a place in your user folder';
    if (/:/.test(part.replace(/^[A-Za-z]:(?=[\\/])/, ''))) return `it is not clear what "${part.slice(0, 60)}" names`;
    const full = path.resolve(where, part);
    const real = canonicalPathSpelling(full);
    if (isCredentialFilePath(full) || isCredentialFilePath(real)) return 'it names a credential file';
    if (!underPath(real, folderReal)) return `it names a place outside the project folder (${part.slice(0, 80)})`;
    if (protectedWriteReason(full)) return 'it names a protected file';
    if (SCRIPT_FILE.test(part)) {
      if (/[*?[]/.test(part)) return 'it is not clear which files it would run';
      bind(full);
    }
  }
  return null;
}

/** The package.json scripts `npm run name` really runs (pre and post, and the scripts those call), or why it asks. */
function packageScriptNeedsPerson(name: string, where: string): string | null {
  let scripts: Record<string, unknown>;
  try { scripts = (JSON.parse((read(path.join(where, 'package.json')) ?? '').replace(/^\uFEFF/, '')) as { scripts?: Record<string, unknown> }).scripts ?? {}; } catch { return 'package.json cannot be read'; }
  if (typeof scripts[name] !== 'string') return `package.json has no script "${name}"`;
  const queue = [name];
  const seen = new Set<string>();
  while (queue.length) {
    const current = queue.pop()!;
    for (const key of [current, `pre${current}`, `post${current}`]) {
      const body = scripts[key];
      if (typeof body !== 'string' || seen.has(key)) continue;
      seen.add(key);
      if (/\^/.test(body) || SCRIPT_REACHES_OUT.test(body) || OUTSIDE_EFFECT.test(body) || folderAutoEscalation({ command: body }, where, false)) return `the script "${key}" can delete, publish or reach outside the project`;
      for (const m of body.matchAll(/\b(?:npm|pnpm|yarn)\s+(?:run|run-script)\s+([\w:.-]+)/g)) queue.push(m[1]);
      if (/\b(?:npm|pnpm|yarn)\s+(?:test|t)\b/.test(body)) queue.push('test');
    }
  }
  return null;
}

/**
 * A short list of commands, not a list of bad ones: cmd.exe has too many spellings for the second (g^it, del/q, `npm --silent
 * publish`). Anything this does not recognise word for word asks.
 */
function commandVerdict(args: Record<string, unknown>, workspaceRoot: string | null, confinedReady: boolean): FullAccessVerdict {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command || (Array.isArray(args.args) && args.args.length > 0)) return no('there is no single command line to check');
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) return no('no project folder is selected');
  const cwd = [args.workingDirectory, args.workspacePath, args.cwd].find((d): d is string => typeof d === 'string' && Boolean(d.trim()));
  const folder = path.resolve(workspaceRoot);
  const where = path.resolve(folder, cwd ?? '.');
  const refusal = folderAutoRefusal(folder) ?? outsideOrdinaryPlace(path.join(folder, 'file'));
  if (refusal) return no(refusal);
  const folderReal = canonicalPathSpelling(folder);
  if (!underPath(canonicalPathSpelling(where), folderReal)) return no('the command runs outside the project folder');

  // Plain dir and git status/diff/log/show/add/commit, with the existing checks on hooks, filters and shadowed programs.
  const plain = classifyWorkspaceCommand(command, where, {});
  if (plain.category === 'workspace_read_commands' || plain.category === 'workspace_git_commit') return yes(plain.detail);

  // Everything else runs code. It is covered only while Windows holds it inside the project folder.
  if (!confinedReady) return no('the confined runner is not ready, so this command could reach outside the project folder');
  const clone = cloneVerdict(command, where, folder);
  if (clone) return clone;

  const segments = plainSegments(command);
  if (!segments) return no('only a plain command, or several joined with &&, is covered');
  const bound = new Map<string, string>();
  let unbound: string | null = null;
  const bind = (p: string): void => { const sha = fileSha256(p); if (sha) bound.set(p, sha); else unbound = p; };

  for (const words of segments) {
    const typed = words[0];
    const program = programName(typed);
    const rest = words.slice(1);
    const inVenv = /^\.?[\\/]?(?:\.venv|venv)[\\/]Scripts[\\/](?:python|pytest)(?:\.exe)?$/i.test(typed);
    if (!inVenv && !/^[a-z0-9]+(?:\.exe|\.cmd)?$/i.test(typed)) return no(`"${typed.slice(0, 60)}" is not one of the covered commands`);
    const shadow = inVenv ? null : shadowedInWorkspace(program, where);
    if (shadow) return no(`the folder contains ${shadow}, which would run instead of ${program}`);
    let paths = rest;

    if (program === 'npm' || program === 'pnpm' || program === 'yarn') {
      const sub = rest[0] ?? '';
      if (/^(?:install|i|ci|add)$/.test(sub)) {
        const text = words.join(' ');
        const needs = isProjectLocalInstall(text, where, false) ? installNeedsPerson(text, where, bind) : 'it does not install into this project';
        if (needs) return no(`installing packages: ${needs}`);
        continue;
      }
      const script = sub === 'test' || sub === 't' ? 'test' : /^run(?:-script)?$/.test(sub) ? rest[1] ?? '' : '';
      if (!/^[\w.-][\w:.-]*$/.test(script)) return no(`only ${program} test, ${program} run and checked installs are covered`);
      const needs = packageScriptNeedsPerson(script, where);
      if (needs) return no(needs);
      bind(path.join(where, 'package.json'));
      const more = rest.slice(sub === 'test' || sub === 't' ? 1 : 2);
      const dashes = more.indexOf('--');
      const own = dashes < 0 ? more : more.slice(0, dashes);
      if (own.some((w) => !NODE_RUN_FLAGS.test(w))) return no(`put arguments for the script after --`);
      paths = dashes < 0 ? [] : more.slice(dashes + 1);
    } else if (program === 'npx') {
      const bin = rest[0] ?? '';
      if (!/^[\w-]+$/.test(bin) || !fs.existsSync(path.join(where, 'node_modules', '.bin', `${bin}.cmd`))) return no('npx would download and run a package');
      if (SCRIPT_REACHES_OUT.test(bin)) return no(`${bin} can publish or reach outside the project`);
      paths = rest.slice(1);
    } else if (program === 'node' || program === 'python' || program === 'python3' || program === 'py') {
      const first = rest[0] ?? '';
      if (first === '-m' && program !== 'node') {
        const module = rest[1] ?? '';
        if (/^pip3?$/.test(module) && rest[2] === 'install' && inVenv) {
          const text = words.join(' ');
          const needs = isProjectLocalInstall(text, where, false) ? installNeedsPerson(text, where, bind) : 'it does not install into this project';
          if (needs) return no(`installing packages: ${needs}`);
          continue;
        }
        if (!PYTHON_MODULES.test(module)) return no(`python -m ${module.slice(0, 40)} is not covered`);
        // A file or folder of that name in the project would run instead of the module.
        if (fs.existsSync(path.join(where, module)) || fs.existsSync(path.join(where, `${module}.py`))) return no(`the folder contains its own "${module}"`);
        paths = rest.slice(2);
      } else if (first === '--test' && program === 'node') paths = rest.slice(1);
      else if (/^--?(?:v|V|version)$/.test(first) && rest.length === 1) paths = [];
      else if (!SCRIPT_FILE.test(first) || first.startsWith('-')) return no(`it is not clear which file ${program} would run`);
    } else if (program === 'mkdir' || program === 'md') {
      if (rest.length !== 1 || rest[0].startsWith('/') || rest[0].startsWith('-')) return no('only one new folder at a time is covered');
    } else if (program !== 'pytest') return no(`${program.slice(0, 40)} is not one of the covered commands`);

    for (const word of paths) {
      const needs = wordNeedsPerson(word, where, folderReal, bind);
      if (needs) return no(needs);
    }
  }
  if (unbound) return no(`${path.basename(unbound)} does not exist yet, so what would run cannot be checked`);
  return yes(`a command held inside ${folder} by Windows`, { confinedFolder: folder, boundFiles: [...bound].map(([p, sha256]) => ({ path: p, sha256 })) });
}

// ------------------------------------------------------------------ tools

/** Makers that work on this PC and write only into Pandesh's own Workshop, or the folder checked below. */
const LOCAL_MAKERS: ReadonlySet<string> = new Set(['image_generate', 'video_generate', 'build_3d_model', 'build_scene', 'create_simulation', 'create_design', 'create_video']);
const DOCUMENT_MAKERS: ReadonlySet<string> = new Set(['create_office_document', 'export_document_pdf']);
/** Looking at the screen: a picture or a list, kept on this PC (the turn runs on a local model). */
const SCREEN_LOOKS: ReadonlySet<string> = new Set(['desktop_screenshot', 'desktop_windows_list']);
const PUBLIC_SEARCH: ReadonlySet<string> = new Set(['web_research', 'governed_research']);

/** For the prompt and the settings page; the tests check that every tool here is really covered and the rest is not. */
export const FULL_ACCESS_TOOLS: readonly string[] = [
  'write_file', 'move_file', 'copy_file', 'run_checks', 'run_command', 'request_search_permission', 'open_app',
  'browser_open_site', 'browser_decline_cookies', ...PUBLIC_SEARCH, ...SCREEN_LOOKS, ...LOCAL_MAKERS, ...DOCUMENT_MAKERS,
];

function place(p: unknown, base: string | null, what: string): { full: string } | { refused: FullAccessVerdict } {
  const text = typeof p === 'string' ? p.trim() : '';
  if (!text || (!path.isAbsolute(text) && !base)) return { refused: no(`${what} is not a full path`) };
  const full = path.isAbsolute(text) ? path.resolve(text) : path.resolve(base!, text);
  const reason = outsideOrdinaryPlace(full);
  return reason ? { refused: no(`${path.basename(full)}: ${reason}`) } : { full };
}

/** Whether Full Access covers this exact call. `args` is what the approval records. */
export function fullAccessVerdict(input: { toolName: string; arguments: Record<string, unknown>; workspaceRoot?: string | null; confinedReady: boolean }): FullAccessVerdict {
  const { toolName } = input;
  const args = input.arguments ?? {};
  const nested = args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments) ? args.arguments as Record<string, unknown> : {};
  if (args.alwaysAsk === true || nested.alwaysAsk === true) return no('this action always asks');
  if (args.privacySecondOpinion) return no('the search may contain private information');
  const base = input.workspaceRoot && path.isAbsolute(input.workspaceRoot) ? input.workspaceRoot : null;

  if (toolName === 'run_checks' || toolName === 'run_command') return commandVerdict(args, base, input.confinedReady);
  if (toolName === 'write_file') {
    const target = place(args.filePath, base, 'the file');
    if ('refused' in target) return target.refused;
    if (fs.existsSync(target.full)) {
      // Replacing a file is covered only with its previous version already saved, byte for byte what is on disk now.
      const saved = typeof args.beforeImageSha256 === 'string' ? args.beforeImageSha256 : null;
      if (!saved || saved !== fileSha256(target.full)) return no('the file exists and its previous version is not saved');
      return yes(`replacing ${target.full} (its previous version is saved for Undo)`);
    }
    return yes(`a new file ${target.full}`);
  }
  if (toolName === 'move_file' || toolName === 'copy_file') {
    for (const [key, what] of [['from', 'the file'], ['to', 'its new place']] as const) {
      const target = place(nested[key], null, what);
      if ('refused' in target) return target.refused;
      if (key === 'to' && fs.existsSync(target.full) && target.full.toLowerCase() !== path.resolve(String(nested.from)).toLowerCase()) return no('a file is already there');
    }
    return yes(`${toolName === 'move_file' ? 'moving' : 'copying'} one file, nothing is overwritten`);
  }
  if (toolName === 'request_search_permission') {
    const roots = Array.isArray(args.proposedRoots) ? args.proposedRoots.map(String) : [];
    const outside = outsideReadablePc(roots) ?? roots.map(outsideSearchPlace).find(Boolean) ?? null;
    return outside ? no(outside) : yes('read-only search on this PC');
  }
  if (toolName === 'open_app') {
    // The engine resolves the name to a registered program and starts it without arguments.
    const file = String(nested.file ?? '');
    if (/^[a-z][a-z0-9+.-]+:/i.test(file) && !/^[A-Za-z]:[\\/]/.test(file) && !/^shell:appsfolder\\/i.test(file)) return no('it opens a link, not an app');
    if (/\.(?:bat|cmd|ps1|vbs|js|reg|msi|scr|url)$/i.test(file)) return no('it is a script or an installer, not an app');
    return nested.name ? yes(`opening ${String(nested.name)}`) : no('no app is named');
  }
  if (toolName === 'browser_decline_cookies') return yes('declining cookies on the open page');
  if (toolName === 'browser_open_site') {
    // The browser session checks the address again, and the real IP behind it, for every request.
    const target = resolvePublicWebUrl(String(args.url ?? ''));
    if (!target.ok) return no(target.reason);
    const url = new URL(target.url);
    if (/^[\d.]+$|\.(?:lan|home|test|box|arpa)$/i.test(target.host)) return no('it is not a public website');
    const privacy = classifyPrivacy(decodeURIComponentSafe(`${url.pathname} ${url.search}`), 'public_research');
    return privacy.privacy === 'public' ? yes(`opening ${url.hostname}`) : no('the address may contain private information');
  }
  if (PUBLIC_SEARCH.has(toolName)) {
    const query = String(args.query ?? '').trim();
    if (!query) return no('there is no query');
    const privacy = classifyPrivacy(query, 'public_research');
    return privacy.privacy === 'public' ? yes('a public web search') : no(`the search may contain private information (${privacy.reasons.join(', ')})`);
  }
  if (SCREEN_LOOKS.has(toolName)) return yes('looking at the screen, kept on this PC');
  if (LOCAL_MAKERS.has(toolName)) {
    if (args.saveTo !== undefined && args.saveTo !== '') {
      const target = place(path.join(String(args.saveTo), 'file'), base, 'the folder');
      if ('refused' in target) return target.refused;
    }
    return yes('made on this PC, opened in the Workshop');
  }
  if (DOCUMENT_MAKERS.has(toolName)) {
    const output = args.output ?? (typeof args.source === 'string' ? args.source.replace(/\.[^.\\/]+$/, '.pdf') : undefined);
    const target = place(output, base, 'the file');
    if ('refused' in target) return target.refused;
    if (fs.existsSync(target.full)) return no('the file exists and would be replaced');
    if (typeof args.source === 'string') {
      const source = place(args.source, base, 'the source');
      if ('refused' in source) return source.refused;
    }
    return yes(`a new document ${target.full}`);
  }
  return no(`${toolName} is not covered by Full Access`);
}

/** Allowing a folder allows everything in it, so a folder with keys, app data or Windows somewhere inside asks. */
function outsideSearchPlace(root: string): string | null {
  const real = canonicalPathSpelling(root);
  if (!/^[a-z]:[\\/]/.test(real)) return 'it is on a network drive';
  for (const p of [path.resolve(root), real]) if (!wholePcReadable(p, process.env, isCredentialFilePath)) return 'it is a system, app-data, credential or another person\'s place';
  const kept = [os.homedir(), process.env.SystemRoot || 'C:\\Windows', process.env.ProgramData, process.env.ProgramFiles].filter((p): p is string => Boolean(p));
  if (kept.some((p) => underPath(canonicalPathSpelling(p), real))) return 'it contains system folders or your whole user folder';
  return null;
}

function decodeURIComponentSafe(text: string): string {
  try { return decodeURIComponent(text.replace(/\+/g, ' ')); } catch { return text; }
}
