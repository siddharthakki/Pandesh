/** Parts of a page nobody gave a look. The words without a browser; the measuring in a real one, where there is one. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bareLines } from '../runtime/pageBare';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';
import { checkWebArtifact, formatWebArtifactReport } from '../runtime/webArtifactCheck';

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-bare-'));
afterAll(() => fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const PARTS = '<nav><a href="#a">Customers</a> <a href="#b">Orders</a> <a href="#c">Items</a></nav><p>All the tables of the shop, with the number of rows in each one of them.</p><form><textarea placeholder="Statement"></textarea><input type="text" placeholder="Name"><select><option>one</option></select><button type="button">Run</button></form>';
const report = async (css: string, body = PARTS) => { fs.writeFileSync(path.join(ws, 'page.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title><style>${css}</style></head><body>${body}</body></html>`); return formatWebArtifactReport(await checkWebArtifact({ workspaceRoot: ws, relativePath: 'page.html' })); };

describe('what nobody gave a look', () => {
  it('is said in words, and one or two links in a text are not worth a word', () => {
    expect(bareLines([{ kind: 'button', name: 'Run', n: 1 }, { kind: 'link', name: 'Orders', n: 5 }])[0]).toMatch(/1 button \("Run"\), 5 links in the browser's blue \("Orders" and others\)/);
    expect(bareLines([{ kind: 'link', name: 'Imprint', n: 2 }])).toEqual([]);
    expect(bareLines([])).toEqual([]);
    expect(bareLines(null)).toEqual([]);
  });
  it.skipIf(!resolveHostBrowserBin())('is found in a real browser, in light and dark, and not once it has a look', async () => {
    const bare = await report(':root{color-scheme:light dark}body{font-family:system-ui;padding:1rem}button,textarea{font:inherit;padding:.3rem}');
    expect(bare).toMatch(/nobody gave these a look.*1 button \("Run"\)/); expect(bare).toMatch(/2 fields/); expect(bare).toMatch(/1 choice list/); expect(bare).toMatch(/3 links/); expect(bare).not.toMatch(/letters of the whole page/);
    const done = await report('body{font-family:system-ui;padding:1rem}a{color:#0a5;text-decoration:none}button,textarea,input,select{border:1px solid #bbb;border-radius:8px;background:#fafafa}');
    expect(done).not.toMatch(/nobody gave these a look/);
    expect(await report('')).toMatch(/letters of the whole page/);
  }, 90_000);
});
