/** What a job tried out and took away again is no open point in its report (Pandesh's own job on its code, 29 December 2026). */
import { afterEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { collectHandover, looksOnly, renderJobReport } from '../runtime/jobHandover';
import { goesOnAsServer } from '../runtime/longCommand';
import { createPiHarness, type PiHarness } from './support/piHarness';

// The machine on GitHub has no recycle bin, and the one of this PC is nobody's test folder.
vi.mock('../runtime/recycleBin', () => ({ recycleFile: async (file: string) => { fs.rmSync(file); return { ok: true }; } }));
let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });

it('a trial server that went on, was stopped and deleted: neither a failing check nor a missing file; the page stays named', async () => {
  let n = 0; let id = ''; const SERVER = "require('http').createServer((q, r) => r.end('x')).listen(0, () => console.log('ready long on 3991')); setTimeout(() => process.exit(0), 40000);\n";
  h = await createPiHarness({ answer: 'approve', files: { 'old.txt': 'old' }, script: (call) => {
    if (!call.tools.length) return { text: 'GOOD' }; n += 1; id = /cmd_[0-9a-f]+/.exec(JSON.stringify(call.messages))?.[0] ?? id;
    return [{ tool: { name: 'write_file', args: { filePath: 'trial/preview.cjs', content: SERVER } } }, { tool: { name: 'write_file', args: { filePath: 'page.html', content: '<!doctype html><title>Shop</title><h1>Shop</h1>' } } },
      { tool: { name: 'run_checks', args: { command: 'node trial/preview.cjs', timeoutSeconds: 2 } } }, { tool: { name: 'command_stop', args: { id } } }, { tool: { name: 'delete_file', args: { items: [{ path: 'trial/preview.cjs' }, { path: 'old.txt' }] } } }][n - 1] ?? { text: 'The page is in page.html.' };
  } });
  const t = await h.run('Make a page page.html for my shop in this folder and try it with a server of your own, then delete that server file again, and old.txt too.');
  expect(t.toolRows.map((r) => `${r.toolName} ${r.status}`)).toContain('delete_file succeeded');
  const facts = collectHandover(h.db, t.attemptId); const report = renderJobReport(facts, 'It is done.', Date.now());
  expect(facts.actions.map((a) => a.what).join()).toBe('delete_file old.txt'); expect(facts.files.map((f) => f.path).join()).toContain('page.html'); expect(report).not.toMatch(/preview\.cjs — |check failing now|missing on disk/);
}, 90_000);
it('a test that goes on is still open', () => { expect(goesOnAsServer('node server.js', 'STILL RUNNING after 3 s')).toBe(true); expect(goesOnAsServer('npm test', 'STILL RUNNING after 3 s')).toBe(false); expect(goesOnAsServer('node server.js', 'Error')).toBe(false); });
it('a command that only looks is no check', () => {
  for (const c of ['git status --porcelain && echo ---- && git diff --stat HEAD -- a.ts', 'git log -3', 'dir']) expect(looksOnly(c, 'C:/work'), c).toBe(true);
  for (const c of ['npm test', 'git status && npm test', 'node check.js', '', 'echo x > a.txt']) expect(looksOnly(c, 'C:/work'), c).toBe(false);
});
