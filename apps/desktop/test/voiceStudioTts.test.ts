import { describe, expect, it } from 'vitest';
import { isLoopbackUrl, isWav, listVoiceStudioVoices, probeVoiceStudio, synthesizeVoiceStudio, voiceStudioConfigFromEnv } from '../src/host/voiceStudioTts';

function wav(): Buffer {
  const b = Buffer.alloc(64);
  b.write('RIFF', 0, 'ascii');
  b.write('WAVE', 8, 'ascii');
  return b;
}

function fakeFetch(handler: (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => { status: number; body: Buffer | string }) {
  const calls: Array<{ url: string; init?: { method?: string; body?: string; headers?: Record<string, string> } }> = [];
  const impl = async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
    calls.push({ url, init });
    const r = handler(url, init);
    const buf = typeof r.body === 'string' ? Buffer.from(r.body) : r.body;
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
      text: async () => buf.toString('utf8'),
    };
  };
  return { impl, calls };
}

describe('Build 260 Voice Studio client', () => {
  const config = voiceStudioConfigFromEnv({}, 'Butler');

  it('defaults to the loopback service and the omnivoice engine', () => {
    expect(config).toEqual({ baseUrl: 'http://127.0.0.1:3900', apiKey: undefined, voice: 'Butler', model: 'omnivoice', seed: 4242, instruct: 'male, middle-aged, low pitch, british accent' });
    expect(voiceStudioConfigFromEnv({}, null).voice).toBe('default');
    expect(voiceStudioConfigFromEnv({ PANDESH_VOICESTUDIO_URL: 'http://localhost:3999/' }, null).baseUrl).toBe('http://localhost:3999');
  });

  it('asks POST /v1/audio/speech for a WAV with the chosen voice', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200, body: wav() }));
    const out = await synthesizeVoiceStudio(config, '  Good evening, sir.  ', impl);
    expect(isWav(out)).toBe(true);
    expect(calls[0].url).toBe('http://127.0.0.1:3900/v1/audio/speech');
    expect(JSON.parse(calls[0].init!.body!)).toEqual({ model: 'omnivoice', input: 'Good evening, sir.', voice: 'Butler', response_format: 'wav', seed: 4242 });
    expect(calls[0].init!.headers!.authorization).toBeUndefined();
  });

  it('sends the API key as a bearer token only when one is configured', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200, body: wav() }));
    await synthesizeVoiceStudio({ ...config, apiKey: 'k' }, 'hi', impl);
    expect(calls[0].init!.headers!.authorization).toBe('Bearer k');
  });

  it("fails with Voice Studio's reason, or when the answer is not a WAV", async () => {
    await expect(synthesizeVoiceStudio(config, 'hi', fakeFetch(() => ({ status: 403, body: '{"code":"model_licence_required"}' })).impl))
      .rejects.toThrow(/Voice Studio answered 403: .*model_licence_required/);
    await expect(synthesizeVoiceStudio(config, 'hi', fakeFetch(() => ({ status: 200, body: 'ID3 mp3 bytes........................................' })).impl))
      .rejects.toThrow(/did not return a WAV/);
  });

  it('never sends speech text off this PC', async () => {
    expect(isLoopbackUrl('http://127.0.0.1:3900')).toBe(true);
    expect(isLoopbackUrl('http://[::1]:3900')).toBe(true);
    expect(isLoopbackUrl('http://192.168.1.5:3900')).toBe(false);
    expect(isLoopbackUrl('https://example.com')).toBe(false);
    const { impl, calls } = fakeFetch(() => ({ status: 200, body: wav() }));
    await expect(synthesizeVoiceStudio({ ...config, baseUrl: 'http://192.168.1.5:3900' }, 'hi', impl)).rejects.toThrow(/must run on this PC/);
    expect(await probeVoiceStudio({ ...config, baseUrl: 'http://10.0.0.2:3900' }, impl)).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('probes /health and lists voice profile names', async () => {
    expect(await probeVoiceStudio(config, fakeFetch(() => ({ status: 200, body: '{}' })).impl)).toBe(true);
    expect(await probeVoiceStudio(config, fakeFetch(() => ({ status: 503, body: '' })).impl)).toBe(false);
    expect(await probeVoiceStudio(config, async () => { throw new Error('ECONNREFUSED'); })).toBe(false);
    const voices = await listVoiceStudioVoices(config, fakeFetch(() => ({ status: 200, body: JSON.stringify([{ id: '1', name: 'Butler' }, { id: '2', name: '' }]) })).impl);
    expect(voices).toEqual(['Butler']);
    expect(await listVoiceStudioVoices(config, async () => { throw new Error('down'); })).toBeNull();
  });
});

describe('one voice for a whole reply (Build 290)', () => {
  it('sends the same seed and voice description for every sentence when no profile is chosen', async () => {
    const config = voiceStudioConfigFromEnv({}, null);
    const { impl, calls } = fakeFetch(() => ({ status: 200, body: wav() }));
    await synthesizeVoiceStudio(config, 'First sentence.', impl);
    await synthesizeVoiceStudio(config, 'Second sentence.', impl);
    const [a, b] = calls.map((c) => JSON.parse(c.init!.body!));
    expect(a.voice).toBe('default');
    expect(a.seed).toBe(4242);
    expect(a.instruct).toBe('male, middle-aged, low pitch, british accent');
    expect({ ...b, input: a.input }).toEqual(a);
  });
});
