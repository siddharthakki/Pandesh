import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { coreDetailWithModelNote, modelMissingMessage, noEngineMessage, noModelMessage, noVisionModelMessage } from '../src/host/setupMessages';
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

describe('a model-engine note never replaces why Core is down (production 2026-12-16)', () => {
  const launcher = 'Core process stopped while starting (exit code 1). Check the Core log if available.';
  it('keeps the launcher\'s recorded reason while Core is not connected, whatever the engine probe says', () => {
    for (const state of ['starting', 'start_failed', 'unavailable', 'disconnected', 'database_failed']) {
      expect(coreDetailWithModelNote(state, launcher, noEngineMessage('http://127.0.0.1:11434'))).toBe(launcher);
    }
    expect(coreDetailWithModelNote('start_failed', undefined, noEngineMessage('x'))).toBeUndefined();
  });
  it('lets the note show once Core is connected, and the host routes both writers through it', () => {
    expect(coreDetailWithModelNote('connected', undefined, noEngineMessage('x'))).toMatch(/No model engine is running/);
    const src = fs.readFileSync(path.join(__dirname, '../src/host/desktopSession.ts'), 'utf8');
    expect(src).toContain('coreDetailWithModelNote(this.coreState, this.coreDetail, detail)');
    expect(src).toMatch(/this\.coreDetail = coreDetailWithModelNote\(this\.coreState, this\.coreDetail, this\.modelServerReachable/);
    // No other write puts a model-engine message into coreDetail.
    expect(src).not.toMatch(/this\.coreDetail = this\.modelServerReachable/);
    expect(src).not.toMatch(/this\.coreDetail = detail;/);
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

import { isNewProfile, migrationStamp, shouldMigrateSetup } from '../src/host/setupProfile';

describe('setup wizard profile decisions', () => {
  it('a profile is new only with no saved model choice and no conversation', () => {
    expect(isNewProfile({ selectedModelAtStart: null, conversationCount: 0 })).toBe(true);
    expect(isNewProfile({ selectedModelAtStart: 'qwen3:4b', conversationCount: 0 })).toBe(false);
    expect(isNewProfile({ selectedModelAtStart: null, conversationCount: 3 })).toBe(false);
  });

  it('existing profile + usable model + no record: migrated once, a second start writes nothing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-setup-mig-'));
    try {
      const start = () => {
        const cur = readHostPreferences(dir).setupCompletedAt;
        if (shouldMigrateSetup({ modelUsable: true, setupCompletedAt: cur, newProfile: false })) writeHostPreferences(dir, { setupCompletedAt: migrationStamp() });
        return readHostPreferences(dir).setupCompletedAt;
      };
      const first = start();
      expect(first).toMatch(/^migrated:\d{4}-\d\d-\d\dT/);
      const mtime = fs.statSync(path.join(dir, 'host-preferences.json')).mtimeMs;
      expect(start()).toBe(first);
      expect(fs.statSync(path.join(dir, 'host-preferences.json')).mtimeMs).toBe(mtime);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('never migrates a new profile, an unusable model or an existing record', () => {
    expect(shouldMigrateSetup({ modelUsable: true, setupCompletedAt: null, newProfile: true })).toBe(false);
    expect(shouldMigrateSetup({ modelUsable: false, setupCompletedAt: null, newProfile: false })).toBe(false);
    expect(shouldMigrateSetup({ modelUsable: true, setupCompletedAt: 'migrated:2026-12-14T00:00:00.000Z', newProfile: false })).toBe(false);
  });
});
