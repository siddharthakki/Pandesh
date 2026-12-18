/**
 * Magic Wand: what the owner has selected in the foreground app, as stable OS references and never pixels.
 *
 * A ref is one selected file, one selected folder (both by absolute path) or one run of selected text (by the hash of
 * the text). Everything that arrives from outside (the capture script's output, a stored capsule record) goes through
 * `parseCapture`, which drops what it cannot trust: at most 8 refs, text at most 8000 characters, paths that are
 * absolute Windows drive paths without `..` segments or characters Windows forbids in a name.
 */

export type SelectionKind = 'file' | 'folder' | 'text';

export interface SelectionRef {
  kind: SelectionKind;
  /** The absolute path for a file or folder; a hash of the text for text. */
  id: string;
  source: { app: string; pid: number; windowTitle: string };
  /** The file or folder name, or a short excerpt of the text. */
  name: string;
  meta: { size?: number; modifiedAt?: string; chars?: number; truncated?: boolean };
  /** Text refs only: the selected text (at most MAX_SELECTION_TEXT characters). */
  text?: string;
  accessScope: 'read';
  /** size + modified time for a file or folder; sha256 of the text for text. */
  fingerprint: string;
}

export const MAX_SELECTION_REFS = 8;
export const MAX_SELECTION_TEXT = 8000;
export const MAX_SELECTION_PATH = 520;

const HEX64 = /^[0-9a-f]{64}$/;
/** `C:\folder\file.ext`: a drive letter, then names. No UNC, device or relative paths. */
const WIN_PATH = /^[A-Za-z]:\\(?:[^\\/:*?"<>|\u0000-\u001f]+\\)*[^\\/:*?"<>|\u0000-\u001f]*$/;

/** True for an absolute Windows drive path with no `..` (or `.`) segment, no forbidden characters and a sane length. */
export function isSafeWindowsPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length < 3 || p.length > MAX_SELECTION_PATH) return false;
  if (!WIN_PATH.test(p)) return false;
  const parts = p.slice(3).split('\\');
  return !parts.some((s) => s === '..' || s === '.');
}

export function baseName(p: string): string {
  const parts = p.replace(/\\+$/, '').split('\\');
  return parts[parts.length - 1] || p;
}

/** The fingerprint of a file or folder: size and modified time (as the ISO string the ref carries). */
export function fileFingerprint(size: number | undefined, modifiedAt: string | undefined): string {
  return `${size ?? 0}:${modifiedAt ?? ''}`;
}

/** A short single-line excerpt for a chip. */
export function excerpt(text: string, max = 60): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').slice(0, max) : '');

export interface ParseOptions {
  /** sha256 hex of a string. Given, a text ref's id and fingerprint are recomputed from its text instead of trusted. */
  hash?: (text: string) => string;
}

/**
 * Validates a capture. Takes a JSON string, an array of refs, or `{ refs: [...] }`; returns only the refs that are
 * valid, at most MAX_SELECTION_REFS, without duplicates. Never throws.
 */
export function parseCapture(json: unknown, opts: ParseOptions = {}): SelectionRef[] {
  let raw: unknown = json;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return []; } }
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as { refs?: unknown }).refs : undefined;
  if (!Array.isArray(list)) return [];
  const out: SelectionRef[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (out.length >= MAX_SELECTION_REFS) break;
    const ref = parseOne(item, opts);
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(ref);
  }
  return out;
}

function parseOne(item: unknown, opts: ParseOptions): SelectionRef | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as Record<string, unknown>;
  if (r.kind !== 'file' && r.kind !== 'folder' && r.kind !== 'text') return null;
  const src = (r.source && typeof r.source === 'object' ? r.source : {}) as Record<string, unknown>;
  const pid = typeof src.pid === 'number' && Number.isInteger(src.pid) && src.pid >= 0 && src.pid < 2 ** 31 ? src.pid : -1;
  if (pid < 0) return null;
  const source = { app: str(src.app, 80), pid, windowTitle: str(src.windowTitle, 200) };
  if (!source.app) return null;
  const m = (r.meta && typeof r.meta === 'object' ? r.meta : {}) as Record<string, unknown>;

  if (r.kind === 'text') {
    if (typeof r.text !== 'string') return null;
    const whole = r.text;
    if (!whole.trim()) return null;
    const truncated = whole.length > MAX_SELECTION_TEXT;
    const text = truncated ? whole.slice(0, MAX_SELECTION_TEXT) : whole;
    let id: string; let fingerprint: string;
    if (opts.hash) { id = fingerprint = opts.hash(text); }
    else {
      if (typeof r.id !== 'string' || !HEX64.test(r.id) || r.fingerprint !== r.id) return null;
      id = fingerprint = r.id;
    }
    // `chars` is the length of what the owner selected (a stored, already cut ref still says how long the whole was).
    const claimed = typeof m.chars === 'number' && Number.isFinite(m.chars) ? Math.min(Math.floor(m.chars), 1e9) : 0;
    const meta: SelectionRef['meta'] = { chars: Math.max(whole.length, claimed) };
    if (truncated || m.truncated === true) meta.truncated = true;
    return { kind: 'text', id, source, name: excerpt(text), meta, text, accessScope: 'read', fingerprint };
  }

  if (!isSafeWindowsPath(r.id)) return null;
  const meta: SelectionRef['meta'] = {};
  if (r.kind === 'file') {
    if (typeof m.size === 'number' && Number.isFinite(m.size) && m.size >= 0 && m.size < 2 ** 50) meta.size = Math.floor(m.size);
  }
  if (typeof m.modifiedAt === 'string') {
    const t = Date.parse(m.modifiedAt);
    if (Number.isFinite(t) && t > 0) meta.modifiedAt = new Date(t).toISOString();
  }
  return {
    kind: r.kind, id: r.id, source, name: baseName(r.id).slice(0, 200), meta, accessScope: 'read',
    fingerprint: fileFingerprint(meta.size, meta.modifiedAt),
  };
}

/**
 * The short block placed before the owner's first message when the capsule carries a selection: selected text quoted
 * with where it came from, selected folders named (they are listed, not attached), and the names of the files that
 * were attached from the selection.
 */
export function selectionPrefix(refs: readonly SelectionRef[], attachedNames: readonly string[] = [], notAttached: readonly string[] = []): string {
  const parts: string[] = [];
  for (const r of refs) {
    if (r.kind !== 'text' || !r.text) continue;
    const where = r.source.windowTitle ? `${r.source.app} (${r.source.windowTitle})` : r.source.app;
    const quoted = r.text.replace(/\r\n?/g, '\n').split('\n').map((l) => `> ${l}`).join('\n');
    parts.push(`Selected text from ${where}${r.meta.truncated ? ` (cut to the first ${MAX_SELECTION_TEXT} characters)` : ''}:\n${quoted}`);
  }
  const folders = refs.filter((r) => r.kind === 'folder');
  if (folders.length) parts.push(`Selected ${folders.length === 1 ? 'folder' : 'folders'} (listed, not attached): ${folders.map((f) => f.id).join(', ')}`);
  // Say plainly that the contents are already in this message: a bare file name reads like a path to open, and a
  // read_file on it fails (it is not in the workspace) and marks a turn blocked that was answered from the attachment.
  if (attachedNames.length) parts.push(`Selected ${attachedNames.length === 1 ? 'file' : 'files'} (attached to this message, contents included; no need to open ${attachedNames.length === 1 ? 'it' : 'them'}): ${attachedNames.join(', ')}`);
  if (notAttached.length) parts.push(`Not attached: ${notAttached.join('; ')}`);
  return parts.join('\n\n');
}
