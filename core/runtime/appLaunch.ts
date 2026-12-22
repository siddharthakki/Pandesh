/**
 * Opening an app on the person's screen by its name.
 *
 * Everyday tasks, 2026-11-24: "Open Notepad" was answered with "I cannot open applications"; no tool did it.
 * What may be opened is narrow on purpose:
 *  - a short list of Windows' own everyday apps, started without a card (like opening a file in its viewer);
 *  - an installed program that Windows itself lists under that name (registered app path, Start menu shortcut, PATH),
 *    started only after the person approves a card that names the exact program file.
 * Never a command shell, script host, installer or system tool, and never with arguments: this opens a window for the
 * person, it does not run anything on Pandesh's behalf.
 */
import * as cp from 'child_process';
import { createPandeshSecretFreeEnvironment } from '../security/childEnvironment';
import * as fs from 'fs';
import * as path from 'path';
import type { InstalledAppLookup } from './installedAppLookup';
import { verifyAppWindow, type AppWindows } from './appWindows';
import type { CallVerification } from './turnOutcome';

export interface BuiltinApp { label: string; start: string; process: string | null }

/** Windows' own everyday apps. `start` is handed to the shell's "start" verb; `process` is what the Task Manager shows. */
const BUILTIN_APPS: Record<string, BuiltinApp> = {
  notepad: { label: 'Notepad', start: 'notepad.exe', process: 'notepad.exe' },
  calculator: { label: 'Calculator', start: 'calc.exe', process: 'CalculatorApp.exe' },
  paint: { label: 'Paint', start: 'mspaint.exe', process: 'mspaint.exe' },
  'file explorer': { label: 'File Explorer', start: 'explorer.exe', process: null },
  settings: { label: 'Settings', start: 'ms-settings:', process: 'SystemSettings.exe' },
};
const BUILTIN_ALIASES: Record<string, string> = {
  calc: 'calculator', 'windows calculator': 'calculator', mspaint: 'paint', 'ms paint': 'paint', 'microsoft paint': 'paint',
  explorer: 'file explorer', 'windows explorer': 'file explorer', 'the file explorer': 'file explorer',
  'windows settings': 'settings', 'pc settings': 'settings', 'the notepad': 'notepad', 'windows notepad': 'notepad',
  rechner: 'calculator', taschenrechner: 'calculator', 'datei-explorer': 'file explorer', 'datei explorer': 'file explorer', einstellungen: 'settings', 'windows-einstellungen': 'settings',
};

/** Shells, script hosts, installers and system tools: never opened by name, whoever asks. */
const NEVER_OPENED = /^(?:cmd|command prompt|powershell(?: ise)?|windows powershell|pwsh|terminal|windows terminal|wt|bash|wsl|ubuntu|git bash|regedit|registry editor|wscript|cscript|mshta|rundll32|regsvr32|msiexec|taskkill|schtasks|task scheduler|sc|net|reg|bcdedit|diskpart|format|shutdown|python\d*(?:\.\d+)?|pythonw|py|node|nodejs|npm|npx|git|curl|wget|ssh|certutil|bitsadmin|control|mmc|gpedit|services|computer management|disk management)$/i;
const NEVER_OPENED_FILE = /(?:^|[\\/])(?:unins\w*|uninstall\w*|setup|install\w*|update\w*|updater)[^\\/]*\.exe$/i;

export type AppTarget =
  | { ok: true; builtin: true; name: string; start: string; process: string | null }
  /** `file` is a program file, or a Store app as Explorer names it ("shell:AppsFolder\\<id>"); its process is null when its package names none. */
  | { ok: true; builtin: false; name: string; file: string; process: string | null; source: string }
  | { ok: false; reason: string; text: string };

function normalise(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/i, '').replace(/\s+/g, ' ').replace(/\s+app(?:lication)?$/i, '');
}

/** One of Windows' own everyday apps, or null. */
export function builtinApp(name: string): BuiltinApp | null {
  const q = normalise(name);
  return BUILTIN_APPS[q] ?? BUILTIN_APPS[BUILTIN_ALIASES[q] ?? ''] ?? null;
}

export function neverOpened(name: string): boolean {
  return NEVER_OPENED.test(normalise(name));
}

export function appRefusal(reason: string, detail: string): Extract<AppTarget, { ok: false }> {
  return { ok: false, reason, text: `NOT OPENED: ${detail} Nothing was opened; tell the user so.` };
}

/**
 * Which program a name means, from what Windows lists. Exactly one program file, or a refusal that says why: an
 * ambiguous name is never guessed, because the wrong program would open on the person's screen.
 */
export function resolveAppTarget(name: string, lookup: InstalledAppLookup | null, exists: (file: string) => boolean = fs.existsSync): AppTarget {
  const q = normalise(name);
  const no = appRefusal;
  if (neverOpened(q)) return no('not an app Pandesh opens', `Pandesh does not open command shells, script hosts, installers or system tools ("${name}"). The user can open it themselves.`);
  const builtin = builtinApp(q);
  if (builtin) return { ok: true, builtin: true, name: builtin.label, start: builtin.start, process: builtin.process };
  if (!lookup) return no('not looked up', `"${name}" is not one of Windows' own everyday apps and the installed-app lookup did not run.`);

  const programs = lookup.matches
    .filter((m) => (m.source === 'app_paths' || m.source === 'start_menu' || m.source === 'path') && typeof m.path === 'string')
    .map((m) => ({ label: m.name.replace(/\.(?:exe|lnk)$/i, ''), file: path.normalize(String(m.path).trim().replace(/^"|"$/g, '')), source: m.source }))
    .filter((m) => /\.exe$/i.test(m.file) && path.isAbsolute(m.file) && !NEVER_OPENED_FILE.test(m.file) && !NEVER_OPENED.test(path.basename(m.file, '.exe')) && !/\buninstall\b/i.test(m.label) && exists(m.file));
  if (programs.length === 0) {
    const listed = lookup.matches.slice(0, 5).map((m) => m.name).join(', ');
    return no('no program file found', listed
      ? `Windows lists ${listed} for "${name}", but none of them as a program file Pandesh can start (a Store app, or only an install folder).`
      : `Windows does not list an app called "${name}" on this PC (registered app paths, Start menu and PATH were checked). If "${name}" is a window that is already on the screen, do not open it: call desktop_act directly with window="<part of its title>" to click or type in it (request_tools group pc if desktop_act is not offered). desktop_windows_list is only for when the user asks which windows are open.`);
  }
  const exact = programs.filter((m) => m.label.toLowerCase() === q || path.basename(m.file, '.exe').toLowerCase() === q);
  const tier = exact.length ? exact : programs;
  const files = new Map<string, { label: string; file: string; source: string }>();
  for (const m of tier) if (!files.has(m.file.toLowerCase())) files.set(m.file.toLowerCase(), m);
  if (files.size > 1) {
    const names = [...files.values()].slice(0, 6).map((m) => `${m.label} (${m.file})`).join('; ');
    return no('more than one program matches', `"${name}" matches more than one program: ${names}. Ask the user which one, then call open_app with that exact name.`);
  }
  const only = [...files.values()][0];
  return { ok: true, builtin: false, name: only.label, file: only.file, process: path.basename(only.file), source: only.source };
}

export type ProcessCounter = (imageName: string) => Promise<number | null>;

/** How many processes with this image name Windows shows right now; null when Windows did not answer. */
export const countProcesses: ProcessCounter = (imageName) => new Promise((resolve) => {
  if (process.platform !== 'win32' || !/^[\w .+-]+\.exe$/i.test(imageName)) { resolve(null); return; }
  cp.execFile('tasklist.exe', ['/FI', `IMAGENAME eq ${imageName}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 10_000 }, (err, stdout) => {
    if (err) { resolve(null); return; }
    resolve(String(stdout).split(/\r?\n/).filter((line) => line.startsWith('"')).length);
  });
});

/** A file, or an app execution alias (a reparse point that fs.existsSync reports as missing). */
const present = (p: string): boolean => { try { fs.lstatSync(p); return true; } catch { return false; } };

/**
 * What Explorer is given to start an app: a built-in's System32 program, its app execution alias (Windows 11 Paint is a
 * Store app with no System32 program), its settings URI, or the program file. Null when none exists: Explorer given a
 * path that does not exist opens the Documents folder instead (scratch run 2026-12-13: "open Paint" left a stray
 * "Documents - File Explorer" window and no Paint).
 */
export function builtinShellArgs(target: Extract<AppTarget, { ok: true }>, systemRoot = 'C:\\Windows', localAppData = process.env.LOCALAPPDATA ?? '', exists: (p: string) => boolean = present): string[] | null {
  if (!target.builtin) return [target.file];
  if (/^explorer\.exe$/i.test(target.start)) return [];
  if (/^[a-z-]+:$/i.test(target.start)) return [target.start];
  const system = path.join(systemRoot, 'System32', target.start);
  if (exists(system)) return [system];
  const alias = localAppData ? path.join(localAppData, 'Microsoft', 'WindowsApps', target.start) : '';
  return alias && exists(alias) ? [alias] : null;
}

export type AppStarter = (target: Extract<AppTarget, { ok: true }>) => void;

/** Hands the app to Windows, detached and without arguments. Throws only when Windows refuses to start the launcher. */
export const startApp: AppStarter = (target) => {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  // Everything goes to the Windows shell, as a double-click: Explorer hands it to the desktop's own launcher and exits, so
  // the app is NOT a child of Pandesh and inherits none of its handles (2026-12-13: Notepad started through "cmd /c start"
  // held a copy of the scratch instance's debugging socket, and port 9481 stayed taken after that instance was stopped).
  // Built-in names come from the fixed table above, never from the request.
  const argv = builtinShellArgs(target, systemRoot);
  if (!argv) throw new Error(`${target.name} is not installed here (no program in System32 or as a Windows app alias)`);
  const child = cp.spawn(path.join(systemRoot, 'explorer.exe'), argv, { detached: true, stdio: 'ignore', env: createPandeshSecretFreeEnvironment() });
  child.on('error', () => { /* a failed start shows up as "no process appeared" below */ });
  child.unref();
};

/** window: the evidence of a new window of the app, or of one that came to the front; absent when none was seen in time. */
export interface AppLaunchResult { opened: boolean; verified: boolean; text: string; before: number | null; after: number | null; window?: CallVerification }
/** Reads the windows; with `since`, waits for one of the programs' windows to appear or come to the front. */
export type WindowReader = (wait?: { programs: readonly string[]; since: AppWindows; waitMs?: number }) => Promise<AppWindows | null>;
/** How long a slow window may still hold up the answer once the process is there. Later than this it is "not checked". */
const WINDOW_GRACE_MS = 1_000;

/**
 * Starts the app and checks that Windows shows its process. "Opened" is only reported from that check; an app whose
 * process cannot be counted (File Explorer is always running) is reported as requested, not as verified.
 */
export async function launchApp(target: Extract<AppTarget, { ok: true }>, deps: { start?: AppStarter; count?: ProcessCounter; waitMs?: number; windows?: WindowReader } = {}): Promise<AppLaunchResult> {
  const start = deps.start ?? startApp;
  const count = deps.count ?? countProcesses;
  const waitMs = deps.waitMs ?? 8_000;
  const before = target.process ? await count(target.process) : null;
  const program = target.process ?? (target.builtin && /\.exe$/i.test(target.start) ? target.start : null);
  // A program that was not running had no window, so the windows are read before the launch only when it was.
  const shownBefore: AppWindows | null = !deps.windows || !program ? null : before === 0 ? { front: 0, windows: [] } : await deps.windows();
  try { start(target); } catch (err: any) {
    return { opened: false, verified: false, before, after: before, text: `NOT OPENED: Windows did not start ${target.name}: ${err?.message ?? String(err)}. Nothing was opened; tell the user so.` };
  }
  // The window is watched for while the process is counted: the check costs no time of its own, and a window that is there
  // ends the wait (an app that was already running starts no new process, and the person waited 8 s for nothing).
  let window: CallVerification | undefined;
  const watching = shownBefore && program && deps.windows
    ? deps.windows({ programs: [program], since: shownBefore, waitMs: Math.min(waitMs, 5_000) }).then((now) => { window = verifyAppWindow([program], shownBefore, now, false); }).catch(() => undefined)
    : null;
  const upTo = (ms: number) => Promise.race([watching ?? new Promise<void>((r) => setTimeout(r, ms)), new Promise<void>((r) => setTimeout(r, ms))]);
  const seen = (): CallVerification | undefined => window;
  if (!target.process || before === null) {
    if (watching) await upTo(Math.min(waitMs, 3_000));
    if (seen()) return { opened: true, verified: true, before, after: null, window: seen(), text: `Opened ${target.name} on the user's screen (checked: its window is there).` };
    return { opened: true, verified: false, before, after: null, text: `Asked Windows to open ${target.name}. Pandesh could not check that its window appeared, so say it was asked to open, not that it is open.` };
  }
  let after: number | null = before;
  const deadline = Date.now() + waitMs;
  do {
    const pause = Math.min(500, Math.max(1, waitMs));
    const started = Date.now();
    await upTo(pause);
    if (!seen() && Date.now() - started < pause) await new Promise((r) => setTimeout(r, pause - (Date.now() - started)));
    after = await count(target.process);
  } while ((after ?? 0) <= before && !seen() && Date.now() < deadline);
  if (watching && !seen()) await upTo(WINDOW_GRACE_MS);
  if (before > 0 && seen()) return { opened: true, verified: true, before, after, window: seen(), text: `${target.name} was already running; ${seen()!.checks[0].name === 'window_came_to_front' ? 'its window is in front now' : 'a new window of it is open now'} (checked on the screen). Say both: it was already running, and this window is open now.` };
  // An app that was running before the request was not "opened" by it, even when one more process appears (Chrome adds
  // a process for every new window): live acceptance, "I have opened Google Chrome" while Chrome had been open all along.
  if (before > 0 && (after ?? 0) > before) return { opened: true, verified: true, before, after, text: `${target.name} was already running (${before} ${target.process} process${before === 1 ? '' : 'es'} before); Windows was asked to open it again and now shows ${after}. Say both: it was already running, and it is open now.` };
  if ((after ?? 0) > before) return { opened: true, verified: true, before, after, ...(seen() ? { window: seen() } : {}), text: `Opened ${target.name} on the user's screen (checked: Windows now shows ${after} ${target.process} process${after === 1 ? '' : 'es'}, ${before} before).` };
  if (before > 0 && (after ?? 0) >= before) return { opened: true, verified: true, before, after, text: `${target.name} was already running (${before} ${target.process} process${before === 1 ? '' : 'es'}); Windows was asked to open it again and it is still running. Say it was already open.` };
  // A Store app's package can name a helper as its program (Spotify): not seeing that process does not mean it did not open.
  if (!target.builtin && /^shell:/i.test(target.file)) return { opened: true, verified: false, before, after, text: `Asked Windows to open ${target.name}. Pandesh could not check that its window appeared, so say it was asked to open, not that it is open.` };
  return { opened: false, verified: false, before, after, text: `NOT OPENED: Windows was asked to start ${target.name}, but no ${target.process} process appeared within ${Math.round(waitMs / 1000)} seconds. Do not say it is open; tell the user it did not start.` };
}
