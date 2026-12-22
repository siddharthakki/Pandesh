/**
 * The desktop panda's own settings, in `<data dir>/companion.json`: shown or not, where the owner pinned it, roaming.
 * Anything malformed is ignored field by field (the default applies); writes go through a temp file and a rename.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PandaSize, Point } from './companionLayout';

export interface CompanionSettings {
  /** Unset: shown when a companion model exists. */
  shown?: boolean;
  pin?: Point;
  roam?: boolean;
  /** Unset: he lives on the whole desktop (companionLife.ts). */
  life?: boolean;
  /** The panda's spoken reactions are off. */
  muted?: boolean;
  /** The "needs you" chime (roadmap R4): off unless the owner turns it on — muted by default. */
  chime?: boolean;
  /** Panda size preset (roadmap R8): scales the panda box, and the window follows. Unset = normal. */
  size?: PandaSize;
  /** Spoken reactions to taps (roadmap R8): off when the owner turns it off; on by default. Separate from full mute. */
  tapVoice?: boolean;
  /** Focus / "do not disturb" (roadmap R12): spontaneous attention (chime, spontaneous notices/cues) is suppressed while a focus reason is active. */
  focusDnd?: boolean;
  /** Focus/DND (roadmap R12): minutes without input before DND kicks in; 0 or unset = idle detection never triggers. */
  focusIdleMinutes?: number;
  /** Focus/DND (roadmap R12): also suppress while the owner watches a fullscreen app. */
  focusFullscreen?: boolean;
  /** Bonus: the one-time drag-and-tap hint was dismissed; the panda never shows it again. */
  hintDismissed?: boolean;
}

const FILE = 'companion.json';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6;

export function parseCompanionSettings(raw: unknown): CompanionSettings {
  const out: CompanionSettings = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.shown === 'boolean') out.shown = r.shown;
  if (typeof r.roam === 'boolean') out.roam = r.roam;
  if (typeof r.life === 'boolean') out.life = r.life;
  if (typeof r.muted === 'boolean') out.muted = r.muted;
  if (typeof r.chime === 'boolean') out.chime = r.chime;
  if (r.size === 'small' || r.size === 'normal' || r.size === 'large') out.size = r.size;
  if (typeof r.tapVoice === 'boolean') out.tapVoice = r.tapVoice;
  if (typeof r.focusDnd === 'boolean') out.focusDnd = r.focusDnd;
  if (typeof r.focusIdleMinutes === 'number' && Number.isFinite(r.focusIdleMinutes)) {
    out.focusIdleMinutes = Math.min(240, Math.max(0, Math.round(r.focusIdleMinutes)));
  }
  if (typeof r.focusFullscreen === 'boolean') out.focusFullscreen = r.focusFullscreen;
  if (typeof r.hintDismissed === 'boolean') out.hintDismissed = r.hintDismissed;
  const pin = r.pin as Record<string, unknown> | undefined;
  if (pin && finite(pin.x) && finite(pin.y)) out.pin = { x: Math.round(pin.x), y: Math.round(pin.y) };
  return out;
}

export function readCompanionSettings(dataDir: string): CompanionSettings {
  try { return parseCompanionSettings(JSON.parse(fs.readFileSync(path.join(dataDir, FILE), 'utf8'))); } catch { return {}; }
}

export function writeCompanionSettings(dataDir: string, patch: CompanionSettings): CompanionSettings {
  const next = { ...readCompanionSettings(dataDir), ...parseCompanionSettings(patch) };
  const file = path.join(dataDir, FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return next;
}
