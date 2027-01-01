import { describe, expect, it } from 'vitest';
import { calledPandesh } from '../src/host/phoneWake';
import { browser, mockSession, pair, startServer } from './mobileTestKit';
void browser;
describe('"Hey Pandesh" near the phone', () => {
  it('is heard in the ways a recogniser writes the name', () => {
    for (const s of ['Hey Pandesh', 'hey, pandesh.', 'Hey Pandash, what is the weather?', 'Hi Pandish', 'Hey Bandesh!', 'Hallo Pandesch', 'Okay Pandes', 'Hey Pan dash'.replace(' dash', 'dash'), 'Hey Panda', 'Hey Jarvis', '- Hey, Pendish']) expect([s, calledPandesh(s)]).toEqual([s, true]);
  });
  it('is not heard in other talk, nor when the name is only mentioned', () => {
    for (const s of ['', 'Hey', 'Hey Anna', 'I told Pandesh to do it', 'Pandesh is great', 'Hey, can you pass the salt?', 'Hey pancake', 'Hey, a bandage please', 'Hi Ben', 'They panned it', 'Hallo Bahnhof', 'So I said hey Pandesh']) expect([s, calledPandesh(s)]).toEqual([s, false]);
  });
  it('answers yes or no, one at a time, and tells nothing of what was said; only a paired phone may ask', async () => {
    const dirs: string[] = []; let hold: (() => void) | null = null; let text = 'Hey Pandesh, my bank';
    const { server, base, logs } = await startServer(dirs, { session: mockSession({ transcribeUtteranceWavBase64: async () => { if (hold === null) await new Promise<void>((r) => { hold = r; }); return { transcript: text, engine: 'w' }; } }) });
    try {
      const wav = Buffer.concat([Buffer.from('RIFF0000WAVE'), Buffer.alloc(200)]); const headers = { cookie: (await pair(base, server.getPairingInfo().code)).cookie, 'Content-Type': 'audio/wav' };
      const ask = async () => (await fetch(base + '/api/voice/wake', { method: 'POST', headers, body: wav })).text();
      const first = ask(); await new Promise((r) => setTimeout(r, 60)); expect(await ask()).toBe('{"ok":true,"heard":false}'); hold!(); expect(await first).toBe('{"ok":true,"heard":true}');
      text = 'the weather'; expect(await ask()).toBe('{"ok":true,"heard":false}'); expect(logs.join()).not.toContain('bank');
      expect((await fetch(base + '/api/voice/wake', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav })).status).toBe(401); expect((await fetch(base + '/api/voice/wake', { method: 'POST', headers, body: Buffer.alloc(200_000) })).status).toBe(413);
    } finally { server.stop(); }
  });
});
