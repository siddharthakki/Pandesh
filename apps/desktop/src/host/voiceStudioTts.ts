/**
 * Build 260 "Jarvis voice": Voice Studio (https://github.com/debpalash/VoiceStudio) as a third local speech engine.
 *
 * Voice Studio runs as its own local service (default http://127.0.0.1:3900, loopback only) with an OpenAI-compatible
 * `POST /v1/audio/speech`. Pandesh never installs or configures it. Since Build 291 Pandesh starts and restarts it when
 * the owner registered it (voiceStudioService.ts); until it answers, a backup voice speaks and the reply says so.
 *
 * The default engine, OmniVoice, has CC-BY-NC weights: fine for the owner's personal use, not for commercial use.
 */

export const VOICE_STUDIO_DEFAULT_URL = 'http://127.0.0.1:3900';
/** Voice Studio's own name for "the engine's default voice". */
export const VOICE_STUDIO_DEFAULT_VOICE = 'default';
/**
 * Build 290: with no voice profile, OmniVoice designs a NEW random voice for every request, and Pandesh speaks one
 * request per sentence, so each sentence came out in a different voice. Every request now carries the same voice
 * description and the same seed, so the whole reply (and every reply) is one voice. Owner spec: British male, Jarvis-like.
 */
export const VOICE_STUDIO_DEFAULT_INSTRUCT = 'male, middle-aged, low pitch, british accent';
export const VOICE_STUDIO_DEFAULT_SEED = 4242;

export interface VoiceStudioConfig {
  baseUrl: string;
  /** Optional bearer key (OMNIVOICE_API_KEY); loopback calls need none. */
  apiKey?: string;
  /** Voice profile name or id; 'default' = the engine's default voice. */
  voice: string;
  /** Voice Studio engine id (omnivoice, kittentts, ...). */
  model: string;
  /** Fixed seed sent with every request so one reply never changes voice between sentences. */
  seed: number;
  /** Voice-design tags used only with the default voice (a profile brings its own reference audio). */
  instruct: string;
  /** Build 291: speaking rate (1 = normal); sent only when it is not 1. */
  speed?: number;
}

export function voiceStudioConfigFromEnv(env: NodeJS.ProcessEnv, voice: string | null): VoiceStudioConfig {
  const raw = env.PANDESH_VOICESTUDIO_URL?.trim() || VOICE_STUDIO_DEFAULT_URL;
  return {
    baseUrl: raw.replace(/\/+$/, ''),
    apiKey: env.PANDESH_VOICESTUDIO_API_KEY?.trim() || undefined,
    voice: voice?.trim() || VOICE_STUDIO_DEFAULT_VOICE,
    model: env.PANDESH_VOICESTUDIO_MODEL?.trim() || 'omnivoice',
    seed: Number.isSafeInteger(Number(env.PANDESH_VOICESTUDIO_SEED)) && env.PANDESH_VOICESTUDIO_SEED?.trim() ? Number(env.PANDESH_VOICESTUDIO_SEED) : VOICE_STUDIO_DEFAULT_SEED,
    instruct: env.PANDESH_VOICESTUDIO_INSTRUCT?.trim() || VOICE_STUDIO_DEFAULT_INSTRUCT,
  };
}

/** Voice Studio is reached only on this PC: a non-loopback URL is refused so speech text never leaves the machine. */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}>;

function headers(config: VoiceStudioConfig, json: boolean): Record<string, string> {
  const h: Record<string, string> = {};
  if (json) h['content-type'] = 'application/json';
  if (config.apiKey) h.authorization = `Bearer ${config.apiKey}`;
  return h;
}

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** True when Voice Studio answers its health check within the timeout. */
export async function probeVoiceStudio(config: VoiceStudioConfig, fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs = 1500): Promise<boolean> {
  if (!isLoopbackUrl(config.baseUrl)) return false;
  try {
    return await withTimeout(timeoutMs, async (signal) => (await fetchImpl(`${config.baseUrl}/health`, { headers: headers(config, false), signal })).ok);
  } catch {
    return false;
  }
}

/** Voice profile names Voice Studio knows (for "switch your voice to <name>"); null when it is not answering. */
export async function listVoiceStudioVoices(config: VoiceStudioConfig, fetchImpl: FetchLike = fetch as unknown as FetchLike, timeoutMs = 3000): Promise<string[] | null> {
  if (!isLoopbackUrl(config.baseUrl)) return null;
  try {
    return await withTimeout(timeoutMs, async (signal) => {
      const res = await fetchImpl(`${config.baseUrl}/profiles`, { headers: headers(config, false), signal });
      if (!res.ok) return null;
      const body = JSON.parse(await res.text()) as unknown;
      const rows = Array.isArray(body) ? body : Array.isArray((body as { profiles?: unknown }).profiles) ? (body as { profiles: unknown[] }).profiles : [];
      return rows
        .map((row) => (row && typeof row === 'object' ? String((row as { name?: unknown }).name ?? '') : ''))
        .filter((name) => name.trim().length > 0);
    });
  } catch {
    return null;
  }
}

/** A RIFF/WAVE header: what Pandesh's player expects. */
export function isWav(buf: Buffer): boolean {
  return buf.length > 44 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
}

/** The request body: the same seed every time, and a fixed voice description when no profile is chosen. */
export function voiceStudioSpeechBody(config: VoiceStudioConfig, input: string): Record<string, unknown> {
  const isDefault = config.voice.trim().toLowerCase() === VOICE_STUDIO_DEFAULT_VOICE;
  return {
    model: config.model,
    // Voice Studio caps input at 4096 characters.
    input: input.slice(0, 4096),
    voice: config.voice,
    response_format: 'wav',
    seed: config.seed ?? VOICE_STUDIO_DEFAULT_SEED,
    ...(config.speed !== undefined && config.speed !== 1 ? { speed: config.speed } : {}),
    ...(isDefault ? { instruct: config.instruct || VOICE_STUDIO_DEFAULT_INSTRUCT } : {}),
  };
}

/** Synthesize `text` with the configured voice; returns a WAV buffer or throws with Voice Studio's own reason. */
export async function synthesizeVoiceStudio(
  config: VoiceStudioConfig,
  text: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = 60_000,
): Promise<Buffer> {
  const input = text.trim();
  if (!input) throw new Error('speech text is required');
  if (!isLoopbackUrl(config.baseUrl)) throw new Error(`Voice Studio must run on this PC (got ${config.baseUrl})`);
  return withTimeout(timeoutMs, async (signal) => {
    const res = await fetchImpl(`${config.baseUrl}/v1/audio/speech`, {
      method: 'POST',
      headers: headers(config, true),
      body: JSON.stringify(voiceStudioSpeechBody(config, input)),
      signal,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      throw new Error(`Voice Studio answered ${res.status}${detail ? `: ${detail}` : ''}`);
    }
    const wav = Buffer.from(await res.arrayBuffer());
    if (!isWav(wav)) throw new Error('Voice Studio did not return a WAV file');
    return wav;
  });
}
