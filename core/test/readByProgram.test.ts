/** A folder a program went through is read, and what the program made is named in the job report (packaged app, 27 Dec 2026). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { collectHandover, renderHandover, renderJobReport } from '../runtime/jobHandover';
import { readByProgram } from '../runtime/readByProgram';

let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
const PROGRAM = "import fs from 'node:fs';\nconst all = fs.readdirSync('reports').map((f) => f + ',' + fs.readFileSync('reports/' + f, 'utf8').trim());\nfs.mkdirSync('pages', { recursive: true }); for (let i = 0; i < 5; i += 1) fs.writeFileSync(`pages/p${i}.md`, 'x');\nfs.writeFileSync('register.csv', all.join('\\n'));\n";
const reports = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`reports/r${i}.txt`, `amount ${i}\n`]));

it('says nothing of unopened documents, and lists the results before the helper', async () => {
  let n = 0; h = await createPiHarness({ files: reports, script: () => { n += 1; return n === 1 ? { tool: { name: 'list_directory', args: { dirPath: 'reports' } } } : n === 2 ? { tool: { name: 'write_file', args: { filePath: 'collect.mjs', content: PROGRAM } } } : n === 3 ? { tool: { name: 'run_checks', args: { command: 'node collect.mjs' } } } : { text: 'register.csv holds all 14 reports.' }; } });
  const t = await h.run('Put every report in the folder reports into register.csv, one line for each of them.');
  expect(t.toolRows.map((r) => `${r.toolName} ${r.status}`)).toContain('run_checks succeeded'); expect(t.reply).toContain('register.csv holds all 14 reports.'); expect(t.reply).not.toContain('Not fully compared');
  const facts = collectHandover(h.db, t.attemptId); const report = renderJobReport(facts, 'It is done.', Date.now());
  expect(report).toContain('- made by its programs: pages/ (5 files), register.csv\n- written directly: collect.mjs'); expect(renderHandover(facts, { purpose: 'round', round: 2 })).toContain('ALSO NEW IN THE FOLDER, made by programs of this job (not checked): pages/ (5 files), register.csv');
}, 90_000);

describe('readByProgram', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byprog-')); const call = (command: string, status = 'completed') => [{ tool: 'run_checks', status, args: { command } }] as never;
  fs.writeFileSync(path.join(dir, 'a.py'), "import os\n# goes through 'letters'\nfor f in os.listdir('reports'):\n  print(open('prices.csv').read())\n"); fs.writeFileSync(path.join(dir, 'b.py'), "print('reports')\n");
  it('counts a folder it goes through and a file it names, no more', () => {
    const read = readByProgram(call('python a.py'), dir); expect(read(path.join(dir, 'reports'))).toBe(true); expect(read(path.join(dir, 'prices.csv'))).toBe(true); expect(read(path.join(dir, 'letters'))).toBe(false); expect(read(path.join(dir, 'other.csv'))).toBe(false);
    expect(readByProgram(call('python b.py'), dir)(path.join(dir, 'reports'))).toBe(false); expect(readByProgram(call('python a.py', 'failed'), dir)(path.join(dir, 'reports'))).toBe(false); expect(readByProgram(call('python gone.py'), dir)(path.join(dir, 'reports'))).toBe(false); expect(readByProgram(call('python a.py'), null)(path.join(dir, 'reports'))).toBe(false);
  });
});
