import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { anchoredWriteContent } from '../runtime/anchoredWrite';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { proofFor } from '../runtime/fileChangeProof';
import { printsTitle } from '../runtime/officeDocuments';
import { believedNow, checkCommit, commitFile, commitUnderFreeName, diskState, moveFile, noteRequest, numbered, provenChange, snapshot, undoForModel, undoInWords, undoOffers, undoTurnFile, verify, type CommitInput, asksToUndo, undoesTheWholeStep } from '../runtime/fileCommit';
import { beforeImagesDir, listReceipts, undoReceipt } from '../runtime/undoReceipts';

let root: string; let ws: string; let data: string; let n = 0; let conv: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-commit-')); ws = path.join(root, 'ws'); data = path.join(root, 'data'); fs.mkdirSync(ws); conv = `conv_commit_${++n}`; });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const at = (name: string) => path.join(ws, name);
const put = (name: string, content: string | Buffer) => { fs.writeFileSync(at(name), content); return at(name); };
const read = (name: string) => fs.readFileSync(at(name), 'utf8');
const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const undo = (attemptId = 'turn-1') => ({ dataDir: data, attemptId, conversationId: conv });
const write = (name: string, text: string, more: Partial<CommitInput> = {}) => { const now = diskState(at(name)); return commitFile({ path: at(name), content: { text }, believed: believedNow(now), intent: now.kind === 'absent' ? 'create' : 'replace', order: { by: 'approval' }, undo: undo(), ...more }); };
const left = () => fs.readdirSync(ws).sort();

describe('compare and swap', () => {
  it('a new file never replaces one, also one that appeared after the look', () => {
    put('plan.txt', 'mine\n');
    const r = commitFile({ path: at('plan.txt'), content: { text: 'new\n' }, believed: 'absent', intent: 'create', order: { by: 'approval', namedLoss: true }, undo: undo() });
    expect(r).toMatchObject({ ok: false, code: 'exists', changed: false });
    expect(read('plan.txt')).toBe('mine\n'); expect(left()).toEqual(['plan.txt']);
  });
  it('a file that was changed since it was read is kept, and one that is gone is not made anew', () => {
    put('a.txt', 'one\n'); const believed = believedNow(diskState(at('a.txt')));
    put('a.txt', 'the person wrote this\n');
    expect(commitFile({ path: at('a.txt'), content: { text: 'two\n' }, believed, intent: 'edit', undo: undo() })).toMatchObject({ ok: false, code: 'changed', changed: false });
    expect(read('a.txt')).toBe('the person wrote this\n');
    fs.rmSync(at('a.txt'));
    expect(commitFile({ path: at('a.txt'), content: { text: 'two\n' }, believed, intent: 'edit', undo: undo() })).toMatchObject({ ok: false, code: 'gone' });
    expect(left()).toEqual([]); expect(fs.existsSync(beforeImagesDir(data)) ? fs.readdirSync(beforeImagesDir(data)) : []).toEqual([]);
  });
  it('replacing needs somebody who asked for it', () => {
    put('a.txt', 'old\n');
    expect(write('a.txt', 'new\n', { order: undefined })).toMatchObject({ ok: false, code: 'no_order' });
    expect(read('a.txt')).toBe('old\n');
  });
  it('without a place for the old version only a card that named the loss may replace', () => {
    put('a.txt', 'old\n');
    expect(write('a.txt', 'new\n', { undo: { dataDir: null } })).toMatchObject({ ok: false, code: 'no_undo' });
    expect(write('a.txt', 'new\n', { undo: { dataDir: null }, order: { by: 'approval', namedLoss: true } })).toMatchObject({ ok: true, undoId: null, note: expect.stringMatching(/cannot be undone/) });
  });
  it('knows the folder under every name it has: a short name or a junction for the folder, the real name for the file', () => {
    const other = path.join(root, 'other-name'); fs.symlinkSync(ws, other, 'junction');
    expect(write('new.txt', 'one\n', { within: other })).toMatchObject({ ok: true });
    const now = diskState(at('new.txt'));
    expect(commitFile({ path: path.join(other, 'new.txt'), content: { text: 'two\n' }, believed: believedNow(now), intent: 'edit', within: ws, undo: undo() })).toMatchObject({ ok: true });
    expect(read('new.txt')).toBe('two\n');
    expect(write('../x.txt', 'x', { within: other })).toMatchObject({ ok: false, code: 'outside' });
  });
  it('stays in the folder, also behind a junction, and takes no folder it made along when it fails', () => {
    const out = path.join(root, 'elsewhere'); fs.mkdirSync(out); fs.symlinkSync(out, at('link'), 'junction');
    expect(write('link/x.txt', 'x', { within: ws })).toMatchObject({ ok: false, code: 'outside' });
    expect(write('../x.txt', 'x', { within: ws })).toMatchObject({ ok: false, code: 'outside' });
    expect(fs.readdirSync(out)).toEqual([]);
    expect(write('deep/er/NUL', 'x')).toMatchObject({ ok: process.platform !== 'win32' });
    if (process.platform === 'win32') expect(fs.existsSync(at('deep'))).toBe(false);
  });
  it('is asked before a card with the same answer', () => {
    put('a.txt', 'old\n');
    expect(checkCommit({ path: at('a.txt'), believed: 'absent', intent: 'create' })?.code).toBe('exists');
    expect(checkCommit({ path: at('b.txt'), believed: 'absent', intent: 'create' })).toBeNull();
  });
  it('takes the next free name', () => {
    put('pic.png', '1'); put('pic (2).png', '2');
    expect(commitUnderFreeName(numbered(at('pic.png')), { content: { bytes: Buffer.from('3') }, undo: undo() })).toMatchObject({ ok: true, path: at('pic (3).png') });
  });
});

describe('what the file keeps', () => {
  it('line ends: a Windows file gets no stray line ends, also when the new text mixes them', () => {
    put('win.txt', 'a\r\nb\r\n'); put('unix.txt', 'a\nb\n');
    expect(write('win.txt', 'a\r\nb\nc\n')).toMatchObject({ ok: true, text: 'a\r\nb\r\nc\r\n' }); expect(read('win.txt')).toBe('a\r\nb\r\nc\r\n');
    expect(write('unix.txt', 'a\r\nb\r\nc\r\n')).toMatchObject({ ok: true }); expect(read('unix.txt')).toBe('a\nb\nc\n');
  });
  it('a byte-order mark, and the encoding: one changed line does not cost the umlauts of a file of an older program', () => {
    put('bom.txt', '\ufeffa\r\n'); write('bom.txt', 'b\n'); expect(read('bom.txt')).toBe('\ufeffb\r\n');
    put('old.txt', Buffer.from('Gr\xfc\xdfe aus K\xf6ln\r\nPreis: 5 \x80\r\n', 'latin1'));
    const edit = anchoredWriteContent(at('old.txt'), 'Preis: 5', 'Preis: 7', 'old.txt');
    expect(edit.ok).toBe(true);
    expect(write('old.txt', (edit as { content: string }).content, { intent: 'edit' }).ok).toBe(true);
    expect(fs.readFileSync(at('old.txt')).toString('latin1')).toBe('Gr\xfc\xdfe aus K\xf6ln\r\nPreis: 7 \x80\r\n');
    put('utf16.txt', Buffer.from('\ufeffeins\r\n', 'utf16le')); write('utf16.txt', 'zwei\n');
    expect(fs.readFileSync(at('utf16.txt')).toString('utf16le')).toBe('\ufeffzwei\r\n');
  });
  it.runIf(process.platform === 'win32')('hidden stays hidden, and the mark "came from the internet" stays', () => {
    const f = put('h.txt', 'old\n'); fs.writeFileSync(`${f}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); execFileSync('attrib', ['+h', f]);
    expect(write('h.txt', 'new\n').ok).toBe(true);
    expect(read('h.txt')).toBe('new\n'); expect(fs.readFileSync(`${f}:Zone.Identifier`, 'utf8')).toContain('ZoneId=3');
    expect(String(execFileSync('attrib', [f]))).toMatch(/^A?\s+H/);
  });
  it.runIf(process.platform === 'win32')('a file another program holds open is left alone, with a clear answer, and no temporary file stays', async () => {
    const f = put('open.docx', 'old');
    const holder = spawn('powershell.exe', ['-NoProfile', '-Command', `$s=[IO.File]::Open('${f}','Open','ReadWrite','Read'); 'held'; [Console]::In.ReadLine() | Out-Null; $s.Close()`], { stdio: ['pipe', 'pipe', 'ignore'] });
    try {
      await new Promise((r) => holder.stdout.once('data', r));
      const r = commitFile({ path: f, content: { bytes: Buffer.from('new') }, believed: believedNow(diskState(f)), intent: 'edit', undo: undo() });
      expect(r).toMatchObject({ ok: false, code: 'locked', changed: false }); expect((r as { message: string }).message).toMatch(/open in another program[\s\S]*close it/);
      expect(moveFile({ from: f, to: at('moved.docx'), undo: undo() })).toMatchObject({ ok: false, code: 'locked' });
      expect(left()).toEqual(['open.docx']); expect(listReceipts(data, conv)).toEqual([]);
    } finally { holder.stdin.end('\n'); await new Promise((r) => holder.once('exit', r)); }
    expect(read('open.docx')).toBe('old');
  }, 30_000);
});

describe('undo and proof', () => {
  it('the old version is kept before the change, and the result says what was there and what is there', () => {
    put('a.txt', 'old\n');
    const r = write('a.txt', 'new\n');
    expect(r).toMatchObject({ ok: true, before: sha('old\n'), after: sha('new\n'), changed: true, undoId: expect.stringMatching(/^rcpt_/) });
    expect(undoReceipt(data, conv).ok).toBe(true); expect(read('a.txt')).toBe('old\n');
  });
  it('the same content is not written again', () => {
    const f = put('a.txt', 'same\r\n'); fs.utimesSync(f, 1000, 1000);
    expect(write('a.txt', 'same\n')).toMatchObject({ ok: true, changed: false, undoId: null });
    expect(fs.statSync(f).mtimeMs).toBe(1_000_000); expect(listReceipts(data, conv)).toEqual([]);
  });
  it('moves without replacing, and a move is undone', () => {
    put('a.txt', 'A'); put('b.txt', 'B');
    expect(moveFile({ from: at('a.txt'), to: at('b.txt'), undo: undo() })).toMatchObject({ ok: false, code: 'exists' }); expect(read('b.txt')).toBe('B');
    expect(moveFile({ from: at('a.txt'), to: at('sub/c.txt'), undo: undo() })).toMatchObject({ ok: true, after: sha('A') });
    expect(fs.existsSync(at('a.txt'))).toBe(false); expect(undoReceipt(data, conv).ok).toBe(true); expect(read('a.txt')).toBe('A');
    expect(moveFile({ from: at('a.txt'), to: at('A.txt'), undo: undo() })).toMatchObject({ ok: true }); expect(left()).toContain('A.txt');
  });
  it('the record proves a change, a change that was put back is none, and somebody else\'s later edit is not Pandesh\'s', () => {
    const since = Date.now(); const f = put('a.txt', 'old\n');
    expect(provenChange(f, since, conv)).toBeNull();
    write('a.txt', 'new\n'); expect(provenChange(f, since, conv)).toBe('changed');
    expect(provenChange(f, since, 'conv_other')).toBeNull();
    expect(proofFor(f, { watched: [{ path: f, hash: sha('old\n') }], workspace: ws, turnStartMs: since, conversationId: conv, confirmed: [f] })).toBe('changed');
    write('a.txt', 'old\n');
    expect(proofFor(f, { watched: [{ path: f, hash: sha('old\n') }], workspace: ws, turnStartMs: since, conversationId: conv, confirmed: [f] })).toBe('unchanged');
    fs.writeFileSync(f, 'theirs\n'); expect(provenChange(f, since, conv)).toBeNull();
  });
});

describe('"do not replace the old file" holds for every tool', () => {
  const ASK = 'Create plan.txt. If that name is taken, do not replace the old file; save it as plan-2.txt instead.';
  it('refuses the replacement and names the way out; an own file and an addition go through', () => {
    put('plan.txt', 'old plan\n'); noteRequest(conv, ASK);
    const r = write('plan.txt', 'new plan\n', { order: { by: 'approval', namedLoss: true } });
    expect(r).toMatchObject({ ok: false, code: 'kept' }); expect((r as { message: string }).message).toMatch(/must not be replaced[\s\S]*plan-2\.txt/);
    expect(write('plan.txt', 'old plan\nnew plan\n').ok).toBe(true);
    expect(write('plan-2.txt', 'one\n').ok).toBe(true); expect(write('plan-2.txt', 'two\n').ok).toBe(true);
  });
  it('also for a document tool that says overwrite, and what it may replace is kept for Undo', async () => {
    const file = put('notes.docx', 'the old document'); const tool = createDocumentToolsAdapter({ dataDir: data });
    const args = { output: file, overwrite: true, blocks: [{ type: 'paragraph', text: 'new' }] };
    const ctx = { cwd: ws, correlationId: conv, attemptId: 'anchor', turnAttemptId: 'turn-1' };
    noteRequest(conv, 'Write notes.docx, but never overwrite an existing file.');
    expect((await tool.run({ name: 'create_office_document', arguments: { ...args } }, ctx)).status).toBe('failed'); expect(read('notes.docx')).toBe('the old document');
    noteRequest(conv, 'Replace notes.docx with a new one that says "new".');
    const r = await tool.run({ name: 'create_office_document', arguments: { ...args } }, ctx);
    expect(r.status).toBe('succeeded'); expect(r.output).toMatch(/Undo available/);
    const offers = undoOffers('turn-1', data); expect(offers).toMatchObject([{ path: file }]);
    expect(undoTurnFile('turn-1', offers[0].id, data).ok).toBe(true); expect(read('notes.docx')).toBe('the old document');
  });
  it('a card binds the file it showed: one that changed while it was open is not replaced', async () => {
    const file = put('notes.docx', 'as shown'); const tool = createDocumentToolsAdapter({ dataDir: data });
    const shown = await tool.prepare!('create_office_document', { output: 'notes.docx', overwrite: true, replacesSha256: 'made up by the model', blocks: [{ type: 'paragraph', text: 'new' }] }, { cwd: ws });
    expect(shown.replacesSha256).toBe(sha('as shown')); expect(String(shown.card)).toMatch(/^REPLACE this file/);
    fs.writeFileSync(file, 'edited meanwhile');
    expect((await tool.run({ name: 'create_office_document', arguments: shown }, { cwd: ws, correlationId: conv })).output).toMatch(/newer version is kept/);
    expect(read('notes.docx')).toBe('edited meanwhile'); expect(left()).toEqual(['notes.docx']);
  });
});

describe('undo of a turn, file by file', () => {
  it('one offer per file; it goes back to what was there before the turn, once', () => {
    put('list.txt', 'before\n'); write('list.txt', 'one\n'); write('list.txt', 'two\n'); write('new.txt', 'a\n'); write('new.txt', 'b\n');
    const offers = undoOffers('turn-1', data);
    expect(offers.map((o) => path.basename(o.path)).sort()).toEqual(['list.txt', 'new.txt']); expect(undoOffers('turn-2', data)).toEqual([]);
    const of = (name: string) => offers.find((o) => o.path === at(name))!.id;
    const r = undoTurnFile('turn-1', of('list.txt'), data);
    expect(r).toMatchObject({ ok: true, how: 'put_back' }); expect(read('list.txt')).toBe('before\n'); expect(undoInWords(r)).toBe('list.txt is as it was before.'); expect(undoInWords(r, 'de')).toBe('list.txt ist wieder wie vorher.');
    expect(undoTurnFile('turn-1', of('new.txt'), data)).toMatchObject({ ok: true, how: 'removed' }); expect(left()).toEqual(['list.txt']);
    put('list.txt', 'before\n');
    expect(undoTurnFile('turn-1', of('list.txt'), data)).toMatchObject({ ok: true, already: true }); expect(read('list.txt')).toBe('before\n');
    expect(undoOffers('turn-1', data)).toEqual([]);
  });
  it('is not offered and changes nothing when the file is not as the turn left it, and not for another turn', () => {
    put('list.txt', 'before\n'); write('list.txt', 'one\n'); const [o] = undoOffers('turn-1', data);
    expect(undoTurnFile('turn-2', o.id, data)).toMatchObject({ ok: false, path: null });
    put('list.txt', 'the person\n');
    expect(undoOffers('turn-1', data)).toEqual([]);
    const r = undoTurnFile('turn-1', o.id, data); expect(r.ok).toBe(false); expect(undoInWords(r)).toMatch(/changed since then, so it stays/); expect(read('list.txt')).toBe('the person\n');
  });
  it('an edit of the person between two writes of the turn is where it ends', () => {
    put('list.txt', 'before\n'); write('list.txt', 'one\n'); put('list.txt', 'the person\n'); write('list.txt', 'two\n');
    expect(undoTurnFile('turn-1', undoOffers('turn-1', data)[0].id, data).ok).toBe(true); expect(read('list.txt')).toBe('the person\n');
  });
  it('the model reaches into an earlier turn only when the person asks, and a second call stays there', () => {
    put('a.txt', 'a0\n'); put('b.txt', 'b0\n'); write('a.txt', 'a1\n', { undo: undo('turn-1') }); write('b.txt', 'b1\n', { undo: undo('turn-2') });
    const call = (requestText: string, reached: string | null = null) => undoForModel({ dataDir: data, attemptId: 'turn-3', conversationId: conv, requestText, reached });
    expect(call('What is in b.txt?')).toMatchObject({ ok: false }); expect(read('b.txt')).toBe('b1\n');
    const r = call('Undo that, please.'); expect(r).toMatchObject({ ok: true, turn: 'turn-2' }); expect(read('b.txt')).toBe('b0\n');
    expect(call('Undo that, please.', 'turn-2')).toMatchObject({ ok: false }); expect(read('a.txt')).toBe('a1\n');
    expect(call('Mach das bitte rückgängig.')).toMatchObject({ ok: true, turn: 'turn-1' }); expect(read('a.txt')).toBe('a0\n');
  });
});

describe('a save that a real app makes', () => {
  it('says what was lost, puts it on record, and can be undone', async () => {
    put('notes.txt', 'old line\r\nsecond\r\n'); const token = snapshot(at('notes.txt'), undo());
    put('notes.txt', 'new document');
    const r = await verify(JSON.parse(JSON.stringify(token)) as typeof token, { contains: ['new document'], keepsOldLines: true });
    expect(r).toMatchObject({ ok: false, changed: true, lostLines: ['old line', 'second'], undoId: expect.stringMatching(/^rcpt_/) }); expect(r.problems.join()).toMatch(/2 line\(s\) of the old notes\.txt are gone/);
    expect(undoReceipt(data, conv, r.undoId).ok).toBe(true); expect(read('notes.txt')).toBe('old line\r\nsecond\r\n');
  });
  it('sees a save that did nothing, a new name that was taken, and line breaks that were lost', async () => {
    put('a.txt', 'x\n'); expect((await verify(snapshot(at('a.txt'), undo()))).problems).toEqual(['a.txt is unchanged on disk']);
    const t = snapshot(at('a.txt'), undo()); put('a.txt', 'y\n'); expect((await verify(t, { file: 'new' })).problems[0]).toMatch(/was there before, and its old content was replaced/);
    const s = snapshot(at('b.txt'), undo()); put('b.txt', 'oneTwo'); expect((await verify(s, { file: 'new', text: 'one\nTwo'.replace('Two', 'Two') })).problems[0]).toMatch(/line breaks/);
    const g = snapshot(at('c.txt'), undo()); put('c.txt', 'one\r\ntwo\r\n'); expect(await verify(g, { file: 'new', text: 'one\ntwo' })).toMatchObject({ ok: true, problems: [] });
  });
});

describe('folders that were made only for a move', () => {
  it('go again with the last file in them; a folder of the person, or one that holds anything, stays', () => {
    put('a.jpg', 'a'); put('b.jpg', 'b'); fs.mkdirSync(at('mine')); put('mine/c.jpg', 'c');
    for (const f of ['a.jpg', 'b.jpg']) expect(moveFile({ from: at(f), to: at(`pics/new/${f}`), undo: undo() }).ok).toBe(true);
    const first = moveFile({ from: at('pics/new/a.jpg'), to: at('a.jpg'), undo: undo() }); expect(first.ok && first.note).toBeFalsy(); expect(fs.existsSync(at('pics/new/b.jpg'))).toBe(true);
    const last = moveFile({ from: at('pics/new/b.jpg'), to: at('b.jpg'), undo: undo() }); expect(last.ok && last.note).toMatch(/new, pics .*was removed/); expect(left()).toEqual(['a.jpg', 'b.jpg', 'mine']);
    expect(moveFile({ from: at('mine/c.jpg'), to: at('c.jpg'), undo: undo() }).ok).toBe(true); expect(left()).toContain('mine');
    expect(moveFile({ from: at('a.jpg'), to: at('pics/a.jpg'), undo: undo('turn-2') }).ok).toBe(true); expect(undoForModel({ dataDir: data, attemptId: 'turn-2', conversationId: conv, requestText: 'undo that', undoId: null, reached: null } as never).ok).toBe(true);
    expect(left()).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'mine']);
  });
});

// Packaged app, 27 Dec 2026: "add that I want a written confirmation" wrote the letter four times; each save was right and called failed, because the
// hash of the file it replaces was looked for in the text.
describe('an Office file that is written again', () => {
  it('is checked by its texts, not by what Pandesh adds to the call', async () => {
    const tool = createDocumentToolsAdapter({ dataDir: data }); const ctx = { cwd: ws, correlationId: conv, attemptId: 'anchor', turnAttemptId: 'turn-1' };
    const make = (args: Record<string, unknown>) => tool.run({ name: 'create_office_document', arguments: args }, ctx);
    const first = { output: at('Kündigung.docx'), blocks: [{ type: 'paragraph', text: 'I cancel at the end of March.' }] }; expect((await make(first)).status).toBe('succeeded');
    noteRequest(conv, 'Add that I want a written confirmation.');
    const again = { ...first, overwrite: true, replacesSha256: sha(fs.readFileSync(at('Kündigung.docx'))), blocks: [...first.blocks, { type: 'paragraph', text: 'Please confirm in writing.' }] };
    const r = await make(again); expect(r.output ?? r.error).toMatch(/Saved and verified/); expect(r.status).toBe('succeeded');
    // A letter begins with who writes to whom: its title is the title of the file, and a first line that says the same is not said twice.
    const letter = [{ type: 'paragraph', text: 'Robin Vale' }, { type: 'paragraph', text: 'Dear Sir or Madam,' }, { type: 'paragraph', text: 'I cancel.' }]; const plain = [{ type: 'heading', text: 'Rules' }, { type: 'paragraph', text: 'No shoes.' }];
    expect([printsTitle('Cancellation', letter as never), printsTitle('Rules ', plain as never), printsTitle('House rules', plain as never), printsTitle(undefined, plain as never)]).toEqual([false, false, true, false]);
    expect((await make({ output: at('letter.docx'), title: 'Cancellation', blocks: letter })).status).toBe('succeeded'); expect((await make({ output: at('rules.docx'), title: 'House rules', blocks: plain })).status).toBe('succeeded');
  });
});

describe('which words ask for an undo', () => {
  it.each(['bring it back', 'That was a mistake, bring it back.', 'Can you get old.txt back?', 'I want it back', 'recover the file', 'Hol die Datei zurück', 'undo that', 'put it back'])('"%s" does', (t) => { expect(asksToUndo(t)).toBe(true); });
  it.each(['Write back to the baker', 'I am back', 'get back to me tomorrow', 'What came back from the search?', 'Bring the notes into one file', 'Move the pictures back up the list into a new folder called back'])('"%s" does not', (t) => { expect(asksToUndo(t)).toBe(false); });
  it.each(['That was a mistake, bring it back.', 'bring both back', 'Das war falsch, hol es zurück', 'undo that'])('"%s" means the whole last step', (t) => { expect(undoesTheWholeStep(t)).toBe(true); });
  it.each(['bring old.txt back', 'get back to me'])('"%s" does not mean all of it', (t) => { expect(undoesTheWholeStep(t)).toBe(false); });
});
