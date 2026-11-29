// node bulk.mjs bulk1.json out.jsonl : runs each [id, prompt] sequentially through ask-prod.mjs, appends one JSON line per run
import fs from 'node:fs';
import { safeOutputPath } from './guard.mjs';
import { spawnSync } from 'node:child_process';
const [file, outArg] = process.argv.slice(2);
const out = safeOutputPath(outArg);
const items = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const [id, prompt] of items) {
  const r = spawnSync(process.execPath, ['--no-warnings', new URL('./ask-prod.mjs', import.meta.url).pathname.replace(/^[/]([A-Za-z]:)/, '$1'), prompt, '--id', `B${id}`, '--wait-minutes', '8', '--chars', '500'], { encoding: 'utf8', cwd: process.cwd() });
  fs.appendFileSync(out, (r.stdout.trim().split('\n').pop() || JSON.stringify({ id: `B${id}`, status: 'error', answer: r.stderr.slice(0, 200), models: [], tools: [], sec: 0, calls: 0 })) + '\n');
}
fs.appendFileSync(out, 'DONE\n');
