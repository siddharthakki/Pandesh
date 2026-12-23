/** The command the request gives is tried after the last change (trialRun.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { askedCommand, onlyShows, tryAsked, type Ran } from '../runtime/trialRun';
import type { Call } from '../runtime/turnFacts';
import { listApprovalsForAttempt } from '../domain/approvals';
import { createPiHarness, type PiHarness } from './support/piHarness';

let root = ''; let h: PiHarness | null = null;
afterEach(async () => { await h?.close(); h = null; if (root) fs.rmSync(root, { recursive: true, force: true }); root = ''; });
const folder = (files: Record<string, string> = {}) => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-trial-'));
  for (const [f, text] of Object.entries({ 'boats.mjs': 'console.log(1);', 'data/a.json': '{}', ...files })) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); }
  return root;
};

describe('the command in the request', () => {
  it.each([
    ['Show knots when I put --knots at the end, like: node boats.mjs show data/a.json --knots? The rest stays.', 'node boats.mjs show data/a.json --knots', 'node boats.mjs show data/a.json'],
    ['Zeig Knoten, wenn ich `node boats.mjs --knots` eingebe, sonst wie bisher.', 'node boats.mjs --knots', 'node boats.mjs'],
    ['I want node boats.mjs --knots and the old output to stay.', 'node boats.mjs --knots', 'node boats.mjs'],
    ['Make this work:\nnode boats.mjs --unit knots\nThanks', 'node boats.mjs --unit knots', 'node boats.mjs'],
    ['Add an option: node boats.mjs list --unit=knots.', 'node boats.mjs list --unit=knots', 'node boats.mjs list'],
  ])('%s', (text, command, without) => expect(askedCommand(text, folder())).toMatchObject({ command, without }));
  it.each(['Run node boats.mjs please.', 'node other.mjs --knots', 'node boats.mjs show data/missing.json --knots', 'Use `node boats.mjs --knots && del x`.', 'node boats.mjs --unit knots is what I type', 'node ../boats.mjs --knots', 'Add --knots to the boats program.'])('none that is plain: %s', (text) => expect(askedCommand(text, folder())).toBeNull());
});

describe('what Core starts by itself', () => {
  const may = (text: string, files: Record<string, string> = {}) => onlyShows(askedCommand(text, folder(files))!, root);
  it('a program that only shows something', () => expect(may('node boats.mjs --knots', { 'lib.mjs': "import fs from 'node:fs'; export const r = () => fs.readFileSync('x');", 'test/a.test.mjs': "fs.writeFileSync('x', '')" })).toBe(true));
  it.each(["fs.writeFileSync('a', 'b')", "fs.rmSync('a')", "await fetch('https://x.y')", "import { spawn } from 'node:child_process'", 'server.listen(3000)', 'process.stdin.on("data", f)'])('not one that does more: %s', (code) => expect(may('node boats.mjs --knots', { 'lib.mjs': code })).toBe(false));
  it.each(["open('a.txt', 'w')", 'import smtplib', "os.remove('x')", 'name = input()'])('nor in Python: %s', (code) => expect(may('python a.py --knots', { 'a.py': code })).toBe(false));
  it.each(['--delete', '--send', '--force', '--save-all'])('nor by its option: %s', (o) => expect(may(`node boats.mjs ${o}`)).toBe(false));
});

describe('what is said', () => {
  const change: Call = { tool: 'write_file', status: 'completed', args: {}, result: { details: { absolutePath: 'C:/x/boats.mjs', activity: { diff: '+a' } } } } as Call;
  const ran = (command: string, text: string, ok = true): Call => ({ tool: 'run_checks', status: ok ? 'completed' : 'failed', args: { command }, result: { content: [{ type: 'text', text }], ...(ok ? {} : { isError: true }) } } as Call);
  const ASK = 'Show knots with node boats.mjs --knots.'; const ok = (out: string): Ran => ({ ok: true, text: `Check passed with output:\n${out}` });
  const go = async (outs: Record<string, Ran>, calls: Call[] = [change], requestText = ASK) => { const started: string[] = []; const t = await tryAsked({ requestText, root: folder(), calls, run: async (c) => { started.push(c); return outs[c] ?? ok('?'); } }); return { kind: t?.kind ?? null, started }; };
  const ON = 'node boats.mjs --knots', OFF = 'node boats.mjs';
  it('fails, broken, or the same', async () => {
    expect(await go({ [ON]: { ok: false, text: 'Check failed. Exit code 1.\nTypeError: x is not a function' } })).toEqual({ kind: 'fails', started: [ON] });
    expect(await go({ [ON]: ok('Speed   NaN.NaN kn') })).toEqual({ kind: 'broken', started: [ON] });
    for (const line of ['Owner: [object Object]', 'Speed NaN kn', 'Boat undefined', 'Price: undefined']) expect(await go({ [ON]: ok(line) })).toMatchObject({ kind: 'broken' });
    expect(await go({ [ON]: ok('Speed 9'), [OFF]: ok('Speed 9') })).toEqual({ kind: 'same', started: [ON, OFF] });
  });
  it('nothing when it differs, prints nothing, or could not be tried', async () => {
    expect(await go({ [ON]: ok('Speed 5 kn'), [OFF]: ok('Speed 9') })).toMatchObject({ kind: null });
    expect(await go({ [ON]: ok('The speed of a boat on land is undefined in this table, so it is left out.') })).toMatchObject({ kind: null });
    expect(await go({ [ON]: ok('') })).toEqual({ kind: null, started: [ON] });
    for (const text of ['Not run: the user did not approve this command.', "Check failed. Exit code 1.\n'node' is not recognized as an internal or external command", 'Check failed. It reached its time limit.']) expect(await go({ [ON]: { ok: false, text } })).toMatchObject({ kind: null });
    expect(await go({ [ON]: { ok: false, text: 'Check failed. Exit code 2.\nbad' } }, [change], `${ASK} It exits with 2 when the file is bad.`)).toMatchObject({ kind: null });
    expect(await go({ [ON]: ok('{ "next": null }'), [OFF]: ok('x') })).toMatchObject({ kind: null });
  });
  it("the model's own run after its last change is taken, an earlier one is not", async () => {
    expect(await go({ [OFF]: ok('Speed 9') }, [change, ran('node  ./boats.mjs --knots', 'Check passed with output:\nSpeed 9')])).toEqual({ kind: 'same', started: [OFF] });
    expect(await go({ [ON]: ok('Speed 5 kn'), [OFF]: ok('Speed 9') }, [ran(ON, 'Check failed. Exit code 1.\nold', false), change])).toEqual({ kind: null, started: [ON, OFF] });
  });
  it('only the first run of the command may ask, the comparison never, and nothing that was run before', async () => {
    const how = async (calls: Call[]) => { const asked: string[] = []; await tryAsked({ requestText: ASK, root: folder(), calls, run: async (c, h2) => { asked.push(`${c === ON ? 'on' : 'off'}:${h2.mayAsk}`); return ok('Speed 9'); } }); return asked; };
    expect(await how([change])).toEqual(['on:true', 'off:false']); expect(await how([ran(ON, 'Check passed with output:\nx'), change])).toEqual(['on:false', 'off:false']);
    expect(await how([ran(ON, 'Not run: the user did not approve this command.', false), change])).toEqual(['on:false', 'off:false']);
  });
  it('without a change of code nothing is tried', async () => expect(await go({}, [])).toEqual({ kind: null, started: [] }));
});

describe('in a turn', () => {
  const OLD = "const speed = 10;\nconsole.log(`Speed ${speed} km/h`);\n";
  const ASK = 'Change boats.mjs so that it shows knots when I type `node boats.mjs --knots`.';
  const COMMAND = 'node boats.mjs --knots';
  const cards = (t: { attemptId: string }) => listApprovalsForAttempt(h!.db, t.attemptId).map((a) => a.summary as { toolName?: string; cardText?: string }).filter((s) => s.toolName === 'run_checks');
  const runs = (t: { toolRows: Array<{ toolName: string }> }) => t.toolRows.filter((r) => r.toolName === 'run_checks').length;
  const start = (codes: string[], how: { runsFirst?: boolean; declines?: boolean } = {}) => createPiHarness({ files: { 'boats.mjs': OLD }, script: (c) => {
    const said = JSON.stringify(c.messages); const wrote = said.match(/Successfully wrote/g)?.length ?? 0;
    const asked = said.includes('The command from the request');
    if (!said.includes('(lines 1-')) return { tool: { name: 'read_file', args: { filePath: 'boats.mjs' } } };
    if (how.runsFirst && !said.includes('Check passed')) return { tool: { name: 'run_checks', args: { command: COMMAND } } };
    if (codes[wrote] && (wrote === 0 || asked)) return { tool: { name: 'write_file', args: { filePath: 'boats.mjs', content: codes[wrote] } } };
    if (how.declines) h!.answer = 'reject';
    return { text: 'boats.mjs shows knots now.' };
  } });
  const BROKEN = "const speed = 10;\nconst knots = process.argv.includes('--knots');\nconsole.log(knots ? `Speed ${speed / undefined} kn` : `Speed ${speed} km/h`);\n";
  const RIGHT = BROKEN.replace('speed / undefined', '(speed / 1.852).toFixed(1)');
  it('NaN goes back to the model once, for one card that says why it comes', async () => {
    h = await start([BROKEN, RIGHT]); const t = await h.run(ASK);
    expect(t.events.filter((e) => e.eventType === 'completion_gate_round')).toHaveLength(1);
    expect(runs(t)).toBe(1); expect(cards(t)).toHaveLength(1); // the second try and the comparison would each need a card of their own
    expect(cards(t)[0].cardText).toMatch(/^Pandesh wants to try the command you named, to see that it works after the change\./); expect(cards(t)[0].cardText).toContain(COMMAND);
    expect(fs.readFileSync(path.join(h.workspace, 'boats.mjs'), 'utf8')).toBe(RIGHT); expect(t.reply).not.toContain('Missing');
  }, 90_000);
  it('no card when the person already decided about this command in the turn', async () => {
    h = await start([BROKEN], { runsFirst: true }); const t = await h.run(ASK);
    expect(runs(t)).toBe(1); expect(cards(t)).toHaveLength(1); expect(cards(t)[0].cardText).toMatch(/^Pandesh wants to run a command/); // the model's own, before the change
  }, 90_000);
  it('a declined card ends it, and the work is not called open for that', async () => {
    h = await start([RIGHT], { declines: true }); const t = await h.run(ASK);
    expect(cards(t)).toHaveLength(1); expect(t.reply).toContain('boats.mjs shows knots now.'); expect(t.reply).not.toMatch(/NOT DONE|BLOCKED|Missing|declined/i); expect(t.outcome.state).not.toMatch(/blocked|failed/i);
  }, 90_000);
  it('what stays wrong is said', async () => {
    h = await start([BROKEN]); const t = await h.run(ASK);
    expect(t.reply).toMatch(/`node boats\.mjs --knots` shows "Speed NaN kn"/);
  }, 90_000);
});
