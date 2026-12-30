/** A command whose folder stays busy, through the real engine: only the model is scripted. */
import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { folderTurnLimits, inFolderTurn } from '../runtime/folderTurn';

let h: PiHarness; const usual = folderTurnLimits.longestWaitMs;
afterEach(async () => { folderTurnLimits.longestWaitMs = usual; await h.close(); });

it('is not run beside the other one, the model is told so, and it runs once the folder is free', async () => {
  const results: string[] = []; let free!: () => void; let ranWhileBusy: boolean | null = null; let mark = '';
  h = await createPiHarness({ files: { 'mark.mjs': "import fs from 'node:fs'; fs.writeFileSync('ran.txt', 'x'); console.log('marked');\n" }, script: (call) => {
    const last = (call.messages as Array<{ role: string; content?: unknown }>).at(-1)!;
    if (last.role === 'tool') {
      results.push(JSON.stringify(last.content));
      if (results.length > 1) return { text: 'It ran.' };
      ranWhileBusy = fs.existsSync(mark); free();
    }
    return { tool: { name: 'run_checks', args: { command: 'node mark.mjs' } } };
  } });
  const folder = fs.realpathSync.native(h.workspace); mark = path.join(folder, 'ran.txt'); folderTurnLimits.longestWaitMs = 60;
  const other = inFolderTurn('another job', folder, () => new Promise<void>((r) => { free = r; }));
  await h.run('Run the command node mark.mjs in this project folder.');
  await other;
  expect(results[0]).toMatch(/Not run: another job of Pandesh is still running a command in this folder/);
  expect(ranWhileBusy).toBe(false);
  expect(results[1]).toMatch(/Check passed/); expect(fs.existsSync(mark)).toBe(true);
  expect(h.db.all<{ p: string }>("SELECT metadata AS p FROM runtime_events WHERE eventType = 'command_waited_for_folder'").map((e) => JSON.parse(e.p).notRun)).toEqual(['busy']);
}, 90_000);

it('a folder that stays busy is asked for twice and then no more', async () => {
  const results: string[] = []; let free!: () => void;
  h = await createPiHarness({ files: { 'mark.mjs': "console.log('marked');\n" }, script: (call) => {
    const last = (call.messages as Array<{ role: string; content?: unknown }>).at(-1)!;
    if (last.role === 'tool') results.push(JSON.stringify(last.content));
    return results.length < 3 ? { tool: { name: 'run_checks', args: { command: 'node mark.mjs' } } } : { text: 'The folder stays busy, so this check is still open.' };
  } });
  folderTurnLimits.longestWaitMs = 40;
  const other = inFolderTurn('another job', fs.realpathSync.native(h.workspace), () => new Promise<void>((r) => { free = r; }));
  await h.run('Run the command node mark.mjs in this project folder.');
  free(); await other;
  // Sent a third time in the same words, the guard against going round in circles ends the turn.
  expect(results.map((r) => /another job of Pandesh/.test(r))).toEqual([true, true]);
  expect(h.db.all("SELECT 1 FROM runtime_events WHERE eventType = 'command_waited_for_folder'")).toHaveLength(2);
}, 90_000);
