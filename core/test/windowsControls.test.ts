import { describe, expect, it } from 'vitest';
import { createWindowsControlsCapabilityAdapter, firstYouTubeResult, ownMediaBrowser, windowsControlsHost, type AudioState, type BrightnessState, type WindowsControlsHost } from '../runtime/windowsControls';
import { groupsForText } from '../runtime/chatToolSelection';
import * as os from 'node:os';

function fakeHost(over: Partial<{ volume: number; mute: boolean; brightness: number | null; playsAfterOpen: boolean; playsAfterKey: boolean; baseline: AudioState['sessions'] }> = {}) {
  const s = { volume: over.volume ?? 0.3, mute: over.mute ?? false, brightness: over.brightness === undefined ? 40 : over.brightness, opened: [] as string[], keys: [] as string[], playing: false };
  const sessions = () => [...(over.baseline ?? []), ...(s.playing ? [{ pid: 4242, name: 'chrome', peak: 0.2, state: 1 }] : [])];
  const host: WindowsControlsHost = {
    audio: (cmd, value = 0) => {
      if (cmd === 'set') s.volume = value;
      if (cmd === 'mute') s.mute = true;
      if (cmd === 'unmute') s.mute = false;
      return { volume: s.volume, mute: s.mute, ...(cmd === 'peaks' ? { masterPeak: s.playing ? 0.2 : 0, sessions: sessions() } : {}) };
    },
    brightness: (cmd, value = 0): BrightnessState => {
      if (s.brightness == null) return { via: 'none', monitors: [] };
      if (cmd === 'set') s.brightness = value;
      return { via: 'ddc', monitors: [{ name: 'Generic PnP Monitor', brightness: s.brightness, ok: true }] };
    },
    mediaKey: (k) => { s.keys.push(k); if (over.playsAfterKey) s.playing = true; },
    open: (t) => { s.opened.push(t); if (over.playsAfterOpen) s.playing = true; },
    findFirstYouTube: async (q) => ({ id: 'abcdefghijk', title: `first for ${q}` }),
    sleep: async () => undefined,
  };
  return { s, adapter: createWindowsControlsCapabilityAdapter({ dataDir: os.tmpdir(), host, platform: 'win32' }) };
}
const call = (adapter: ReturnType<typeof fakeHost>['adapter'], name: string, args: Record<string, unknown>) => adapter.run({ name, arguments: args }, { cwd: os.tmpdir() } as never);

describe('windows controls', () => {
  it('volume: up a bit, to 20%, mute and unmute, each read back', async () => {
    const { s, adapter } = fakeHost({ volume: 0.3 });
    let r = await call(adapter, 'windows_volume', { action: 'up' });
    expect(r.status).toBe('succeeded'); expect(Math.round(s.volume * 100)).toBe(40); expect(r.verification?.coversObjective).toBe(true);
    r = await call(adapter, 'windows_volume', { action: 'set', level: 20 });
    expect(Math.round(s.volume * 100)).toBe(20); expect(r.output).toContain('40% -> 20%');
    r = await call(adapter, 'windows_volume', { action: 'set', level: 0.5 });
    expect(Math.round(s.volume * 100)).toBe(50);
    r = await call(adapter, 'windows_volume', { action: 'mute' }); expect(s.mute).toBe(true); expect(r.verification?.coversObjective).toBe(true);
    r = await call(adapter, 'windows_volume', { action: 'unmute' }); expect(s.mute).toBe(false);
  });
  it('turning up a muted PC unmutes it', async () => {
    const { s, adapter } = fakeHost({ volume: 0.1, mute: true });
    await call(adapter, 'windows_volume', { action: 'up', step: 10 });
    expect(s.mute).toBe(false); expect(Math.round(s.volume * 100)).toBe(20);
  });
  it('brightness: set and up, read back; a PC without control says so', async () => {
    const { s, adapter } = fakeHost({ brightness: 40 });
    let r = await call(adapter, 'windows_brightness', { action: 'set', level: 50 });
    expect(s.brightness).toBe(50); expect(r.verification?.coversObjective).toBe(true);
    r = await call(adapter, 'windows_brightness', { action: 'up' }); expect(s.brightness).toBe(70);
    const none = fakeHost({ brightness: null });
    r = await call(none.adapter, 'windows_brightness', { action: 'up' });
    expect(r.status).toBe('failed'); expect(r.resultCategory).toBe('brightness_unavailable');
  });
  it('play_media: the first YouTube result opens; done only when new sound is heard', async () => {
    const { s, adapter } = fakeHost({ playsAfterOpen: true });
    const r = await call(adapter, 'play_media', { query: 'relaxing rain sounds' });
    expect(s.opened).toEqual(['https://www.youtube.com/watch?v=abcdefghijk']);
    expect(r.resultCategory).toBe('media_playing'); expect(r.verification?.coversObjective).toBe(true); expect(r.output).toContain('chrome');
  });
  it('play_media: a silent tab gets one play key when nothing else plays; still silent = not done', async () => {
    const nudged = fakeHost({ playsAfterKey: true });
    let r = await call(nudged.adapter, 'play_media', { query: 'lofi' });
    expect(nudged.s.keys).toEqual(['play_pause']); expect(r.resultCategory).toBe('media_playing');
    const silent = fakeHost({});
    r = await call(silent.adapter, 'play_media', { query: 'lofi' });
    expect(r.resultCategory).toBe('media_opened_silent'); expect(r.verification?.coversObjective).toBe(false);
    // Build 326: a failed check is never reported as ok (the action itself stays "succeeded": it was done, not as asked).
    expect(r.verification?.ok).toBe(false); expect(r.status).toBe('succeeded');
    const busy = fakeHost({ baseline: [{ pid: 7, name: 'spotify', peak: 0.3, state: 1 }] });
    await call(busy.adapter, 'play_media', { query: 'lofi' });
    expect(busy.s.keys).toEqual([]);
  });
  it('play_media refuses a file that is not music or video', async () => {
    const { s, adapter } = fakeHost({});
    const r = await call(adapter, 'play_media', { file: 'C:\\Windows\\System32\\calc.exe' });
    expect(r.status).toBe('failed'); expect(s.opened).toEqual([]);
  });
  it('reads the first video of a results page, skipping ads', () => {
    const html = 'x"adSlotRenderer":{"videoId":"ZZZZZZZZZZZ"} y"videoRenderer":{"videoId":"dQw4w9WgXcQ","thumbnail":{},"title":{"runs":[{"text":"Rain \\u0026 thunder"}]}}';
    expect(firstYouTubeResult(html)).toEqual({ id: 'dQw4w9WgXcQ', title: 'Rain & thunder' });
    expect(firstYouTubeResult('nothing')).toBeNull();
  });
  it('chat offers the controls group for the live-acceptance wording', () => {
    for (const t of ['Turn the volume up a bit.', 'Turn the volume down to 20%.', 'Mute the volume.', 'Unmute the volume.', 'Make the screen brighter.', 'Turn the screen brightness to 50%.', 'Play some music.', 'Play a video.', 'Search YouTube for "relaxing rain sounds" and play the first video.', 'pause the music', 'next song'])
      expect(groupsForText(t).has('controls'), t).toBe(true);
    for (const t of ['write a report about sound design', 'play chess with me', 'what is the volume of a sphere?']) expect(groupsForText(t).has('controls'), t).toBe(t.includes('volume'));
  });
  it.runIf(process.platform === 'win32' && process.env.PANDESH_LIVE_WINDOWS === '1')('live: volume set and restored exactly; brightness read', () => {
    const host = windowsControlsHost(os.tmpdir());
    const orig = host.audio('get');
    try {
      const target = orig.volume > 0.5 ? 0.25 : 0.35;
      const a = host.audio('set', target);
      expect(Math.abs(a.volume - target)).toBeLessThan(0.011);
      const p = host.audio('peaks', 0, 1);
      expect(Array.isArray(p.sessions)).toBe(true);
    } finally {
      host.audio('set', orig.volume); if (orig.mute) host.audio('mute'); else host.audio('unmute');
    }
    const back = host.audio('get');
    expect(Math.abs(back.volume - orig.volume)).toBeLessThan(0.006); expect(back.mute).toBe(orig.mute);
    const b = host.brightness('get');
    expect(['ddc', 'wmi', 'none']).toContain(b.via);
  });
});

// Owner directive 2026-12-15 (CU-5): a web video never opens in the user's default browser, tabs or logins.
describe('CU-5: web media opens only in a browser of Pandesh', () => {
  it('uses Chrome or Edge on a profile in the data folder, and nothing when neither is installed', () => {
    const chrome = ownMediaBrowser('D:\\data', (p) => p.endsWith('chrome.exe'));
    expect(chrome?.exe).toMatch(/chrome\.exe$/);
    expect(chrome?.args[0]).toBe('--user-data-dir=D:\\data\\media-browser-profile');
    const edge = ownMediaBrowser('D:\\data', (p) => p.endsWith('msedge.exe'));
    expect(edge?.exe).toMatch(/msedge\.exe$/);
    expect(edge?.args[0]).toMatch(/media-browser-profile$/);
    expect(ownMediaBrowser('D:\\data', () => false)).toBeNull();
  });
});
