/**
 * Build 304: the speaking voice engine, changed from chat.
 *
 * "Switch the voice engine to piper" had no tool at all: the model answered that it has no voice (live acceptance, every
 * run on 2026-12-07 and 2026-12-08). The engine is a desktop preference kept in `<data dir>/host-preferences.json`; the
 * desktop reads that file every time it speaks, so changing the one field there takes effect on the next spoken reply.
 * Every other field is left exactly as it was. It is the person's own reversible setting, so no card is asked.
 */
import * as fs from 'node:fs';
import { renameWithRetrySync } from './renameRetry';
import * as path from 'node:path';

/** The engines the desktop knows (apps/desktop/src/host/desktopHostPreferences.ts TtsEngine). */
export const VOICE_ENGINES = ['piper', 'pocket', 'kokoro', 'voicestudio'] as const;
export type VoiceEngine = typeof VOICE_ENGINES[number];
const DEFAULT_ENGINE: VoiceEngine = 'piper';

const ALIASES: Record<string, VoiceEngine> = {
  piper: 'piper', pocket: 'pocket', 'pocket tts': 'pocket', pockettts: 'pocket', 'pocket-tts': 'pocket', kokoro: 'kokoro',
  voicestudio: 'voicestudio', 'voice studio': 'voicestudio', 'voice-studio': 'voicestudio', omnivoice: 'voicestudio',
};

export function parseVoiceEngineName(raw: unknown): VoiceEngine | null {
  return ALIASES[String(raw ?? '').trim().toLowerCase()] ?? null;
}

const prefsPath = (dataDir: string) => path.join(dataDir, 'host-preferences.json');

function readRaw(dataDir: string): Record<string, unknown> {
  try { const v = JSON.parse(fs.readFileSync(prefsPath(dataDir), 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; }
}

export function currentVoiceEngine(dataDir: string): VoiceEngine {
  return parseVoiceEngineName(readRaw(dataDir).ttsEngine) ?? DEFAULT_ENGINE;
}

/** Sets the engine and reads the file back. Returns what it was and what the file says now. */
export function setVoiceEngine(dataDir: string, engine: VoiceEngine): { before: VoiceEngine; after: VoiceEngine; changed: boolean } {
  const raw = readRaw(dataDir);
  const before = parseVoiceEngineName(raw.ttsEngine) ?? DEFAULT_ENGINE;
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${prefsPath(dataDir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...raw, ttsEngine: engine }, null, 2)}\n`, 'utf8');
  renameWithRetrySync(tmp, prefsPath(dataDir));
  const after = currentVoiceEngine(dataDir);
  return { before, after, changed: before !== after };
}
