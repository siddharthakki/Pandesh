/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shortModelName, shortPath } from '../../../core/shared/plainWords';
import { Markdown } from '../renderer-v2/src/markdown';
import '../renderer/mobile/lib.js';

const L = (globalThis as unknown as { PandeshMobileLib: { shortPath(t: string): string | null; plainStatus(t: string): string } }).PandeshMobileLib;
const FILE = 'D:\\Work\\Documents\\day9\\my plan.md';
describe('what a person reads instead of machine names', () => {
  it('a long path is shown by its last part, on the desktop and on the phone', () => {
    for (const short of [shortPath, L.shortPath]) {
      expect(short(FILE)).toBe('my plan.md'); expect(short('D:\\Work\\Documents\\day9\\')).toBe('day9\\'); expect(short('\\\\nas\\home\\bots\\run.py')).toBe('run.py');
      for (const other of ['plan.md', 'D:\\plan.md', 'D:\\Work\\plan.md', 'https://a.test/b/c/d', 'copy D:\\a\\b\\c.txt D:\\x\\y\\z.txt', 'docs/plan.md', 'C:']) expect(short(other), other).toBeNull();
    }
  });
  it('the whole path is one click away, and bold text around code is drawn as both', () => {
    const html = renderToStaticMarkup(React.createElement(Markdown, { text: `Saved as \`${FILE}\`, next to **\`notes.txt\`** and \`npm test\`.` }));
    expect(html).toContain(`title="${FILE}"`); expect(html).toMatch(/>my plan\.md<\/button>/); expect(html).toMatch(/<strong><code[^>]*>notes\.txt<\/code><\/strong>/); expect(html).toMatch(/<code[^>]*>npm test<\/code>/);
  });
  it('a model has a name', () => { expect(shortModelName('llama-swap#strata-qwen4-35b-a3b-iq3xxs')).toBe('Qwen4 35B'); });
  it('the phone says "Partly done", and leaves the answer alone', () => {
    expect(L.plainStatus('**PARTLY DONE** (checked by Pandesh Core): the total is missing. The model\'s draft below says it is finished; it is not.\n\nHere it is.')).toBe('**Partly done:** the total is missing.\n\nHere it is.');
    expect(L.plainStatus('**NOT DONE** (checked by Pandesh Core): the file is open.')).toBe('**Not done:** the file is open.'); expect(L.plainStatus('It is **NOT DONE** yet.')).toBe('It is **NOT DONE** yet.');
  });
});
