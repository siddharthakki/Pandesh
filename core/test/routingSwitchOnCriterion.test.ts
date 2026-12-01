import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTO_FALLBACK_MODEL as G12, AUTO_PRIMARY_MODEL as G26, AUTO_RETAINED_MODEL as Q27 } from '../shared/approvedModels';
import { MODEL_CAPABILITIES, type ClassEvidence, type ModelCapabilityEntry } from '../shared/modelCapabilities';
import { classRecordsFromRows, evaluateSwitchOn, mergeQualRows, switchOnReport, withQualification, type QualPrompt, type QualRow } from '../runtime/routing/switchOnCriterion';

const prompts = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../scripts/routing-qualification/prompts.json'), 'utf8')) as { prompts: QualPrompt[] }).prompts;
const prov = { source: 'qualification:test', date: '2026-12-01', conditions: 'synthetic test rows' };
const rec = (pass: number, n: number): ClassEvidence => ({ passCount: pass, sampleCount: n, scenarioCount: Math.min(n, 3), provenance: prov });
const rows = (ok: (model: string, p: QualPrompt) => boolean, ms = 5_000): QualRow[] =>
  [G26, Q27, G12].flatMap((model) => prompts.flatMap((p) => [1, 2].map(() => ({ model, id: p.id, class: p.class, success: ok(model, p), toolSelectionOk: ok(model, p), totalMs: ms }))));
const patch = (model: string, classes: ModelCapabilityEntry['classes']): ModelCapabilityEntry[] =>
  MODEL_CAPABILITIES.map((e) => (e.model === model ? { ...e, classes: { ...e.classes, ...classes } } : e));

describe('switch-on criterion for measured routing (D2)', () => {
  it('passes when the measured picks do as well as the static ones', () => {
    const r = evaluateSwitchOn({ rows: rows(() => true), prompts, table: MODEL_CAPABILITIES });
    expect(r.pass).toBe(true);
    expect(r.scenarios.find((s) => s.scenario === 'gpu_free')?.failures).toEqual([]);
    // Reported scenarios still show where the picks move (ComfyUI resident -> 12B).
    expect(r.scenarios.find((s) => s.scenario === 'comfyui_resident')?.picks.every((p) => p.measured === G12)).toBe(true);
  });

  it('fails when the measured policy moves a class to a model that did worse on it', () => {
    const table = patch(G12, { everyday_action: rec(9, 10) }).map((e) => (e.model === G26 ? { ...e, classes: { ...e.classes, everyday_action: rec(3, 5) } } : e));
    const r = evaluateSwitchOn({ rows: rows((m, p) => !(m === G12 && p.class === 'everyday_action')), prompts, table });
    expect(r.pass).toBe(false);
    const gate = r.scenarios.find((s) => s.gated)!;
    expect(gate.picks.filter((p) => p.measured === G12).length).toBeGreaterThan(0);
    expect(gate.failures.join('\n')).toMatch(/everyday_action: measured 0% < static 100%/);
  });

  it('fails when a measured pick carries a poor record, or when rows are missing', () => {
    const allPoor = MODEL_CAPABILITIES.map((e) => ({ ...e, classes: { ...e.classes, build: rec(1, 6) } }));
    expect(evaluateSwitchOn({ rows: rows(() => true), prompts, table: allPoor }).scenarios[0].failures.join('\n')).toMatch(/poor build record/);
    const partial = rows(() => true).filter((r) => !(r.model === G26 && r.id === 'chat-01'));
    expect(evaluateSwitchOn({ rows: partial, prompts, table: MODEL_CAPABILITIES }).scenarios[0].failures.join('\n')).toMatch(/chat-01: fewer than 2/);
  });

  it('fails when the measured picks are more than 10 % slower', () => {
    const table = patch(G12, { chat: rec(10, 10) }).map((e) => (e.model === G26 ? { ...e, classes: { ...e.classes, chat: rec(3, 5) } } : e));
    const slowSmall = rows(() => true).map((r) => (r.model === G12 ? { ...r, totalMs: 60_000 } : r));
    // chat is 5 of 30 prompts; make the 12B so slow that the median across picks moves.
    const r = evaluateSwitchOn({ rows: slowSmall, prompts: prompts.filter((p) => p.class === 'chat'), table });
    expect(r.scenarios[0].failures.join('\n')).toMatch(/median turn time/);
  });

  it('merges a run\'s class records into the table and writes a report without prompt text', () => {
    const merged = withQualification(MODEL_CAPABILITIES, { [G12]: { lookup: rec(6, 6) } });
    expect(merged.find((e) => e.model === G12)?.classes.lookup?.passCount).toBe(6);
    const md = switchOnReport(evaluateSwitchOn({ rows: rows(() => true), prompts, table: merged }), 'rq-test');
    expect(md).toMatch(/Verdict: PASS/);
    for (const p of prompts) expect(md).not.toContain(p.text.slice(0, 25));
  });

  // Lead review of #168 (nits): a missing timing is a gap, never 0 ms; a row whose turn errored counts as a failure.
  it('a missing turn timing is a gap that fails the gate, never 0 ms', () => {
    const noTiming = rows(() => true).map((r) => (r.model === G26 && r.id === 'chat-01' ? { ...r, totalMs: null } : r));
    const r = evaluateSwitchOn({ rows: noTiming, prompts, table: MODEL_CAPABILITIES });
    expect(r.scenarios[0].failures.join('\n')).toMatch(/chat-01: no turn timing recorded/);
    expect(r.scenarios[0].static.medianMs).toBe(5_000);
  });

  it('a row whose turn errored counts as a failed turn, not as a missing one', () => {
    const errored = rows(() => true).map((r) => (r.model === G26 && r.id === 'chat-01' ? { ...r, error: 'POST /v1/submit -> 500', success: true, toolSelectionOk: true } : r));
    const gate = evaluateSwitchOn({ rows: errored, prompts, table: MODEL_CAPABILITIES }).scenarios[0];
    expect(gate.static.perClass.chat).toBeCloseTo(0.8); // 4 of 5 chat prompts, not 5 of 5
    expect(gate.failures.join('\n')).not.toMatch(/chat-01: fewer than 2/);
  });

  it('reports a primary-missing scenario where complex work goes to the 27B, not the 12B', () => {
    const r = evaluateSwitchOn({ rows: rows(() => true), prompts, table: MODEL_CAPABILITIES });
    const missing = r.scenarios.find((s) => s.scenario === 'primary_missing')!;
    expect(missing.gated).toBe(false);
    const complexIds = prompts.filter((p) => p.complexity === 'complex').map((p) => p.id);
    expect(missing.picks.filter((p) => complexIds.includes(p.id)).every((p) => p.measured === Q27 && p.static === Q27)).toBe(true);
  });

  it('a turn stopped at a pending approval card is "needs approval": not a success, not a failure', () => {
    // The 26B's everyday_action turns all stop at a card; the 12B fails them. The 26B is not scored 0% for asking.
    const pending = rows(() => true).map((r) => (r.model === G26 && r.class === 'everyday_action' ? { ...r, success: false, card: 'pending' } : r));
    const gate = evaluateSwitchOn({ rows: pending, prompts, table: MODEL_CAPABILITIES }).scenarios[0];
    expect(gate.static.perClass.everyday_action).toBeUndefined(); // no success rate, on either side
    expect(gate.static.needsApproval).toBeGreaterThan(0);
    expect(gate.needsApprovalOnly.length).toBe(prompts.filter((p) => p.class === 'everyday_action').length);
    expect(gate.static.toolSelection).toBe(1); // the card shows the tool chosen: still counted
    // Half the rows pending, half decided: the rate is over the decided rows only.
    const half = rows(() => true).map((r, i) => (r.model === G26 && r.id === 'chat-01' && i % 2 === 0 ? { ...r, success: false, card: 'pending' } : r));
    expect(evaluateSwitchOn({ rows: half, prompts, table: MODEL_CAPABILITIES }).scenarios[0].static.perClass.chat).toBe(1);
    // An errored turn with a pending card is still a failed turn.
    const errored = rows(() => true).map((r) => (r.model === G26 && r.id === 'chat-01' ? { ...r, card: 'pending', error: 'boom' } : r));
    expect(evaluateSwitchOn({ rows: errored, prompts, table: MODEL_CAPABILITIES }).scenarios[0].static.perClass.chat).toBeCloseTo(0.8);
  });

  it('class records from merged runs: needs-approval rows out of the sample, duplicates of a later run dropped', () => {
    const a: QualRow[] = [
      { model: G12, id: 'every-01', class: 'everyday_action', rep: 1, success: true, toolSelectionOk: true, totalMs: 10 },
      { model: G12, id: 'every-01', class: 'everyday_action', rep: 2, success: false, toolSelectionOk: true, totalMs: 20, card: 'pending' },
    ];
    const b: QualRow[] = [
      { model: G12, id: 'every-01', class: 'everyday_action', rep: 1, success: false, toolSelectionOk: false, totalMs: 99 }, // duplicate of a's rep 1
      { model: G12, id: 'every-02', class: 'everyday_action', rep: 1, success: false, toolSelectionOk: false, totalMs: 30 },
    ];
    const merged = mergeQualRows([a, b]);
    expect(merged).toHaveLength(3);
    const recs = classRecordsFromRows(merged, 'qualification:a+b', '2026-12-01', 'test');
    expect(recs[G12].everyday_action).toMatchObject({ passCount: 1, sampleCount: 2, scenarioCount: 2, toolSelectionCorrect: 2, toolSelectionTotal: 3, medianDurationMs: 20 });
  });

  // The real gate. Run after the qualification:
  //   ROUTING_QUAL_RESULTS=<run folder>[;<run folder>...] npx vitest run ... routingSwitchOnCriterion
  // Several folders (a run resumed in a second run) are merged: one row per (model, prompt, rep), the earliest kept. The
  // class records are rebuilt from the merged rows; switch-on.md goes to the last folder.
  const runDirs = (process.env.ROUTING_QUAL_RESULTS ?? '').split(';').map((s) => s.trim()).filter(Boolean);
  it.skipIf(runDirs.length === 0)('qualification run meets the switch-on criterion', () => {
    const read = (dir: string) => fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as QualRow);
    const real = mergeQualRows(runDirs.map(read));
    const runId = runDirs.map((d) => path.basename(d)).join('+');
    const records = classRecordsFromRows(real, `qualification:${runId}`, new Date().toISOString().slice(0, 10), 'scratch Core, Pi loop, think:false, num_ctx 32768, q8 KV, operator-pinned model; needs-approval rows out of the sample');
    const table = withQualification(MODEL_CAPABILITIES, records);
    const result = evaluateSwitchOn({ rows: real, prompts, table });
    fs.writeFileSync(path.join(runDirs[runDirs.length - 1], 'switch-on.md'), switchOnReport(result, runId));
    expect(result.scenarios.find((s) => s.gated)?.failures).toEqual([]);
  });
});
