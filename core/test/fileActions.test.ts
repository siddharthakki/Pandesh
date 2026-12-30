import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// The real recycle bin of this PC is not used by tests: the stand-in takes the file away, as Windows does.
const bin: string[] = []; let binAnswer: null | { ok: false; why: string } = null;
vi.mock('../runtime/recycleBin', () => ({ recycleFile: async (file: string) => { if (binAnswer) return binAnswer; bin.push(path.basename(file)); fs.rmSync(file); return { ok: true }; } }));

import { batchProblem, itemsOf } from '../runtime/fileBatch';
import { FileActions } from '../runtime/fileActions';
import { afterToolResult, createPiHarness, sequence, type PiHarness, type PiHarnessOptions, type TurnRecord } from './support/piHarness';

let h: PiHarness | undefined;
beforeEach(() => { bin.length = 0; binAnswer = null; });
afterEach(async () => { await h?.close(); h = undefined; });
const told = (turn: TurnRecord) => turn.modelCalls.map((c) => afterToolResult(c)).filter((t): t is string => t !== null);
const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}.txt`, `text ${i}`]));
const call = (name: string, args: unknown) => ({ tool: { name, args } }) as never;
const run = async (request: string, steps: unknown[], options: Partial<PiHarnessOptions> = {}) => { h = await createPiHarness({ ...options, script: sequence([...steps as never[], { text: 'Finished.' }]) }); return h.run(request); };

describe('many equal file actions are one call', () => {
  it('sorts 70 files with one call and one card, each checked and recorded, beyond the old limit of one step for each', async () => {
    const files = many(70);
    const turn = await run('Move all files into archive', [call('move_file', { items: Object.keys(files).map((from) => ({ from, to: 'archive/' })) })], { files, answer: 'approve' });
    expect(turn.approvals.map((a) => a.toolName)).toEqual(['move_file']);
    expect(h!.workspaceFiles().filter((f) => f.startsWith('archive'))).toHaveLength(70);
    expect(told(turn)[0]).toMatch(/^DONE\nAlready done:\n1\. move f0\.txt to archive\//);
    expect(turn.toolRows.filter((r) => r.toolName === 'move_file' && r.status === 'succeeded')).toHaveLength(71);
    expect(turn.events.some((e) => e.eventType === 'step_ceiling_reached')).toBe(false);
    const card = String(h!.db.get<{ s: string }>('SELECT summary AS s FROM approvals WHERE id = ?', [turn.approvals[0].id])?.s);
    expect(card).toContain('rename or move 70 files'); expect(card).toContain('f69.txt');
  }, 90_000);

  it('a deleted file comes back when the person says so, one or several, and never over a new one', async () => {
    const files = { 'a.txt': 'first', 'b.txt': 'second' }; const same = () => ({ conversationId: h!.db.get<{ id: string }>('SELECT id FROM conversations ORDER BY rowid DESC LIMIT 1')!.id }); const said = { text: 'It is done.' };
    const one = await run('Delete a.txt', [call('delete_file', { path: 'a.txt' }), said, call('undo_last_change', {})], { files, answer: 'approve' }); expect(told(one)[0]).toMatch(/Deleted a\.txt — undo available/); expect(h!.workspaceFiles()).toEqual(['b.txt']);
    await h!.run('That was a mistake, bring it back', same()); expect(fs.readFileSync(path.join(h!.workspace, 'a.txt'), 'utf8')).toBe('first'); await h!.close();
    await run('Delete a.txt and b.txt', [call('delete_file', { items: [{ path: 'a.txt' }, { path: 'b.txt' }] }), said, call('undo_last_change', {}), call('undo_last_change', {})], { files, answer: 'approve' }); expect(h!.workspaceFiles()).toEqual([]);
    fs.writeFileSync(path.join(h!.workspace, 'b.txt'), 'new'); await h!.run('Bring both back', same());
    expect(h!.workspaceFiles().sort()).toEqual(['a.txt', 'b.txt']); expect(fs.readFileSync(path.join(h!.workspace, 'b.txt'), 'utf8')).toBe('new');
  }, 90_000);

  it('what cannot be done is named, the rest is done, and the call sent again does only what is open', async () => {
    const items = [{ from: 'a.txt', to: 'x/' }, { from: 'nope.txt', to: 'x/' }, { from: 'b.txt', to: 'x/' }];
    const turn = await run('Move a, nope and b into x', [call('move_file', { items }), () => { fs.writeFileSync(path.join(h!.workspace, 'nope.txt'), 'here now'); return call('move_file', { items: [...items].reverse() }); }], { files: { 'a.txt': 'a', 'b.txt': 'b' }, answer: 'approve' });
    const [first, second] = told(turn);
    expect(first).toMatch(/^PARTLY DONE: 2 of 3 steps\nAlready done:\n1\. move a\.txt to x\/\n3\. move b\.txt to x\/\nFailed:\n2\. move nope\.txt to x\/ \(nope\.txt does not exist/);
    expect(second).toMatch(/^DONE/);
    expect(h!.workspaceFiles()).toEqual(['x/a.txt', 'x/b.txt', 'x/nope.txt'].map((f) => f.split('/').join(h!.workspaceFiles()[0].includes('\\') ? '\\' : '/')));
    // The second card is only about the file that was open.
    expect(turn.approvals).toHaveLength(2);
    expect(String(h!.db.get<{ s: string }>('SELECT summary AS s FROM approvals WHERE id = ?', [turn.approvals[1].id])?.s)).not.toContain('a.txt');
  }, 60_000);

  it('a card names every file it is about; what does not fit on it waits for the same call sent again', async () => {
    const names = Array.from({ length: 80 }, (_, i) => `${'a long name of a holiday picture '.repeat(3)}${i}.txt`);
    const args = { items: names.map((from) => ({ from, to: 'x/' })) };
    const turn = await run('Move all into x', [call('move_file', args), call('move_file', args), call('move_file', args), call('move_file', args)], { files: Object.fromEntries(names.map((n) => [n, n])), answer: 'approve' });
    expect(told(turn)[0]).toMatch(/^PARTLY DONE[\s\S]*one card shows \d+ of these files\nNext: send the same call again for the rest/);
    expect(turn.approvals.length).toBeGreaterThan(1);
    expect(h!.workspaceFiles().filter((f) => /^x[\\/]/.test(f))).toHaveLength(80);
  }, 90_000);

  it('a "no" stops all of them', async () => {
    const turn = await run('Copy both', [call('copy_file', { items: [{ from: 'a.txt', to: 'c/' }, { from: 'b.txt', to: 'c/' }] })], { files: { 'a.txt': 'a', 'b.txt': 'b' }, answer: 'reject' });
    expect(told(turn)[0]).toMatch(/^NOT DONE\nNot started:[\s\S]*Cause: the user did not approve this/);
    expect(h!.workspaceFiles()).toEqual(['a.txt', 'b.txt']);
  }, 60_000);

  it('the form of a list: one place for all, plain paths, and what is wrong with which item', () => {
    expect(itemsOf('move_file', { to: 'archive/', items: [{ from: 'a' }, { from: 'b', to: 'c' }] })).toEqual([{ from: 'a', to: 'archive/' }, { from: 'b', to: 'c' }]);
    expect(itemsOf('delete_file', { items: ['a', { path: 'b' }] })).toEqual([{ path: 'a' }, { path: 'b' }]);
    expect(batchProblem('move_file', { items: [{ from: 'a', to: 'b' }, { from: 'c' }] })).toMatchObject({ field: 'items[1]', wrong: 'it needs "from" and "to"' });
    expect(batchProblem('move_file', { from: 'a' })).toMatchObject({ field: 'to' });
    expect(batchProblem('delete_file', { items: [] })).toMatchObject({ field: 'items' });
    expect(batchProblem('copy_file', { from: 'a', to: 'b' })).toBeNull();
  });
});

describe('deleting a file', () => {
  it('is offered, asks once for all, and puts them into the recycle bin', async () => {
    const turn = await run('Delete the empty copies a (1).txt and a (2).txt', [(c: { tools: string[] }) => { expect(c.tools).toContain('delete_file'); return call('delete_file', { items: [{ path: 'a (1).txt' }, { path: 'a (2).txt' }] }); }], { files: { 'a.txt': 'a', 'a (1).txt': '', 'a (2).txt': '' }, answer: 'approve' });
    expect(turn.approvals.map((a) => `${a.toolName}:${a.resolution}`)).toEqual(['delete_file:approved']);
    expect(bin).toEqual(['a (1).txt', 'a (2).txt']);
    expect(h!.workspaceFiles()).toEqual(['a.txt']);
    expect(told(turn)[0]).toMatch(/^DONE/);
  }, 60_000);

  it('never without the person, never outside the folder, never a folder, and never for good', async () => {
    const one = async (args: unknown, answer: 'approve' | 'reject' = 'approve') => { await h?.close(); const turn = await run('Delete it', [call('delete_file', args)], { files: { 'a.txt': 'a', 'sub/b.txt': 'b' }, answer }); return { text: told(turn)[0], cards: turn.approvals.length, files: h!.workspaceFiles().length }; };
    expect(await one({ path: 'a.txt' }, 'reject')).toMatchObject({ text: expect.stringMatching(/^Not done: the user did not approve this|^NOT DONE: Not done: the user did not approve this/), cards: 1, files: 2 });
    expect(await one({ path: path.join(os.tmpdir(), 'other.txt') })).toMatchObject({ text: expect.stringMatching(/^NOT DELETED: .*outside the selected folder/), cards: 0, files: 2 });
    expect(await one({ path: 'sub' })).toMatchObject({ text: expect.stringMatching(/is a folder/), cards: 0 });
    binAnswer = { ok: false, why: 'the recycle bin is switched off for this drive, so the file would be gone for good' };
    expect(await one({ path: 'a.txt' })).toMatchObject({ text: expect.stringMatching(/^NOT DELETED: .*gone for good\. Nothing was changed/), cards: 1, files: 2 });
    expect(bin).toEqual([]);
  }, 90_000);

});

// FileActions on its own: the full engine path also runs the same old '..' check inside reallyInside
// (core/platform/realLocation.ts), which is not this file, so the host here answers "authorized" for the folder.
describe('a file whose name begins with two dots', () => {
  it('is deleted as the file inside the folder it lies in, not refused as outside it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fileactions-'));
    try {
      const file = path.join(root, '..notes.txt');
      fs.writeFileSync(file, 'notes');
      const recycled: string[] = [];
      const actions = new FileActions({
        workspace: root, requestText: 'Delete ..notes.txt', anywhere: () => false, planOnly: () => false, readOnly: () => false,
        authorized: () => true, fullAccess: () => false, protectedReason: () => null,
        approve: async () => ({ outcome: 'approved' as const }), covered: () => false, note: () => {},
        undo: {}, moved: () => {}, verified: (v) => v,
        recycle: async (f) => { recycled.push(f); fs.rmSync(f); return { ok: true as const }; },
        steps: () => ({}) as never, stopped: () => false, single: async () => ({ ok: true, text: '' }),
      });
      const reply = await actions.run('delete_file', { path: '..notes.txt' });
      expect(reply.isError).toBeUndefined();
      expect(reply.content[0].text).toMatch(/^Deleted \.\.notes\.txt/);
      expect(recycled).toEqual([file]);
      expect(fs.existsSync(file)).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
