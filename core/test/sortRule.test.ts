/** "Sort these files into those folders": the rule, the folder on disk, the verdict and the scope question. Lists other than the one it was found with. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createConversation } from '../domain/conversations';
import { startDelegation } from '../domain/delegation';
import { createMission, updateMission, updateMissionStep } from '../domain/missions';
import { submitRequest } from '../domain/submission';
import { verifyFileMove } from '../runtime/callVerifiers';
import { closeItem, itemInstructions } from '../runtime/missionList';
import { scopeJudgePrompt } from '../runtime/scopeJudge';
import { plainSortOf, sortFor, SortWatch } from '../runtime/sortRule';
import { evaluateTurnOutcome, judgeTurn } from '../runtime/turnOutcome';
import { buildTurnReceipt, collectTurnEvidence, partitionScope } from '../runtime/turnReceipt';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sort-'))); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const plain = (t: string) => { const p = plainSortOf(t); return p && { source: p.source, count: p.count, ...Object.fromEntries([...p.folders].map(([k, v]) => [k, [...v].sort().join(' ')])) }; };
const wrapped = (brief: string, doneWhen: string) => `List item 1 of 5 (run 8fgzd). ${brief}${itemInstructions({ doneWhen })}`;

describe('a plain sorting request', () => {
  it.each<[string, Record<string, unknown>]>([
    ['Sort the 4 files in the folder "scans" into two subfolders: letters (pdf), pictures (jpg, png). Change nothing in them.', { source: 'scans', count: 4, letters: 'pdf', pictures: 'jpg png' }],
    ["Sort the files in the 'mail' folder into 'letters' (pdf) and 'tables' (xlsx, csv).", { source: 'mail', count: null, letters: 'pdf', tables: 'csv xlsx' }],
    ['Sortiere die 3 Dateien im Ordner eingang in Unterordner: "Tabellen" (xlsx, csv), "Texte" (txt).', { source: 'eingang', count: 3, tabellen: 'csv xlsx', texte: 'txt' }],
    ['Sort the 12 files in the folder "inbox" into four subfolders of "inbox": images (png, jpg), documents (txt), data (csv), audio (wav, mp3). Move them, change nothing in them.', { source: 'inbox', count: 12, images: 'jpg png', documents: 'txt', data: 'csv', audio: 'mp3 wav' }],
    // "By type" and plain names: the endings are the usual ones (2026-12-23).
    ['Sort the files in Messy into folders by type: Pictures, Music, Videos and Texts.', { source: 'messy', count: null, pictures: 'bmp gif heic jpeg jpg png svg tif tiff webp', music: 'aac flac m4a mp3 ogg wav wma', videos: 'avi mkv mov mp4 webm wmv', texts: 'md txt' }],
    // A number in front of the singular "Datei" is a count as well, as in English "the 1 file" (the lookahead only knew "dateien").
    ['Sortiere die 1 Datei im Ordner eingang in Unterordner: "Texte" (txt).', { source: 'eingang', count: 1, texte: 'txt' }],
    ['Sortiere die Dateien in Chaos nach Typ: Bilder und Musik', { source: 'chaos', count: null, bilder: 'bmp gif heic jpeg jpg png svg tif tiff webp', musik: 'aac flac m4a mp3 ogg wav wma' }],
    ['Move the mp3 and wav files into music, mp4 into films', { source: null, count: null, music: 'mp3 wav', films: 'mp4' }],
    // The text an item really has, with what Core puts around it (run 6 of the acceptance).
    [wrapped("Sort 12 files in the 'inbox' folder into four subfolders: 'images' (png, jpg), 'documents' (txt), 'data' (csv), and 'audio' (wav, mp3). Move the files without changing them.", "All 12 files from the 'inbox' directory are moved into their respective subfolders: images, documents, data, or audio."), { source: 'inbox', count: 12, images: 'jpg png', documents: 'txt', data: 'csv', audio: 'mp3 wav' }],
  ])('is understood: %s', (text, want) => { expect(plain(text)).toEqual(want); });

  // Each of these once ended, or could end, as "checked" although the work was wrong (review of 2026-12-22).
  it.each([
    'Move all png to the folder images, but leave logo.png where it is. They are in the folder pics.', 'Verschiebe alle png in den Ordner bilder, aber nicht rechnung.pdf. Sie sind im Ordner pics.',
    'Sort the files in Messy into folders by type: Pictures, Music and Stuff.', 'Sort the files in Messy into folders by type: Pictures and Music, but keep a.png', 'Sort the files in Messy into folders by type: Pictures, Images', 'Sort the files in Messy by date: Pictures, Music',
    'Copy the png files in the folder pics into images (png). Keep the originals.', 'Kopiere die png Dateien im Ordner pics in den Ordner bilder', 'Sort the files in inbox and in archive into images (png), texts (txt)',
    'Sort the files in the folder inbox and in the folder archive into images (png), texts (txt)', 'Move the old files into archive', 'Move only the png files in the folder pics into images (png)', 'Move the png files in the folder pics into images except the logo',
    'Sort the files in the folder pics into images (png), rest (all others)', 'Sort the files in the folder pics into images (png) and photos (png)', 'Move a.png in the folder pics into images (png)', 'Do not sort the files in the folder pics into images (png)',
    // A second folder whose name is a plain word, and the rule read the wrong way round.
    'Sort the files in the folder inbox and its subfolders into images (png), documents (txt)', 'Sortiere die Dateien im Ordner eingang mit allen Unterordnern in Bilder (png), Texte (txt)', 'Sort the files in the folder inbox into the folder sorted: images (png), documents (txt)', 'Sort the files in the folder inbox into the folder all: images (png), documents (txt)', 'Sort the files in the folder inbox into sorted: images (png), documents (txt)',
    'Sortiere die Dateien im Ordner eingang in den Ordner alle: Bilder (png), Texte (txt)', 'Move png to images in the folder inbox and put them all in the files folder', 'Move the files from images (png) into the folder inbox', 'Verschiebe die Dateien aus Bilder (png) in den Ordner eingang', 'Move the files in images (png) to the folder inbox',
    'Sort the 3 files in the folder pics into images (png), and the 2 files too', 'Sort the files in the folder pics into images (png) and delete the empty ones', 'What does images (png) mean?', 'One row per invoice (number, supplier, amount) and a total row', '',
  ])('is not taken for one: %s', (text) => { expect(plainSortOf(text)).toBeNull(); });
});

/** Moves files the way the tool does, and judges and closes the item as a real run would. */
function run(request: string, folder: string, files: string[], moves: Array<[name: string, sub: string]>, between: (root: string) => void = () => undefined, before: (root: string) => void = () => undefined, asList = false) {
  const root = path.join(dir, folder); fs.mkdirSync(root, { recursive: true });
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), f); }
  const watch = new SortWatch(plainSortOf(request), dir); if (moves.length > 2) before(root);
  const req = submitRequest(db, { clientId: 'c', currentMessage: request, requestedMode: 'baat_kar', conversationId: null, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${Math.random()}`, toolPermissionPolicy: {} } as unknown as Parameters<typeof submitRequest>[1]);
  const att = req.attempt.id;
  const calls = moves.map(([name, sub], i) => {
    const from = path.join(root, name); const to = path.join(root, sub, name); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to); if (i === moves.length - 2 || moves.length === 1) between(root);
    const args = { from: `${folder}/${name}`, to: `${folder}/${sub}/${name}` };
    db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?)', [`inv${i}`, att, 'move_file', '{}', 'succeeded', new Date(1000 + i).toISOString(), new Date(1000 + i).toISOString()]);
    db.run('INSERT INTO tool_execution_journal (invocationId, attemptId, toolName, argsJson, status, effect, refsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [`inv${i}`, att, 'move_file', JSON.stringify(args), 'succeeded', 'modified', JSON.stringify([{ kind: 'file', id: to, role: 'modified' }, { kind: 'file', id: args.to, role: 'modified' }]), new Date(1000 + i).toISOString(), new Date(1000 + i).toISOString()]);
    return { tool: 'move_file', status: 'completed' as const, args, result: { content: [{ type: 'text', text: `Moved ${args.from} to ${args.to}` }], details: { success: true, verification: watch.done(verifyFileMove({ from, to }, { bytes: name.length }, request), { from, to }) } } };
  });
  if (asList) calls.unshift({ tool: 'move_file', status: 'completed' as const, args: { items: moves.map(([name, sub]) => ({ from: name, to: sub })) } as never, result: { content: [{ type: 'text', text: 'DONE' }], details: { success: true, partsRecorded: true, steps: moves.map(([label]) => ({ label, state: 'done' })) } } as never });
  const judged = judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0 });
  const receipt = buildTurnReceipt({ db, attemptId: att, requestId: req.request.id, conversationId: null, requestText: request, judged, cancelled: false, withheldClaims: 0, leadLine: false, selectedFolder: dir });
  return { judged, receipt, item: closeItem(receipt, 'Sorted.\nStill open: nothing'), att };
}

describe('a sorting job', () => {
  const REQUEST = 'Sort the 4 files in the folder "scans" into two subfolders: letters (pdf), pictures (jpg, png). Change nothing in them.';
  const FILES = ['a.pdf', 'b.jpg', 'c.png', 'd.pdf'];

  it('is done and checked when the whole folder follows the rule', () => {
    const r = run(REQUEST, 'scans', FILES, [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures'], ['d.pdf', 'letters']]);
    expect(r.judged.reason).toMatch(/4 files sorted: letters 2, pictures 2/);
    expect(r.receipt).toMatchObject({ state: 'VERIFIED', dimensions: { scope: { result: 'within', extras: [], pending: [] } } });
    expect(r.item).toEqual({ status: 'succeeded', open: [] });
  });

  it('by type with plain names, sent as one list: the list around the moves is not judged a second time', () => {
    const r = run('Sort the files in Messy into folders by type: Pictures and Texts.', 'Messy', ['a.png', 'b.jpg', 'c.txt'], [['a.png', 'Pictures'], ['b.jpg', 'Pictures'], ['c.txt', 'Texts']], undefined, undefined, true);
    expect(r.judged.reason).toMatch(/3 files sorted: Pictures 2, Texts 1/);
    expect(r.judged.state).toBe('verified');
  });

  it('is not when one file is left', () => {
    expect(run(REQUEST, 'scans', FILES, [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures']]).item.status).toBe('unverified');
  });
  it('is not when a file is in the wrong folder', () => {
    const r = run(REQUEST, 'scans', FILES, [['a.pdf', 'pictures'], ['b.jpg', 'pictures'], ['c.png', 'pictures'], ['d.pdf', 'letters']]);
    expect(r.item.status).toBe('unverified');
    expect(r.receipt.dimensions.scope.pending).toHaveLength(1);
  });
  it('is not when fewer files were there than the request says', () => {
    expect(run(REQUEST, 'scans', FILES.slice(0, 3), [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures']]).item.status).toBe('unverified');
  });

  it.each<[string, string, string[], Array<[string, string]>, ((root: string) => void)?]>([
    ['another folder was sorted, one named like a word of the request', 'files', FILES, [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures'], ['d.pdf', 'letters']]],
    ['a file vanished on the way', 'scans', FILES, [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures']], (root) => fs.rmSync(path.join(root, 'd.pdf'))],
    ['a file was changed on the way', 'scans', FILES, [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures'], ['d.pdf', 'letters']], (root) => fs.appendFileSync(path.join(root, 'letters', 'a.pdf'), 'x')],
    ['a file lies in a subfolder nobody named', 'scans', [...FILES, 'more/e.pdf'], [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures'], ['d.pdf', 'letters']]],
    ['a file of no named type is left', 'scans', ['a.pdf', 'b.jpg', 'c.png', 'x.exe'], [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures']]],
  ])('is not when %s', (_why, folder, files, moves, between) => {
    for (const request of [REQUEST, REQUEST.replace('4 ', '')]) {
      expect(run(request, folder, files, moves, between).item.status).toBe('unverified');
      fs.rmSync(path.join(dir, folder), { recursive: true, force: true }); db.run('DELETE FROM tool_execution_journal'); db.run('DELETE FROM tool_invocations');
    }
  });

  it('is not when a file vanished after the turn began, before the first move', () => {
    const r = run(REQUEST.replace('4 ', ''), 'scans', FILES, [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures']], undefined, (root) => fs.rmSync(path.join(root, 'd.pdf')));
    expect(r.item.status).toBe('unverified');
  });

  it('in a list the person\'s own line decides: an exception the planner dropped is not lost', () => {
    const BRIEF = 'Sort the files in the folder "scans" into letters (pdf), pictures (jpg, png)';
    const ruleWith = (line: string | null) => {
      const ask = (text: string) => submitRequest(db, { clientId: 'c', currentMessage: text, requestedMode: 'baat_kar', conversationId: createConversation(db, { mode: 'baat_kar', actor: 'test' }).id, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${Math.random()}`, toolPermissionPolicy: {} } as unknown as Parameters<typeof submitRequest>[1]);
      const lead = ask(line === null ? 'Sort my scans tonight' : `Work through this list:\n1. ${line}\n2. Water the plants`);
      const m = createMission(db, { conversationId: lead.request.conversationId!, parentAttemptId: lead.attempt!.id, clientId: 'c', objective: 'Do the jobs of the list', workspaceRoot: dir, list: { maxWorkMs: 3_600_000, until: null }, steps: [{ agentId: 'operations', title: 'sort', brief: BRIEF, doneWhen: 'the files are sorted' }, { agentId: 'operations', title: 'plants', brief: 'Water the plants today', doneWhen: 'they are watered' }] });
      const child = startDelegation(db, { parentAttemptId: lead.attempt!.id, toAgentId: 'operations', brief: BRIEF, clientId: 'c', defaults: {}, workspaceRoot: dir, conversation: 'own' }).attemptId!;
      updateMissionStep(db, m.steps[0].id, { status: 'running', childAttemptId: child });
      const rule = sortFor(db, child, BRIEF); updateMission(db, m.id, { status: 'cancelled' }); return rule;
    };
    expect(ruleWith('Sort the 4 files in the folder scans into two subfolders of scans: letters (pdf), pictures (jpg, png). Change nothing in them.')).toMatchObject({ source: 'scans', count: 4 });
    expect(ruleWith('Sort the files in the folder scans into letters (pdf), pictures (jpg, png), but leave logo.png')).toBeNull();
    expect(ruleWith('Sort the files in the folder scans into letters (pdf), pictures (jpg)')).toBeNull();
    expect(ruleWith(null)).toBeNull();
  });

  it('the same folder name somewhere else is not the folder', () => {
    fs.mkdirSync(path.join(dir, 'old', 'scans'), { recursive: true });
    expect(run(REQUEST, 'old/scans', FILES, [['a.pdf', 'letters'], ['b.jpg', 'pictures'], ['c.png', 'pictures'], ['d.pdf', 'letters']]).item.status).toBe('unverified');
  });

  it('German: the same', () => {
    const r = run('Sortiere die 3 Dateien im Ordner eingang in Unterordner: "Tabellen" (xlsx, csv), "Texte" (txt).', 'eingang', ['k.xlsx', 'l.csv', 'm.txt'], [['k.xlsx', 'Tabellen'], ['l.csv', 'Tabellen'], ['m.txt', 'Texte']]);
    expect(r.item).toEqual({ status: 'succeeded', open: [] });
  });

  it('any other move is told to the judge as a move, with where the file came from', () => {
    const r = run('Put the old drafts into the archive and leave plan.md where it is.', 'work', ['draft1.txt'], [['draft1.txt', 'archive']]);
    const [c] = r.receipt.dimensions.scope.pending;
    expect(c).toMatchObject({ kind: 'modify', movedFrom: path.join(dir, 'work', 'draft1.txt') });
    expect(scopeJudgePrompt('Put the old drafts into the archive', [c])).toMatch(/m1: moved \(content unchanged\) the file ".*draft1\.txt" to ".*archive/);
  });

  it('a file that was moved and then rewritten counts as changed', () => {
    const r = run(REQUEST, 'scans', ['a.pdf'], [['a.pdf', 'letters']]); const file = path.join(dir, 'scans', 'letters', 'a.pdf');
    db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt) VALUES ('w', ?, 'write_file', '{}', 'succeeded', ?, ?)", [r.att, new Date().toISOString(), new Date().toISOString()]);
    db.run("INSERT INTO tool_execution_journal (invocationId, attemptId, toolName, argsJson, status, effect, refsJson, startedAt, endedAt) VALUES ('w', ?, 'write_file', '{}', 'succeeded', 'modified', ?, ?, ?)", [r.att, JSON.stringify([{ kind: 'file', id: file, role: 'modified' }]), new Date().toISOString(), new Date().toISOString()]);
    const c = partitionScope(collectTurnEvidence(db, r.att), REQUEST, [], dir, plainSortOf(REQUEST)).candidates;
    expect(c).toHaveLength(1); expect(c[0].movedFrom).toBeUndefined();
  });
});
