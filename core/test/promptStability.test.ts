import { beforeEach, describe, expect, it } from 'vitest';
import { forgetPromptMemory, hasRememberedPrompt, promptBlocksFromText, stableSystemPrompt } from '../runtime/promptStability';

const core = { key: 'core', text: 'You are Pandesh.' };
const files = { key: 'files', text: 'FILES: read before quoting.' };
const mail = { key: 'mail', text: 'MAIL: use the gmail tools.' };
const memory = { key: 'memory', text: 'MEMORY: recall first.' };

describe('the system prompt only grows, at the end (Build 311)', () => {
  beforeEach(() => forgetPromptMemory());

  it('a chat turn after a file turn keeps the file rules, so the prompt is byte-identical', () => {
    const fileTurn = stableSystemPrompt('c1', [core, files, memory]);
    const chatTurn = stableSystemPrompt('c1', [core, memory]);
    expect(chatTurn.text).toBe(fileTurn.text);
    expect(chatTurn.retained).toEqual(['files']);
    expect(chatTurn.appended).toEqual([]);
  });

  it('a new block is appended after the existing ones, whatever its canonical place', () => {
    const first = stableSystemPrompt('c1', [core, memory]);
    const second = stableSystemPrompt('c1', [core, files, memory, mail]);
    expect(second.text.startsWith(first.text)).toBe(true);
    expect(second.appended).toEqual(['files', 'mail']);
    expect(second.text.indexOf('FILES')).toBeGreaterThan(second.text.indexOf('MEMORY'));
    // and the order stays fixed afterwards
    expect(stableSystemPrompt('c1', [core, mail, files, memory]).text).toBe(second.text);
  });

  it('a block whose text really changed is replaced in place and reported', () => {
    stableSystemPrompt('c1', [core, files, memory]);
    const next = stableSystemPrompt('c1', [core, { key: 'files', text: 'FILES: folder is now D:\\work.' }, memory]);
    expect(next.changed).toEqual(['files']);
    expect(next.text.indexOf('D:\\work')).toBeGreaterThan(next.text.indexOf('You are Pandesh'));
    expect(next.text.indexOf('D:\\work')).toBeLessThan(next.text.indexOf('MEMORY'));
  });

  it('conversations do not share a prompt, and no conversation id means no memory', () => {
    stableSystemPrompt('c1', [core, files]);
    expect(stableSystemPrompt('c2', [core]).text).toBe('You are Pandesh.');
    stableSystemPrompt(null, [core, files]);
    expect(stableSystemPrompt(null, [core]).text).toBe('You are Pandesh.');
    expect(stableSystemPrompt('c3', [core, files], false).retained).toEqual([]);
    expect(hasRememberedPrompt('c3')).toBe(false);
    expect(hasRememberedPrompt('c1')).toBe(true);
  });

  it('an assembled prompt: a chat turn after a file turn keeps the file rules; a new rule version is appended, the old kept', () => {
    const head = 'You are Pandesh, the personal AI assistant.\nRunning on: win32.';
    const fileTurn = stableSystemPrompt('c9', promptBlocksFromText(`${head}\n\nHOW YOU DECIDE:\n- answer directly\n\n6a. FILES: read first.\n\nTHE LATEST MESSAGE IS THE REQUEST:\n- latest wins`));
    const chatTurn = stableSystemPrompt('c9', promptBlocksFromText(`${head}\n\nHOW YOU DECIDE:\n- answer directly\n\nTHE LATEST MESSAGE IS THE REQUEST:\n- latest wins`));
    expect(chatTurn.text).toBe(fileTurn.text);
    const grown = stableSystemPrompt('c9', promptBlocksFromText(`${head}\n\nHOW YOU DECIDE:\n- answer directly\n- delegate when long\n\nTHE LATEST MESSAGE IS THE REQUEST:\n- latest wins`));
    expect(grown.text.startsWith(fileTurn.text)).toBe(true);
    expect(grown.text.endsWith('- delegate when long')).toBe(true);
  });

  it('a fact section (model, folder, head) is replaced in place, never kept stale beside the new one', () => {
    stableSystemPrompt('c10', promptBlocksFromText('You are Pandesh.\n\nMODEL: gemma via ollama.\n\nRULES: be brief.'));
    const next = stableSystemPrompt('c10', promptBlocksFromText('You are Pandesh.\n\nMODEL: qwen via ollama.\n\nRULES: be brief.'));
    expect(next.text).toBe('You are Pandesh.\n\nMODEL: qwen via ollama.\n\nRULES: be brief.');
    expect(next.changed).toEqual(['fact:model']);
  });

  it('a """-quoted region with blank lines inside stays one block', () => {
    const blocks = promptBlocksFromText('PROJECT NOTES (AGENTS.md):\n"""\nline one\n\nline two\n"""\n\nRULES: x');
    expect(blocks.map((b) => b.key)).toEqual(['fact:project-notes', 'rule:RULES: x']);
  });

  it('stale rules past the cap rebuild the prompt from this turn (one cache miss, bounded size)', () => {
    const big = (n: number) => ({ key: `r${n}`, text: `RULE ${n}: ${'x'.repeat(2_500)}` });
    stableSystemPrompt('c11', [core, big(1), big(2), big(3)]);
    const next = stableSystemPrompt('c11', [core]);
    expect(next.reset).toBe(true);
    expect(next.text).toBe('You are Pandesh.');
  });

  it('Build 317: a reset drops only the stale blocks; current blocks keep their places (cached prefix survives)', () => {
    const big = (n: number) => ({ key: `r${n}`, text: `RULE ${n}: ${'x'.repeat(2_500)}` });
    const tail = { key: 'tail', text: 'TAIL: kept.' };
    const before = stableSystemPrompt('c12', [core, memory, big(1), big(2), big(3), tail]).text;
    const next = stableSystemPrompt('c12', [core, memory, tail, { key: 'new', text: 'NEW: added.' }]);
    expect(next.reset).toBe(true);
    expect(next.text).toBe('You are Pandesh.\n\nMEMORY: recall first.\n\nTAIL: kept.\n\nNEW: added.');
    expect(before.startsWith('You are Pandesh.\n\nMEMORY: recall first.\n\nRULE 1')).toBe(true);
    // The next turn with the same blocks is identical: nothing stale is left.
    expect(stableSystemPrompt('c12', [core, memory, tail, { key: 'new', text: 'NEW: added.' }]).text).toBe(next.text);
  });

  it('empty blocks are never emitted and the first turn is exactly its own blocks (token saving kept)', () => {
    const first = stableSystemPrompt('c1', [core, { key: 'files', text: '   ' }, memory]);
    expect(first.text).toBe('You are Pandesh.\n\nMEMORY: recall first.');
  });
});
