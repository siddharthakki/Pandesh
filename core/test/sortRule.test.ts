/** "Sort these files into those folders": the rule, the folder on disk, the verdict and the scope question. Lists other than the one it was found with. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { verifyFileMove } from '../runtime/callVerifiers';
import { closeItem } from '../runtime/missionList';
import { scopeJudgePrompt } from '../runtime/scopeJudge';
import { sortRuleOf } from '../runtime/sortRule';
import { evaluateTurnOutcome, judgeTurn } from '../runtime/turnOutcome';
import { buildTurnReceipt, collectTurnEvidence, partitionScope } from '../runtime/turnReceipt';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sort-'))); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const rule = (t: string) => Object.fromEntries([...sortRuleOf(t)].map(([k, v]) => [k, [...v].sort()]));

describe('the rule in the words', () => {
  it('reads folders with their file types, and nothing else', () => {
    expect(rule("Sort the scans into 'letters' (pdf), 'pictures' (jpg, png)")).toEqual({ letters: ['pdf'], pictures: ['jpg', 'png'] });
    expect(rule('Sortiere den Ordner eingang: "Tabellen" (xlsx und csv), "Texte" (.docx, .txt)')).toEqual({ tabellen: ['csv', 'xlsx'], texte: ['docx', 'txt'] });
    expect(rule('Move mp3 and wav files into music; mp4 into films')).toEqual({ music: ['mp3', 'wav'], films: ['mp4'] });
    expect(rule('music: mp3, wav; films: mp4')).toEqual({ music: ['mp3', 'wav'], films: ['mp4'] });
    expect(rule("Sort 12 files in the 'inbox' folder into four subfolders: 'images' (png, jpg), 'documents' (txt), 'data' (csv), and 'audio' (wav, mp3). Move the files without changing them.")).toEqual({ images: ['jpg', 'png'], documents: ['txt'], data: ['csv'], audio: ['mp3', 'wav'] });
    expect(rule('One row per invoice (number, supplier, amount) and a total row')).toEqual({});
  });
});

/** Moves files the way the tool does, and judges and closes the item as a real run would. */
function run(request: string, folder: string, files: string[], moves: Array<[string, string]>) {
  const root = path.join(dir, folder); fs.mkdirSync(root, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(root, f), f);
  const req = submitRequest(db, { clientId: 'c', currentMessage: request, requestedMode: 'baat_kar', conversationId: null, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'corr-1', toolPermissionPolicy: {} } as unknown as Parameters<typeof submitRequest>[1]);
  const att = req.attempt.id;
  const calls = moves.map(([name, sub], i) => {
    const from = path.join(root, name); const to = path.join(root, sub, name); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.renameSync(from, to);
    const args = { from: `${folder}/${name}`, to: `${folder}/${sub}/${name}` };
    db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?)', [`inv${i}`, att, 'move_file', '{}', 'succeeded', new Date(1000 + i).toISOString(), new Date(1000 + i).toISOString()]);
    db.run('INSERT INTO tool_execution_journal (invocationId, attemptId, toolName, argsJson, status, effect, refsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [`inv${i}`, att, 'move_file', JSON.stringify(args), 'succeeded', 'modified', JSON.stringify([{ kind: 'file', id: to, role: 'modified' }, { kind: 'file', id: args.to, role: 'modified' }]), new Date(1000 + i).toISOString(), new Date(1000 + i).toISOString()]);
    return { tool: 'move_file', status: 'completed' as const, args, result: { content: [{ type: 'text', text: `Moved ${args.from} to ${args.to}` }], details: { success: true, verification: verifyFileMove({ from, to }, { bytes: name.length }, request) } } };
  });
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
    const c = partitionScope(collectTurnEvidence(db, r.att), REQUEST, [], dir).candidates;
    expect(c).toHaveLength(1); expect(c[0].movedFrom).toBeUndefined();
  });
});
