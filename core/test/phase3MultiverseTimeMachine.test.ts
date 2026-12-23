import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { commitAlternative, getUniverse, listUniverses, previewAlternatives, rollbackAlternative } from '../runtime/multiverse';
import { correctDecision, deleteDecision, listDecisions, recallDecisions, recordDecision, setExcluded } from '../runtime/timeMachine';

// Phase 3 acceptance (directive Room #403 feature 2, #404 feature 6), in a temp folder: three real filesystem
// alternatives, no source change by the preview, a change between preview and commit is a conflict, only the chosen
// branch is applied and verified by hash, rollback, simulated irreversible steps never run; decisions with evidence,
// a changed source flagged, correction, exclusion, deletion proved.

let root: string; let data: string; let folder: string;
const tree = (dir: string): string[] => { const out: string[] = []; const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(dir, p).replace(/\\/g, '/')); } }; walk(dir); return out.sort(); };
const spec = (id: string, fields: unknown[], destination: string) => ({ schema: 1, id, title: id, match: { extensions: ['.txt', '.md', '.csv'] }, fields, destination, action: 'move' });
const BY_TYPE = spec('by_type', [{ key: 'kind', from: 'name', pattern: '\\.([A-Za-z0-9]+)$', required: true, format: 'slug' }], '{kind}');
const BY_PROJECT = spec('by_project', [{ key: 'project', from: 'name', pattern: '^([a-z]+)-', required: true, format: 'slug' }], 'projects/{project}');
const BY_CLIENT = spec('by_client', [{ key: 'client', from: 'content', pattern: '^Client:\\s*(.+)$', required: true, format: 'slug' }], 'clients/{client}');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'multiverse-'));
  data = path.join(root, 'data'); folder = path.join(root, 'Inbox');
  fs.mkdirSync(folder, { recursive: true });
  const files: Record<string, string> = { 'alpha-notes.md': 'Client: Mueller GmbH\nnotes', 'alpha-budget.csv': 'Client: Mueller GmbH\na,b', 'beta-plan.txt': 'Client: Schmidt AG\nplan', 'beta-copy.txt': 'Client: Schmidt AG\nplan' };
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(folder, n), t);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('Multiverse', () => {
  it('previews three alternatives without touching the source, detects a change before commit, commits only the chosen branch, and rolls back', async () => {
    const before = tree(folder);
    const u = await previewAlternatives(data, { folder, alternatives: [
      { name: 'By file type', spec: BY_TYPE },
      { name: 'By project', spec: BY_PROJECT, extraSteps: [{ kind: 'delete_duplicates', label: 'Delete beta-copy.txt (duplicate)' }] },
      { name: 'By client', spec: BY_CLIENT, extraSteps: [{ kind: 'send_summary', label: 'Email the summary to the accountant' }] },
    ] });
    expect(tree(folder)).toEqual(before); // the preview only read the source
    expect(u.branches.map((b) => b.tree)).toEqual([
      ['csv/alpha-budget.csv', 'md/alpha-notes.md', 'txt/beta-copy.txt', 'txt/beta-plan.txt'],
      ['projects/alpha/alpha-budget.csv', 'projects/alpha/alpha-notes.md', 'projects/beta/beta-copy.txt', 'projects/beta/beta-plan.txt'],
      ['clients/mueller-gmbh/alpha-budget.csv', 'clients/mueller-gmbh/alpha-notes.md', 'clients/schmidt-ag/beta-copy.txt', 'clients/schmidt-ag/beta-plan.txt'],
    ]);
    expect(u.branches[0]!.duplicates).toEqual([['beta-copy.txt', 'beta-plan.txt']]);
    expect(u.branches[2]!.simulated[0]).toMatch(/Email the summary .* simulated only: Pandesh will NOT do this/);

    // The source changes between preview and commit: a conflict, nothing is done.
    fs.writeFileSync(path.join(folder, 'beta-plan.txt'), 'Client: Schmidt AG\nplan v2');
    const c1 = await commitAlternative(data, u.id, 'By project');
    expect(c1.ok).toBe(false);
    expect(c1.conflicts).toEqual(['beta-plan.txt changed']);
    expect(tree(folder)).toEqual(before);

    // Preview again on the current state and commit only the chosen branch.
    const u2 = await previewAlternatives(data, { folder, alternatives: [{ name: 'By file type', spec: BY_TYPE }, { name: 'By project', spec: BY_PROJECT, extraSteps: [{ kind: 'delete_duplicates', label: 'Delete duplicates' }] }] });
    const c2 = await commitAlternative(data, u2.id, 'By project');
    expect(c2.ok).toBe(true);
    expect(c2.message).toMatch(/4 file\(s\) moved and read back by hash; not executed: 1 simulated step/);
    expect(tree(folder)).toEqual(['projects/alpha/alpha-budget.csv', 'projects/alpha/alpha-notes.md', 'projects/beta/beta-copy.txt', 'projects/beta/beta-plan.txt']);
    expect(getUniverse(data, u2.id)!.committed).toMatchObject({ branch: 'By project', verified: true });
    expect((await commitAlternative(data, u2.id, 'By file type')).ok).toBe(false); // one future at a time
    expect(listUniverses(data).find((x) => x.id === u2.id)!.committed).toBe('By project');

    // Rollback: files back where they were, empty folders gone.
    const rb = rollbackAlternative(data, u2.id);
    expect(rb).toMatchObject({ ok: true, restored: 4 });
    expect(tree(folder)).toEqual(['alpha-budget.csv', 'alpha-notes.md', 'beta-copy.txt', 'beta-plan.txt']);
    expect(fs.readdirSync(folder).sort()).toEqual(['alpha-budget.csv', 'alpha-notes.md', 'beta-copy.txt', 'beta-plan.txt']);
  });

  it('needs at least two alternatives and refuses a branch that is not valid', async () => {
    await expect(previewAlternatives(data, { folder, alternatives: [{ spec: BY_TYPE }] })).rejects.toThrow(/at least two/);
    const u = await previewAlternatives(data, { folder, alternatives: [{ name: 'A', spec: BY_TYPE }, { name: 'Broken', spec: { schema: 1 } }] });
    expect(u.branches[1]!.errors.length).toBeGreaterThan(0);
    expect((await commitAlternative(data, u.id, 'Broken')).ok).toBe(false);
  });
});

describe('Time Machine', () => {
  it('records a decision with fingerprinted evidence, flags a changed source on recall, corrects, excludes and deletes provably', () => {
    fs.writeFileSync(path.join(folder, 'ram-offers.csv'), 'shop,price\nA,129\nB,119\n');
    const r = recordDecision(data, { title: 'RAM upgrade for the PC', chose: '64 GB DDR4-3600 from shop B', alternatives: ['32 GB from shop A', 'wait for a sale'], constraints: ['budget under 150 EUR'], evidence: [{ kind: 'file', ref: 'ram-offers.csv' }, { kind: 'task', ref: 'conv_123' }] }, folder);
    if (!r.ok) throw new Error(r.errors.join('; '));
    expect(recordDecision(data, { title: 'x', chose: 'y', evidence: [{ kind: 'file', ref: '../secret.txt' }] }, folder).ok).toBe(false);
    let hit = recallDecisions(data, 'why did we choose that RAM?')[0]!;
    expect(hit.decision.id).toBe(r.decision.id);
    expect(hit.evidenceNow.map((e) => e.now)).toEqual(['unchanged', 'not checked']);
    expect(hit.needsReview).toBe(false);
    fs.writeFileSync(path.join(folder, 'ram-offers.csv'), 'shop,price\nA,99\nB,119\n');
    hit = recallDecisions(data, 'RAM')[0]!;
    expect(hit.evidenceNow[0]!.now).toBe('changed');
    expect(hit.needsReview).toBe(true);
    const c = correctDecision(data, r.decision.id, { chose: '64 GB from shop A', constraints: ['budget under 120 EUR'], why: 'shop A dropped its price' })!;
    expect(c.chose).toBe('64 GB from shop A');
    expect(c.history[0]).toMatchObject({ chose: '64 GB DDR4-3600 from shop B', why: 'shop A dropped its price' });
    setExcluded(data, r.decision.id, true);
    expect(recallDecisions(data, 'RAM')).toEqual([]);
    expect(deleteDecision(data, r.decision.id)).toEqual({ deleted: true, verified: true });
    expect(listDecisions(data)).toEqual([]);
    expect(fs.readFileSync(path.join(data, 'decisions.json'), 'utf8')).not.toContain('DDR4');
  });
});

describe('Phase 3 routes and tool selection', () => {
  it('are host-only; an owner commit is remembered as a decision', async () => {
    const { Router } = await import('../api/router');
    const { registerPhase3Routes } = await import('../api/phase3Routes');
    const { TOOL_GROUPS, NATIVE_GROUP } = await import('../runtime/chatToolSelection') as any;
    const router = new Router<any, any>();
    registerPhase3Routes(router, { dataDir: data });
    const host = { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: false } };
    const call = async (method: string, p: string, ctx: any) => { const m = router.match(method, p)!; return m.handler({ query: new URLSearchParams(), ...ctx }, m.match); };
    await expect(call('GET', '/v1/multiverse', { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: true } })).rejects.toMatchObject({ code: 'forbidden' });
    const u = await previewAlternatives(data, { folder, alternatives: [{ name: 'By file type', spec: BY_TYPE }, { name: 'By project', spec: BY_PROJECT }] });
    const r = (await call('POST', `/v1/multiverse/${u.id}/commit`, { ...host, body: { branch: 'By file type' } })).body;
    expect(r.ok).toBe(true);
    const recalled = (await call('GET', '/v1/decisions', { ...host, query: new URLSearchParams({ q: 'organize Inbox' }) })).body.recalled;
    expect(recalled[0].decision).toMatchObject({ chose: 'By file type', alternatives: ['By project'] });
    expect(recalled[0].evidenceNow[0]).toMatchObject({ kind: 'universe', ref: u.id });
    expect(recalled[0].evidenceNow[0].now).toMatch(/^"By file type" committed .* and still applied$/);
    rollbackAlternative(data, u.id);
    expect((await call('GET', '/v1/decisions', { ...host, query: new URLSearchParams({ q: 'organize Inbox' }) })).body.recalled[0].evidenceNow[0].now).toMatch(/and rolled back/);
    for (const t of ['show me three ways to organize my Downloads folder', 'compare the alternatives first']) expect(TOOL_GROUPS.files_more.pattern.test(t), t).toBe(true);
    expect(TOOL_GROUPS.memory.pattern.test('why did we choose that RAM?')).toBe(true);
    expect([NATIVE_GROUP.preview_alternatives, NATIVE_GROUP.record_decision]).toEqual(['files_more', 'memory']);
  });
});

describe('ChatGPT review #442 hardening', () => {
  it('Core sets the proof tolerance (half a cent), not the model, and keeps it in the record', async () => {
    const { proveClaims, validateClaims, PROOF_TOLERANCE } = await import('../runtime/proofVision');
    fs.writeFileSync(path.join(folder, 'n.csv'), 'item,amount\na,100.00\nb,50.00\n');
    const v = validateClaims([
      { text: 'off by one percent', value: 151.5, op: 'sum', tolerance: 1, sources: [{ kind: 'cell', file: 'n.csv', row: 1, column: 'amount' }, { kind: 'cell', file: 'n.csv', row: 2, column: 'amount' }] },
      { text: 'left over', value: 50, op: 'sub', sources: [{ kind: 'cell', file: 'n.csv', row: 1, column: 'amount' }, { kind: 'cell', file: 'n.csv', row: 2, column: 'amount' }] },
    ]);
    if (!v.ok) throw new Error(v.errors.join(';'));
    const p = proveClaims(data, folder, 't', v.claims);
    expect(p.claims.map((c) => [c.status, c.tolerance])).toEqual([['mismatch', PROOF_TOLERANCE], ['verified', PROOF_TOLERANCE]]);
  });

  it('a commit writes its operation record before the first move, refuses a plan that differs from the preview, and an interrupted commit rolls back', async () => {
    const u = await previewAlternatives(data, { folder, alternatives: [{ name: 'By file type', spec: BY_TYPE }, { name: 'By project', spec: BY_PROJECT }] });
    // A plan that differs from the approved preview (a new subfolder template) is refused.
    const rec = JSON.parse(fs.readFileSync(path.join(data, 'multiverse', `${u.id}.json`), 'utf8'));
    rec.branches[1].moves[0].to = 'elsewhere/x.md';
    fs.writeFileSync(path.join(data, 'multiverse', `${u.id}.json`), JSON.stringify(rec));
    expect((await commitAlternative(data, u.id, 'By project')).message).toMatch(/differ from the preview you approved/);
    expect(tree(folder)).toEqual(['alpha-budget.csv', 'alpha-notes.md', 'beta-copy.txt', 'beta-plan.txt']);
    // Simulate a crash after the record and one move: rollback recovers from the record.
    const u2 = await previewAlternatives(data, { folder, alternatives: [{ name: 'By file type', spec: BY_TYPE }, { name: 'By project', spec: BY_PROJECT }] });
    const r2 = JSON.parse(fs.readFileSync(path.join(data, 'multiverse', `${u2.id}.json`), 'utf8'));
    const shaOf = (p: string) => require('node:crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    r2.committed = { branch: 'By file type', at: new Date().toISOString(), verified: false, state: 'applying', journal: ['alpha-budget.csv', 'alpha-notes.md'].map((n) => ({ from: path.join(folder, n), to: path.join(folder, n.endsWith('.md') ? 'md' : 'csv', n), sha256: shaOf(path.join(folder, n)) })) };
    fs.writeFileSync(path.join(data, 'multiverse', `${u2.id}.json`), JSON.stringify(r2));
    fs.mkdirSync(path.join(folder, 'csv')); fs.renameSync(path.join(folder, 'alpha-budget.csv'), path.join(folder, 'csv', 'alpha-budget.csv'));
    const recalled = recordDecision(data, { title: 'organize inbox', chose: 'By file type', evidence: [{ kind: 'universe', ref: u2.id }] }, null);
    if (!recalled.ok) throw new Error('x');
    expect(recallDecisions(data, 'organize inbox')[0]!.evidenceNow[0]!.now).toMatch(/interrupted while applying/);
    const rb = rollbackAlternative(data, u2.id);
    expect(rb).toMatchObject({ ok: true, restored: 1 });
    expect(tree(folder)).toEqual(['alpha-budget.csv', 'alpha-notes.md', 'beta-copy.txt', 'beta-plan.txt']);
  });

  it('a spell run is recorded before its first move', async () => {
    const { forgeSpell, rehearseSpell, activateSpell, castSpell, getSpell } = await import('../runtime/spellForge');
    const ex = path.join(root, 'ex'); fs.mkdirSync(ex); fs.writeFileSync(path.join(ex, 'k-1.txt'), 'x');
    forgeSpell(data, { ...BY_PROJECT, id: 'proj' }, 't');
    await rehearseSpell(data, 'proj', 1, { positive: ex }); activateSpell(data, 'proj', 1);
    const fsMod = require('node:fs');
    const realRename = fsMod.renameSync;
    let recordedBeforeMove = false;
    fsMod.renameSync = (a: string, b: string) => { if (String(a).startsWith(folder)) recordedBeforeMove ||= getSpell(data, 'proj')!.runs.some((r) => r.state === 'applying'); return realRename(a, b); };
    require('node:module').syncBuiltinESMExports();
    try { expect((await castSpell(data, 'proj', folder, folder)).ok).toBe(true); } finally { fsMod.renameSync = realRename; require('node:module').syncBuiltinESMExports(); }
    expect(recordedBeforeMove).toBe(true);
    expect(getSpell(data, 'proj')!.runs.at(-1)!.state).toBe('done');
  });
});

describe('ChatGPT review #444', () => {
  it('a partial rollback is explicit in the record and in recall', async () => {
    const u = await previewAlternatives(data, { folder, alternatives: [{ name: 'By file type', spec: BY_TYPE }, { name: 'By project', spec: BY_PROJECT }] });
    expect((await commitAlternative(data, u.id, 'By project')).ok).toBe(true);
    fs.appendFileSync(path.join(folder, 'projects', 'beta', 'beta-plan.txt'), 'edited after the commit');
    const rb = rollbackAlternative(data, u.id);
    expect(rb.ok).toBe(false);
    expect(rb.message).toMatch(/PARTIAL, left as they are: beta-plan.txt changed since/);
    expect(getUniverse(data, u.id)!.committed!.rollback).toMatchObject({ state: 'partial', uncertain: ['beta-plan.txt changed since'] });
    recordDecision(data, { title: 'organize inbox partial', chose: 'By project', evidence: [{ kind: 'universe', ref: u.id }] }, null);
    expect(recallDecisions(data, 'organize inbox partial')[0]!.evidenceNow[0]!.now).toMatch(/only PARTLY rolled back/);
  });
});

describe('ChatGPT review #446: the commit executes the journaled plan with per-move preconditions', () => {
  it('stops at a move whose source changed mid-commit, keeps per-move states, and recovery with a changed file is partial', async () => {
    const u = await previewAlternatives(data, { folder, alternatives: [{ name: 'By file type', spec: BY_TYPE }, { name: 'By project', spec: BY_PROJECT }] });
    const fsMod = require('node:fs');
    const realRename = fsMod.renameSync;
    let first = true;
    fsMod.renameSync = (a: string, b: string) => {
      const r = realRename(a, b);
      // While the first file moves, another window edits a file that is still waiting to move.
      if (first && String(a).startsWith(folder) && !String(a).endsWith('.tmp')) { first = false; fs.appendFileSync(path.join(folder, 'beta-plan.txt'), ' edited mid-commit'); }
      return r;
    };
    require('node:module').syncBuiltinESMExports();
    let res: { ok: boolean; message: string };
    try { res = await commitAlternative(data, u.id, 'By project'); } finally { fsMod.renameSync = realRename; require('node:module').syncBuiltinESMExports(); }
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/stopped at a move whose precondition failed \(beta-plan.txt: changed or gone\); \d move\(s\) were applied/);
    const statuses = getUniverse(data, u.id)!.committed!.journal.map((op) => op.status);
    expect(statuses).toContain('refused');
    expect(statuses.filter((s) => s === 'pending').length + statuses.filter((s) => s === 'applied').length + 1).toBe(statuses.length);
    expect(fs.readFileSync(path.join(folder, 'beta-plan.txt'), 'utf8')).toContain('edited mid-commit'); // the edited file never moved
    // Recovery where one applied file was also changed afterwards: partial, and said so.
    const applied = getUniverse(data, u.id)!.committed!.journal.filter((op) => op.status === 'applied');
    fs.appendFileSync(applied[0]!.to, ' changed after the move');
    const rb = rollbackAlternative(data, u.id);
    expect(rb.ok).toBe(false);
    expect(getUniverse(data, u.id)!.committed!.rollback!.state).toBe('partial');
    expect(rb.neverMoved).toContain('beta-plan.txt'); // refused mid-commit: it stayed at its source
    expect(rb.skipped).toEqual([`${path.basename(applied[0]!.to)} changed since`]);
  });
});

describe('ChatGPT review #450: no-overwrite moves and one owner per preview', () => {
  it('a file that appears at a destination is never replaced, and a second commit while one applies is refused', async () => {
    const u = await previewAlternatives(data, { folder, alternatives: [{ name: 'By file type', spec: BY_TYPE }, { name: 'By project', spec: BY_PROJECT }] });
    const fsMod = require('node:fs');
    const realOpen = fsMod.openSync; // a move first claims the new name, exclusively: the last moment somebody else can take it
    let planted = false;
    let second: Promise<{ ok: boolean; message: string }> | null = null;
    fsMod.openSync = (b: string, flags: string, ...rest: unknown[]) => {
      if (flags !== 'wx' || !String(b).startsWith(folder)) return realOpen(b, flags, ...rest);
      if (!planted && String(b).includes(path.join('projects', 'beta'))) { planted = true; fs.mkdirSync(path.dirname(b), { recursive: true }); fs.writeFileSync(b, 'someone else'); }
      if (!second) second = commitAlternative(data, u.id, 'By file type');
      return realOpen(b, flags, ...rest);
    };
    require('node:module').syncBuiltinESMExports();
    let res: { ok: boolean; message: string };
    try { res = await commitAlternative(data, u.id, 'By project'); } finally { fsMod.openSync = realOpen; require('node:module').syncBuiltinESMExports(); }
    expect((await second!).message).toMatch(/being applied or rolled back right now/);
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/a file appeared at the destination \(left untouched\)/);
    const planted_ = getUniverse(data, u.id)!.committed!.journal.find((op) => op.status === 'refused')!;
    expect(fs.readFileSync(planted_.to, 'utf8')).toBe('someone else');
    expect(fs.existsSync(planted_.from)).toBe(true);
  });
});
