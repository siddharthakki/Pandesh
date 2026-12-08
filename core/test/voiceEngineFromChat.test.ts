/**
 * Build 304: "switch the voice engine to piper" from chat. Live acceptance failed in every run: no tool existed and the
 * model said it has no voice. The engine is the desktop's own preference file; only its one field changes.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentVoiceEngine, parseVoiceEngineName, setVoiceEngine, VOICE_ENGINES } from '../platform/hostVoicePreference';
import { groupsForText, NATIVE_GROUP } from '../runtime/chatToolSelection';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-voice-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const file = () => path.join(dir, 'host-preferences.json');

describe('voice engine from chat', () => {
  it('the tool is offered for voice-engine wording, not for an ordinary question', () => {
    expect(NATIVE_GROUP.set_voice_engine).toBe('voice');
    for (const ask of ['Switch the voice engine to piper and read a one-second test line so I can hear it.', 'use kokoro for speaking', 'change your voice to Voice Studio', 'which TTS are you using?']) expect(groupsForText(ask).has('voice'), ask).toBe(true);
    for (const ask of ['What is 4 plus 4?', 'Summarise this file']) expect(groupsForText(ask).has('voice'), ask).toBe(false);
  });

  it('knows the desktop\'s engines and their spoken names, and nothing else', () => {
    expect([...VOICE_ENGINES].sort()).toEqual(['kokoro', 'piper', 'pocket', 'voicestudio']);
    expect(parseVoiceEngineName('Piper')).toBe('piper');
    expect(parseVoiceEngineName(' voice studio ')).toBe('voicestudio');
    expect(parseVoiceEngineName('pocket tts')).toBe('pocket');
    expect(parseVoiceEngineName('elevenlabs')).toBeNull();
    expect(parseVoiceEngineName(undefined)).toBeNull();
  });

  it('changes only the engine, keeps every other preference, and reads the file back', () => {
    fs.writeFileSync(file(), JSON.stringify({ openAtLogin: true, wakeEnabled: true, ttsEngine: 'kokoro', kokoroVoice: 'af_heart', replyPersona: 'butler', somethingNewer: { kept: 1 } }));
    expect(currentVoiceEngine(dir)).toBe('kokoro');
    expect(setVoiceEngine(dir, 'piper')).toEqual({ before: 'kokoro', after: 'piper', changed: true });
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ openAtLogin: true, wakeEnabled: true, ttsEngine: 'piper', kokoroVoice: 'af_heart', replyPersona: 'butler', somethingNewer: { kept: 1 } });
    expect(setVoiceEngine(dir, 'piper')).toEqual({ before: 'piper', after: 'piper', changed: false });
    expect(fs.readdirSync(dir)).toEqual(['host-preferences.json']); // no temporary file left behind
  });

  it('a profile without the file starts from the desktop\'s default and gets the file', () => {
    expect(currentVoiceEngine(dir)).toBe('piper');
    expect(setVoiceEngine(dir, 'pocket')).toEqual({ before: 'piper', after: 'pocket', changed: true });
    expect(JSON.parse(fs.readFileSync(file(), 'utf8'))).toEqual({ ttsEngine: 'pocket' });
  });
});
