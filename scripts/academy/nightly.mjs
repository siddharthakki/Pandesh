#!/usr/bin/env node
/**
 * Academy nightly pass (Phase 2, scratch only). Run with tsx so it can load Core's TypeScript:
 *
 *   PANDESH_SCRATCH_ROOT=<scratch env> npx tsx scripts/academy/nightly.mjs --data <scratch env>\profile --spell <id> --cases cases.json [--candidates c.json] [--propose] [--minutes 30]
 *
 * cases.json  = { "train": [folders], "holdout": [folders], "refuse": [folders] }
 * --candidates = a JSON list [{ "name", "spec" }]; --propose asks the local model (llama-swap, loopback only) for two repairs,
 * shown the failing training files' first lines and the active spec. It is a free local model: no cloud, no paid API.
 * Gate between cases: the GPU must be idle (nvidia-smi utilization below 30 %) and the time budget not spent; otherwise the
 * pass stops and the next run resumes from its checkpoint. Refuses any data folder outside PANDESH_SCRATCH_ROOT (required). Never activates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runAcademy, assertScratch } from '../../core/runtime/academy.ts';
import { getSpell, runSpecIn } from '../../core/runtime/spellForge.ts';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => { if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]); return acc; }, []));
const dataDir = String(args.data ?? '');
assertScratch(dataDir);
const spellId = String(args.spell ?? '');
const cases = JSON.parse(fs.readFileSync(String(args.cases), 'utf8'));
const deadline = Date.now() + Number(args.minutes ?? 30) * 60_000;
const BASE = (process.env.PANDESH_LLAMA_SWAP_URL || 'http://127.0.0.1:18090').replace(/\/+$/, '');
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error('the model endpoint must be loopback');

function gpuBusy() {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 5000 });
    const util = Math.max(...out.trim().split(/\r?\n/).map(Number));
    return util >= 30 ? `GPU busy (${util} %)` : null;
  } catch { return null; }
}
let modelPhase = false;
const gate = () => (Date.now() > deadline ? 'time budget spent' : modelPhase ? null : gpuBusy());

async function propose() {
  const rec = getSpell(dataDir, spellId);
  const active = rec?.versions.find((v) => v.version === rec.active);
  if (!active) throw new Error('no active version');
  const samples = [];
  for (const folder of cases.train) for (const n of fs.readdirSync(folder).slice(0, 4)) samples.push(`--- ${n}\n${fs.readFileSync(path.join(folder, n), 'utf8').split(/\r?\n/).slice(0, 8).join('\n')}`);
  const failing = [];
  for (const folder of cases.train) { const tmp = path.join(dataDir, 'academy', 'probe'); fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(path.join(tmp, 'in'), { recursive: true }); for (const n of fs.readdirSync(folder)) fs.copyFileSync(path.join(folder, n), path.join(tmp, 'in', n)); const r = await runSpecIn(active.spec, path.join(tmp, 'in'), path.join(tmp, 'out')); if (!r.plan.ok) failing.push(...r.plan.problems); fs.rmSync(tmp, { recursive: true, force: true }); }
  const prompt = `You repair a typed file-organizing spell. Current spec (JSON):\n${JSON.stringify(active.spec)}\nIt fails on these training files:\n${failing.join('\n')}\nSample files:\n${samples.join('\n')}\nReturn ONLY a JSON array of exactly two objects {"name": "...", "spec": <full corrected spec with the same id, schema 1, the same keys>}. Each field pattern is a JavaScript regular expression with exactly one capture group. Keep the old layout working too.`;
  if (gpuBusy()) throw new Error('GPU busy; no proposal this time');
  modelPhase = true;
  const res = await fetch(`${BASE}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: String(args.model ?? 'strata-qwen4-35b-a3b-iq3xxs'), messages: [{ role: 'user', content: prompt }], temperature: 0.4, max_tokens: 2500 }) });
  modelPhase = false;
  if (!res.ok) throw new Error(`model endpoint: HTTP ${res.status}`);
  const text = (await res.json()).choices?.[0]?.message?.content ?? '';
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) throw new Error('the model returned no JSON list');
  return JSON.parse(m[0]).slice(0, 2).map((c, i) => ({ name: `model-${i + 1}${c.name ? `: ${String(c.name).slice(0, 40)}` : ''}`, spec: c.spec }));
}

const t0 = Date.now();
const candidates = args.candidates ? JSON.parse(fs.readFileSync(String(args.candidates), 'utf8')) : [];
if (args.propose) candidates.push(...await propose());
const report = await runAcademy({ dataDir, spellId, candidates, cases, gate });
console.log(JSON.stringify({ seconds: Math.round((Date.now() - t0) / 1000), stoppedEarly: report.stoppedEarly, baseline: report.baseline.passed, candidates: report.candidates.map((c) => ({ name: c.name, passed: c.passed, errors: c.errors.slice(0, 3) })), decision: report.decision }, null, 2));
