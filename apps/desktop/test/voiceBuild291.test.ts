import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseJarvisCommand } from '../src/host/jarvisCommands';
import { kokoroPaths, parseKokoroVoice, probeKokoro } from '../src/host/kokoroTts';
import { detectVoiceStudioHome, portOf, VoiceStudioService, voiceStudioLaunchCommand, type VoiceStudioCore } from '../src/host/voiceStudioService';
import { voiceStudioConfigFromEnv, voiceStudioSpeechBody } from '../src/host/voiceStudioTts';
import { parseSpeechRate, parseTtsEngine, readHostPreferences, writeHostPreferences } from '../src/host/desktopHostPreferences';
import { kokoroVoiceLabel, voiceSummary } from '../renderer-v2/src/settingsModel';

// Directive P3 (2026-12-14): the folder is discovered (developer layout on any present drive), not a fixed D:\ path.
const HOME = 'E:\\AI\\InferenceLab\\engines\\voicestudio';
const exists = (p: string) => p === 'E:\\' || p === path.join(HOME, 'start-voicestudio.ps1');

function fakeCore(opts: { registered?: boolean; startOk?: boolean } = {}) {
  const calls: string[] = [];
  const workloads = opts.registered ? [{ id: 'vs1', label: 'Voice Studio', folder: HOME, assignedPort: 3900, supportsLifecycle: true }] : [];
  const core: VoiceStudioCore = {
    listProjectPorts: async () => ({ workloads }),
    configureProjectPort: async (input) => { calls.push(`configure ${input.preferredPort} ${input.launchCommand.args.join(' ')}`); workloads.push({ id: 'vs1', label: input.label, folder: input.folder, assignedPort: input.preferredPort, supportsLifecycle: true }); return { id: 'vs1', label: input.label, assignedPort: input.preferredPort }; },
    startProjectPort: async (id) => { calls.push(`start ${id}`); return opts.startOk === false ? { started: false, reason: 'spawn failed' } : { started: true }; },
    restartProjectPort: async (id) => { calls.push(`restart ${id}`); return { restarted: true }; },
  };
  return { core, calls };
}

function service(core: VoiceStudioCore | null, healthy: () => boolean) {
  let t = 0;
  return new VoiceStudioService({
    config: () => voiceStudioConfigFromEnv({}, null),
    probe: async () => healthy(),
    core: () => core,
    env: {},
    exists,
    timeoutMs: 10_000,
    sleep: async (ms) => { t += ms; },
  });
}

describe('Build 291: Pandesh starts Voice Studio when speech needs it', () => {
  it('already answering: nothing is started', async () => {
    const { core, calls } = fakeCore({ registered: true });
    const s = service(core, () => true);
    expect(await s.ensure('test')).toEqual({ ok: true, started: false });
    expect(calls).toEqual([]);
    expect(s.getStatus().state).toBe('ready');
  });

  it('down and registered: Core starts it, then it answers', async () => {
    const { core, calls } = fakeCore({ registered: true });
    let up = false;
    const s = service({ ...core, startProjectPort: async (id) => { up = true; return core.startProjectPort(id); } }, () => up);
    expect(await s.ensure('test')).toEqual({ ok: true, started: true });
    expect(calls).toEqual(['start vs1']);
    expect(s.getStatus().detail).toContain('Pandesh started it');
  });

  it('down and not registered: nothing runs, and the owner is told the one click that fixes it', async () => {
    const { core, calls } = fakeCore({ registered: false });
    const s = service(core, () => false);
    const r = await s.ensure('test');
    expect(r.ok).toBe(false);
    expect(calls).toEqual([]);
    expect(s.getStatus().state).toBe('not_registered');
    expect(s.getStatus().detail).toContain('Let Pandesh start Voice Studio');
  });

  it('started but never answers: says so after the timeout', async () => {
    const { core } = fakeCore({ registered: true });
    const s = service(core, () => false);
    const r = await s.ensure('test');
    expect(r.ok).toBe(false);
    expect(s.getStatus().state).toBe('failed');
  });

  it('two replies at once start it once', async () => {
    const { core, calls } = fakeCore({ registered: true });
    let up = false;
    const s = service({ ...core, startProjectPort: async (id) => { up = true; return core.startProjectPort(id); } }, () => up);
    await Promise.all([s.ensure('a'), s.ensure('b')]);
    expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
  });

  it('the one-click setup registers the detected folder with a foreground launcher on its port', async () => {
    const { core, calls } = fakeCore({ registered: false });
    const s = service(core, () => true);
    const status = await s.register();
    expect(status.registeredId).toBe('vs1');
    expect(calls[0]).toContain('configure 3900');
    expect(calls[0]).toContain('start-voicestudio.ps1 -Foreground');
  });

  it('restart asks Core to restart the registered service, then waits until it answers', async () => {
    const { core, calls } = fakeCore({ registered: true });
    const s = service(core, () => true);
    const status = await s.restart();
    expect(calls).toEqual(['restart vs1']);
    expect(status.state).toBe('ready');
  });

  it('helpers: launcher, port, home detection', () => {
    expect(voiceStudioLaunchCommand(HOME).args).toContain('-Foreground');
    expect(portOf('http://127.0.0.1:3900')).toBe(3900);
    expect(detectVoiceStudioHome({}, exists)).toBe(HOME);
    expect(detectVoiceStudioHome({}, () => false)).toBeNull();
    // Another user's own folder, named by the setting, on a PC without the developer layout.
    const custom = 'F:\\Tools\\VS';
    expect(detectVoiceStudioHome({ PANDESH_VOICESTUDIO_HOME: custom }, (p) => p === path.join(custom, 'start-voicestudio.ps1'), [])).toBe(custom);
  });
});

describe('Build 291: Kokoro and voice preferences', () => {
  it('voice ids and blends are accepted; anything else is the default voice', () => {
    expect(parseKokoroVoice('bm_george')).toBe('bm_george');
    expect(parseKokoroVoice('bm_lewis:0.6,bm_george:0.4')).toBe('bm_lewis:0.6,bm_george:0.4');
    expect(parseKokoroVoice('rm -rf /')).toBe('bm_lewis');
    expect(parseKokoroVoice(undefined)).toBe('bm_lewis');
  });

  it('probe names the missing file', () => {
    const p = kokoroPaths(os.tmpdir(), { PANDESH_KOKORO_MODEL: 'Z:/nope/kokoro.onnx' }, () => true);
    expect(probeKokoro(p, (f) => f !== 'Z:/nope/kokoro.onnx').blocker).toContain('Kokoro model is missing');
    expect(probeKokoro(p, () => true)).toEqual({ ready: true, blocker: '' });
  });

  it('engine, rate and Kokoro voice persist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-291-'));
    try {
      expect(readHostPreferences(dir).speechRate).toBe(1);
      writeHostPreferences(dir, { ttsEngine: parseTtsEngine('kokoro'), kokoroVoice: 'bm_fable', speechRate: parseSpeechRate(1.5) });
      const p = readHostPreferences(dir);
      expect(p.ttsEngine).toBe('kokoro');
      expect(p.kokoroVoice).toBe('bm_fable');
      expect(p.speechRate).toBe(1.2);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('Voice Studio gets the speaking rate only when it is not normal', () => {
    const c = voiceStudioConfigFromEnv({}, null);
    expect(voiceStudioSpeechBody({ ...c, speed: 1 }, 'Hi.').speed).toBeUndefined();
    expect(voiceStudioSpeechBody({ ...c, speed: 1.1 }, 'Hi.').speed).toBe(1.1);
  });

  it('Settings words', () => {
    expect(kokoroVoiceLabel('bm_lewis')).toBe('Lewis (British male)');
    expect(kokoroVoiceLabel('bm_lewis:0.6,bm_george:0.4')).toBe('Lewis + George (blend)');
    const base = { voiceStudioVoice: null, voiceStudioReachable: null, voiceStudioUrl: 'http://127.0.0.1:3900', lastSpokenEngine: null };
    expect(voiceSummary({ ...base, engine: 'kokoro', kokoroVoice: 'bm_george', kokoroBlocker: '' }).engine).toBe('Kokoro (on the processor)');
    const vs = voiceSummary({ ...base, engine: 'voicestudio', voiceStudioService: { state: 'not_registered', detail: 'Click it.', registered: false, home: HOME } });
    expect(vs.tone).toBe('warn');
    expect(vs.status).toBe('Click it.');
  });
});

describe('Build 291: spoken commands', () => {
  it('start and restart Voice Studio', () => {
    expect(parseJarvisCommand('Restart Voice Studio')).toEqual({ kind: 'restart_voice_studio', restart: true });
    expect(parseJarvisCommand('Hey Jarvis, open voice studio.')).toEqual({ kind: 'restart_voice_studio', restart: false });
    expect(parseJarvisCommand('start voicestudio please')).toEqual({ kind: 'restart_voice_studio', restart: false });
    expect(parseJarvisCommand('open voice studio and make a new voice')).toBeNull();
  });
  it('Kokoro voices by name go through switch_voice', () => {
    expect(parseJarvisCommand('switch your voice to Lewis')).toEqual({ kind: 'switch_voice', voice: 'lewis' });
  });
});
