/** "No, put it in the other folder" while a card stands open: the card goes, the file is not written there, and the task goes on with those words. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { listPendingApprovals, replaceCardsByWords } from '../domain/approvals';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const note = (folder: string) => ({ tool: { name: 'write_file', args: { filePath: `${folder}/note.txt`, content: 'hello\n' } } });

describe('a card answered with words', () => {
  it('is replaced by them: nothing is written in the first place, and the second one asks anew', async () => {
    h = await createPiHarness({ files: { 'a.txt': 'one\n' }, answer: 'none', script: (call) => {
      const all = JSON.stringify(call.messages);
      if (!/put it in the folder right/.test(all)) return note('wrong');
      return fs.existsSync(path.join(h!.workspace, 'right', 'note.txt')) ? { text: 'It is in right/note.txt.' } : note('right');
    } });
    const t = h.start('Write hello into wrong/note.txt.');
    await h.waitFor(() => listPendingApprovals(h!.db).length === 1, 'the first card');
    const [card] = listPendingApprovals(h.db);
    expect(await h.post(`/v1/attempts/${t.attemptId}/steer`, { text: 'No, put it in the folder right.', correction: true })).toMatchObject({ accepted: true });
    expect(replaceCardsByWords(h.db, t.attemptId, t.conversationId, { actor: 'user' })).toEqual([]); // the route has done it, once
    expect(h.db.get('SELECT status FROM approvals WHERE id = ?', [card.id])).toEqual({ status: 'superseded' });
    await h.waitFor(() => listPendingApprovals(h!.db).length === 1, 'the second card');
    expect(JSON.stringify(listPendingApprovals(h.db)[0].summary)).toContain('right');
    h.answer = 'approve';
    await t.running;
    expect(h.workspaceFiles()).toEqual(['a.txt', 'right/note.txt']);
  }, 60_000);

  it('a remark that corrects nothing leaves the card where it is', async () => {
    h = await createPiHarness({ files: {}, answer: 'none', script: () => (fs.existsSync(path.join(h!.workspace, 'wrong', 'note.txt')) ? { text: 'Done.' } : note('wrong')) });
    const t = h.start('Write hello into wrong/note.txt.');
    await h.waitFor(() => listPendingApprovals(h!.db).length === 1, 'the card');
    await h.post(`/v1/attempts/${t.attemptId}/steer`, { text: 'It is for my sister.' });
    expect(listPendingApprovals(h.db)).toHaveLength(1);
    h.answer = 'approve';
    await t.running;
  }, 60_000);
});
