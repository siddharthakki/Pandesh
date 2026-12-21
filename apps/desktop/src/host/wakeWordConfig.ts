/** Shared wake-word tuning for Desktop host + worker (keep values aligned). */
export const WAKE_SCORE_THRESHOLD = 0.45;
/** openWakeWord needs 16 embedding frames (~1.28s) before the classifier can fire. */
export const WAKE_WARMUP_EMBEDDINGS = 16;
/** Frames @ 80ms that approximate warmup for UI (16 embeddings). */
export const WAKE_WARMUP_AUDIO_FRAMES = 16;/**
 * Product wake phrases. The bundled acoustic detector is the openWakeWord
 * `hey_jarvis_v0.1` model, so "Hey Jarvis" keeps working as a spoken alias;
 * a tuned `hey_pandesh` model can later replace it under models/openwakeword/
 * without any UI change. Typed/voice commands accept both prefixes
 * (jarvisCommands strips them before matching).
 */
export const WAKE_PHRASE_DEFAULT = 'Hey Pandesh';
export const WAKE_PHRASE_ALIASES = ['Hey Jarvis'];
