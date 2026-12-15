/**
 * Live (opt-in, PANDESH_LIVE_BROWSER_EXPLORER=1, Windows, cua-driver): File Explorer select / copy / paste / rename on a test
 * folder, and Pandesh's test-profile Chrome on a local test site (PANDESH_LIVE_SITE, e.g. http://127.0.0.1:8765): a tab that
 * existed before is never used, a link opens a second Pandesh tab, switch_tab, a download into the workspace, an upload.
 * Needs PANDESH_LIVE_WORKSPACE (a test folder) and KARKEDIKHA_CUA_DRIVER_BIN. Every window and process it opens is closed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { CuaDriverClient, TEST_CHROME_FLAGS, createOperatorCapabilityAdapter, resolveCuaDriverBin } from '../runtime/operatorCapability';

const bin = resolveCuaDriverBin();
const ws = process.env.PANDESH_LIVE_WORKSPACE ?? '';
const site = process.env.PANDESH_LIVE_SITE ?? '';
// Owner directive 2026-12-15 (CU-7): no live computer-use runs on the owner's active desktop. These run only on an
// isolated desktop (a VM or a separate Windows session), declared with CU_ISOLATED_DESKTOP=1.
const isolatedDesktop = process.env.CU_ISOLATED_DESKTOP === '1';
const live = isolatedDesktop && process.env.PANDESH_LIVE_BROWSER_EXPLORER === '1' && process.platform === 'win32' && bin !== null && !!ws && !!site;

describe.skipIf(!live)('live: File Explorer and test-profile Chrome through the operator', () => {
  const driver = new CuaDriverClient(bin!);
  afterAll(() => {
    driver.stop();
    // The test Chrome (its own profile, used by nothing else) is closed by its main processes.
    const profile = process.env.PANDESH_OPERATOR_CHROME_PROFILE ?? '';
    if (!profile) return;
    const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${profile.replace(/'/g, "''")}') -and -not $_.CommandLine.Contains('--type=') } | ForEach-Object { $_.ProcessId }`;
    const pids = String(spawnSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8' }).stdout).split(/\s+/).filter((p) => /^\d+$/.test(p));
    for (const pid of pids) spawnSync('taskkill', ['/PID', pid, '/T', '/F']);
  });
  const ctx = { cwd: ws, correlationId: `live-be-${Date.now()}` } as never;
  const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: args }) as never;
  const a = createOperatorCapabilityAdapter({ driver, dataDir: ws });

  it('Explorer: selects the right file among similar ones without opening it, copies, pastes and renames it', async () => {
    const incoming = path.join(ws, 'incoming'); const archive = path.join(ws, 'archive');
    const opened = await a.run(call('operate_open_app', { app: 'File Explorer', folder: incoming }), ctx);
    console.log('[live] open:', opened.output.slice(0, 300));
    expect(opened.status).toBe('succeeded');
    const wrong = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'click', role: 'listitem', name: 'quarterly-report-2026-Q4.csv' }] }), ctx);
    expect(wrong.output).toMatch(/opens it; use \{action: "select"/);
    const sel = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'select', name: 'quarterly-report-2026-Q4.csv' }] }), ctx);
    expect(sel.status).toBe('succeeded');
    // CU-4: no clipboard (Copy / Paste are refused); the shell copies the file.
    const copied = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'copy_to', name: 'quarterly-report-2026-Q4.csv', text: archive }] }), ctx);
    console.log('[live] copy_to:', copied.output.slice(0, 400));
    expect(copied.status).toBe('succeeded');
    // Enter after the Address Bar went to the selected file and opened it in Excel (live run 2026-12-13): refused; open_folder.
    const enter = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'set_value', role: 'edit', name: 'Address Bar', text: archive }, { action: 'key', key: 'enter' }] }), ctx);
    expect(enter.output).toMatch(/open_folder/);
    const outside = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'open_folder', text: 'C:\\Windows' }] }), ctx);
    expect(outside.output).toMatch(/goes only to folders inside/);
    const nav = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'open_folder', text: archive }] }), ctx);
    console.log('[live] open_folder:', nav.output.slice(0, 200));
    expect(nav.status).toBe('succeeded');
    await new Promise((r) => setTimeout(r, 500));
    const ren = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'rename', name: 'quarterly-report-2026-Q4.csv', text: 'q4-2026-final.csv' }] }), ctx);
    console.log('[live] rename:', ren.output.slice(0, 300));
    expect(ren.status).toBe('succeeded');
    expect(fs.readFileSync(path.join(archive, 'q4-2026-final.csv'), 'utf8')).toMatch(/FINAL Q4 2026 total=48250/);
    expect(fs.existsSync(path.join(incoming, 'quarterly-report-2026-Q4.csv'))).toBe(true);
    expect(spawnSync('tasklist', ['/FI', 'IMAGENAME eq EXCEL.EXE'], { encoding: 'utf8' }).stdout).not.toMatch(/EXCEL\.EXE/i);
    await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'click', role: 'button', name: 'Close' }] }), ctx);
  }, 180_000);

  it('Chrome (test profile): never uses a tab that existed before; second tab, switch, download, upload', async () => {
    const profile = process.env.PANDESH_OPERATOR_CHROME_PROFILE ?? '';
    expect(profile).not.toBe('');
    const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    // A decoy tab on the same site, opened before Pandesh in the same test Chrome.
    spawn(exe, [`--user-data-dir=${profile}`, ...TEST_CHROME_FLAGS, `${site}/upload?decoy=1`], { detached: true, stdio: 'ignore' }).unref();
    await new Promise((r) => setTimeout(r, 4000));
    const opened = await a.run(call('operate_browser_open', { url: `${site}/` }), ctx);
    console.log('[live] browser open:', opened.output);
    expect(opened.status).toBe('succeeded');
    const read = await a.run(call('operate_browser_read', { query: 'new tab' }), ctx);
    expect(read.output).not.toMatch(/decoy=1/);
    const ref = /\[(p\d+:\d+)\] link "Downloads in a new tab"/.exec(read.output)?.[1];
    expect(ref).toBeTruthy();
    const clicked = await a.run(call('operate_browser_act', { steps: [{ action: 'click', ref }] }), ctx);
    console.log('[live] click:', clicked.output);
    expect(clicked.output).toMatch(/a new tab opened from it/);
    const files = await a.run(call('operate_browser_read', { query: 'quarterly' }), ctx);
    const fref = /\[(p\d+:\d+)\] link "quarterly-report-2026-Q4\.csv"/.exec(files.output)?.[1];
    const dl = await a.run(call('operate_browser_act', { steps: [{ action: 'download', ref: fref }] }), ctx);
    console.log('[live] download:', dl.output);
    expect(dl.output).toMatch(/downloads[\\/]quarterly-report-2026-Q4\.csv \(65 bytes/);
    const sw = await a.run(call('operate_browser_act', { steps: [{ action: 'switch_tab', tab: 1 }, { action: 'navigate', url: `${site}/upload` }] }), ctx);
    expect(sw.status).toBe('succeeded');
    const up = await a.run(call('operate_browser_read', { query: 'upload report uploader' }), ctx);
    const fileRef = /\[(p\d+:\d+)\] button "Report file"/.exec(up.output)?.[1];
    const submitRef = /\[(p\d+:\d+)\] button "Upload report"/.exec(up.output)?.[1];
    const routine = await a.run(call('operate_browser_act', { steps: [{ action: 'upload', ref: fileRef, file: path.join(ws, 'downloads', 'quarterly-report-2026-Q4.csv') }] }), ctx);
    expect(routine.output).toMatch(/goes through operate_browser_send/);
    const outside = await a.run(call('operate_browser_send', { summary: 'x', steps: [{ action: 'upload', ref: fileRef, file: 'C:\\Windows\\win.ini' }] }), ctx);
    expect(outside.output).toMatch(/only files inside/);
    const sent = await a.run(call('operate_browser_send', { summary: 'Upload the report', steps: [{ action: 'upload', ref: fileRef, file: path.join(ws, 'downloads', 'quarterly-report-2026-Q4.csv') }, { action: 'click', ref: submitRef }] }), ctx);
    console.log('[live] upload:', sent.output);
    expect(sent.status).toBe('succeeded');
    const receipt = await a.run(call('operate_browser_read', { query: 'receipt SHA File' }), ctx);
    expect(receipt.output).toMatch(/File: quarterly-report-2026-Q4\.csv/);
  }, 240_000);
});
