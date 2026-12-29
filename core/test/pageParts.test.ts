/** Which pages a changed file belongs to, and from where a page is served (Pandesh's own job on its code, 29 December 2026). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { leadsTo, servedFrom } from '../runtime/pageParts';
import { pagesOf } from '../runtime/turnFacts';
import { checkWebArtifact, formatWebArtifactReport } from '../runtime/webArtifactCheck';
import { resolveHostBrowserBin } from '../runtime/hostBrowserBin';

let root: string; beforeEach(() => { root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'page-parts-'))); }); afterEach(() => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
const put = (name: string, text: string) => { const f = path.join(root, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const rel = (list: string[]) => list.map((f) => path.relative(root, f).replace(/\\/g, '/')).sort();

it('a page with a file of the same name in its own folder is not touched', () => {
  const css = put('ui/mobile/app.css', 'p{}'); put('ui/mobile/index.html', '<link rel="stylesheet" href="/app.css">'); put('ui/v2/app.css', 'a{}'); put('ui/v2/capsule.html', '<link href="app.css"><script src="capsule.js"></script>');
  expect(rel(pagesOf([css], root))).toEqual(['ui/mobile/index.html']); expect(rel(pagesOf([path.join(root, 'ui/v2/app.css')], root))).toEqual(['ui/v2/capsule.html']);
});
it('directly, through a script, from a folder above, with an address put together by the script', () => {
  const prices = put('data/prices.json', '{}'); put('js/shop.js', "fetch('data/prices.json')"); put('index.html', '<script src="js/shop.js"></script>'); put('de/index.html', '<script src="../js/shop.js"></script>'); put('about.html', 'prices.json is a file'); put('live.html', '<script>fetch(`${base}prices.json`)</script>');
  expect(rel(pagesOf([prices], root))).toEqual(['index.html', 'live.html']);
  expect(leadsTo('<img src="a%20b.png">', path.join(root, 'x.html'), path.join(root, 'a b.png'))).toBe(false); expect(leadsTo('see myprices.json', path.join(root, 'x.html'), path.join(root, 'prices.json'))).toBe(false); expect(leadsTo('https://a.example/prices.json', path.join(root, 'x.html'), path.join(root, 'prices.json'))).toBe(false);
});
it('is served from the folder in which its "/app.css" exists, else from the open one', () => {
  put('site/app.css', ''); const html = '<link href="/app.css"><script src="/js/a.js"></script>'; const page = put('site/index.html', html); expect(servedFrom(root, page, html)).toBe(path.join(root, 'site'));
  put('app.css', ''); put('js/a.js', ''); expect(servedFrom(root, page, html)).toBe(root); expect(servedFrom(root, page, '<link href="app.css">')).toBe(root); expect(servedFrom(root, page, '<a href="/about">x</a>')).toBe(root);
});
it.skipIf(!resolveHostBrowserBin())('a page in a subfolder with a program behind it: no missing file, and it is said what was not tried', async () => {
  put('site/app.css', 'p{color:navy}'); put('site/app.js', "fetch('/api/session').then((r) => { document.querySelector('p').textContent = r.ok ? 'in' : 'not connected'; });"); put('site/index.html', '<!doctype html><title>Phone</title><link rel="stylesheet" href="/app.css"><p>...</p><script src="/app.js"></script>');
  const r = await checkWebArtifact({ workspaceRoot: root, relativePath: 'site/index.html' }); expect(r.loadErrors).toEqual([]); expect(r.asksServer).toEqual(['/api/session']); expect(formatWebArtifactReport(r)).toContain('asks the program behind it (/api/session)'); expect(formatWebArtifactReport(r)).not.toMatch(/^FAILED/);
}, 60_000);
