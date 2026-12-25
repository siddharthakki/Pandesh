/**
 * Build 285: the Stage galaxy, made only of real things Pandesh can reach right now.
 *
 * Calendar events per Google account, important mail threads (and who sent them), Drive folders and recent files,
 * local folders and project folders, and installed applications. Metadata only (names, ids, dates, links); no file or
 * mail content is read. Built when the Stage asks for it (never on a timer), cached for a few minutes, single-flight,
 * and every source reports whether it worked, so an empty cluster is explained instead of hidden.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { commonProjectRoots } from '../shared/localIntegrations';
import { unwrapGoogleAccountText } from './connectors/googleAccountScope';

export type GalaxyKind = 'person' | 'mail' | 'file' | 'event' | 'folder' | 'app';
export interface GalaxyItem { id: string; kind: GalaxyKind; label: string; summary?: string; at?: string; link?: string; weight?: number; group?: string; /** A mail the person has not read. */ unread?: boolean; /** Build 287: the local folder or app shortcut it opens. Kept in Core; never sent to the window. */ openPath?: string }
export interface GalaxyEdge { from: string; to: string }
export interface GalaxySource { source: string; ok: boolean; count: number; detail?: string }
export interface Galaxy { items: GalaxyItem[]; edges: GalaxyEdge[]; sources: GalaxySource[]; builtAt: string }

export interface GalaxyAccount { accountEmail: string; label?: string | null; scopes: string[] }
export interface GalaxyDeps {
  accounts(): GalaxyAccount[];
  /** Runs a read-only Google tool on one account; output is the tool's JSON text. */
  runGoogle(toolName: 'calendar_list_events' | 'gmail_search' | 'drive_search', args: Record<string, unknown>): Promise<{ ok: boolean; output: string }>;
  /** Top-level folders to show: [{ dir, group }] where group is 'folder' or 'project'. */
  roots(): Array<{ dir: string; group: 'folder' | 'project' }>;
  /** Start-menu folders to read application shortcuts from. */
  appDirs(): string[];
  now(): number;
}

export const GALAXY_MAX_ITEMS = 900;
const PER_DIR = 40;
const MAX_APPS = 80;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const SAFE_ID = /^[A-Za-z0-9_@.:-]{1,200}$/;
const safeId = (s: string): string | null => (SAFE_ID.test(s) ? s : null);
const GOOGLE_LINK = /^https:\/\/(docs|drive|mail|calendar)\.google\.com\/|^https:\/\/www\.google\.com\/calendar\//;
const googleLink = (s: string): string | undefined => (GOOGLE_LINK.test(s) ? s : undefined);
/** The answer names its account in a first line; without taking that off, every good read stood there as "not read" (2026-12-25). */
const parse = (text: string): Record<string, unknown> | null => { try { const v = unwrapGoogleAccountText(text) as Record<string, unknown>; return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
const accountName = (a: GalaxyAccount) => a.label?.trim() || a.accountEmail;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** "Ravi Verma <ravi@x.com>" → { name, address }. */
function sender(from: string): { name: string; address: string } | null {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  const address = (m?.[2] ?? from).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) return null;
  return { name: (m?.[1]?.trim() || address).slice(0, 80), address };
}

export async function buildGalaxy(deps: GalaxyDeps): Promise<Galaxy> {
  const items = new Map<string, GalaxyItem>();
  const edges: GalaxyEdge[] = [];
  const sources: GalaxySource[] = [];
  const add = (it: GalaxyItem) => { if (items.size < GALAXY_MAX_ITEMS && !items.has(it.id)) items.set(it.id, it); return items.has(it.id); };
  const link = (from: string, to: string) => { if (items.has(from) && items.has(to)) edges.push({ from, to }); };
  const now = deps.now();

  const google = deps.accounts();
  const jobs: Array<Promise<void>> = [];
  for (const a of google) {
    const acct = `account:${a.accountEmail.toLowerCase()}`;
    add({ id: acct, kind: 'person', label: accountName(a), summary: `Google account · ${a.accountEmail}`, weight: 1, group: 'account' });
    const has = (needle: string) => a.scopes.some((s) => s.includes(needle));

    if (has('calendar')) jobs.push((async () => {
      const r = await deps.runGoogle('calendar_list_events', { account: a.accountEmail, from: day(now - 14 * 86_400_000), to: day(now + 30 * 86_400_000), maxResults: 50 });
      const o = r.ok ? parse(r.output) : null;
      const events = Array.isArray(o?.events) ? o!.events as Array<Record<string, unknown>> : [];
      let n = 0;
      for (const e of events) {
        const id = safeId(str(e.id)); if (!id) continue;
        const nid = `gevent:${id}`;
        if (add({ id: nid, kind: 'event', label: str(e.title) || str(e.summary) || '(no title)', summary: [str(e.when), accountName(a)].filter(Boolean).join(' · '), at: str(e.start) || undefined, link: googleLink(str(e.htmlLink)), weight: 0.45, group: a.accountEmail })) { link(acct, nid); n++; }
      }
      sources.push({ source: `Calendar · ${accountName(a)}`, ok: Boolean(o), count: n, ...(o ? {} : { detail: r.output.slice(0, 160) }) });
    })());

    if (has('gmail') || has('mail.google.com')) jobs.push((async () => {
      const r = await deps.runGoogle('gmail_search', { account: a.accountEmail, query: 'is:important newer_than:30d', maxResults: 40 });
      const o = r.ok ? parse(r.output) : null;
      const results = Array.isArray(o?.results) ? o!.results as Array<Record<string, unknown>> : [];
      let n = 0;
      for (const m of results) {
        const id = safeId(str(m.threadId) || str(m.id)); if (!id) continue;
        const tid = `thread:${id}`;
        const who = sender(str(m.from));
        if (!add({ id: tid, kind: 'mail', label: str(m.subject) || '(no subject)', summary: [who?.name, accountName(a)].filter(Boolean).join(' · '), at: str(m.receivedAt) || str(m.date) || undefined, weight: 0.4, group: a.accountEmail, unread: Array.isArray(m.labels) && m.labels.includes('UNREAD') })) continue;
        n++;
        link(acct, tid);
        if (who) {
          const pid = `person:${who.address}`;
          const prev = items.get(pid);
          if (prev) prev.weight = Math.min(1, (prev.weight ?? 0.35) + 0.1);
          else add({ id: pid, kind: 'person', label: who.name, summary: who.address, weight: 0.35 });
          link(pid, tid);
        }
      }
      sources.push({ source: `Important mail · ${accountName(a)}`, ok: Boolean(o), count: n, ...(o ? {} : { detail: r.output.slice(0, 160) }) });
    })());

    if (has('drive')) for (const which of ['folders', 'recent'] as const) jobs.push((async () => {
      const args = which === 'folders' ? { account: a.accountEmail, type: 'folder', maxResults: 30 } : { account: a.accountEmail, modifiedAfter: day(now - 60 * 86_400_000), maxResults: 30 };
      const r = await deps.runGoogle('drive_search', args);
      const o = r.ok ? parse(r.output) : null;
      const files = Array.isArray(o?.files) ? o!.files as Array<Record<string, unknown>> : [];
      let n = 0;
      for (const f of files) {
        const id = safeId(str(f.id)); if (!id) continue;
        const kind = which === 'folders' || /folder/i.test(str(f.kind)) ? 'folder' : 'file';
        const nid = `drive:${id}`;
        if (add({ id: nid, kind, label: str(f.name) || '(no name)', summary: [str(f.kind), accountName(a)].filter(Boolean).join(' · '), at: str(f.modified) || undefined, link: googleLink(str(f.link)), weight: kind === 'folder' ? 0.5 : 0.4, group: a.accountEmail })) { link(acct, nid); n++; }
      }
      sources.push({ source: `Drive ${which} · ${accountName(a)}`, ok: Boolean(o), count: n, ...(o ? {} : { detail: r.output.slice(0, 160) }) });
    })());
  }
  await Promise.all(jobs);

  for (const root of deps.roots()) {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(root.dir, { withFileTypes: true }); } catch (e) { sources.push({ source: root.dir, ok: false, count: 0, detail: (e as Error).message.slice(0, 120) }); continue; }
    const hub = `dir:${root.dir.toLowerCase()}`;
    add({ id: hub, kind: 'folder', label: path.basename(root.dir) || root.dir, summary: root.dir, weight: 0.9, group: root.group, openPath: root.dir });
    let n = 0;
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$'))
      .map((e) => { const full = path.join(root.dir, e.name); let m = 0; try { m = fs.statSync(full).mtimeMs; } catch {} return { full, name: e.name, m }; })
      .sort((x, y) => y.m - x.m).slice(0, PER_DIR);
    for (const d of dirs) {
      const id = `dir:${d.full.toLowerCase()}`;
      if (add({ id, kind: 'folder', label: d.name, summary: d.full, at: d.m ? new Date(d.m).toISOString() : undefined, weight: root.group === 'project' ? 0.5 : 0.35, group: root.group, openPath: d.full })) { link(hub, id); n++; }
    }
    sources.push({ source: root.dir, ok: true, count: n });
  }

  const apps = new Map<string, { name: string; lnk: string }>();
  for (const dir of deps.appDirs()) {
    const walk = (d: string, depth: number) => {
      let es: fs.Dirent[] = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        if (apps.size >= MAX_APPS) return;
        if (e.isDirectory() && depth < 1) walk(path.join(d, e.name), depth + 1);
        else if (e.isFile() && e.name.toLowerCase().endsWith('.lnk')) {
          const name = e.name.slice(0, -4);
          if (/uninstall|readme|help|website|documentation/i.test(name)) continue;
          if (!apps.has(name.toLowerCase())) apps.set(name.toLowerCase(), { name, lnk: path.join(d, e.name) });
        }
      }
    };
    walk(dir, 0);
  }
  for (const [key, a] of apps) add({ id: `app:${key}`, kind: 'app', label: a.name, summary: 'Application', weight: 0.35, openPath: a.lnk });
  sources.push({ source: 'Applications', ok: true, count: apps.size });

  return { items: [...items.values()], edges, sources, builtAt: new Date(now).toISOString() };
}

/** Folders shown by default: the owner's Desktop, Documents and Downloads, and project roots that exist. */
export function defaultGalaxyRoots(): Array<{ dir: string; group: 'folder' | 'project' }> {
  const home = os.homedir();
  const configured = process.env.KARKEDIKHA_GALAXY_PROJECT_ROOTS?.split(';').map((s) => s.trim()).filter(Boolean);
  const extra = configured?.length ? configured : commonProjectRoots();
  return [
    ...['Desktop', 'Documents', 'Downloads'].map((n) => ({ dir: path.join(home, n), group: 'folder' as const })),
    ...extra.map((dir) => ({ dir, group: 'project' as const })),
  ].filter((r) => { try { return fs.statSync(r.dir).isDirectory(); } catch { return false; } });
}

export function defaultAppDirs(): string[] {
  if (process.platform !== 'win32') return [];
  return [
    path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
}

/** Cache + single flight: one build at a time, reused for `ttlMs`. */
export function createGalaxyCache(build: () => Promise<Galaxy>, ttlMs = 5 * 60_000, now = () => Date.now()) {
  let last: { at: number; g: Galaxy } | null = null;
  let inflight: Promise<Galaxy> | null = null;
  const get = async (refresh = false): Promise<Galaxy> => {
    if (!refresh && last && now() - last.at < ttlMs) return last.g;
    if (inflight) return inflight;
    inflight = build().then((g) => { last = { at: now(), g }; return g; }).finally(() => { inflight = null; });
    return inflight;
  };
  /** The galaxy the window was last shown (no rebuild): what an "Open" on a star may open. */
  return Object.assign(get, { peek: (): Galaxy | null => last?.g ?? null });
}

/** What the window receives: everything except the local paths (those stay in Core). */
export function galaxyForWindow(g: Galaxy): Galaxy {
  return { ...g, items: g.items.map(({ openPath: _p, ...rest }) => rest) };
}

/**
 * Build 287: what a local star opens. Only an item of the galaxy Core itself built (a folder under the roots, a Start-menu
 * shortcut) can be opened, and only if it still exists; the window names an id, never a path.
 */
export function galaxyOpenTarget(g: Galaxy | null, id: string): { id: string; kind: GalaxyKind; path: string } | null {
  const it = g?.items.find((i) => i.id === id);
  if (!it?.openPath || (it.kind !== 'folder' && it.kind !== 'app')) return null;
  try {
    const st = fs.statSync(it.openPath);
    if (it.kind === 'folder' ? !st.isDirectory() : !(st.isFile() && it.openPath.toLowerCase().endsWith('.lnk'))) return null;
  } catch { return null; }
  return { id: it.id, kind: it.kind, path: it.openPath };
}