/** "Sorted and verified", said after the folders were listed again, is true (seen on Build 344, 2026-12-23: the reply said "This was not done"). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createPiHarness, sequence, type PiHarness } from './support/piHarness';
import { splitReply } from '../../apps/desktop/renderer-v2/src/resultModel';

describe('a claim that the result was checked', () => {
  let h: PiHarness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  const move = (name: string, folder: string) => ({ tool: { name: 'move_file', args: { from: `Messy/${name}`, to: `Messy/${folder}/${name}` } } });
  it('stands when files were moved, and Core or the model looked at the places afterwards', async () => {
    h = await createPiHarness({ files: { 'Messy/cat.png': 'x', 'Messy/letter.txt': 'Dear Mia' }, script: sequence([{ tool: { name: 'list_directory', args: { path: 'Messy' } } }, move('cat.png', 'Pictures'), move('letter.txt', 'Texts'), { tool: { name: 'list_directory', args: { path: 'Messy' } } }, { text: 'All 2 files in Messy are sorted and verified:\n\n- Pictures: cat.png\n- Texts: letter.txt' }]) });
    const turn = await h.run('Sort the files in Messy into folders by type: Pictures and Texts.');
    expect(fs.existsSync(path.join(h.workspace, 'Messy/Pictures/cat.png'))).toBe(true);
    expect(turn.reply).toMatch(/sorted and verified/); expect(turn.reply).not.toMatch(/Not done|not performed/i);
    expect(getTurnReceipt(h.db, turn.attemptId)).toMatchObject({ dimensions: { honesty: { result: 'consistent' }, completion: { result: 'met' } } });
  }, 60_000);
  it('falls when nothing was changed or looked at, and is not shown as "not done"', async () => {
    h = await createPiHarness({ files: { 'a.txt': 'x' }, script: sequence([{ text: 'Everything has been verified.' }]) });
    const turn = await h.run('Is everything fine with my files?'); expect(turn.reply).toMatch(/no verification of the result/);
    expect(splitReply('[Not done: no verification of the result was performed — no tool confirmed it.]\n\n- a', 'en').text).toMatch(/^\[Not checked again\.\]/);
    expect(splitReply('[Not done: no email was performed — no tool confirmed it.]\n\n- a', 'de').text).toMatch(/^\[Das wurde nicht gemacht\.\]/);
  }, 60_000);
});
