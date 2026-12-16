/**
 * Build 326 (audit 2026-12-16, defect 6): "Lost the connection to the local model server (Ollama)" is said only for a real
 * connection failure. Any other error means the server answered with an error, and the reason shown is a short class,
 * never the raw server text.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describeOllamaCallFailure } from '../runtime/piOllamaNativeFetch';

describe('describeOllamaCallFailure', () => {
  it.each([
    'read ECONNRESET',
    'connect ECONNREFUSED 127.0.0.1:11434',
    'fetch failed',
    'other side closed',
  ])('%s is a connection failure', (error) => {
    expect(describeOllamaCallFailure(error).kind).toBe('connection');
  });

  it('the model runner ending is an error from the server; only undici\'s bare "terminated" is a lost connection', () => {
    expect(describeOllamaCallFailure('llama-server process has terminated: exit status 1').kind).toBe('server_error');
    expect(describeOllamaCallFailure('terminated').kind).toBe('connection');
  });

  it('a model-not-found answer is an error from the server, not a lost connection', () => {
    const r = describeOllamaCallFailure('model "qwen9:1b" not found, try pulling it first');
    expect(r).toEqual({ kind: 'server_error', reason: 'the model was not found' });
  });

  it('an HTTP status is shown as a status, and raw text, paths and log lines are not repeated', () => {
    const r = describeOllamaCallFailure('Ollama returned HTTP 500: C:\\Users\\someone\\AppData\\Local\\Ollama\\server.log line 42 panic');
    expect(r.kind).toBe('server_error');
    expect(r.reason).toBe('HTTP 500');
    expect(r.reason).not.toMatch(/Users|server\.log|panic/);
    expect(describeOllamaCallFailure(undefined)).toEqual({ kind: 'server_error', reason: 'no further detail is shown' });
  });

  it('the turn uses it: the "Lost the connection" wording sits only behind the connection kind', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'piAgentEngine.ts'), 'utf8');
    expect(src).toContain("failure.kind === 'connection'");
    expect(src).toContain('returned an error before a reply was generated (${failure.reason})');
  });
});
