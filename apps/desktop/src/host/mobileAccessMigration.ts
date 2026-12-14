/**
 * Phone access is OFF for a new install (release hardening, U-06). An install that predates this setting has no
 * `mobileAccess` key and used to listen on the home network by default; if a phone is paired there, that access is
 * kept (written once, so the decision is stable and a second start writes nothing). Without a paired phone the
 * implicit default becomes off.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { hostPreferencesPath, writeHostPreferences } from './desktopHostPreferences';

export function pairedPhoneCount(dataDir: string): number {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'mobile-pair.json'), 'utf8')) as { devices?: unknown };
    return Array.isArray(raw.devices) ? raw.devices.length : 0;
  } catch { return 0; }
}

/** Returns what it wrote, or null when the choice already exists. */
export function migrateMobileAccess(dataDir: string): 'off' | 'lan' | null {
  let hasKey = false;
  try { hasKey = Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(hostPreferencesPath(dataDir), 'utf8')), 'mobileAccess'); } catch { hasKey = false; }
  if (hasKey) return null;
  const mode = pairedPhoneCount(dataDir) > 0 ? 'lan' : 'off';
  writeHostPreferences(dataDir, { mobileAccess: mode });
  return mode;
}
