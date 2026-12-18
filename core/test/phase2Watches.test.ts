import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { listNotifications } from '../domain/notificationOutbox';
import { createWatch, deleteWatch, inQuietHours, readWatches, setWatchEnabled, setWatchPolicy, tickWatches, watchFeedback, MAX_FAILURES } from '../runtime/watches';

// Watches (Phase 2, directive Room #404 feature 8): explicit, deterministic, local. CLAUDE.md routine rules: stable event
// id, done record in the same transaction as the effect, retry limit, failure state; hundreds of ticks and a restart with
// nothing changed write nothing.

let root: string; let dataDir: string; let downloads: string; let db: CoreDatabase;
const at = (h: number, m = 0) => { const d = new Date(2026, 11, 18, h, m, 0); return d; };
const noon = at(12);
const notices = () => listNotifications(db, 200).filter((n) => n.kind === 'watch_notice');
const fileState = () => fs.readFileSync(path.join(dataDir, 'watches.json'), 'utf8');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'watches-'));
  dataDir = path.join(root, 'data'); fs.mkdirSync(dataDir);
  downloads = path.join(root, 'Downloads'); fs.mkdirSync(downloads);
  fs.writeFileSync(path.join(downloads, 'old.pdf'), 'already here');
  db = openCoreDatabase(path.join(root, 'core.db')).db;
});
afterEach(() => { try { db.close(); } catch { /* ignore */ } fs.rmSync(root, { recursive: true, force: true }); });

describe('watches', () => {
  it('announces a finished new file once, never a partial download or the baseline, and holds in quiet hours', () => {
    const w = createWatch(dataDir, { folder: downloads, extensions: ['.pdf'], label: 'Invoices in Downloads', cooldownMinutes: 0 }, noon);
    if (!w.ok) throw new Error(w.message);
    expect(tickWatches(db, dataDir, noon).wrote).toBe(false); // the baseline is not news
    fs.writeFileSync(path.join(downloads, 'inv-7.pdf.crdownload'), 'partial');
    expect(tickWatches(db, dataDir, noon).wrote).toBe(false);
    fs.renameSync(path.join(downloads, 'inv-7.pdf.crdownload'), path.join(downloads, 'inv-7.pdf'));
    expect(tickWatches(db, dataDir, noon)).toMatchObject({ notified: [], wrote: true }); // seen once: waits until it stops changing
    // Quiet hours hold the notice and write nothing while held.
    setWatchPolicy(dataDir, { quietStart: '22:00', quietEnd: '07:00' });
    const before = fileState();
    expect(tickWatches(db, dataDir, at(23, 30))).toMatchObject({ notified: [], held: [w.watch.id], wrote: false });
    expect(fileState()).toBe(before);
    // Presentation mode holds it too.
    setWatchPolicy(dataDir, { presentation: true });
    expect(tickWatches(db, dataDir, noon).held).toEqual([w.watch.id]);
    setWatchPolicy(dataDir, { presentation: false });
    expect(tickWatches(db, dataDir, noon).notified).toEqual([w.watch.id]);
    expect(notices().map((n) => n.title)).toEqual(['Invoices in Downloads']);
    expect(notices()[0]!.body).toContain('inv-7.pdf');
  });

  it('hundreds of ticks and a restart with nothing changed write nothing and notify nothing', () => {
    createWatch(dataDir, { folder: downloads, extensions: ['.pdf'], cooldownMinutes: 0 }, noon);
    fs.writeFileSync(path.join(downloads, 'a.pdf'), 'A');
    tickWatches(db, dataDir, noon); tickWatches(db, dataDir, noon);
    expect(notices()).toHaveLength(1);
    const snap = fileState(); const mtime = fs.statSync(path.join(dataDir, 'watches.json')).mtimeMs;
    for (let i = 0; i < 400; i++) expect(tickWatches(db, dataDir, noon).wrote).toBe(false);
    // "Restart": a fresh database handle and a fresh read of the watch file.
    db.close(); db = openCoreDatabase(path.join(root, 'core.db')).db;
    for (let i = 0; i < 100; i++) expect(tickWatches(db, dataDir, noon).wrote).toBe(false);
    expect(fileState()).toBe(snap);
    expect(fs.statSync(path.join(dataDir, 'watches.json')).mtimeMs).toBe(mtime);
    expect(notices()).toHaveLength(1);
  });

  it('a crash between the notice and the state write cannot notify twice (the outbox row is the done record)', () => {
    const w = createWatch(dataDir, { folder: downloads, extensions: ['.pdf'], cooldownMinutes: 0 }, noon);
    if (!w.ok) throw new Error(w.message);
    fs.writeFileSync(path.join(downloads, 'b.pdf'), 'B');
    tickWatches(db, dataDir, noon);
    const pendingState = fileState();
    tickWatches(db, dataDir, noon);
    expect(notices()).toHaveLength(1);
    // Put back the state from before the notice, as if the write after it was lost.
    fs.writeFileSync(path.join(dataDir, 'watches.json'), pendingState);
    tickWatches(db, dataDir, noon);
    expect(notices()).toHaveLength(1);
  });

  it('cooldown and daily budget hold notices; three dismissals in a row pause the watch; a useful answer resets the run', () => {
    const w = createWatch(dataDir, { folder: downloads, extensions: ['.pdf'], cooldownMinutes: 30 }, noon);
    if (!w.ok) throw new Error(w.message);
    fs.writeFileSync(path.join(downloads, 'c1.pdf'), '1'); tickWatches(db, dataDir, noon); tickWatches(db, dataDir, noon);
    fs.writeFileSync(path.join(downloads, 'c2.pdf'), '2'); tickWatches(db, dataDir, at(12, 5));
    expect(tickWatches(db, dataDir, at(12, 10)).held).toEqual([w.watch.id]); // cooling down
    expect(tickWatches(db, dataDir, at(12, 40)).notified).toEqual([w.watch.id]);
    setWatchPolicy(dataDir, { dailyBudget: 2 });
    fs.writeFileSync(path.join(downloads, 'c3.pdf'), '3'); tickWatches(db, dataDir, at(13, 30));
    expect(tickWatches(db, dataDir, at(13, 31)).held).toEqual([w.watch.id]); // budget of 2 spent today
    watchFeedback(dataDir, w.watch.id, false); watchFeedback(dataDir, w.watch.id, true);
    watchFeedback(dataDir, w.watch.id, false); watchFeedback(dataDir, w.watch.id, false);
    expect(readWatches(dataDir).state[w.watch.id]!.status).toBe('active');
    watchFeedback(dataDir, w.watch.id, false);
    expect(readWatches(dataDir).state[w.watch.id]).toMatchObject({ status: 'paused' });
    expect(readWatches(dataDir).watches[0]!.enabled).toBe(false);
  });

  it('an unreadable folder stops the watch after the retry limit and says so once; expiry and delete remove all kept data', () => {
    const gone = path.join(root, 'Gone'); fs.mkdirSync(gone);
    const w = createWatch(dataDir, { folder: gone, extensions: [], cooldownMinutes: 0 }, noon);
    if (!w.ok) throw new Error(w.message);
    fs.rmSync(gone, { recursive: true });
    for (let i = 0; i < MAX_FAILURES + 20; i++) tickWatches(db, dataDir, noon);
    expect(readWatches(dataDir).state[w.watch.id]).toMatchObject({ status: 'failed', failures: MAX_FAILURES });
    expect(notices().filter((n) => n.title.startsWith('Watch stopped'))).toHaveLength(1);
    expect(setWatchEnabled(dataDir, w.watch.id, true)).toBe(true);
    expect(readWatches(dataDir).state[w.watch.id]).toMatchObject({ status: 'active', failures: 0 });
    // Expiry: removed with its state.
    const e = createWatch(dataDir, { folder: downloads, expiresInDays: 1 }, noon);
    if (!e.ok) throw new Error(e.message);
    tickWatches(db, dataDir, new Date(noon.getTime() + 2 * 86_400_000));
    expect(readWatches(dataDir).watches.map((x) => x.id)).not.toContain(e.watch.id);
    expect(readWatches(dataDir).state[e.watch.id]).toBeUndefined();
    expect(deleteWatch(dataDir, w.watch.id)).toBe(true);
    expect(readWatches(dataDir)).toMatchObject({ watches: [], state: {} });
  });

  it('suggests an active spell and never runs it', () => {
    const w = createWatch(dataDir, { folder: downloads, extensions: ['.txt'], suggestSpellId: 'invoice_organizer', cooldownMinutes: 0 }, noon);
    if (!w.ok) throw new Error(w.message);
    fs.writeFileSync(path.join(downloads, 'inv.txt'), 'Vendor: X');
    tickWatches(db, dataDir, noon, { spellActive: () => 'Invoice organizer' });
    tickWatches(db, dataDir, noon, { spellActive: () => 'Invoice organizer' });
    expect(notices()[0]!.body).toContain('Run your spell "Invoice organizer" on them? Open Spells to preview first; nothing runs by itself.');
    expect(fs.existsSync(path.join(downloads, 'inv.txt'))).toBe(true);
  });

  it('quiet hours wrap past midnight', () => {
    const p = { quietStart: '22:00', quietEnd: '07:00', presentation: false, dailyBudget: 20 };
    expect([inQuietHours(p, at(23)), inQuietHours(p, at(3)), inQuietHours(p, at(7)), inQuietHours(p, at(12))]).toEqual([true, true, false, false]);
  });
});

describe('watch and proof routes are host-only', () => {
  it('refuse a model or a client and serve the host', async () => {
    const { Router } = await import('../api/router');
    const { registerWatchRoutes } = await import('../api/watchRoutes');
    const { registerProofRoutes } = await import('../api/proofRoutes');
    const router = new Router<any, any>();
    registerWatchRoutes(router, { dataDir }); registerProofRoutes(router, { dataDir });
    const host = { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: false } };
    const model = { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: true } };
    const call = async (method: string, p: string, ctx: any) => { const m = router.match(method, p)!; expect(m).toBeTruthy(); return m.handler({ query: new URLSearchParams(), ...ctx }, m.match); };
    for (const [m, p] of [['GET', '/v1/watches'], ['POST', '/v1/watches'], ['GET', '/v1/proofs'], ['POST', '/v1/proofs/proof_abc/recheck']] as const) await expect(call(m, p, { ...model, body: {} })).rejects.toMatchObject({ code: 'forbidden' });
    const made = (await call('POST', '/v1/watches', { ...host, body: { folder: downloads, extensions: ['.pdf'] } })).body;
    expect(made.watches).toHaveLength(1);
    await expect(call('POST', '/v1/watches', { ...host, body: { folder: path.join(root, 'nope') } })).rejects.toMatchObject({ code: 'invalid_request' });
    expect((await call('DELETE', `/v1/watches/${made.watches[0].id}`, host)).body.watches).toEqual([]);
    expect((await call('GET', '/v1/proofs', host)).body.proofs).toEqual([]);
  });
});
