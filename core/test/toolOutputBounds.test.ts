/** The tool-result cap follows the context window, and a long command output keeps its beginning and its end. */
import { afterEach, describe, expect, it } from 'vitest';
import { boundToolResultText, recordPromptCalibration, resetPromptCalibration, TOOL_RESULT_MODEL_CAP_CHARS, toolResultCapChars } from '../runtime/contextBudget';
import { COMMAND_OUTPUT_CHARS, COMMAND_OUTPUT_MARGIN_CHARS, headTailWithNotice } from '../runtime/piAgentEngine';

afterEach(() => resetPromptCalibration());

describe('tool-result cap by window', () => {
  it('stays 12,000 without a window and for small windows, grows to about 12 percent, stops at 24,000', () => {
    expect(toolResultCapChars(undefined, 'm')).toBe(12_000);
    expect(toolResultCapChars(8_192, 'm')).toBe(12_000);
    expect(toolResultCapChars(32_768, 'm')).toBe(12_000); // 32,768 x 3 x 0.12 is just under the floor
    expect(toolResultCapChars(49_152, 'm')).toBe(17_694);
    expect(toolResultCapChars(131_072, 'm')).toBe(24_000);
    expect(TOOL_RESULT_MODEL_CAP_CHARS).toBe(12_000);
  });

  it('uses the measured characters per token of the model', () => {
    recordPromptCalibration('dense', 20_000, 9_000);
    expect(toolResultCapChars(65_536, 'dense')).toBeLessThan(toolResultCapChars(65_536, 'other'));
  });

  it('a command output cut to the cap is not cut a second time', () => {
    const cap = toolResultCapChars(65_536, 'm');
    const long = Array.from({ length: 3_000 }, (_, i) => `line ${i}`).join('\n');
    const result = `Check failed. Exit code 1.\n${headTailWithNotice(long, cap - COMMAND_OUTPUT_MARGIN_CHARS)}`;
    expect(boundToolResultText(result, cap)).toEqual({ text: result, omitted: 0 });
  });
});

describe('a long command output keeps the beginning and the end', () => {
  const lines = Array.from({ length: 2_000 }, (_, i) => `src/file${i}.ts(1,1): error TS2304: Cannot find name 'x${i}'.`);
  const text = `${lines.join('\n')}\nFound 2000 errors.`;

  it('keeps the first error and the summary, cuts only between lines and counts what is left out', () => {
    const shown = headTailWithNotice(text);
    const m = /\n\[output cut: (\d+) characters are left out here[^\]]*\]\n/.exec(shown)!;
    const head = shown.slice(0, m.index + 1);
    const tail = shown.slice(m.index + m[0].length);
    expect(text.startsWith(head)).toBe(true);
    expect(text.endsWith(tail)).toBe(true);
    expect(head.startsWith(lines[0])).toBe(true);
    expect(tail.endsWith('Found 2000 errors.')).toBe(true);
    expect(lines).toContain(head.split('\n').at(-2));
    expect(lines).toContain(tail.split('\n')[0]);
    expect(Number(m[1])).toBe(text.length - head.length - tail.length);
    expect(head.length + tail.length).toBeLessThanOrEqual(COMMAND_OUTPUT_CHARS);
    expect(head.length / (head.length + tail.length)).toBeGreaterThan(0.35);
    expect(head.length / (head.length + tail.length)).toBeLessThan(0.45);
  });

  it('one line without breaks is cut inside, and short output is untouched', () => {
    const one = 'z'.repeat(50_000);
    const shown = headTailWithNotice(one, 1_000);
    expect(shown.startsWith(`${'z'.repeat(400)}\n[output cut: 49000 characters`)).toBe(true);
    expect(shown.endsWith(`\n${'z'.repeat(600)}`)).toBe(true);
    expect(headTailWithNotice('ok\n')).toBe('ok\n');
  });
});
