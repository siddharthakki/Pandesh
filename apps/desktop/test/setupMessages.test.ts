import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { modelMissingMessage, noEngineMessage, noModelMessage, noVisionModelMessage } from '../src/host/setupMessages';
import { readHostPreferences, writeHostPreferences } from '../src/host/desktopHostPreferences';
import * as os from 'node:os';

describe('send-time setup messages', () => {
  const all = [noEngineMessage('http://127.0.0.1:11434'), noModelMessage(), modelMissingMessage('qwen3:4b'), noVisionModelMessage()];
  it('are engine-neutral: no command to type, no engine named', () => {
    for (const m of all) { expect(m).not.toMatch(/ollama|pull|llama-swap|lm studio/i); expect(m).toMatch(/Set up Pandesh again/); }
  });
  it('say what is missing: an engine that is not running versus no model', () => {
    expect(all[0]).toMatch(/No model engine is running/);
    expect(all[0]).toContain('http://127.0.0.1:11434');
    expect(all[1]).toMatch(/running but has no chat model/);
    expect(all[2]).toContain("'qwen3:4b'");
  });
  it('desktopSession no longer tells people to ollama pull at send time', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/host/desktopSession.ts'), 'utf8');
    expect(src).not.toMatch(/ollama pull/);
    expect(src).not.toMatch(/Start Ollama, then send again/);
  });
});

describe('setupCompletedAt preference', () => {
  it('defaults to null, is stored, and can be cleared for "Set up Pandesh again"', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-setup-pref-'));
    try {
      expect(readHostPreferences(dir).setupCompletedAt).toBeNull();
      const at = '2026-12-14T10:00:00.000Z';
      writeHostPreferences(dir, { setupCompletedAt: at });
      expect(readHostPreferences(dir).setupCompletedAt).toBe(at);
      writeHostPreferences(dir, { setupCompletedAt: null });
      expect(readHostPreferences(dir).setupCompletedAt).toBeNull();
      fs.writeFileSync(path.join(dir, 'host-preferences.json'), JSON.stringify({ setupCompletedAt: 'not a date' }));
      expect(readHostPreferences(dir).setupCompletedAt).toBeNull();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
