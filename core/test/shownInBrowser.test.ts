import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { shownInBrowser } from '../runtime/shownInBrowser';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-shown-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('a drawing without a chosen app is shown through a page; the same page serves the next time', async () => {
  const file = path.resolve(dir, 'my cat & "co" ü.svg'.replace(/"/g, ''));
  const a = await shownInBrowser(file, { platform: 'win32', chosen: () => false, dir });
  expect(a.browser).toBe(true); expect(a.open).toMatch(/[\\/][0-9a-f]{16}\.html$/);
  const page = fs.readFileSync(a.open, 'utf8');
  expect(page).toMatch(/content="0;url=file:\/\/\/[^"]*my%20cat%20&amp;%20co%20%C3%BC\.svg"/);
  expect((await shownInBrowser(file, { platform: 'win32', chosen: () => false, dir })).open).toBe(a.open);
  expect(fs.readdirSync(dir)).toHaveLength(1);
});
it('a chosen app, another kind of file or another system: the file itself', async () => {
  const svg = path.join(dir, 'a.svg');
  expect(await shownInBrowser(svg, { platform: 'win32', chosen: () => true, dir })).toEqual({ open: svg, browser: false });
  expect(await shownInBrowser(svg, { platform: 'linux', chosen: () => false, dir })).toEqual({ open: svg, browser: false });
  expect((await shownInBrowser(path.join(dir, 'a.png'), { platform: 'win32', chosen: () => false, dir })).browser).toBe(false);
  expect(fs.readdirSync(dir)).toHaveLength(0);
});
