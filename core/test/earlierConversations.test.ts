/** "Going back to the NAS thing": what was said in another conversation is found by its words, and never from the current conversation. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { createConversation, appendMessage } from '../domain/conversations';
import { searchEarlierConversations } from '../domain/secondBrain';

let dir: string;
let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'earlier-')); db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); });
afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

describe('searchEarlierConversations', () => {
  it('finds an answer given in another conversation, ranked by matching words, and skips the current one', () => {
    const old = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Home lab NAS' });
    appendMessage(db, old.id, { role: 'user', content: 'Which 4 bay NAS would you go for in my home lab?', actor: 'user' });
    appendMessage(db, old.id, { role: 'assistant', content: 'First option: the Synology DS923+ as a quiet 4 bay NAS with good software.', actor: 'pandesh' });
    const other = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Lunch' });
    appendMessage(db, other.id, { role: 'user', content: 'What should I cook tonight?', actor: 'user' });
    const current = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Now' });
    appendMessage(db, current.id, { role: 'user', content: 'going back to the nas thing, which one did you suggest first?', actor: 'user' });

    const hits = searchEarlierConversations(db, { q: 'going back to the nas thing from earlier, which one did you suggest first?', excludeConversationId: current.id });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => /Synology DS923/.test(h.snippet))).toBe(true);
    expect(hits.every((h) => h.conversationId !== current.id && h.conversationId !== other.id)).toBe(true);
  });

  it('returns nothing for a question with no usable words', () => {
    expect(searchEarlierConversations(db, { q: 'and what about it?' })).toEqual([]);
  });
});
