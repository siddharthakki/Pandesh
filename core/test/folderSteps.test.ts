import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import JSZip from 'jszip';
import { folderStep } from '../runtime/folderSteps';
import { undoReceipt } from '../runtime/undoReceipts';

let root: string; let here: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-folder-')); here = path.join(root, 'in'); fs.mkdirSync(here); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const put = (rel: string, text = rel) => { const f = path.join(here, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const tree = (dir = here): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(path.join(dir, e.name)).map((x) => `${e.name}/${x}`).concat(`${e.name}/`) : [e.name])).sort();
const go = async (step: Record<string, string>) => { const r = await folderStep(step as never, { here, roots: [root] }); return `${r.state}: ${r.note}`; };

describe('files are worked on directly', () => {
  it('sorts files, by name or by type', async () => {
    for (const f of ['beach.jpg', 'cat.JPG', 'plan.docx', 'readme.txt']) put(f);
    expect(await go({ action: 'new_folder', text: 'pictures' })).toMatch(/^done: .*pictures is there \(checked on disk\)/);
    expect(await go({ action: 'new_folder', text: 'pictures' })).toMatch(/^done: .*already there/);
    expect(await go({ action: 'move_to', name: '*.jpg', text: 'pictures' })).toMatch(/^done: "beach.jpg", "cat.JPG" moved to .*pictures/);
    expect(await go({ action: 'copy_to', name: 'plan', text: path.join(here, 'pictures') })).toMatch(/^done: "plan.docx" copied/);
    expect(tree()).toEqual(['pictures/', 'pictures/beach.jpg', 'pictures/cat.JPG', 'pictures/plan.docx', 'plan.docx', 'readme.txt']);
  });
  it('renames one file, keeps its type, and never over another', async () => {
    put('scan001.txt', 'one'); put('b.txt', 'two');
    expect(await go({ action: 'rename', name: 'scan001', text: 'contract-page-1' })).toMatch(/^done: "scan001.txt" is now "contract-page-1.txt"/);
    expect(await go({ action: 'rename', name: 'contract-page-1.txt', text: 'b.txt' })).toMatch(/^failed: "b.txt" is already in this folder; nothing was renamed/);
    expect(await go({ action: 'rename', name: 'b.txt', text: 'B.txt' })).toMatch(/^done/);
    expect(tree()).toEqual(['B.txt', 'contract-page-1.txt']);
  });
  it('a move can be undone', async () => {
    put('a.txt', 'one'); fs.mkdirSync(path.join(here, 'to')); const undo = { dataDir: path.join(root, 'data'), conversationId: 'c' };
    await folderStep({ action: 'move_to', name: 'a.txt', text: 'to' }, { here, roots: [root], undo }); expect(tree()).toEqual(['to/', 'to/a.txt']);
    expect(undoReceipt(undo.dataDir, 'c').ok).toBe(true); expect(tree()).toEqual(['a.txt', 'to/']);
  });
  it('one clash, and nothing of a group is moved', async () => {
    put('a.jpg', 'new'); put('b.jpg'); put('to/a.jpg', 'old');
    expect(await go({ action: 'move_to', name: '*.jpg', text: 'to' })).toMatch(/"a.jpg" already exists in .*nothing was replaced and nothing was moved/);
    expect(tree()).toEqual(['a.jpg', 'b.jpg', 'to/', 'to/a.jpg']); expect(fs.readFileSync(path.join(here, 'to/a.jpg'), 'utf8')).toBe('old');
  });
  it('packs a folder with its subfolders and umlauts, and unpacks it again', async () => {
    put('trip/day1.txt', 'Porto'); put('trip/costs/Größe.txt', '240 EUR'); fs.mkdirSync(path.join(here, 'trip/empty'));
    expect(await go({ action: 'zip', name: 'trip', text: 'trip.zip' })).toMatch(/^done: .*trip\.zip holds 2 files \(read back\)/);
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(here, 'trip.zip')));
    expect(Object.keys(zip.files).sort()).toEqual(['trip/', 'trip/costs/', 'trip/costs/Größe.txt', 'trip/day1.txt', 'trip/empty/']);
    expect(await go({ action: 'zip', name: 'trip' })).toMatch(/trip\.zip is already there; nothing was replaced/);
    expect(await go({ action: 'unzip', name: 'trip.zip', text: 'copy' })).toMatch(/^done: 2 files are in .*copy/);
    expect(fs.readFileSync(path.join(here, 'copy/trip/costs/Größe.txt'), 'utf8')).toBe('240 EUR');
    expect(await go({ action: 'unzip', name: 'trip.zip', text: 'copy' })).toMatch(/already in .*nothing was unpacked/);
  });
  it('stays in its folders, also when a ZIP file points out of them', async () => {
    put('a.txt'); const out = path.join(os.tmpdir(), 'somewhere');
    for (const s of [{ action: 'move_to', name: 'a.txt', text: os.tmpdir() }, { action: 'new_folder', text: out }, { action: 'copy_to', name: path.join(os.tmpdir(), 'x.txt'), text: here }, { action: 'zip', name: 'a.txt', text: `${out}.zip` }]) expect(await go(s), JSON.stringify(s)).toMatch(/^failed: Pandesh works on files only inside/);
    const evil = new JSZip(); evil.file('../../evil.txt', 'x'); fs.writeFileSync(path.join(here, 'evil.zip'), await evil.generateAsync({ type: 'nodebuffer' }));
    expect(await go({ action: 'unzip', name: 'evil.zip' })).toMatch(/would land outside the folder; nothing was unpacked/);
    expect(tree()).toEqual(['a.txt', 'evil.zip']); expect(fs.existsSync(path.join(root, 'evil.txt'))).toBe(false);
  });
  it('says what is missing when the window shows no folder, also for a full path', async () => {
    put('trip/day1.txt');
    const evil = new JSZip(); evil.file('x.txt', 'x'); fs.writeFileSync(path.join(here, 'x.zip'), await evil.generateAsync({ type: 'nodebuffer' }));
    const run = async (step: Record<string, string>) => { const r = await folderStep(step as never, { here: undefined, roots: [root] }); return `${r.state}: ${r.note}`; };
    expect(await run({ action: 'zip', name: path.join(here, 'trip') })).toMatch(/the window shows no folder/);
    expect(await run({ action: 'unzip', name: path.join(here, 'x.zip') })).toMatch(/the window shows no folder/);
    expect(tree()).toEqual(['trip/', 'trip/day1.txt', 'x.zip']);
  });
  it('says what is there when a name fits nothing, and asks when it fits two', async () => {
    put('plan.txt'); put('plan.docx'); put('dir/x');
    expect(await go({ action: 'rename', name: 'plam.txt', text: 'x' })).toMatch(/no file or folder named "plam.txt".*it holds: "dir", "plan.docx", "plan.txt"/);
    expect(await go({ action: 'rename', name: 'plan', text: 'x' })).toMatch(/"plan" fits "plan.docx", "plan.txt"; give the whole name/);
    expect(await go({ action: 'move_to', name: 'dir', text: 'dir' })).toMatch(/cannot go into itself/);
    expect(await go({ action: 'move_to', name: 'plan.txt', text: 'nowhere' })).toMatch(/not a folder that exists. Make it first/);
  });
});
