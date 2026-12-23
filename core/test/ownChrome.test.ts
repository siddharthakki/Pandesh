import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { OwnChrome, seenIn } from '../runtime/ownChrome';
import { elementsOf, pageLines } from '../runtime/browserPage';

const v = (value: unknown) => ({ value });
describe("Pandesh's own Chrome", () => {
  it('lists a page once: no copy of what stands in a field, no repeated words of a button', () => {
    const node = (nodeId: string, role: string, name = '', more: Record<string, unknown> = {}) => ({ nodeId, role: v(role), name: v(name), backendDOMNodeId: Number(nodeId), ...more });
    const seen = seenIn([
      node('1', 'RootWebArea', 'Table booking', { childIds: ['2', '4', '9', '11'] }), node('2', 'heading', 'Book a table', { parentId: '1', childIds: ['3'] }), node('3', 'StaticText', 'Book a table', { parentId: '2' }),
      node('4', 'LabelText', '', { parentId: '1', childIds: ['5', '6'] }), node('5', 'StaticText', 'Name', { parentId: '4', childIds: ['55'] }), node('55', 'InlineTextBox', 'Name', { parentId: '5' }),
      node('6', 'textbox', 'Name', { parentId: '4', value: v('Mia Berg'), childIds: ['7'] }), node('7', 'generic', '', { parentId: '6', ignored: true, childIds: ['8'] }), node('8', 'StaticText', 'Mia Berg', { parentId: '7' }),
      node('9', 'button', 'Book table', { parentId: '1', childIds: ['10'], properties: [{ name: 'disabled', value: v(true) }] }), node('10', 'StaticText', 'Book table', { parentId: '9' }), node('11', 'link', 'Menu', { parentId: '1', properties: [{ name: 'url', value: v('http://x/menu') }] }),
    ] as never, (n) => `p1:${n}`);
    expect(pageLines(elementsOf(seen))).toEqual(['[p1:2] heading "Book a table"', '[p1:5] statictext "Name"', '[p1:6] textbox "Name" = "Mia Berg"', '[p1:9] button "Book table" = "disabled"', '[p1:11] link "Menu" -> http://x/menu']);
    expect(seen.find((e) => e.role === 'button')).toMatchObject({ actions: ['click'], states: { disabled: true } });
  });
  it('no address in the profile, or one of a Chrome that is gone: not running, and nothing else is asked', async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-own-'));
    try {
      const own = new OwnChrome(() => profile, (w) => new Error(w)); expect(await own.pid()).toBeUndefined(); expect((await own.call('get_browser_state', {})).isError).toBe(true);
      for (const bad of ['9222\n/json/version', 'x\n/devtools/browser/a', '1\n/devtools/browser/abc']) { fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), bad); expect(await own.pid()).toBeUndefined(); }
      expect((await own.call('browser_click', { tab_id: 'T', ref: 'p1:1' })).text).toMatch(/browser_ref_stale/);
    } finally { fs.rmSync(profile, { recursive: true, force: true }); }
  }, 15_000);
});
