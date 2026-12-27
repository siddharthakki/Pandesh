/** What is remembered reaches the model when it matters, whatever the wording, and can be forgotten from any chat. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { appendMessage, createConversation } from '../domain/conversations';
import { getMemoryFact, rememberMemory } from '../domain/memory';
import { buildPersonalContextSection } from '../domain/personalContext';
import { createMemoryCapabilityAdapter } from '../runtime/memoryCapability';
import { createPiHarness, type PiHarness } from './support/piHarness';

let dir: string; let db: CoreDatabase; let h: PiHarness | null = null;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-')); db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); });
afterEach(async () => { await h?.close(); h = null; db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const save = (to: CoreDatabase, value: string, subject = 'user') => {
  const c = createConversation(to, { mode: 'baat_kar', actor: 'user', title: 'earlier' });
  const m = appendMessage(to, c.id, { role: 'user', content: value, actor: 'user' });
  return rememberMemory(to, { memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject, predicate: 'preference_or_fact', value, sensitivity: 'internal', sourceConversationId: c.id, sourceMessageId: m.id, actor: 'user' }).memory;
};
const shown = (message: string, localModel = true) => buildPersonalContextSection(db, { message, localModel }).section;

describe('memory reaches the model', () => {
  // First: the engine reads the model's address when it is loaded.
  it('a fact from another chat can be forgotten here, by its id', async () => {
    let real = createMemoryCapabilityAdapter({ db });
    const memory = new Proxy({} as typeof real, { get: (_t, p) => { const v = (real as unknown as Record<PropertyKey, unknown>)[p]; return typeof v === 'function' ? v.bind(real) : v; } });
    let step = 0; let id = '';
    const calls = [() => ({ tool: { name: 'memory_remember', args: { subject: 'car', predicate: 'model', value: 'The car is a blue Fiat.' } } }), () => ({ text: 'Saved.' }), () => ({ tool: { name: 'memory_forget', args: { memoryId: id } } }), () => ({ text: 'Forgotten.' })];
    h = await createPiHarness({ capabilities: [memory], script: () => (calls[step++] ?? (() => ({ text: 'ok' })))() });
    real = createMemoryCapabilityAdapter({ db: h.db });
    await h.run('my car is a blue Fiat, please keep that in mind for later');
    id = h.db.get<{ id: string }>("SELECT id FROM memory_facts WHERE state = 'active'")!.id;
    const first = await h.run('forget everything about my car');
    expect(first.reply).not.toMatch(/another conversation/);
    expect(getMemoryFact(h.db, id).state).toBe('forgotten');
  });
  it('an allergy comes up with the person or with food, first and marked, although nobody says "my"', () => {
    save(db, 'my brother Milo is allergic to walnuts'); save(db, 'The car is a blue Fiat.', 'car');
    for (const ask of ['milo comes for dinner on sunday. suggest one dessert, short', 'suggest a cake recipe', 'Was für ein Kuchen passt am Sonntag?', 'a birthday present for Milo']) {
      expect(shown(ask), ask).toMatch(/KEEP TO THIS WITHOUT BEING ASKED[^\n]*\n- \(!\) user[^:]*: my brother Milo is allergic to walnuts/);
    }
    expect(shown('what should I cook?')).toMatch(/\(!\) user[^:]*: my brother Milo/);
    expect(shown('what is my car?')).not.toContain('(!)');
  });
  it('another fact comes up with its name or two of its words; a message about nothing of it stays clean', () => {
    save(db, 'my brother Milo is allergic to walnuts'); save(db, 'The car is a blue Fiat.', 'car');
    expect(shown('is a fiat good in the snow?')).toMatch(/blue Fiat/);
    for (const ask of ['compare a train and a bus for a 300 km trip', 'What is 12 percent of 250?', 'list the files here']) expect(shown(ask), ask).toBe('');
    expect(shown('milo comes for dinner', false)).not.toContain('walnuts');
  });
  it('what the person cannot eat goes along quietly, since no list knows every dish; how they want things goes along too', () => {
    save(db, 'my brother Milo is allergic to walnuts'); save(db, 'Cannot eat mushrooms.', 'mushrooms'); save(db, 'Always wants distances in miles.', 'distances');
    const text = shown('any idea for a quick risotto?');
    expect(text).toMatch(/- distances: Always wants distances in miles\.\n- only for food, drink or medicine[^\n]*Cannot eat mushrooms/);
    expect(text).not.toMatch(/walnuts|KEEP TO THIS/);
    expect(shown('any idea for a quick risotto?', false)).toBe('');
  });
  it('two facts in one breath are two saved facts, and that is not "partly done"', async () => {
    let real = createMemoryCapabilityAdapter({ db });
    const memory = new Proxy({} as typeof real, { get: (_t, p) => { const v = (real as unknown as Record<PropertyKey, unknown>)[p]; return typeof v === 'function' ? v.bind(real) : v; } });
    let step = 0; const values = ['My brother Milo is allergic to walnuts.', 'I like my reports formatted as a table.'];
    h = await createPiHarness({ capabilities: [memory], script: () => { const value = values[step++]; return value ? { tool: { name: 'memory_remember', args: { subject: 'user', predicate: `fact_${step}`, value } } } : { text: 'Both are remembered.' }; } });
    real = createMemoryCapabilityAdapter({ db: h.db });
    const r = await h.run('remember that my brother Milo is allergic to walnuts, and that i like my reports as a table');
    expect(r.reply).not.toMatch(/PARTLY DONE|NOT AS ASKED/);
    expect(h.db.all("SELECT id FROM memory_facts WHERE state = 'active'")).toHaveLength(2);
  });
  it('two facts in one breath are left to the model, one is saved at once', async () => {
    const { clearSaveRequest } = await import('../runtime/piAgentEngine');
    expect(clearSaveRequest('remember that my brother Milo is allergic to walnuts, and that i like my reports as a table')).toBeNull();
    expect(clearSaveRequest('remember that my brother Milo is allergic to walnuts and hazelnuts')).toBe('memory');
  });
});
