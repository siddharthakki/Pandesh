import { describe, expect, it } from 'vitest';
import { modelQueryTokens, parseJarvisCommand, resolveModelQuery, resolveVoiceName } from '../src/host/jarvisCommands';

const INSTALLED = ['gemma4:26b', 'gemma4:12b', 'gemma4:12b-it-qat', 'qwen3:14b', 'qwen3-coder:30b', 'llama3.2:3b'];

describe('Build 260 Jarvis commands', () => {
  it('model switches (spoken and typed)', () => {
    expect(parseJarvisCommand('Switch to your local brain.')).toEqual({ kind: 'switch_model', target: 'local' });
    expect(parseJarvisCommand('Hey Jarvis, switch to your local brain')).toEqual({ kind: 'switch_model', target: 'local' });
    expect(parseJarvisCommand('switch back to the local model please')).toEqual({ kind: 'switch_model', target: 'local' });
    expect(parseJarvisCommand('Switch to Qwen')).toEqual({ kind: 'switch_model', target: 'named', query: 'qwen' });
    for (const said of ['Switch thr model to muse glimmer', 'switch the modle to muse glimmer', 'change to muse glimmer', 'use the model muse glimmer', 'wechsle das Modell zu muse glimmer']) expect(parseJarvisCommand(said), said).toEqual({ kind: 'switch_model', target: 'named', query: 'muse glimmer' });
    expect(parseJarvisCommand('take the model of my house to the printer')).toBeNull();
    expect(parseJarvisCommand('switch to Gemma 12B!')).toEqual({ kind: 'switch_model', target: 'named', query: 'gemma 12b' });
    expect(parseJarvisCommand('could you change your brain to llama')).toEqual({ kind: 'switch_model', target: 'named', query: 'llama' });
    expect(parseJarvisCommand('switch to the qwen model')).toEqual({ kind: 'switch_model', target: 'named', query: 'qwen' });
  });

  it('voice switches', () => {
    expect(parseJarvisCommand('Switch your voice to Butler')).toEqual({ kind: 'switch_voice', voice: 'butler' });
    expect(parseJarvisCommand('change your voice to the Alfred voice')).toEqual({ kind: 'switch_voice', voice: 'alfred' });
    expect(parseJarvisCommand('use the Alfred voice')).toEqual({ kind: 'switch_voice', voice: 'alfred' });
    expect(parseJarvisCommand('Use your normal voice.')).toEqual({ kind: 'normal_voice' });
    expect(parseJarvisCommand('go back to your default voice')).toEqual({ kind: 'normal_voice' });
    expect(parseJarvisCommand('switch your voice to normal')).toEqual({ kind: 'normal_voice' });
  });

  it('persona on and off', () => {
    expect(parseJarvisCommand('Turn on Jarvis mode')).toEqual({ kind: 'persona', on: true });
    expect(parseJarvisCommand('enable butler mode')).toEqual({ kind: 'persona', on: true });
    expect(parseJarvisCommand('Jarvis mode on')).toEqual({ kind: 'persona', on: true });
    expect(parseJarvisCommand('turn off jarvis mode')).toEqual({ kind: 'persona', on: false });
    expect(parseJarvisCommand('stop being Jarvis')).toEqual({ kind: 'persona', on: false });
  });

  it('ordinary requests are never taken as commands', () => {
    for (const text of [
      'switch to dark mode',
      'switch to the next tab in Chrome',
      'go to settings',
      'can you use a deeper voice in the video script',
      'what voice do you use?',
      'switch to Qwen and then write me a poem about the sea and summarize my inbox for today please',
      'tell me about Jarvis mode in Iron Man',
      'how do I switch to the local model in Ollama?',
      'remember that I like the Qwen model',
    ]) expect(parseJarvisCommand(text), text).toBeNull();
  });

  it('resolves spoken model names against what is installed', () => {
    expect(modelQueryTokens('gemma twelve b')).toEqual(['gemma', '12b']);
    expect(modelQueryTokens('Gemma 12 B')).toEqual(['gemma', '12b']);
    expect(modelQueryTokens('gemma twenty six b')).toEqual(['gemma', '26b']);
    expect(resolveModelQuery('gemma 12b', INSTALLED)).toBe('gemma4:12b');
    expect(resolveModelQuery('gemma twenty six b', INSTALLED)).toBe('gemma4:26b');
    expect(resolveModelQuery('qwen', INSTALLED)).toBe('qwen3:14b');
    expect(resolveModelQuery('qwen coder', INSTALLED)).toBe('qwen3-coder:30b');
    expect(resolveModelQuery('mistral', INSTALLED)).toBeNull();
  });

  it('resolves voice names exactly, then by a unique prefix', () => {
    const voices = ['Butler', 'Narrator Warm', 'Narrator Deep'];
    expect(resolveVoiceName('butler', voices)).toBe('Butler');
    expect(resolveVoiceName('narrator warm', voices)).toBe('Narrator Warm');
    expect(resolveVoiceName('narrator', voices)).toBeNull();
    expect(resolveVoiceName('deep', voices)).toBe('Narrator Deep');
    expect(resolveVoiceName('alfred', voices)).toBeNull();
  });
});
