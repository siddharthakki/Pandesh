// Routing table from evidence (Build 257): runs owner decision D2's switch-on check on real qualification runs and prints
// the class records to paste into core/shared/modelCapabilities.ts (the table ships with a release; nothing is loaded at
// runtime). Offline, read-only: it reads run folders and writes switch-on.md into the newest run.
//
// usage: npx tsx scripts/routing-switch-on.ts <runId> [<runId> ...]
//   runs live in ~/PandeshPrivate/acceptance/routing-qualification/<runId>/results.jsonl (scripts/qualify-model-routing.mjs)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODEL_CAPABILITIES } from '../core/shared/modelCapabilities';
import { classRecordsFromRows, evaluateSwitchOn, mergeQualRows, switchOnReport, withQualification, type QualPrompt, type QualRow } from '../core/runtime/routing/switchOnCriterion';
import { assessQualification } from '../core/domain/empiricalRouting';

const runIds = process.argv.slice(2).filter((a) => /^rq-[\w-]+$/.test(a));
if (!runIds.length) { console.error('usage: npx tsx scripts/routing-switch-on.ts <runId> [<runId> ...]'); process.exit(2); }
const ROOT = path.join(os.homedir(), 'PandeshPrivate', 'acceptance', 'routing-qualification');
const runs: QualRow[][] = runIds.map((id) => {
  const f = path.join(ROOT, id, 'results.jsonl');
  if (!fs.existsSync(f)) { console.error(`no results for ${id}: ${f}`); process.exit(2); }
  return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as QualRow);
});
const rows = mergeQualRows(runs);
const promptSet = JSON.parse(fs.readFileSync(path.join(__dirname, 'routing-qualification', 'prompts.json'), 'utf8')) as { prompts: QualPrompt[] };
// Only the prompts these runs measured: the check needs >= 2 rows per chosen model and prompt.
const measuredIds = new Set(rows.map((r) => r.id));
const prompts = promptSet.prompts.filter((p) => measuredIds.has(p.id));
const date = new Date().toISOString().slice(0, 10);
const records = classRecordsFromRows(rows, `qualification:${runIds.join('+')}`, date, 'scratch Core (Pi loop, real tools), num_ctx 32768, think off, routing-qual-v1, one model resident at a time');
const table = withQualification(MODEL_CAPABILITIES, records);
const installed = [...new Set(rows.map((r) => r.model))];
const result = evaluateSwitchOn({ rows, prompts, table, installed });
const report = switchOnReport(result, runIds.join('+'));

const lines = [report, '', '## Class records (paste into modelCapabilities.ts after review)', ''];
for (const [model, classes] of Object.entries(records)) {
  lines.push(`### ${model}`);
  for (const [cls, rec] of Object.entries(classes)) {
    if (!rec) continue;
    const tier = assessQualification(rec).tier;
    lines.push(`- ${cls}: ${rec.passCount}/${rec.sampleCount} over ${rec.scenarioCount} scenarios, tools ${rec.toolSelectionCorrect}/${rec.toolSelectionTotal}, median ${rec.medianDurationMs ?? '–'} ms, tier ${tier}`);
  }
}
lines.push('', '```json', JSON.stringify(records, null, 2), '```');
const out = path.join(ROOT, runIds[runIds.length - 1], 'switch-on.md');
fs.writeFileSync(out, lines.join('\n'));
console.log(report);
console.log(`\nwritten: ${out}`);
