/** Shared wake-word tuning for Desktop host + worker (keep values aligned). */
export const WAKE_SCORE_THRESHOLD = 0.45;
/** openWakeWord needs 16 embedding frames (~1.28s) before the classifier can fire. */
export const WAKE_WARMUP_EMBEDDINGS = 16;
/** Frames @ 80ms that approximate warmup for UI (16 embeddings). */
export const WAKE_WARMUP_AUDIO_FRAMES = 16;
export const WAKE_MODEL_DEFAULT = 'hey_jarvis_v0.1.onnx';
/** The wake classifier file in models/openwakeword/; KARKEDIKHA_WAKE_MODEL picks another one (opt-in). */
export function wakeModelFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.KARKEDIKHA_WAKE_MODEL?.trim() || WAKE_MODEL_DEFAULT;
}
/**
 * The phrase a classifier file was trained on, from its name ("hey_jarvis_v0.1.onnx" is "Hey Jarvis"). The app shows this and
 * nothing else: naming a phrase the loaded model does not know would tell people to say something that is never heard.
 */
export function wakePhraseFor(file: string): string {
  return file.replace(/\.onnx$/i, '').replace(/_v\d.*$/i, '').split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}
/** Only the bundled model is proven with real speech; any other one says so. */
export const wakeModelVerified = (file: string): boolean => file === WAKE_MODEL_DEFAULT;
