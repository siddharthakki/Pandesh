/**
 * What the coding job of 30 December 2026 taught: a job that built a program looks at the whole once before it calls itself done, and its receipts
 * do not doubt good work. The real runner, database and receipts, with a stand-in for the model.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { appendMessage, createConversation } from '../domain/conversations';
import { newId, nowIso } from '../domain/ids';
import { startToolInvocation } from '../domain/toolInvocations';
import { createMission, getMission, interruptRunningMissionsOnBoot, missionsToResumeOnBoot, reopenMission, reportInterruptedMissions, updateMissionStep, type MissionStepInput } from '../domain/missions';
import { setFolderAuto } from '../domain/permissionModes';
import { shortfallsIn } from '../runtime/closingItem';
import { closeItem, MIN_FREE_BYTES } from '../runtime/missionList';
import { MissionRunner } from '../runtime/missionRunner';
import { unsupportedActionClaim } from '../runtime/actionClaims';
import { checkWrittenOutput, dialogInTheCorner, ungroundedValues } from '../runtime/outputChecks';
import { requiresWholeFolder } from '../runtime/folderCompleteness';
import { SeenContent } from '../runtime/seenContent';
import { personsLines } from '../runtime/personsLines';
import { buildTurnReceipt, saveTurnReceipt } from '../runtime/turnReceipt';

let dir: string; let db: CoreDatabase; let n = 0;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closing-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const ORDER = 'Build me a small calendar program.\n1. Read the entries\n2. Show a week\n3. Search in it\n4. Print it\nA week starts on Monday, and it can also start on Sunday.';
const lead = (message: string) => {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, { clientId: 'test-client', currentMessage: message, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'zeta:1b' });
  return { conversationId: conv.id, attemptId: r.attempt.id };
};
const item = (title: string): MissionStepInput => ({ agentId: 'coding', title, brief: `Do the work of ${title} in the program`, doneWhen: `${title} works and its test passes` });
const list = (titles: string[], maxWorkMs = 3_600_000, message = ORDER) => {
  const l = lead(message);
  return createMission(db, { conversationId: l.conversationId, parentAttemptId: l.attemptId, clientId: 'test-client', objective: 'Build a small calendar program', workspaceRoot: dir, selectedProvider: 'ollama', selectedModel: 'zeta:1b', steps: titles.map(item), list: { maxWorkMs, until: null } });
};
/** Each item writes one file (`fileOf`), the way a real one is recorded. */
function runner(fileOf: (title: string) => string, body = 'export const a = 1;\n') {
  const ran: string[] = []; const facts: string[] = [];
  const executor = {
    async execute(attemptId: string) {
      const row = db.get<{ c: string; t: string }>('SELECT q.conversationId AS c, s.title AS t FROM attempts a JOIN requests q ON q.id = a.requestId JOIN mission_steps s ON s.childAttemptId = a.id WHERE a.id = ?', [attemptId])!;
      ran.push(row.t); const file = path.join(dir, fileOf(row.t)); if (!fs.existsSync(file)) fs.writeFileSync(file, body);
      const call = newId('tinv'); const args = JSON.stringify({ filePath: file });
      db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [call, attemptId, 'write_file', args, 'succeeded', nowIso(), nowIso(), args]);
      db.run('INSERT INTO tool_execution_journal (invocationId, attemptId, toolName, argsJson, status, effect, refsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [call, attemptId, 'write_file', args, 'succeeded', 'created', JSON.stringify([{ kind: 'file', id: file, role: 'created' }]), nowIso(), nowIso()]);
      appendMessage(db, row.c, { role: 'assistant', content: `Wrote ${file}.`, actor: 'test' });
      saveTurnReceipt(db, { schemaVersion: 1, attemptId, requestId: null, conversationId: null, state: 'VERIFIED', judgedState: '', cause: '', reason: 'ok', judgedAt: nowIso(),
        dimensions: { completion: { result: 'met', reason: 'ok' }, correctness: { result: 'confirmed', checks: [] }, scope: { result: 'within', extras: [], pending: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } },
        evidence: { objective: '', toolCalls: [], filesRead: [], filesCreated: [file], filesModified: [], appsTouched: [], externalActions: [], approvals: [], unfinished: [] } }, null);
      db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]);
    },
    cancel() { /* nothing runs long here */ },
  };
  const r = new MissionRunner({ db, executor, pollMs: 5, recoveryWaitMs: 1, quietBeforeItemMs: 0, freeBytes: () => MIN_FREE_BYTES * 5, setHandoffFacts: (_id, f) => { if (f) facts.push(f.text); }, knownToolNames: () => ['write_file', 'read_file'] });
  return { r, ran, facts };
}
async function settle(r: MissionRunner, id: string) {
  for (let i = 0; i < 1500 && (r.isRunning(id) || getMission(db, id).status === 'running'); i += 1) await new Promise((res) => setTimeout(res, 10));
  return getMission(db, id);
}

describe('the closing look', () => {
  it('comes once at the end of a job that built a program, with the whole order and its own list of gaps', async () => {
    fs.writeFileSync(path.join(dir, 'REPORT.md'), '# Report\n\n## What works\nThe week view.\n\n## What does not work (found on the way)\n1. A week that starts on Sunday is not supported.\n### Smaller\nPrinting cuts long names.\n\n## Commands\nnode print.mjs\n');
    const m = list(['read', 'week', 'search', 'print', 'report']);
    const { r, ran, facts } = runner((t) => (t === 'report' ? 'REPORT.md' : `${t}.mjs`));
    r.start(m.id); const done = await settle(r, m.id);
    expect(ran).toEqual(['read', 'week', 'search', 'print', 'report', 'Closing look at the whole']);
    expect(done.status).toBe('completed');
    const told = facts.at(-1)!;
    expect(told).toContain('it can also start on Sunday');
    expect(told).toContain('A week that starts on Sunday is not supported.');
    expect(told).toContain('Printing cuts long names.');
    expect(told).not.toContain('node print.mjs');
    expect(told).toContain('search.mjs');
    expect(personsLines(db, done)).toHaveLength(0); // five items for four lines, none of them numbered
  });

  it('does not come for a short job or for papers, and is left out when too little time is left', async () => {
    for (const [titles, file, limit] of [[['read', 'week', 'search'], (t: string) => `${t}.mjs`, 3_600_000], [['a', 'b', 'c', 'd', 'e'], (t: string) => `${t}.md`, 3_600_000]] as Array<[string[], (t: string) => string, number]>) {
      const m = list(titles, limit); const { r, ran } = runner(file); r.start(m.id); await settle(r, m.id); expect(ran).toEqual(titles);
    }
    const m = list(['e1', 'e2', 'e3', 'e4'], 10 * 60_000); const { r, ran } = runner((t) => `${t}.mjs`);
    r.start(m.id); const done = await settle(r, m.id);
    expect(ran).toEqual(['e1', 'e2', 'e3', 'e4']); expect(done.status).toBe('completed');
  });

  it('is not added a second time after a restart', async () => {
    const m = list(['k1', 'k2', 'k3', 'k4']); const one = runner((t) => `${t}.mjs`); one.r.start(m.id); await settle(one.r, m.id);
    const last = getMission(db, m.id).steps[4]; updateMissionStep(db, last.id, { status: 'pending' }); db.run("UPDATE missions SET status = 'running' WHERE id = ?", [m.id]);
    const two = runner((t) => `${t}.mjs`); two.r.start(m.id); const done = await settle(two.r, m.id);
    expect(two.ran).toEqual(['Closing look at the whole']); expect(done.steps).toHaveLength(5);
  });

  it('finds the gaps under German headings too, and none where there is none', () => {
    expect(shortfallsIn('# Bericht\n## Was noch fehlt\nDer Druck.\n## Aufruf\nnode a')).toBe('## Was noch fehlt\nDer Druck.');
    expect(shortfallsIn('# Report\n## What works\nAll.\n```\n# not here\n```')).toBe('');
  });
});

describe('a list in an Auto folder after a restart', () => {
  const folder = () => path.join(dir, 'work');
  const auto = (on: boolean) => { fs.mkdirSync(folder(), { recursive: true }); return setFolderAuto(db, { folder: folder(), on, actor: 'desktop', hostVerified: true, home: dir }); };
  const started = () => { const conv = createConversation(db, { mode: 'saath_kar', actor: 'test' });
    const r = submitRequest(db, { clientId: 'c', currentMessage: 'Build it', requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: folder(), capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: { workspaceAccess: 'read_write' }, selectedProvider: 'ollama', selectedModel: 'zeta:1b' });
    return createMission(db, { conversationId: conv.id, parentAttemptId: r.attempt.id, clientId: 'c', objective: 'Build it', workspaceRoot: folder(), selectedProvider: 'ollama', selectedModel: 'zeta:1b', steps: ['a', 'b'].map(item), list: { maxWorkMs: 3_600_000, until: null } }); };

  it('goes on by itself while the person\'s Auto is on, once without a finished item, and says so when it does not', () => {
    auto(true); const m = started(); db.run("UPDATE missions SET status = 'running' WHERE id = ?", [m.id]);
    interruptRunningMissionsOnBoot(db); expect(missionsToResumeOnBoot(db)).toEqual([m.id]);
    reopenMission(db, m.id, { automatic: true }); interruptRunningMissionsOnBoot(db);
    for (let i = 0; i < 200; i++) expect(missionsToResumeOnBoot(db)).toEqual([]);
    expect(reportInterruptedMissions(db)).toEqual([m.id]);
    expect(db.get<{ body: string }>('SELECT body FROM notification_outbox')!.body).toMatch(/already been continued once/);
  });

  it('waits for the person when Auto was switched off, or was never on', () => {
    auto(true); const m = started(); db.run("UPDATE missions SET status = 'interrupted' WHERE id = ?", [m.id]); expect(missionsToResumeOnBoot(db)).toEqual([m.id]);
    auto(false); expect(missionsToResumeOnBoot(db)).toEqual([]);
    const other = started(); db.run("UPDATE missions SET status = 'interrupted' WHERE id = ?", [other.id]); auto(true); expect(missionsToResumeOnBoot(db)).toEqual([]); // switched on later: not what was allowed then
  });
});

describe('the PC goes off right after an item was done', () => {
  const cut = (id: string, idx: number, child: 'completed' | 'cancelled') => {
    const s = getMission(db, id).steps; db.run("UPDATE missions SET status = 'running' WHERE id = ?", [id]); db.run("UPDATE mission_steps SET status = 'running', resultText = NULL, artifactsJson = NULL WHERE id = ?", [s[idx].id]);
    db.run("UPDATE attempts SET status = ? WHERE id = ?", [child, s[idx].childAttemptId]); for (const x of s.slice(idx + 1)) db.run("UPDATE mission_steps SET status = 'pending', childAttemptId = NULL, handoffId = NULL WHERE id = ?", [x.id]);
    interruptRunningMissionsOnBoot(db); reopenMission(db, id);
  };
  it('its result is taken, and only what comes after it runs; an item that was cut off runs again', async () => {
    for (const [child, again] of [['completed', ['c']], ['cancelled', ['b', 'c']]] as const) {
      const m = list(['a', 'b', 'c']); const one = runner((t) => `${t}.md`); one.r.start(m.id); await settle(one.r, m.id); const first = getMission(db, m.id).steps[1].childAttemptId;
      cut(m.id, 1, child); const two = runner((t) => `${t}.md`); two.r.start(m.id); const done = await settle(two.r, m.id);
      expect(two.ran, child).toEqual(again); expect(done.status).toBe('completed'); expect(done.steps[1].childAttemptId === first).toBe(child === 'completed'); expect(done.steps[1].resultText).toMatch(/Wrote .*b\.md/); expect(done.list?.endedUnseen ?? {}).toEqual({});
    }
  });
  it('takes it once: over hundreds of starts nothing is written, and a second try is a real one', async () => {
    const m = list(['a', 'b', 'c']); const one = runner((t) => `${t}.md`); one.r.start(m.id); await settle(one.r, m.id); cut(m.id, 1, 'completed');
    db.run("UPDATE missions SET status = 'interrupted' WHERE id = ?", [m.id]); const before = JSON.stringify(getMission(db, m.id)); for (let i = 0; i < 300; i++) interruptRunningMissionsOnBoot(db); expect(JSON.stringify(getMission(db, m.id))).toBe(before);
  });
  it('a second try may write its own file anew, not one that somebody changed since', () => {
    const a = lead('Make march.csv').attemptId; const b = lead('Make march.csv').attemptId; const sha = 'a'.repeat(64);
    db.run('INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt, endedAt, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [newId('tinv'), a, 'write_file', '{}', 'succeeded', nowIso(), nowIso(), JSON.stringify({ fileSha256: { 'c:\\march.csv': sha } })]);
    expect(new SeenContent(db, null, () => [a]).has(sha)).toBe(true); expect(new SeenContent(db, null, () => [a]).has('b'.repeat(64))).toBe(false); expect(new SeenContent(db, null, () => [b]).has(sha)).toBe(false);
  });
});

describe('receipts that do not doubt good work', () => {
  const seen = (attemptId: string, tool: string, effect: string, file: string | null) => { const inv = startToolInvocation(db, { attemptId, toolName: tool, argsSummary: {}, actor: 'c' }); const at = new Date(Date.now() + (n += 1)).toISOString();
    db.run('INSERT INTO tool_execution_journal (invocationId, attemptId, toolName, argsJson, status, effect, refsJson, startedAt, endedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [inv.id, attemptId, tool, '{}', 'succeeded', effect, JSON.stringify(file ? [{ kind: 'file', id: file, role: effect }] : []), at, at]); };
  const run = (command: string, args: string[]) => { const r = spawnSync(command, args, { encoding: 'utf8' }); return { status: r.status, stdout: r.stdout, stderr: r.stderr }; };
  const build = (attemptId: string, text: string, checks: Array<{ tool: string; call: number; name: string; ok: boolean; detail?: string }> = []) => buildTurnReceipt({ db, attemptId, requestId: null, conversationId: null, requestText: text, run, judged: { state: 'verified', cause: 'x', reason: 'ok', checks: [...checks, { tool: 'run_checks', call: 0, name: 'check_passed_after_change', ok: true }] }, cancelled: false, withheldClaims: 0, leadLine: false });

  it('a file put right after its first try is no failed check; one that is still broken is', () => {
    const good = path.join(dir, 'good.mjs'); const bad = path.join(dir, 'bad.mjs'); fs.writeFileSync(good, 'export const a = 1;\n'); fs.writeFileSync(bad, 'export const = 1;\n');
    const of = (file: string) => build(lead('Write it').attemptId, 'Write it', [{ tool: 'write_file', call: 1, name: 'file_exists', ok: true, detail: file }, { tool: 'write_file', call: 1, name: 'parses', ok: false, detail: 'JavaScript syntax error' }]).dimensions.correctness.result;
    expect(of(good)).toBe('confirmed'); expect(of(bad)).toBe('contradicted');
  });

  it('running the tests belongs to the work, unless the person said not to', () => {
    for (const [text, open] of [['Write the page plants.html', 0], ['Write the page plants.html, do not run anything', 1]] as const) {
      const a = lead(text).attemptId; seen(a, 'write_file', 'created', path.join(dir, 'plants.html')); seen(a, 'run_checks', 'other', null);
      expect(build(a, text).dimensions.scope.pending.filter((p) => p.tool === 'run_checks')).toHaveLength(open);
    }
  });

  it('a later item may go on with a file the list made itself, and not with one the person had before', async () => {
    const m = list(['m1', 'm2']); const { r } = runner((t) => `${t}.mjs`); r.start(m.id); const done = await settle(r, m.id); const second = done.steps[1].childAttemptId!;
    seen(second, 'edit_file', 'modified', path.join(dir, 'm1.mjs')); seen(second, 'edit_file', 'modified', path.join(dir, 'mine.mjs'));
    expect(build(second, 'Write m2.mjs').dimensions.scope.extras.map((e) => path.basename(e.target))).toEqual(['mine.mjs']);
    // The first item is done again: what its first try made is its own.
    const again = lead('Write it again').attemptId; db.run('UPDATE attempts SET predecessorAttemptId = ? WHERE id = ?', [done.steps[0].childAttemptId, again]); db.run('UPDATE mission_steps SET childAttemptId = ? WHERE id = ?', [again, done.steps[0].id]);
    seen(again, 'edit_file', 'modified', path.join(dir, 'm1.mjs')); seen(again, 'edit_file', 'modified', path.join(dir, 'mine.mjs'));
    expect(build(again, 'Write other.mjs').dimensions.scope.extras.map((e) => path.basename(e.target))).toEqual(['mine.mjs']);
  });

  it('seconds rounded from the milliseconds of a run have a source', () => {
    expect(ungroundedValues('261 pass, about 4.2 s', 'tests 261\nduration_ms 4211.37')).toEqual([]);
    expect(ungroundedValues('261 pass, about 9.7 s', 'tests 261\nduration_ms 4211.37')).toEqual(['9.7']);
    expect(ungroundedValues('it weighs 4.2 kg', 'tests 261\nduration_ms 4211.37')).toEqual(['4.2']);
  });

  it('"nothing for item 3; the others are not started" leaves nothing open', () => {
    const open = (said: string) => closeItem({ state: 'VERIFIED', dimensions: { completion: { result: 'met', reason: '' }, correctness: { result: 'confirmed', checks: [] }, scope: { result: 'within', extras: [], pending: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } } }, `Done.\nStill open: ${said}`).open;
    expect(open('nothing for item 3; parts 4 to 9 are not started, as instructed.')).toEqual([]);
    expect(open('nothing for this item.')).toEqual([]);
    expect(open('the slow test was not run')).toHaveLength(1);
  });

  it('items that name their part keep the person\'s line although there is one item more', () => {
    const m = list(['Part 1: reading', 'Part 2: week', 'Part 3: search', 'Part 4: print', 'Use it once']);
    expect(personsLines(db, m)).toEqual(['Read the entries', 'Show a week', 'Search in it', 'Print it', '']);
    expect(personsLines(db, list(['Part 1: reading', 'Part 3: search', 'Part 2: week', 'Part 4: print', 'Use it once']))).toEqual([]);
  });

  it('how the work is planned is no claim that tests passed', () => {
    expect(unsupportedActionClaim("I've started the build: parts 1 to 16 in order (each with its own tests passing before the next begins).", [])).toBeNull();
    for (const claim of ['All tests passed before the release.', 'The tests are passing.', 'All 12 tests pass.']) expect(unsupportedActionClaim(claim, [])?.kind, claim).toBe('tests_passed');
  });
});

describe('two pages and what went wrong with them', () => {
  it('a program that goes into this folder is no question about the documents in it', () => {
    for (const q of ['Create serve.mjs in this folder: it shows the plants of plants.csv, and a click shows all about one', 'Write the page start.html into my folder with every price I told you']) expect(requiresWholeFolder(q), q).toBe(false);
    for (const q of ['Which offer in this folder is the cheapest?', 'Write report.md in this folder: which supplier is cheapest?', 'Create sum.mjs in this folder and compare all invoices in this folder with it', 'Summarize all documents in this folder']) expect(requiresWholeFolder(q), q).toBe(true);
  });

  it('a dialog that a reset pushed into the corner is told when the page is written', () => {
    const page = (css: string) => `<!doctype html><html><head><style>${css}</style></head><body><main><h1>Plants</h1><dialog id="one" class="card"><p>Aloe</p></dialog><script>document.getElementById('one').showModal();</script></main></body></html>`;
    for (const css of ['*{margin:0;padding:0}', '*, *::before { box-sizing: border-box; margin: 0; } dialog { border: 0; padding: 1rem; } dialog::backdrop { inset: 0; }']) expect(dialogInTheCorner('a.html', page(css)), css).toBe(true);
    for (const css of ['*{box-sizing:border-box}', '*{margin:0} dialog{margin:auto}', '*{margin:0} #one{margin:auto}', '*{margin:0} .card{inset:0;margin:auto}', 'body{margin:0}', '*{margin:0} @media (min-width:1px){ dialog{top:20%;left:30%} }']) expect(dialogInTheCorner('a.html', page(css)), css).toBe(false);
    expect(checkWrittenOutput('a.html', page('*{margin:0}'), '').summary).toMatch(/top left corner/);
  });
});
