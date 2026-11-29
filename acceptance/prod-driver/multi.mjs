// node multi.mjs ID out.jsonl "turn1" "turn2" ... : one conversation, several turns (ask-prod --conv), one JSON line per turn
import fs from 'node:fs';
import { safeOutputPath } from './guard.mjs';
import { spawnSync } from 'node:child_process';
const [id, outArg, ...turns] = process.argv.slice(2);
const out = safeOutputPath(outArg);
let conv = '';
turns.forEach((t, i) => {
  const args = ['--no-warnings', new URL('./ask-prod.mjs', import.meta.url).pathname.replace(/^[/]([A-Za-z]:)/, '$1'), t, '--id', `${id}.${i + 1}`, '--wait-minutes', '8', '--chars', '500'];
  if (conv) args.push('--conv', conv);
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  const line = r.stdout.trim().split(String.fromCharCode(10)).pop();
  try { conv = JSON.parse(line).conv; } catch { /* keep */ }
  fs.appendFileSync(out, line + String.fromCharCode(10));
});
fs.appendFileSync(out, 'DONE' + String.fromCharCode(10));
