/**
 * Task Capsules (the owner's "Living Task Capsule"): the floating chat windows that are open, in `<data dir>/capsules.json`.
 * One entry per window: its own id, the conversation it shows (null until a new chat sends its first message), a title,
 * whether it is expanded or a small pill, and where it was. Anything malformed is dropped entry by entry; writes go
 * through a temp file and a rename, and only when something changed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Point, Rect } from './companionLayout';
import type { SelectionRef } from '../../../../core/shared/selectionRef';
import { parseSelection } from './wandCapture';

export type CapsuleMode = 'open' | 'pill';
export const CAPSULE_PANELS = ['spells', 'proofs', 'watches', 'multiverse', 'decisions', 'observer'] as const;
export type CapsulePanel = typeof CAPSULE_PANELS[number];

export interface CapsuleRecord {
  id: string;
  conversationId: string | null;
  title: string;
  mode: CapsuleMode;
  /** A capsule that shows a personal app (core/runtime/personalApps.ts) instead of a chat; its conversationId is null. */
  appId?: string;
  /**
   * A panel capsule (one of each at most): 'spells' (Spell Forge), 'proofs' (Proof Vision), 'watches' (deterministic
   * watches). Its conversationId is null.
   */
  panel?: CapsulePanel;
  bounds?: Rect;
  /** The person moved or resized it by hand: Pandesh keeps it there and arranges the others around it. */
  byHand?: true;
  pillAt?: Point;
  /** The Magic Wand's selection this capsule was opened with (validated again on every load); cleared once it has been sent. */
  selection?: SelectionRef[];
}

export interface CapsuleFile { capsules: CapsuleRecord[] }

export const CAPSULE_FILE = 'capsules.json';
export const MAX_CAPSULES = 12;
export const CAPSULE_ID = /^[a-z0-9]{8,16}$/;
export const CAPSULE_CONVERSATION_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
export const CAPSULE_APP_ID = /^app_[a-z2-7]{12}$/;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6;

function parseRect(v: unknown): Rect | undefined {
  const r = v as Record<string, unknown> | null | undefined;
  if (r && finite(r.x) && finite(r.y) && finite(r.width) && finite(r.height) && r.width > 0 && r.height > 0) {
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  }
  return undefined;
}

function parsePoint(v: unknown): Point | undefined {
  const p = v as Record<string, unknown> | null | undefined;
  return p && finite(p.x) && finite(p.y) ? { x: Math.round(p.x), y: Math.round(p.y) } : undefined;
}

export function parseCapsules(raw: unknown): CapsuleFile {
  const out: CapsuleRecord[] = [];
  const list = raw && typeof raw === 'object' ? (raw as { capsules?: unknown }).capsules : undefined;
  if (!Array.isArray(list)) return { capsules: out };
  const seenIds = new Set<string>();
  const seenConversations = new Set<string>();
  const seenApps = new Set<string>();
  const seenPanels = new Set<string>();
  for (const item of list) {
    if (out.length >= MAX_CAPSULES) break;
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !CAPSULE_ID.test(r.id) || seenIds.has(r.id)) continue;
    let conversationId: string | null;
    if (r.conversationId === null) conversationId = null;
    else if (typeof r.conversationId === 'string' && CAPSULE_CONVERSATION_ID.test(r.conversationId)) conversationId = r.conversationId;
    else continue;
    // One window per conversation: a second record for the same chat is a duplicate and is dropped.
    if (conversationId !== null && seenConversations.has(conversationId)) continue;
    // One window per app, too; an app capsule has no conversation.
    let appId: string | undefined;
    if (r.appId !== undefined) {
      if (typeof r.appId !== 'string' || !CAPSULE_APP_ID.test(r.appId) || seenApps.has(r.appId) || conversationId !== null) continue;
      appId = r.appId;
    }
    const panel = (CAPSULE_PANELS as readonly string[]).includes(String(r.panel)) && conversationId === null && !appId ? r.panel as CapsulePanel : undefined;
    if (r.panel !== undefined && (!panel || seenPanels.has(panel))) continue;
    const mode: CapsuleMode = r.mode === 'pill' ? 'pill' : 'open';
    const title = typeof r.title === 'string' ? r.title.slice(0, 60) : '';
    const rec: CapsuleRecord = { id: r.id, conversationId, title, mode };
    if (appId) rec.appId = appId;
    if (panel) { rec.panel = panel; seenPanels.add(panel); }
    const bounds = parseRect(r.bounds); if (bounds) rec.bounds = bounds;
    if (bounds && r.byHand === true) rec.byHand = true;
    const pillAt = parsePoint(r.pillAt); if (pillAt) rec.pillAt = pillAt;
    const selection = parseSelection(r.selection); if (selection.length) rec.selection = selection;
    seenIds.add(r.id);
    if (conversationId !== null) seenConversations.add(conversationId);
    if (appId) seenApps.add(appId);
    out.push(rec);
  }
  return { capsules: out };
}

export function readCapsules(dataDir: string): CapsuleFile {
  try { return parseCapsules(JSON.parse(fs.readFileSync(path.join(dataDir, CAPSULE_FILE), 'utf8'))); } catch { return { capsules: [] }; }
}

/** Writes the file when its content differs from what was last written; returns whether it wrote. */
export function writeCapsules(dataDir: string, next: CapsuleFile, lastWritten?: string): { wrote: boolean; text: string } {
  const text = JSON.stringify(parseCapsules(next), null, 2);
  if (text === lastWritten) return { wrote: false, text };
  const file = path.join(dataDir, CAPSULE_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  return { wrote: true, text };
}
