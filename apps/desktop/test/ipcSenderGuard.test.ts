import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { trustedIpcSender } from '../src/host/ipcSenderGuard';

const root = path.resolve('C:/Program Files/Pandesh/resources/app/renderer');
const page = (rel: string, query = '') => `${pathToFileURL(path.join(root, rel)).toString()}${query}`;

describe('Build 333: only the top frame of a Pandesh page may call the desktop host', () => {
  it('accepts the main window and the pop-out window', () => {
    expect(trustedIpcSender({ url: page('v2/index.html'), parent: null }, root)).toBe(true);
    expect(trustedIpcSender({ url: page('index.html', '?mode=popout-workbench'), parent: null }, root)).toBe(true);
    expect(trustedIpcSender({ url: page('v2/index.html').replace('Program%20Files', 'PROGRAM%20FILES'), parent: null }, root)).toBe(true);
  });

  it('refuses a frame inside a window, even one showing an app page', () => {
    expect(trustedIpcSender({ url: page('v2/index.html'), parent: {} }, root)).toBe(false);
    expect(trustedIpcSender({ url: 'pandesh-preview://design/abc', parent: {} }, root)).toBe(false);
  });

  it('refuses a page that is not from the renderer folder', () => {
    for (const url of [
      'https://example.com/', 'pandesh-preview://design/abc', 'about:blank', 'data:text/html,x', '',
      pathToFileURL(path.resolve('C:/Users/someone/Downloads/index.html')).toString(),
      pathToFileURL(path.join(root, '..', 'out', 'main.js')).toString(),
      pathToFileURL(root).toString(),
      'file://fileserver/share/app/renderer/v2/index.html',
      `${pathToFileURL(root).toString()}/../../evil/index.html`,
    ]) expect(trustedIpcSender({ url, parent: null }, root), url).toBe(false);
  });

  it('refuses when the frame is gone', () => {
    expect(trustedIpcSender(null, root)).toBe(false);
    expect(trustedIpcSender(undefined, root)).toBe(false);
  });

  it('main.ts registers every handler through the check', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    const body = main.slice(main.indexOf('function registerIpc(): void {'));
    expect(body).toContain('if (!trustedIpcSender(event.senderFrame, rendererRoot))');
    // Outside registerIpc nothing registers a handler, and inside it the only direct use of Electron's registry is the guarded one.
    expect(main.slice(0, main.indexOf('function registerIpc(): void {'))).not.toMatch(/ipcMain\.handle\(/);
    expect(main.match(/electronIpcMain\.handle\(/g)).toHaveLength(1);
  });
});
