/**
 * Build 272: barge-in. While Pandesh speaks, the mic keeps listening with the browser's echo cancellation on. This
 * detector decides when the owner is really talking (not Pandesh's own voice leaking back, not a cough): the level must
 * stay above a threshold for long enough. Short dips between syllables are forgiven; real silence resets it.
 */
export interface BargeInSettings {
  /** RMS (0..1) a buffer must reach to count as speech. Measured residual echo (auto-gain off): p95 0.001-0.003. */
  speechRms: number;
  /** How long speech must last before Pandesh stops talking. */
  minSpeechMs: number;
  /** A quiet gap shorter than this does not reset the count (between syllables). */
  gapMs: number;
  /** Ignore the first moments of each reply, while the echo canceller adapts to the new sound. */
  warmupMs: number;
}

export const BARGE_IN_DEFAULTS: BargeInSettings = { speechRms: 0.02, minSpeechMs: 320, gapMs: 220, warmupMs: 500 };

export function createBargeDetector(settings: Partial<BargeInSettings> = {}) {
  const s = { ...BARGE_IN_DEFAULTS, ...settings };
  let startedAt: number | null = null;
  let speechSince: number | null = null;
  let lastLoudAt = 0;
  let fired = false;
  /** Feed one audio buffer's level and the time (ms). Returns true once, when the owner is talking over Pandesh. */
  return (level: number, now: number): boolean => {
    if (fired) return false;
    if (startedAt === null) startedAt = now;
    if (now - startedAt < s.warmupMs) return false;
    if (level >= s.speechRms) {
      if (speechSince === null || now - lastLoudAt > s.gapMs) speechSince = now;
      lastLoudAt = now;
      if (now - speechSince >= s.minSpeechMs) { fired = true; return true; }
    } else if (speechSince !== null && now - lastLoudAt > s.gapMs) {
      speechSince = null;
    }
    return false;
  };
}
