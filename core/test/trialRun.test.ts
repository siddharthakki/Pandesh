/** The command the request gives is tried after the last change (trialRun.ts). */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { hasOwnNumbers, askedCommand, siblingCommands, commandsIn, onlyShows, printedMessage, printedNow, tryAsked, type Ran } from '../runtime/trialRun';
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
  it('the other command of the same sentence is tried with the option too', async () => {
    const files = { 'boats.mjs': "const c = process.argv[2]; if (c === 'list') {} else if (c === 'show') {} else if (c === 'csv') {}" };
    const text = 'Can you make the list and show give knots when I put --knots at the end, like: node boats.mjs show data/a.json --knots? The csv has to work as before.';
    const both = [{ command: 'node boats.mjs list --knots', without: 'node boats.mjs list' }];
    expect(siblingCommands(askedCommand(text, folder(files))!, text, root)).toEqual(both);
    const stays = text.replace('Can you make the list and show give', 'The list stays in km/h. Let show give').replace('list stays in km/h. Let', 'list stays, let');
    expect(siblingCommands(askedCommand(stays, root)!, stays, root)).toEqual([]);
    const outs: Record<string, string> = { 'node boats.mjs show data/a.json --knots': '5 kn', 'node boats.mjs show data/a.json': '9', [both[0].command]: 'A 9', [both[0].without]: 'A 9' };
    const t = await tryAsked({ requestText: text, root, calls: [change], run: async (c) => ok(outs[c]) });
    expect(t).toMatchObject({ kind: 'same', command: both[0].command, option: '--knots' });
    expect(await tryAsked({ requestText: text, root, calls: [change], run: async (c) => ok(c === both[0].command ? 'A 5 kn' : outs[c]) })).toBeNull();
    // Nothing may be started to compare the example; what the model ran itself is enough for the other one.
    const own = Object.entries(outs).filter(([c]) => c !== 'node boats.mjs show data/a.json').map(([c, o]) => ran(c, `Check passed with output:\n${o}`));
    expect(await tryAsked({ requestText: text, root, calls: [change, ...own], run: async () => null })).toMatchObject({ kind: 'same', command: both[0].command });
  });
  it('an option written with =value keeps it in the sibling commands', async () => {
    const files = { 'boats.mjs': "const c = process.argv[2]; if (c === 'list') {} else if (c === 'show') {}" };
    const text = 'Can you make the list and show give knots when I put --unit=knots at the end, like: node boats.mjs show data/a.json --unit=knots?';
    expect(askedCommand(text, folder(files))?.option).toBe('--unit');
    expect(siblingCommands(askedCommand(text, root)!, text, root)).toEqual([{ command: 'node boats.mjs list --unit=knots', without: 'node boats.mjs list' }]);
    // The sibling is really tried with the option, so a different output is not claimed "same".
    const outs: Record<string, string> = { 'node boats.mjs show data/a.json --unit=knots': '5 kn', 'node boats.mjs show data/a.json': '9', 'node boats.mjs list --unit=knots': 'A 5 kn', 'node boats.mjs list': 'A 9' };
    expect(await tryAsked({ requestText: text, root, calls: [change], run: async (c) => ok(outs[c]) })).toBeNull();
  });
  it('without a change of code nothing is tried', async () => expect(await go({}, [])).toEqual({ kind: null, started: [] }));
});

describe('what it prints, to look at', () => {
  const change: Call = { tool: 'write_file', status: 'completed', args: {}, result: { details: { absolutePath: 'C:/x/boats.mjs', activity: { diff: '+a' } } } } as Call;
  const ran = (command: string, out: string): Call => ({ tool: 'run_checks', status: 'completed', args: { command }, result: { content: [{ type: 'text', text: `Check passed with output:\n${out}` }] } } as Call);
  const look = async (calls: Call[], reply = 'It works.', free: Record<string, string> = {}, requestText = 'Let the program show knots.') => { const started: string[] = []; const p = await printedNow({ requestText, reply, root: folder({ 'test/a.test.mjs': '', 'lib.mjs': '' }), calls, run: async (c) => { started.push(c); return c in free ? { ok: true, text: `Check passed with output:\n${free[c]}` } : null; } }); return { shown: p?.map((x) => x.command) ?? null, started }; };
  const ON = 'node boats.mjs show --knots', OFF = 'node boats.mjs show';
  it('the commands of a reply', () => expect(commandsIn('Use `node boats.mjs show --knots`, `boats.mjs` or `node missing.mjs`.\n```bash\n$ python x.py\nnode boats.mjs data/a.json\n```\nnode boats.mjs plain', folder())).toEqual(['node boats.mjs data/a.json', ON]));
  it("the model's own run after the change, with the one without the option when it is free", async () => {
    expect(await look([change, ran(ON, 'Speed 10 km/h')])).toEqual({ shown: [ON], started: [OFF] });
    expect(await look([change, ran(ON, 'Speed 5')], 'It works.', { [OFF]: 'Speed 10' })).toEqual({ shown: [ON, OFF], started: [OFF] });
  });
  it('what the reply tells the person to type, when it is free', async () => expect(await look([change], `Type \`${ON}\`.`, { [ON]: 'Speed 5', [OFF]: 'Speed 10' })).toEqual({ shown: [ON, OFF], started: [ON, OFF] }));
  it('nothing: no change, no run, only tests, an earlier run, or shown in the reply already', async () => {
    for (const calls of [[ran(ON, 'Speed 5')], [change], [change, ran('npm test', '3 passed')], [change, ran('node --test', '3 passed')], [change, ran('node test/a.test.mjs', 'ok 1')], [ran(ON, 'Speed 5'), change]]) expect((await look(calls)).shown).toBeNull();
    expect((await look([change, ran(ON, 'Boat A   Speed 5 kn\nBoat B   Speed 7 kn')], 'It prints:\n```text\nBoat A Speed 5 kn\nBoat B Speed 7 kn\n```')).shown).toBeNull();
    expect((await look([change, ran(ON, 'Boat A   Speed 5 kn')], 'It correctly shows knots.')).shown).toEqual([ON]);
  });
  it('a figure to work out is only asked for when the folder holds numbers of its own', () => {
    const root = folder(); for (const n of fs.readdirSync(root)) fs.rmSync(path.join(root, n), { recursive: true, force: true });
    for (const n of ['star.py', 'star.stl', 'notes.txt']) fs.writeFileSync(path.join(root, n), 'x');
    expect(hasOwnNumbers(root, ['star.py', 'star.stl', 'notes.txt'])).toBe(false);
    expect(hasOwnNumbers(root, ['star.py'])).toBe(true);
    const p = [{ command: ON, output: 'Speed 5' }];
    expect(printedMessage(p, true)).toMatch(/one call of calculate/); expect(printedMessage(p, false)).not.toMatch(/calculate/);
  });
  it('long output is cut', () => expect(printedMessage([{ command: ON, output: 'x'.repeat(5_000) }]).length).toBeLessThan(1_500));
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
  /** Each reply or call in turn; `codes` are written one after the other. */
  const looked = async (codes: string[]) => {
    let wrote = 0;
    h = await createPiHarness({ files: { 'boats.mjs': OLD }, script: (c) => {
      const last = JSON.stringify(c.messages.at(-1)); const said = JSON.stringify(c.messages);
      if (!said.includes('(lines 1-')) return { tool: { name: 'read_file', args: { filePath: 'boats.mjs' } } };
      if (wrote < codes.length && (wrote === 0 || last.includes('This is what the program prints now'))) { wrote += 1; return { tool: { name: 'write_file', args: { filePath: 'boats.mjs', content: codes[wrote - 1] } } }; }
      if (last.includes('Successfully wrote')) return { tool: { name: 'run_checks', args: { command: COMMAND } } };
      return { text: 'boats.mjs shows knots now when you type the option behind the command, and nothing else has changed.' };
    } });
    const t = await h.run('Change boats.mjs so that it can show knots too.'); return { t, looks: t.events.filter((e) => e.eventType === 'completion_gate_round').length };
  };
  const WRONG = "const speed = 10;\nconst knots = process.argv.includes('--knots');\nconsole.log(knots ? `Speed ${speed} km/h!` : `Speed ${speed} km/h`);\n";
  it('a right program costs exactly one more call of the model', async () => {
    const { t, looks } = await looked([RIGHT]);
    expect(looks).toBe(1); expect(t.modelCalls).toHaveLength(5); // read, write, run, answer; then the look
    expect(t.reply).toContain('shows knots now'); expect(t.reply).not.toMatch(/NOT DONE|PARTLY|Missing/i);
  }, 90_000);
  it('a corrected one is looked at once more, and never a third time', async () => {
    const { looks } = await looked([WRONG, WRONG.replace('!', '!!'), RIGHT, WRONG]);
    expect(looks).toBe(2); expect(fs.readFileSync(path.join(h!.workspace, 'boats.mjs'), 'utf8')).toBe(RIGHT);
  }, 90_000);
  it('what stays wrong is said', async () => {
    h = await start([BROKEN]); const t = await h.run(ASK);
    expect(t.reply).toMatch(/`node boats\.mjs --knots` shows "Speed NaN kn"/);
  }, 90_000);
});
