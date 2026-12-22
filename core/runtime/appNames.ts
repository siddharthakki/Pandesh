/**
 * Which installed app a person means. Production, up to 2026-12-22: "ComfyUI" was refused although Windows lists "Comfy
 * Desktop", and no Store app (WhatsApp, Spotify) could be opened at all.
 *
 * The list is what Windows itself shows: Start menu shortcuts, Store apps, registered app paths and PATH. Names and ids only,
 * kept in memory, never written down. One clear match is used; several are named; none names the closest ones.
 * This file decides which entry is meant. Whether it may be opened at all stays with appLaunch.ts (shells, installers).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runPowerShellScript } from './windowsShellExec';
import { appRefusal, builtinApp, neverOpened, resolveAppTarget, type AppTarget } from './appLaunch';

export interface AppEntry {
  name: string;
  /** Start menu shortcut file, Store app id ("Family!App") or registered program path. */
  ref: string;
  kind: 'shortcut' | 'store' | 'app_path';
}
export interface AppList { entries: AppEntry[]; readAt: number }

export type AppMatch =
  /** `strong`: the name itself, an everyday word for it, or its name without the maker ("Chrome"). Otherwise part of the name or a typo. */
  | { kind: 'one'; entry: AppEntry; strong: boolean }
  | { kind: 'several'; entries: AppEntry[] }
  | { kind: 'none'; closest: string[] };

/** Words for the same app, English and German. The app itself is always looked up in the list; nothing here is a path. */
const SAME_APP: readonly (readonly string[])[] = [
  ['calculator', 'calc', 'rechner', 'taschenrechner'], ['notepad', 'editor'],
  ['file explorer', 'explorer', 'windows explorer', 'datei explorer', 'dateiexplorer', 'dateimanager'],
  ['camera', 'kamera'], ['photos', 'fotos'], ['clock', 'uhr', 'wecker'], ['calendar', 'kalender'], ['weather', 'wetter'],
  ['media player', 'medienwiedergabe'], ['snipping tool', 'snip', 'ausschneiden und skizzieren'], ['store', 'app store'],
  ['sticky notes', 'kurznotizen', 'haftnotizen'], ['sound recorder', 'voice recorder', 'audiorekorder'],
  ['phone link', 'smartphone link'], ['task manager', 'taskmanager'], ['visual studio code', 'vs code', 'vscode'],
  ['to do', 'todo'],
];
const MAKERS = new Set(['microsoft', 'google', 'mozilla', 'adobe', 'ms']);
const GENERIC = new Set(['desktop', 'app', 'application', 'client', 'launcher', 'program', 'programm', 'anwendung', 'the', 'der', 'die', 'das']);
const NOT_AN_APP = /\b(?:uninstall\w*|deinstall\w*|documentation|dokumentation|manuals?|release notes|faqs?|website|homepage|readme|license|user.s guide|support center)\b/i;

const plain = (s: string): string => s.toLowerCase().replace(/\.(?:exe|lnk)$/i, '').normalize('NFC').replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
/** The name without its maker, "Desktop"/"App" and a trailing "UI": "Google Chrome" -> "chrome", "Comfy Desktop" and "ComfyUI" -> "comfy". */
export function coreName(name: string): string {
  const words = plain(name).split(' ');
  const kept = words.filter((w) => !MAKERS.has(w) && !GENERIC.has(w));
  const joined = (kept.length ? kept : words).join('');
  return joined.length >= 6 && joined.endsWith('ui') ? joined.slice(0, -2) : joined;
}

/** Edit distance with swapped neighbours counted once ("calcualtor"). */
export function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

/** Which listed app a name means. Pure. */
export function matchApp(name: string, entries: readonly AppEntry[]): AppMatch {
  const q = plain(name);
  if (!q) return { kind: 'none', closest: [] };
  const apps: AppEntry[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const key = plain(e.name);
    if (e.kind === 'app_path' || !key || NOT_AN_APP.test(e.name) || seen.has(key)) continue;
    seen.add(key); apps.push(e);
  }
  const settle = (found: AppEntry[], strong: boolean): AppMatch | null =>
    found.length === 1 ? { kind: 'one', entry: found[0], strong } : found.length > 1 ? { kind: 'several', entries: found } : null;

  const words = SAME_APP.find((g) => g.includes(q)) ?? [];
  const core = coreName(q);
  const exact = settle(apps.filter((e) => plain(e.name) === q), true)
    ?? settle(apps.filter((e) => words.includes(plain(e.name)) || words.some((w) => coreName(w) === coreName(e.name))), true)
    ?? settle(apps.filter((e) => core.length >= 2 && coreName(e.name) === core), true)
    ?? settle(entries.filter((e) => e.kind === 'app_path' && plain(e.name) === q).slice(0, 1), true);
  if (exact) return exact;

  const asked = q.split(' ');
  const part = q.length >= 3 ? settle(apps.filter((e) => {
    const has = plain(e.name).split(' ');
    return asked.every((w) => has.some((h) => h === w || (w.length >= 3 && h.startsWith(w))));
  }), false) : null;
  if (part) return part;

  const scored = apps.map((e) => { const c = coreName(e.name); return { e, off: distance(core, c), size: Math.max(core.length, c.length), sameStart: c[0] === core[0] }; });
  // A typo: one letter off in a name of five or more, two in nine or more, and the first letter right. Shorter names are only suggested.
  const typo = scored.filter((s) => s.sameStart && core.length >= 5 && s.off <= (core.length >= 9 ? 2 : 1));
  const best = Math.min(...typo.map((s) => s.off));
  const near = settle(typo.filter((s) => s.off === best).map((s) => s.e), false);
  if (near) return near;
  return { kind: 'none', closest: scored.filter((s) => s.off / s.size <= 0.5).sort((a, b) => a.off / a.size - b.off / b.size).slice(0, 3).map((s) => s.e.name) };
}

// ------------------------------------------------------------------ reading the list

const LIST_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$store = @(Get-StartApps | Where-Object { $_.AppID -match '^[^\\\\{:]+_[a-z0-9]{13}!' } | ForEach-Object { @{ n = $_.Name; r = $_.AppID } })
$paths = @(foreach ($root in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths', 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths')) {
  foreach ($k in @(Get-ChildItem -LiteralPath $root)) { $p = $k.GetValue(''); if ($p) { @{ n = $k.PSChildName; r = [string]$p } } } })
@{ store = $store; paths = $paths } | ConvertTo-Json -Depth 4 -Compress
`;

function shortcuts(dirs: readonly string[]): AppEntry[] {
  const out: AppEntry[] = [];
  const walk = (dir: string, depth: number) => {
    let items: fs.Dirent[] = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const i of items) {
      const full = path.join(dir, i.name);
      if (i.isDirectory() && depth < 5) walk(full, depth + 1);
      else if (/\.lnk$/i.test(i.name)) out.push({ name: i.name.slice(0, -4), ref: full, kind: 'shortcut' });
    }
  };
  for (const d of dirs) walk(d, 0);
  return out;
}

export function startMenuFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  return [env.ProgramData ?? env.PROGRAMDATA, env.APPDATA].filter((d): d is string => !!d).map((d) => path.join(d, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
}

export async function readAppList(run: typeof runPowerShellScript = runPowerShellScript, folders = startMenuFolders()): Promise<AppList> {
  const result = await run(LIST_SCRIPT, { timeoutMs: 30_000, maxOutputChars: 200_000 });
  if (!result.succeeded) throw new Error(result.output || 'Windows did not answer the app list');
  const parsed = JSON.parse(result.output.trim() || '{}') as Record<string, unknown>;
  const rows = (v: unknown, kind: AppEntry['kind']): AppEntry[] => (Array.isArray(v) ? v : v ? [v] : [])
    .map((r: any) => ({ name: String(r?.n ?? ''), ref: String(r?.r ?? '').replace(/^"|"$/g, ''), kind })).filter((e) => e.name && e.ref);
  return { entries: [...shortcuts(folders), ...rows(parsed.store, 'store'), ...rows(parsed.paths, 'app_path')], readAt: Date.now() };
}

/** An app installed a moment ago must be found: a name that is not in a list older than this is looked up in a new one. */
const RECHECK_MS = 60_000;
const KEEP_MS = 30 * 60_000;
let known: AppList | null = null;
let reading: Promise<AppList> | null = null;

/** Something a person opens: not an uninstaller, a manual or what Pandesh never opens. */
export function isOpenable(e: AppEntry): boolean { return e.kind !== 'app_path' && !NOT_AN_APP.test(e.name) && !neverOpened(e.name) && !/\b(?:command prompt|powershell|cmd|bash)\b/i.test(e.name); }

export async function appList(maxAgeMs = KEEP_MS, read: () => Promise<AppList> = readAppList): Promise<AppList> {
  if (known && Date.now() - known.readAt <= maxAgeMs) return known;
  const old = known;
  reading ??= read().then((l) => { known = l; return l; }).finally(() => { reading = null; });
  // An old list still answers at once and is renewed behind it; who needs a new one asks with a short maxAgeMs.
  if (old && maxAgeMs === KEEP_MS) { reading.catch(() => undefined); return old; }
  return reading;
}
export function forgetAppList(): void { known = null; details.clear(); }

// ------------------------------------------------------------------ from the entry to what Windows starts

const details = new Map<string, { file: string; process: string | null }>();
const quote = (s: string): string => `'${s.replace(/['\u2018\u2019\u201a\u201b]/g, (c) => c + c)}'`;

/** The program behind one entry: the shortcut's target, or the Store app's own program for the check afterwards. */
export async function entryProgram(e: AppEntry, run: typeof runPowerShellScript = runPowerShellScript): Promise<{ file: string; process: string | null } | null> {
  if (e.kind === 'app_path') return { file: e.ref, process: path.basename(e.ref) };
  const cached = details.get(e.ref);
  if (cached) return cached;
  let found: { file: string; process: string | null } | null = null;
  if (e.kind === 'shortcut') {
    const r = await run(`[Console]::OutputEncoding = [Text.Encoding]::UTF8; (New-Object -ComObject WScript.Shell).CreateShortcut(${quote(e.ref)}).TargetPath`, { timeoutMs: 15_000 });
    const file = r.succeeded ? r.output.trim() : '';
    if (file) found = { file, process: path.basename(file) };
  } else {
    const [family, id] = e.ref.split('!');
    const r = await run(`$p = Get-AppxPackage -Name ${quote(family.replace(/_[a-z0-9]{13}$/, ''))} | Select-Object -First 1; if ($p) { [xml]$m = [IO.File]::ReadAllText((Join-Path $p.InstallLocation 'AppxManifest.xml')); 'ok|' + ($m.Package.Applications.Application | Where-Object { $_.Id -eq ${quote(id)} } | Select-Object -First 1).Executable }`, { timeoutMs: 15_000 });
    const line = r.succeeded ? r.output.trim().split(/\r?\n/).pop() ?? '' : '';
    if (line.startsWith('ok|')) { const exe = path.win32.basename(line.slice(3)); found = { file: `shell:AppsFolder\\${e.ref}`, process: /\.exe$/i.test(exe) ? exe : null }; }
  }
  if (found) details.set(e.ref, found);
  return found;
}

function onPath(name: string, env: NodeJS.ProcessEnv = process.env): AppEntry | null {
  if (!/^[\w.+-]{2,60}$/.test(name)) return null;
  for (const dir of String(env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    const file = path.join(dir.replace(/^"|"$/g, ''), `${name.replace(/\.exe$/i, '')}.exe`);
    if (path.isAbsolute(file) && fs.existsSync(file)) return { name: path.basename(file), ref: file, kind: 'app_path' };
  }
  return null;
}

export type ResolvedApp = AppTarget & { strong?: boolean; closest?: string[] };
export interface ResolveDeps { list?: (maxAgeMs?: number) => Promise<AppList>; program?: typeof entryProgram; path?: typeof onPath; exists?: (f: string) => boolean }

/**
 * The app to open for a name, or an honest refusal: which apps it could be, or the closest installed ones. Every program goes
 * through resolveAppTarget, so what Pandesh never opens stays exactly as it was.
 */
export async function findAppToOpen(name: string, deps: ResolveDeps = {}): Promise<ResolvedApp> {
  const direct = resolveAppTarget(name, null);
  if (direct.ok) return { ...direct, strong: true };
  if (direct.reason !== 'not looked up') return direct;
  const list = deps.list ?? appList;
  let found = matchApp(name, (await list()).entries);
  if (found.kind === 'none') found = matchApp(name, (await list(RECHECK_MS)).entries);
  if (found.kind === 'none') {
    const program = (deps.path ?? onPath)(name.trim());
    if (program) found = { kind: 'one', entry: program, strong: true };
  }
  if (found.kind === 'several') {
    const names = found.entries.slice(0, 6).map((e) => e.name).join(', ') + (found.entries.length > 6 ? ` and ${found.entries.length - 6} more` : '');
    return appRefusal('more than one program matches', `"${name}" could be any of these installed apps: ${names}. Ask the user which one, then call open_app with that exact name.`);
  }
  if (found.kind === 'none') {
    const near = found.closest.length ? `The closest installed apps are: ${found.closest.join(', ')}. Name them and ask whether one of them is meant.` : 'No installed app has a similar name.';
    return { ...appRefusal('no program file found', `"${name}" is not installed on this PC as an app (Start menu, Store apps, registered app paths and PATH were checked). ${near} If "${name}" is a website, open it with open_in_my_browser (kind web). If it is a window already on the screen, use desktop_act with window="<part of its title>" (request_tools group pc if it is not offered).`), closest: found.closest };
  }
  const { entry, strong } = found;
  // The listed name is checked too: a mistyped "Terminl" must not reach what "Terminal" may not.
  if (neverOpened(entry.name)) return resolveAppTarget(entry.name, null);
  if (builtinApp(entry.name)) return { ...resolveAppTarget(entry.name, null), strong };
  const program = await (deps.program ?? entryProgram)(entry);
  if (!program) return appRefusal('no program file found', `Windows lists ${entry.name}, but did not say which program it starts.`);
  if (entry.kind === 'store') {
    if (program.process && neverOpened(program.process)) return resolveAppTarget(program.process, null);
    return { ok: true, builtin: false, name: entry.name, file: program.file, process: program.process, source: 'store_app', strong };
  }
  if (!(deps.exists ?? fs.existsSync)(program.file)) return appRefusal('its program is gone', `Windows still lists ${entry.name}, but its program is no longer there (${program.file}); it was probably uninstalled.`);
  const target = resolveAppTarget(entry.name, { query: entry.name, fixedDrives: [], matches: [{ source: entry.kind === 'shortcut' ? 'start_menu' : 'app_paths', name: entry.name, path: program.file }] }, deps.exists);
  return target.ok ? { ...target, strong } : target;
}

// ------------------------------------------------------------------ an app named in a request

/** App names that are ordinary words: "in the news", "with access to", "use the camera" do not mean the app. */
const ORDINARY_WORD = /^(?:photos?|news|weather|clock|camera|run|access|config|console|store|word|settings|calendar|maps|people|tips|terminal|services|license|get help|get started|movies|music|mail|home|files?|run|paint|editor|documentation|electron|widgets?|recorder|media player|game bar|cursor|claude|gemini|chatgpt)$/i;

/**
 * The installed app a request wants to work IN ("cut the first minute in Audacity"), from the list already in memory; null when
 * none is named or the list was not read yet. Never waits: tool selection must not cost time.
 */
export function appNamedForWork(text: string, list: AppList | null = known): string | null {
  if (!list || !text || text.length > 2_000) return null;
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, ' ')} `;
  let best: string | null = null;
  for (const e of list.entries) {
    if (!isOpenable(e) || e.kind === 'app_path') continue;
    const full = e.name.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, ' ').trim();
    const short = full.replace(/^(?:microsoft|google|adobe|mozilla) /, '').replace(/ desktop$/, '');
    for (const name of new Set([full, short])) {
      if (name.length < 4 || ORDINARY_WORD.test(name) || !t.includes(` ${name} `)) continue;
      const at = t.indexOf(` ${name} `);
      const lead = /(?:^| )(in|into|with|using|use|inside|open|launch|start|mit|im|öffne|starte|benutze|nutze) (?:the |my |der |die |das |dem )?$/.exec(t.slice(0, at + 1));
      // Only opening it is open_app's work; opening it AND something more is work in the app.
      if (!lead || (/^(?:open|launch|start|öffne|starte)$/.test(lead[1]) && !/^(?:and|then|und|dann) \S/.test(t.slice(at + name.length + 2)))) continue;
      if (!best || e.name.length > best.length) best = e.name;
    }
  }
  return best;
}
