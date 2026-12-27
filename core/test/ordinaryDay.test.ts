import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { isMemorySaveIntent } from '../runtime/piAgentEngine';
import { requiresWholeFolder } from '../runtime/folderCompleteness';
import { asksWhatWasSaid, talkedAboutFact } from '../runtime/talkedAbout';
import { feetInchesFact } from '../shared/feetInches';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-day-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const NOW = new Date('2026-11-18T18:00:00Z');
function said(message: string, at: string, conversationId?: string, clientId = 'desktop'): string {
  const id = conversationId ?? createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' }).id;
  const { request } = submitRequest(db, { clientId, currentMessage: message, requestedMode: 'saath_kar', conversationId: id, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: false, gitCapable: false }, correlationId: `c-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
  db.run('UPDATE requests SET createdAt = ? WHERE id = ?', [at, request.id]); return id;
}

describe('faults of one ordinary day in the packaged app', () => {
  it('what was talked about comes from the chats: that day, without this chat and without background work', () => {
    const a = said('How long do lentils boil?', '2026-11-18T08:10:00Z'); said('and red ones?', '2026-11-18T08:12:00Z', a);
    said('Rename my photos', '2026-11-18T09:30:00Z'); said('Ideas for a gift', '2026-11-17T10:00:00Z'); said('nightly check', '2026-11-18T03:00:00Z', undefined, 'core:schedule');
    const here = said('What did we talk about earlier today?', '2026-11-18T18:00:00Z');
    const fact = talkedAboutFact(db, 'What did we talk about earlier today?', here, NOW, 'UTC')!;
    expect(fact).toMatch(/- 08:10: "How long do lentils boil\?", then "and red ones\?"\n- 09:30: "Rename my photos"$/);
    expect(fact).not.toMatch(/gift|nightly|earlier today\?"/);
    expect(talkedAboutFact(db, 'what did we discuss yesterday?', here, NOW, 'UTC')).toMatch(/yesterday[\s\S]*Ideas for a gift/);
    expect(talkedAboutFact(db, 'Worüber haben wir gestern gesprochen?', here, NOW, 'UTC')).toMatch(/Ideas for a gift/);
    expect(talkedAboutFact(db, 'What is the time?', here, NOW, 'UTC')).toBeNull();
  });
  it('asks for the chats only when it is about talking', () => {
    for (const q of ['What did I ask you this morning?', 'what have we talked about so far today']) expect(asksWhatWasSaid(q), q).toBe(true);
    for (const q of ['What did I do yesterday?', 'What do people talk about in France?', 'What did we decide about the car?']) expect(asksWhatWasSaid(q), q).toBe(false);
  });
  it('feet and inches are added up right', () => {
    expect(feetInchesFact('Convert 5 foot 11 into centimetres')).toContain('71 inches = 180.34 cm');
    expect(feetInchesFact(`I'm 6'2" tall`)).toContain('74 inches = 187.96 cm');
    expect(feetInchesFact('5 ft 4 in or 6 feet and 1 inch')).toMatch(/64 inches = 162\.56 cm; 6 ft 1 in = 73 inches = 185\.42 cm/);
    for (const q of ['a 6 foot 20 kg pole', 'It is 5 feet wide', 'the 3 feet, 40 people']) expect(feetInchesFact(q), q).toBeNull();
  });
  it('asking for the names of the files reads none of them; a question across them reads all', () => {
    for (const q of ['Which files are in this folder?', 'What is in this folder?', 'list all the files in my downloads folder', 'how many files are in the folder']) expect(requiresWholeFolder(q), q).toBe(false);
    for (const q of ['Which of the price lists in this folder is cheapest?', 'Which files in this folder mention the lease?', 'Summarize all files in this folder']) expect(requiresWholeFolder(q), q).toBe(true);
  });
  it('a film title is not something to remember', () => {
    expect(isMemorySaveIntent('Remember the Titans, is that a good film for kids?')).toBe(false);
    for (const q of ['Remember that my dentist is Dr Rao', 'remember my bike is green, ok?', 'Remember this: the code word is lentil']) expect(isMemorySaveIntent(q), q).toBe(true);
  });
});
