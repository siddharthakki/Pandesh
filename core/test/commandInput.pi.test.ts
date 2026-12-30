/** Answering a program that asks: what counts as a question, what is never typed, and the whole way through the real engine. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, type PiHarness, type ScriptedModelCall } from './support/piHarness';
import { asksFor, commandTools, keepRunning, stopRunningCommands, type CommandEnd } from '../runtime/longCommand';

let h: PiHarness | null = null; afterEach(async () => { await stopRunningCommands(); await h?.close(); h = null; });

it.each(['Project name:', 'package name: (garden) ', 'Continue? (y/n)', 'Overwrite it? [y/N] ', 'Which one do you want? ›', '? Select a colour:', 'Enter a number between 1 and 5: ', 'Name des Projekts? '])('"%s" is a question', (l) => { expect(asksFor(`some text\n${l}`)).toBe(l.trim()); });
it.each(['Downloading:', 'step 3 of 9 ...', 'Name: Rose\n', 'Done.', 'Building modules: 45%', '', 'What is new?\n', 'http://localhost:3000/'])('"%s" is none', (l) => { expect(asksFor(`some text\n${l}`)).toBeNull(); });

/** A program that has said `output`; what was typed into it ends up in `typed`. */
function program(command: string, output: string, yes?: boolean, meanwhile?: (say: (t: string) => void, stop: () => void) => void) {
  const typed: string[] = []; const cards: string[] = []; let end!: (e: CommandEnd) => void; let said = output; const stopped = new AbortController();
  const id = keepRunning('c1', { pid: 999_999_9, command, cwd: '.', startedAt: Date.now(), output: () => said, stop: async () => end({ code: null, stopped: true }), write: (t) => { typed.push(t); said += '\nthank you\n'; end({ code: 0, stopped: false }); return true; }, ended: new Promise((r) => { end = r; }) })!;
  const tool = commandTools({ conversationId: 'c1', show: (o) => o, signal: stopped.signal, ask: async (c) => { cards.push(c); meanwhile?.((t) => { said += t; }, () => stopped.abort()); return yes === true; } }).find((t) => t.name === 'command_input');
  return { typed, cards, type: async (text: string) => String((await tool.execute('x', { id, text })).content[0].text) };
}

describe('what is typed into a program', () => {
  it('an ordinary answer goes in without a card, and what the program says next comes back', async () => {
    const p = program('npm init', 'package name: '); expect(await p.type('garden')).toMatch(/^Typed\.[\s\S]*thank you/); expect([p.typed, p.cards]).toEqual([['garden\n'], []]);
  });
  it('a password is never typed, and nothing goes into an open shell', async () => {
    const p = program('git clone x', "Password for 'someone': "); expect(await p.type('hunter2')).toMatch(/only the person may type/); expect(p.typed).toEqual([]); await stopRunningCommands();
    for (const [c, o] of [['python', '>>> '], ['cmd', 'C:\\garden>'], ['cd garden && powershell -NoProfile', 'PS C:\\garden> '], ['npm run shell', '$ ']]) { const s = program(c!, o!); expect(await s.type('del *')).toMatch(/open shell/); expect(s.typed).toEqual([]); await stopRunningCommands(); }
  });
  it('a yes with consequences asks the person first; a no does not', async () => {
    const q = 'This will delete 12 files. Continue? (y/n) ';
    const no = program('tidy', q, false); expect(await no.type('y')).toMatch(/did not agree/); expect([no.typed, no.cards.length]).toEqual([[], 1]);
    const yes = program('tidy', q, true); await yes.type('y'); expect(yes.typed).toEqual(['y\n']); expect(yes.cards[0]).toMatch(/delete 12 files/);
    const stop = program('tidy', q, false); await stop.type('n'); expect([stop.typed, stop.cards]).toEqual([['n\n'], []]);
  });
});

it('an answer the person agreed to never goes to another question, nor into stopped work', async () => {
  const q = 'This will overwrite notes.txt. Continue? (y/n) ';
  const other = program('tidy', q, true, (say) => say('\nTime is up. Delete the whole folder? (y/n) ')); expect(await other.type('y')).toMatch(/went on while the answer was being decided[\s\S]*Delete the whole folder/); expect(other.typed).toEqual([]);
  const ended = program('tidy', q, true, (_say, stop) => stop()); expect(await ended.type('y')).toMatch(/was stopped/); expect(ended.typed).toEqual([]);
});

it('a program that asks is handed over while it waits, answered, and runs to its end', async () => {
  const seen: string[] = []; let id = '';
  h = await createPiHarness({ files: { 'ask.mjs': "import rl from 'node:readline/promises'; import fs from 'node:fs'; const r = rl.createInterface({ input: process.stdin, output: process.stdout }); const n = await r.question('Project name: '); const c = await r.question('Which colour? '); fs.writeFileSync('made.txt', n + ' ' + c); console.log('made ' + n); r.close();\n" },
    script: (call: ScriptedModelCall) => {
      const m = (call.messages as Array<{ role: string; content?: unknown }>).at(-1)!; if (m.role === 'tool') seen.push(JSON.stringify(m.content));
      id = /cmd_[0-9a-f]+/.exec(seen[0] ?? '')?.[0] ?? '';
      return seen.length === 0 ? { tool: { name: 'run_checks', args: { command: 'node ask.mjs', timeoutSeconds: 60 } } } : seen.length === 1 ? { tool: { name: 'command_input', args: { id, text: 'garden' } } } : seen.length === 2 ? { tool: { name: 'command_input', args: { id, text: 'green' } } } : { text: 'The project garden is made.' };
    } });
  const at = Date.now(); await h.run('Run the command node ask.mjs in this folder, name the project garden and choose green.');
  expect(seen[0]).toMatch(/waits for an answer to .*Project name:/); expect(seen[1]).toMatch(/Typed[\s\S]*Which colour\?/); expect(seen[2]).toMatch(/ended by itself[\s\S]*made garden/);
  expect(fs.readFileSync(path.join(h.workspace, 'made.txt'), 'utf8')).toBe('garden green'); expect(Date.now() - at).toBeLessThan(50_000);
}, 90_000);
