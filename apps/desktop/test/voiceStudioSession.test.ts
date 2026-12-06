/**
 * Build 260: with Voice Studio chosen, a reply is spoken by Voice Studio; when it is not answering, Piper speaks and
 * Settings shows the fallback. The voice and persona settings persist in the host preferences.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { DesktopSession } from '../src/host/desktopSession';
import { findBundledPiper } from '../src/host/desktopLocalSpeechResponse';
import { readHostPreferences } from '../src/host/desktopHostPreferences';
import { kokoroPaths, probeKokoro } from '../src/host/kokoroTts';

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const havePiper = Boolean(findBundledPiper(repoRoot));

function fakeWav(): Buffer {
  const b = Buffer.alloc(100);
  b.write('RIFF', 0, 'ascii');
  b.write('WAVE', 8, 'ascii');
  return b;
}

let host: DesktopSession;
let dataDir: string;
let server: http.Server | null = null;
let seen: Array<{ url: string; body: string }> = [];

async function startFakeVoiceStudio(): Promise<string> {
  seen = [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url ?? '', body });
      if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"status":"ok"}'); return; }
      if (req.url === '/profiles') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify([{ id: 'p1', name: 'Butler' }])); return; }
      if (req.url === '/v1/audio/speech') { res.writeHead(200, { 'content-type': 'audio/wav' }); res.end(fakeWav()); return; }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voicestudio-session-'));
  host = new DesktopSession({ productRoot: repoRoot, dataDir });
});

afterEach(async () => {
  host.dispose();
  vi.unstubAllEnvs();
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('Voice Studio as the spoken-reply engine', () => {
  it('persists engine, voice and persona, and reports them for Settings', () => {
    expect(host.getVoiceSettings()).toMatchObject({ engine: 'piper', voiceStudioVoice: null, persona: 'standard' });
    const after = host.setVoiceSettings({ engine: 'voicestudio', voiceStudioVoice: 'Butler', persona: 'butler' });
    expect(after).toMatchObject({ engine: 'voicestudio', voiceStudioVoice: 'Butler', persona: 'butler' });
    expect(readHostPreferences(dataDir)).toMatchObject({ ttsEngine: 'voicestudio', voiceStudioVoice: 'Butler', replyPersona: 'butler' });
    host.setVoiceSettings({ engine: 'nonsense', persona: 'nonsense' });
    expect(readHostPreferences(dataDir)).toMatchObject({ ttsEngine: 'piper', replyPersona: 'standard' });
  });

  it('speaks through Voice Studio with the chosen voice', async () => {
    vi.stubEnv('PANDESH_VOICESTUDIO_URL', await startFakeVoiceStudio());
    host.setVoiceSettings({ engine: 'voicestudio', voiceStudioVoice: 'Butler' });
    const result = await host.speakText('Good evening, sir.');
    expect(result.engine).toBe('voicestudio (Butler)');
    expect(Buffer.from(result.wavBase64, 'base64').toString('ascii', 0, 4)).toBe('RIFF');
    const speech = seen.find((s) => s.url === '/v1/audio/speech');
    expect(JSON.parse(speech!.body)).toMatchObject({ input: 'Good evening, sir.', voice: 'Butler', response_format: 'wav' });
    expect(host.getVoiceSettings().lastSpokenEngine).toBe('voicestudio (Butler)');
  });

  it.runIf(havePiper)('falls back to Piper when Voice Studio is not answering, and Settings says so', async () => {
    vi.stubEnv('PANDESH_VOICESTUDIO_URL', 'http://127.0.0.1:9');
    // Build 291: Kokoro is the first backup; make it unavailable so this stays a Piper test on every PC.
    vi.stubEnv('PANDESH_KOKORO_MODEL', path.join(os.tmpdir(), 'no-kokoro-here.onnx'));
    host.setVoiceSettings({ engine: 'voicestudio', voiceStudioVoice: 'Butler' });
    const result = await host.speakText('Fallback please.');
    expect(result.engine).toMatch(/piper/);
    // Build 291: never silently: the result says which voice could not speak and which one did.
    expect(result.notice).toMatch(/^Voice Studio .*, so Piper spoke instead\.$/);
    expect(host.getVoiceSettings()).toMatchObject({ engine: 'voicestudio', voiceStudioReachable: false });
    expect(host.getVoiceSettings().lastSpokenEngine).toMatch(/piper/);
  }, 60_000);

  it.runIf(probeKokoro(kokoroPaths(process.cwd())).ready)('Build 291: with Voice Studio down, Kokoro (British, CPU) speaks and the reply says so', async () => {
    vi.stubEnv('PANDESH_VOICESTUDIO_URL', 'http://127.0.0.1:9');
    host.setVoiceSettings({ engine: 'voicestudio', voiceStudioVoice: null, kokoroVoice: 'bm_george' });
    const result = await host.speakText('Good evening. The report is ready.');
    expect(result.engine).toBe('kokoro (bm_george, CPU)');
    expect(result.notice).toMatch(/^Voice Studio .*, so Kokoro spoke instead\.$/);
    expect(Buffer.from(result.wavBase64, 'base64').toString('ascii', 0, 4)).toBe('RIFF');
    expect(host.getVoiceSettings().lastSpokenEngine).toBe('kokoro (bm_george, CPU)');
  }, 60_000);
});
