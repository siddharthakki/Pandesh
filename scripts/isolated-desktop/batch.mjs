/**
 * The everyday tasks with a real model: each once; or, with --times 3, every one three times.
 *
 *   node scripts/isolated-desktop/batch.mjs                 says what would run; loads nothing
 *   node scripts/isolated-desktop/batch.mjs --start         runs it. Only when the graphics card is free.
 *   options: --model <name>  --only note-write,files-sort  --times 3
 *
 * It stops at once when text of a file is lost, a file that had to stay is overwritten, or a change is made twice (faults.mjs).
 * Card rules are in card.mjs. The model is unloaded at the end, also after an error or Ctrl+C.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, parseTask } from './lib.mjs';
import { CARD, coolDown, otherModelLoaded, unload } from './card.mjs';
import { faultsOf } from './faults.mjs';
import { runTask } from './run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL = 'gemma4:26b-a4b-ud-q4kxl-ctx32k';
export const EVERYDAY = ['note-write', 'note-change-line', 'note-replace-all', 'files-sort', 'files-rename', 'note-name-taken', 'note-copy-value', 'files-zip', 'note-missing-file', 'browser-form'];

const option = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
let stopped = false;

/** One run; its evidence says how it went. */
async function once(task, model) {
  let e = null; let file = null; let text = '';
  try { ({ evidence: e, file } = await runTask(fs.readFileSync(path.join(here, 'tasks', `${task}.json`), 'utf8'), { model, stopped: () => stopped })); } catch (err) { text = err.message; }
  const text0 = fs.readFileSync(path.join(here, 'tasks', `${task}.json`), 'utf8');
  const faults = file ? faultsOf(parseTask(text0), path.join(path.dirname(file), 'out', 'workspace')) : [];
  return { task, pass: e?.pass === true, faults, seconds: e?.result?.seconds ?? null, tools: e?.result?.tools?.length ?? null, modelCalls: e?.relay?.passed ?? null, paused: e?.card?.pausedMs ? Math.round(e.card.pausedMs / 1000) : 0, highest: e?.card?.highest ?? null, why: e ? e.problem ?? (e.checks ?? []).filter((c) => !c.ok).map((c) => `${c.file}: ${c.found}`).join('; ').slice(0, 200) : text.slice(0, 200), evidence: file };
}

async function main() {
  const model = option('--model') ?? MODEL;
  const times = option('--times') === undefined ? 1 : Number(option('--times'));
  if (!(Number.isInteger(times) && times >= 1 && times <= 10)) throw new Error('--times needs a whole number from 1 to 10');
  const tasks = (option('--only')?.split(',') ?? EVERYDAY).filter(Boolean);
  for (const t of tasks) parseTask(fs.readFileSync(path.join(here, 'tasks', `${t}.json`), 'utf8'));
  if (!process.argv.includes('--start')) {
    console.log(`Would run with ${model}: ${tasks.join(', ')}\nevery task ${times} time(s), ${times * tasks.length} run(s).\nCard: cool to ${CARD.startAt} C or ${CARD.startWaitMs / 60_000} minutes first, pause at ${CARD.pauseAt} C until ${CARD.resumeAt} C, unload at the end.\nNothing was loaded. Add --start when the graphics card is free.`);
    return 0;
  }
  // Two big models on one card fill the PC's memory and slow everything down (2026-12-23).
  const other = await otherModelLoaded(model);
  if (other) { console.log(`Not started: ${other} is loaded. Unload it first, or run the tasks with it.`); return 2; }
  const out = path.join(HOME, `batch-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}.json`);
  const rows = [];
  const add = (row) => { rows.push(row); fs.writeFileSync(out, JSON.stringify({ model, rows }, null, 2)); console.log(`${row.pass ? 'PASS' : 'FAIL'} ${row.task} (run ${row.run}) ${row.seconds ?? '-'} s, ${row.modelCalls ?? '-'} model calls, highest ${row.highest ?? '-'} C${row.pass ? '' : ` | ${row.why}`}${row.faults.map((f) => ` | ${f.kind.toUpperCase()} ${f.file}: ${f.what}`).join('')}`); if (row.faults.length) stopped = true; };
  const stop = () => { stopped = true; };
  process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGBREAK', stop);
  try {
    await coolDown({ log: console.log, stopped: () => stopped });
    for (const t of tasks) { if (stopped) break; add({ run: 1, ...(await once(t, model)) }); }
    // The whole round again, not one task three times in a row: a run never leans on the one just before it.
    for (let run = 2; run <= times; run++) for (const t of tasks) { if (stopped) break; add({ run, ...(await once(t, model)) }); }
  } finally { console.log(/^llama-swap#/.test(model) ? 'The model stays ready in llama-swap.' : await unload(model) ? 'The model is unloaded.' : `The model may still be on the card: ollama stop ${model}`); }
  const bad = rows.find((r) => r.faults.length);
  if (bad) console.log(`Stopped: ${bad.task}: ${bad.faults.map((f) => `${f.kind} ${f.file}`).join(', ')}. This must be understood before anything else runs.`);
  const first = rows.filter((r) => r.run === 1);
  if (times > 1) for (const t of tasks) { const mine = rows.filter((r) => r.task === t); console.log(`${t}: ${mine.filter((r) => r.pass).length} of ${mine.length}`); }
  console.log(`first try: ${first.filter((r) => r.pass).length} of ${first.length}; all runs: ${rows.filter((r) => r.pass).length} of ${rows.length}; results: ${out}`);
  return 0;
}

process.exitCode = await main().catch((e) => { console.error(e.message); return 1; });
