import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { trustedIpcSender } from '../src/host/ipcSenderGuard';

const root = path.resolve('C:/Program Files/Pandesh/resources/app/renderer');
const mainEntry = path.join(root, 'v2', 'index.html');
const popoutEntry = path.join(root, 'index.html');
const page = (rel: string, suffix = '') => `${pathToFileURL(path.join(root, rel)).toString()}${suffix}`;

describe('Build 333: only the top frame of a window\'s own entry document may call the desktop host', () => {
  it('accepts each window on its own entry document, with a query string or hash', () => {
    expect(trustedIpcSender({ url: page('v2/index.html'), parent: null }, [mainEntry])).toBe(true);
    expect(trustedIpcSender({ url: page('v2/index.html', '?x=1#/work'), parent: null }, [mainEntry])).toBe(true);
    expect(trustedIpcSender({ url: page('index.html', '?mode=popout-workbench'), parent: null }, [popoutEntry])).toBe(true);
    expect(trustedIpcSender({ url: page('index.html', '#top'), parent: null }, [popoutEntry])).toBe(true);
    expect(trustedIpcSender({ url: page('v2/index.html').replace('Program%20Files', 'PROGRAM%20FILES'), parent: null }, [mainEntry])).toBe(true);
  });

  it('refuses another page of the renderer folder, and one window\'s entry for the other window', () => {
    expect(trustedIpcSender({ url: page('v2/other.html'), parent: null }, [mainEntry])).toBe(false);
    expect(trustedIpcSender({ url: page('v2/assets/preview.html'), parent: null }, [mainEntry])).toBe(false);
    expect(trustedIpcSender({ url: page('index.html'), parent: null }, [mainEntry])).toBe(false);
    expect(trustedIpcSender({ url: page('v2/index.html'), parent: null }, [popoutEntry])).toBe(false);
    expect(trustedIpcSender({ url: page('v2/index.html'), parent: null }, [])).toBe(false);
  });

  it('refuses a frame inside a window, even one showing the entry document', () => {
    expect(trustedIpcSender({ url: page('v2/index.html'), parent: {} }, [mainEntry])).toBe(false);
    expect(trustedIpcSender({ url: 'pandesh-preview://design/abc', parent: {} }, [mainEntry])).toBe(false);
  });

  it('refuses a page that is not the entry document', () => {
    for (const url of [
      'https://example.com/', 'pandesh-preview://design/abc', 'about:blank', 'data:text/html,x', '',
      pathToFileURL(path.resolve('C:/Users/someone/Downloads/index.html')).toString(),
      pathToFileURL(path.join(root, '..', 'out', 'main.js')).toString(),
      pathToFileURL(root).toString(),
      'file://fileserver/share/app/renderer/v2/index.html',
      `${pathToFileURL(root).toString()}/../../evil/index.html`,
    ]) expect(trustedIpcSender({ url, parent: null }, [mainEntry, popoutEntry]), url).toBe(false);
  });

  it('refuses when the frame is gone', () => {
    expect(trustedIpcSender(null, [mainEntry])).toBe(false);
    expect(trustedIpcSender(undefined, [mainEntry])).toBe(false);
  });

  it('main.ts registers every handler through the check, bound to the live window the call came from', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    const body = main.slice(main.indexOf('function registerIpc(): void {'));
    expect(body).toContain('trustedIpcSender(event.senderFrame, [entry])');
    // The sender must be the web contents of the live main window or pop-out window, and the entry is that window's own.
    expect(body).toContain('event.sender === window.webContents ? rendererEntry()');
    expect(body).toContain('event.sender === popoutWindow.webContents ? popoutEntry()');
    expect(body).toContain('!window.isDestroyed()');
    expect(body).toContain('!popoutWindow.isDestroyed()');
    expect(body).toContain('refused an IPC call on');
    // Both windows load exactly the documents the guard names.
    expect(main).toContain('window.loadFile(rendererEntry())');
    expect(main).toContain('popoutWindow.loadFile(popoutEntry()');
    expect(main.match(/new BrowserWindow\(/g)).toHaveLength(2);
    // Outside registerIpc nothing registers a handler, and inside it the only direct use of Electron's registry is the guarded one.
    expect(main.slice(0, main.indexOf('function registerIpc(): void {'))).not.toMatch(/ipcMain\.handle\(/);
    expect(main.match(/electronIpcMain\.handle\(/g)).toHaveLength(1);
  });

  it('the desktop panda window is checked on its own: its live web contents, and only its own entry document', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    const body = main.slice(main.indexOf('function registerIpc(): void {'));
    expect(body).toContain('if (companionWin && event.sender === companionWin.webContents) {');
    expect(body).toContain('trustedIpcSender(event.senderFrame, [companionEntry()])');
    // It gets that document and nothing else; its own controls refuse every other window.
    expect(main).toContain("path.join(__dirname, '..', 'renderer', 'v2', 'companion.html')");
    expect(main).toContain('entryFile: companionEntry()');
    expect(body).toMatch(/const companionOnly = [\s\S]*if \(!fromCompanion\(event\) \|\| !companion\) return null;/);
    const companionWindow = fs.readFileSync(path.join(__dirname, '..', 'src', 'host', 'companionWindow.ts'), 'utf8');
    expect(companionWindow).toContain('await win.loadFile(this.deps.entryFile);');
    expect(companionWindow.match(/loadFile\(|loadURL\(/g)).toHaveLength(1);
    expect(companionWindow).toContain("win.webContents.on('will-navigate', (event) => event.preventDefault());");
  });
});
