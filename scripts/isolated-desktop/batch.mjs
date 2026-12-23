/**
 * The everyday tasks with a real model: each once, then each failed one twice more; or, with --times 3, every one three times.
 *
 *   node scripts/isolated-desktop/batch.mjs                 says what would run; loads nothing
 *   node scripts/isolated-desktop/batch.mjs --start         runs it. Only when the graphics card is free.
 *   options: --model <name>  --only note-write,files-sort  --times 3
 *
 *   node scripts/isolated-desktop/batch.mjs --pair <commit> [--start]
 *     that commit against this checkout: every task three times with each, the order drawn by lot. Stops at once when text is
 *     lost, a file is overwritten or a change is made twice. --old-may-fail: such a fault of the old commit is only counted.
 *
 * Card rules are in card.mjs. The model is unloaded at the end, also after an error or Ctrl+C.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, parseTask } from './lib.mjs';
import { CARD, coolDown, unload } from './card.mjs';
import { PAIR, buildPair, commits, drawOrder, faultsOf, kitHash, removePair, verdict } from './pair.mjs';
import { runTask } from './run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL = 'gemma4:26b-a4b-ud-q4kxl-ctx32k';
export const EVERYDAY = ['note-write', 'note-change-line', 'note-replace-all', 'files-sort', 'files-rename', 'note-name-taken', 'note-copy-value', 'files-zip', 'note-missing-file', 'browser-form'];

const option = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
let stopped = false;

/** One run; its evidence says how it went. */
async function once(task, model, kit) {
  let e = null; let file = null; let text = '';
  try { ({ evidence: e, file } = await runTask(fs.readFileSync(path.join(here, 'tasks', `${task}.json`), 'utf8'), { model, kit, stopped: () => stopped })); } catch (err) { text = err.message; }
  return { task, pass: e?.pass === true, seconds: e?.result?.seconds ?? null, tools: e?.result?.tools?.length ?? null, modelCalls: e?.relay?.passed ?? null, paused: e?.card?.pausedMs ? Math.round(e.card.pausedMs / 1000) : 0, highest: e?.card?.highest ?? null, why: e ? e.problem ?? (e.checks ?? []).filter((c) => !c.ok).map((c) => `${c.file}: ${c.found}`).join('; ').slice(0, 200) : text.slice(0, 200), evidence: file };
}

/** The old commit against this checkout. See pair.mjs. */
async function pair(ref, tasks, rounds, model) {
  const sha = commits(ref); const plan = drawOrder(tasks, rounds); const oldMayFail = process.argv.includes('--old-may-fail');
  const kits = await buildPair(sha);
  const out = path.join(HOME, `batch-pair-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}.json`);
  const rows = []; let ended = null;
  const keep = () => fs.writeFileSync(out, JSON.stringify({ model, kits, rounds, plan, rows, ended, verdict: verdict(rows, plan) }, null, 2));
  try {
    await coolDown({ log: console.log, stopped: () => stopped });
    for (const step of plan) {
      if (stopped) { ended = 'stopped by the user'; break; }
      const kit = kits[step.kit];
      if (kitHash(kit.dir) !== kit.hash) { ended = `the ${step.kit} kit is not the one that was built`; break; }
      let row = await once(step.task, model, kit.dir);
      // A sandbox that did not come up says nothing about Pandesh: once more. Anything after the first model call counts.
      if (!row.pass && !row.modelCalls && !stopped) { console.log(`again, no model call was made: ${row.why}`); row = { ...(await once(step.task, model, kit.dir)), again: row.why }; }
      const faults = row.evidence ? faultsOf(parseTask(fs.readFileSync(path.join(here, 'tasks', `${step.task}.json`), 'utf8')), path.join(path.dirname(row.evidence), 'out', 'workspace')) : [];
      rows.push({ ...step, ...row, faults }); keep();
      console.log(`${rows.length}/${plan.length} ${row.pass ? 'PASS' : 'FAIL'} ${step.kit} ${step.task} (round ${step.round}) ${row.seconds ?? '-'} s, ${row.modelCalls ?? '-'} model calls${row.pass ? '' : ` | ${row.why}`}${faults.map((f) => ` | ${f.kind.toUpperCase()} ${f.file}: ${f.what}`).join('')}`);
      if (faults.length && (step.kit === 'new' || !oldMayFail)) { ended = `${step.kit}, ${step.task}: ${faults.map((f) => `${f.kind} ${f.file}`).join(', ')}`; break; }
    }
  } finally {
    keep();
    console.log(await unload(model) ? 'The model is unloaded.' : `The model may still be on the card: ollama stop ${model}`);
    if (!(await removePair())) console.log(`Windows still holds ${PAIR}; remove it later.`);
  }
  const v = verdict(rows, plan);
  if (ended) console.log(`Ended early: ${ended}`);
  for (const t of tasks) console.log(`${t}: old ${rows.filter((r) => r.task === t && r.kit === 'old' && r.pass).length}, new ${rows.filter((r) => r.task === t && r.kit === 'new' && r.pass).length} of ${rounds}`);
  console.log(`${v.passed ? 'PASSED' : 'NOT PASSED'}: old ${v.old.passes} of ${v.old.runs} (${v.old.faults} faults), new ${v.new.passes} of ${v.new.runs} (${v.new.faults} faults)${v.why.length ? `; ${v.why.join('; ')}` : ''}\nresults: ${out}`);
  return v.passed ? 0 : 1;
}

async function main() {
  const model = option('--model') ?? MODEL;
  const times = option('--times') === undefined ? null : Number(option('--times'));
  if (times !== null && !(Number.isInteger(times) && times >= 1 && times <= 10)) throw new Error('--times needs a whole number from 1 to 10');
  const tasks = (option('--only')?.split(',') ?? EVERYDAY).filter(Boolean);
  for (const t of tasks) parseTask(fs.readFileSync(path.join(here, 'tasks', `${t}.json`), 'utf8'));
  const stop = () => { stopped = true; };
  process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGBREAK', stop);
  const ref = option('--pair');
  if (process.argv.includes('--pair') && !/^\w[\w./~^-]*$/.test(ref ?? '')) throw new Error('--pair needs the old commit');
  if (ref) {
    const sha = commits(ref);
    if (process.argv.includes('--start')) return pair(ref, tasks, times ?? 3, model);
    // Everything that can go wrong without a model is tried now: both kits are built, compared and removed again.
    await buildPair(sha); await removePair();
    console.log(`Would run with ${model}: ${tasks.join(', ')}\n${times ?? 3} round(s), old and new, ${(times ?? 3) * tasks.length * 2} runs. Both kits build.\nNothing was loaded. Add --start when the graphics card is free.`);
    return 0;
  }
  if (!process.argv.includes('--start')) {
    console.log(`Would run with ${model}: ${tasks.join(', ')}\n${times ? `every task ${times} time(s), ${times * tasks.length} runs` : 'each once, then each failed one twice more'}.\nCard: cool to ${CARD.startAt} C or ${CARD.startWaitMs / 60_000} minutes first, pause at ${CARD.pauseAt} C until ${CARD.resumeAt} C, unload at the end.\nNothing was loaded. Add --start when the graphics card is free.`);
    return 0;
  }
  const out = path.join(HOME, `batch-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}.json`);
  const rows = [];
  const add = (row) => { rows.push(row); fs.writeFileSync(out, JSON.stringify({ model, rows }, null, 2)); console.log(`${row.pass ? 'PASS' : 'FAIL'} ${row.task} (run ${row.run}) ${row.seconds ?? '-'} s, ${row.modelCalls ?? '-'} model calls, highest ${row.highest ?? '-'} C${row.pass ? '' : ` | ${row.why}`}`); };
  try {
    await coolDown({ log: console.log, stopped: () => stopped });
    for (const t of tasks) { if (stopped) break; add({ run: 1, ...(await once(t, model)) }); }
    // The whole round again, not one task three times in a row: a run never leans on the one just before it.
    const again = times ? tasks : rows.filter((r) => !r.pass).map((r) => r.task);
    for (let run = 2; run <= (times ?? 3); run++) for (const t of again) { if (stopped) break; add({ run, ...(await once(t, model)) }); }
  } finally { console.log(await unload(model) ? 'The model is unloaded.' : `The model may still be on the card: ollama stop ${model}`); }
  const first = rows.filter((r) => r.run === 1);
  if (times) for (const t of tasks) { const mine = rows.filter((r) => r.task === t); console.log(`${t}: ${mine.filter((r) => r.pass).length} of ${mine.length}`); }
  console.log(`first try: ${first.filter((r) => r.pass).length} of ${first.length}; all runs: ${rows.filter((r) => r.pass).length} of ${rows.length}; results: ${out}`);
  return 0;
}

process.exitCode = await main().catch((e) => { console.error(e.message); return 1; });
