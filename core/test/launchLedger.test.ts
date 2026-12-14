import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ownedSince, withLaunchLedger, type ProcRow, type WindowRowL } from '../runtime/launchLedger';

describe('what a launch owns (generic open_app cleanup, 2026-12-13)', () => {
  const t0 = 1_000_000;
  it('a new process is owned; a process that was already running is not, but a new window in it is', () => {
    const before = { procs: [{ pid: 10, startedMs: t0 - 60_000 }], windows: [{ pid: 10, hwnd: 111, title: 'Downloads - File Explorer' }] };
    const after = {
      procs: [{ pid: 10, startedMs: t0 - 60_000 }, { pid: 20, startedMs: t0 + 400 }],
      windows: [{ pid: 10, hwnd: 111, title: 'Downloads - File Explorer' }, { pid: 10, hwnd: 222, title: 'incoming - File Explorer' }, { pid: 20, hwnd: 333, title: 'Untitled - Paint' }],
    };
    const owned = ownedSince(before, after, t0);
    expect(owned.apps.map((p) => p.pid)).toEqual([20]);
    expect(owned.windows.map((w) => w.hwnd)).toEqual([222]);
  });
  it('a process that started before the launch (a pid that was simply not listed) is not owned', () => {
    const owned = ownedSince({ procs: [], windows: [] }, { procs: [{ pid: 30, startedMs: t0 - 10_000 }], windows: [] }, t0);
    expect(owned.apps).toEqual([]);
  });
  it('writes ledger entries only when a ledger is set', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchledger2-'));
    const ledger = path.join(dir, 'app-launches.jsonl');
    let n = 0;
    const snapshot = (): { procs: ProcRow[]; windows: WindowRowL[] } => (n++ === 0 ? { procs: [], windows: [] } : { procs: [{ pid: 40, startedMs: Date.now() }], windows: [] });
    const r = await withLaunchLedger(['mspaint.exe'], () => 'launched', { ledger, snapshot, settleMs: 1 });
    expect(r).toEqual({ result: 'launched', recorded: 1 });
    expect(JSON.parse(fs.readFileSync(ledger, 'utf8').trim())).toMatchObject({ kind: 'app', pid: 40, exe: 'mspaint.exe' });
    const none = await withLaunchLedger(['mspaint.exe'], () => 'x', { ledger: null, snapshot: () => { throw new Error('must not snapshot'); } });
    expect(none.recorded).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('a new Explorer process owns only its windows (2026-12-13)', () => {
  it('records the window, not the process, for a shared shell host', () => {
    const t0 = 5_000_000;
    const owned = ownedSince({ procs: [{ pid: 1, startedMs: t0 - 9e6 }], windows: [] }, { procs: [{ pid: 1, startedMs: t0 - 9e6 }, { pid: 2, startedMs: t0 + 300 }], windows: [{ pid: 2, hwnd: 77, title: 'archive - File Explorer' }] }, t0, () => true);
    expect(owned.apps).toEqual([]);
    expect(owned.windows).toEqual([{ pid: 2, hwnd: 77, title: 'archive - File Explorer' }]);
  });
});

describe('a file handed to its default app (open_local_file, round 2 2026-12-13)', () => {
  it('records only a NEW window that shows the file; a tab in a window that was open stays unrecorded', async () => {
    const { withWindowLedger } = await import('../runtime/launchLedger');
    const fsm = await import('node:fs'); const osm = await import('node:os'); const pathm = await import('node:path');
    const ledger = pathm.join(fsm.mkdtempSync(pathm.join(osm.tmpdir(), 'wl-')), 'l.jsonl');
    let phase = 0;
    const snapshot = () => ({ procs: [], windows: phase === 0
      ? [{ pid: 5, hwnd: 100, title: 'News - Personal - Microsoft Edge' }]
      : [{ pid: 5, hwnd: 100, title: 'scanned-invoice.pdf and 1 more page - Edge' }, { pid: 5, hwnd: 200, title: 'scanned-invoice.pdf - Personal - Microsoft Edge' }] });
    const r = await withWindowLedger('scanned-invoice.pdf', () => { phase = 1; }, { snapshot, ledger, waitMs: 2000 });
    expect(r.recorded).toBe(1);
    const rows = fsm.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.map((x) => x.hwnd)).toEqual([200]);
    expect(rows[0].kind).toBe('window');
  });
});
