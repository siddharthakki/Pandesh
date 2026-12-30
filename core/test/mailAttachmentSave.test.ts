/** Saving a mail's attachment: the plan, the bytes, and whole turns with a scripted model and a stand-in for Gmail. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { OpaqueHandleRegistry, resolveGmailAttachmentArgs, withGmailAttachmentHandles } from '../runtime/opaqueHandles';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';
import { getArtifact } from '../domain/artifacts';
import { allowOneSave, deliverAttachment, planAttachmentSave, shownCopyFile, withShownFiles, verifySavedAttachment, ZONE_MARK, type MailAttachment } from '../runtime/mailAttachmentSave';
import * as userFolderPlaces from '../platform/userFolders';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';

const mail = (filename: string): MailAttachment => ({ from: 'Garden Shop <shop@garden.example>', subject: 'Your order', received: 'Tue, 22 Dec 2026, yesterday', filename, size: 5, mimeType: '' });
const PDF = Buffer.from('%PDF-1.4 order');
const PROGRAM = Buffer.alloc(200); PROGRAM.write('MZ', 0, 'latin1'); PROGRAM.writeUInt32LE(128, 0x3c); PROGRAM.write('PE\0\0', 128, 'latin1');

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-att-save-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('what may be saved', () => {
  it('programs, scripts, disguised names and paths are refused before any card', () => {
    for (const name of ['order.exe', 'order.pdf.exe', 'order.pdf.JS', 'open me.lnk', 'macro.ps1', 'disk.iso', 'help.chm', 'order\u202efdp.exe', 'or\u200bder.pdf', '../order.pdf', 'a\\b.pdf', 'order.pdf:x', 'NUL', '', '  ']) expect(planAttachmentSave(mail(name), dir), JSON.stringify(name)).toMatchObject({ ok: false });
    expect(planAttachmentSave(mail('order.pdf'), dir)).toMatchObject({ ok: true, name: 'order.pdf', createsFolder: false, warning: null });
    expect(planAttachmentSave(mail('Rechnung März 2026.pdf'), path.join(dir, 'neu'))).toMatchObject({ ok: true, createsFolder: true });
    for (const name of ['costs.xlsm', 'photos.zip', 'letter.doc']) expect((planAttachmentSave(mail(name), dir) as { warning: string }).warning, name).toMatch(/can carry a program/);
    expect(planAttachmentSave(mail('order.pdf'), 'somewhere')).toMatchObject({ ok: false });
  });
  it('a folder under a file is refused before any card, not promised', () => {
    fs.writeFileSync(path.join(dir, 'afile'), 'x');
    expect(planAttachmentSave(mail('order.pdf'), path.join(dir, 'afile', 'sub'))).toMatchObject({ ok: false });
  });
  it('a file that is there stays, also one made after the card', () => {
    const file = path.join(dir, 'order.pdf'); const key = allowOneSave(file); fs.writeFileSync(file, 'mine');
    expect(planAttachmentSave(mail('order.pdf'), dir)).toMatchObject({ ok: false });
    expect(deliverAttachment(key, PDF, PDF.length).status).toBe('failed'); expect(fs.readFileSync(file, 'utf8')).toBe('mine');
  });
  it('the bytes are saved once per approval, compared, and marked as from the internet', () => {
    const file = path.join(dir, 'new', 'order.pdf'); const key = allowOneSave(file); const r = deliverAttachment(key, PDF, PDF.length);
    expect(r.status).toBe('succeeded'); expect(fs.readFileSync(file).equals(PDF)).toBe(true); expect(verifySavedAttachment(file, r.output!).ok).toBe(true);
    if (process.platform === 'win32') expect(fs.readFileSync(file + ':Zone.Identifier', 'utf8')).toBe(ZONE_MARK);
    fs.appendFileSync(file, '!'); expect(verifySavedAttachment(file, r.output!).ok).toBe(false);
    fs.rmSync(file); expect(deliverAttachment(key, PDF, PDF.length)).toMatchObject({ status: 'failed' }); expect(fs.existsSync(file)).toBe(false);
  });
  it('a wrong size, a program under another name and a save without approval write nothing', () => {
    const file = path.join(dir, 'order.pdf');
    for (const [key, bytes, size] of [[allowOneSave(file), PDF, 99], [allowOneSave(file), PROGRAM, PROGRAM.length], ['made-up', PDF, PDF.length]] as const) { expect(deliverAttachment(key, bytes, size).status).toBe('failed'); expect(fs.existsSync(file)).toBe(false); }
  });
});

let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

beforeAll(async () => {
  model = await startScriptedOllama((call) => script(call));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});


describe('whole turns', () => {
  let db: CoreDatabase; let answer: 'approved' | 'rejected'; let approver: NodeJS.Timeout; let cards: string[];
  beforeEach(() => {
    db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); model.calls.length = 0; answer = 'approved'; cards = [];
    approver = setInterval(() => { for (const a of listPendingApprovals(db)) try { cards.push(String((a.summary as { cardText?: string }).cardText)); resolveApproval(db, a.id, { hostVerified: true, resolution: answer, attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test' } as never); } catch { /* raced with the turn */ } }, 50);
  });
  afterEach(() => { clearInterval(approver); try { db.close(); } catch { /* closed */ } });

  async function turn(filename: string, call: { name: string; args: Record<string, unknown> }, bytes: Buffer = PDF, saying?: string, front = '') {
    const box = path.join(dir, 'box'); fs.mkdirSync(box, { recursive: true }); const fetched: Array<Record<string, unknown>> = [];
    const def = (name: string) => ({ name, description: name, parameters: { type: 'object', properties: {} }, tier: 'read' as const });
    const done = (r: { status: string; output?: string }) => ({ outcome: 'executed', toolInvocation: { status: r.status, evidence: { output: r.output ?? '' } } });
    const connectors = { definitions: [def('gmail_search'), def('gmail_fetch_attachment')], describeServices: () => ['- Gmail: connected and verified'], accountKey: () => 'acct-test', dispatch: async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'gmail_search') return done({ status: 'succeeded', output: front + JSON.stringify({ results: [{ id: 'm1', from: 'Garden Shop <shop@garden.example>', subject: 'Your order', date: '2026-12-22', attachments: [{ id: 'REAL_ID', filename, mimeType: 'application/pdf', size: bytes.length }] }] }) });
      fetched.push(args); const r = deliverAttachment(String(args.saveKey), bytes, bytes.length); return done({ ...r, output: front + r.output });
    } };
    let n = 0; const told: string[] = [];
    script = (c) => { const r = afterToolResult(c); if (r) told.push(r); n += 1; if (call.args.twice && n === 3) return { tool: call }; return n === 1 ? { tool: { name: 'gmail_search', args: { query: 'from:garden', includeAttachments: true } } } : n === 2 ? { tool: call } : { text: saying ?? (/Saved: /.test(r ?? '') ? 'I have saved the PDF attachment from the garden shop mail into the folder orders.' : 'It was not saved.') }; };
    const message = saying ? 'Show me the garden show tickets' : 'Save the PDF of the garden shop mail in the folder orders'; const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' }); appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: 'turn_' + Math.random() });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' }); const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', workspaceRoot: box, dataDir: path.join(dir, 'data'), connectors } as never);
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ?', [att.id]);
    return { reply: String((result as { reply?: string }).reply ?? ''), told: told.join('\n'), fetched, box, unfinished: events.filter((e) => e.eventType === 'turn_unfinished').map((e) => e.metadata), judged: String(events.find((e) => e.eventType === 'final_verification_recorded')?.metadata ?? '') };
  }
  const save = (args: Record<string, unknown> = {}) => ({ name: 'gmail_save_attachment', args: { messageId: 'm1', attachmentId: 'att1', folder: 'orders', ...args } });

  it('one card names file, sender and folder; the exact attachment is saved', async () => {
    const t = await turn('order.pdf', save());
    expect(cards).toHaveLength(1);
    for (const part of ['order.pdf', 'Garden Shop <shop@garden.example>', '"Your order"', path.join(t.box, 'orders'), 'the folder is created', 'not opened or run']) expect(cards[0]).toContain(part);
    expect(t.fetched.map((f) => f.attachmentId)).toEqual(['REAL_ID']);
    expect(fs.readFileSync(path.join(t.box, 'orders', 'order.pdf')).equals(PDF)).toBe(true);
    expect(t.told).toMatch(/the same as Gmail delivered/); expect(t.reply).toBe('I have saved the PDF attachment from the garden shop mail into the folder orders.');
  }, 60_000);
  it('Documents was moved: the card and the file are in the real one, and none is made under the home folder', async () => {
    const home = path.join(dir, 'home'); const moved = path.join(dir, 'OneDrive', 'Documents'); fs.mkdirSync(home); fs.mkdirSync(moved, { recursive: true });
    vi.stubEnv('USERPROFILE', home); vi.stubEnv('HOME', home);
    try {
      userFolderPlaces.userFolders({ refresh: true }); const places = userFolderPlaces.userFolders(); const before = { ...places }; Object.assign(places, { Documents: fs.realpathSync.native(moved) });
      try {
        for (const [i, folder] of ['Dokumente', path.join(home, 'Documents')].entries()) {
          await turn(`order${i}.pdf`, save({ folder })); expect(cards.at(-1), folder).toContain(`Into: ${fs.realpathSync.native(moved)}`);
          expect(fs.existsSync(path.join(moved, `order${i}.pdf`)), folder).toBe(true); expect(fs.existsSync(path.join(home, 'Documents'))).toBe(false);
        }
      } finally { Object.assign(places, before); }
    } finally { vi.unstubAllEnvs(); userFolderPlaces.userFolders({ refresh: true }); }
  }, 60_000);
  const show = (args: Record<string, unknown> = {}) => ({ name: 'gmail_show_attachment', args: { messageId: 'm1', attachmentId: 'att1', ...args } });
  const shown = () => { const root = path.join(dir, 'data', 'mail-shown'); return fs.existsSync(root) ? fs.readdirSync(root).flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => path.join(root, d, f))) : []; };
  it('a ticket opens from the chat: no card, a private copy, and the line is there although the model left it out', async () => {
    const t = await turn('tickets.pdf', show({ messageId: 'the wrong one' }), PDF, 'Your tickets for the garden show are ready.');
    expect(cards).toEqual([]); expect(t.fetched.map((f) => [f.messageId, f.attachmentId])).toEqual([['m1', 'REAL_ID']]);
    const id = /\[tickets\.pdf\]\(artifact:([\w-]+)\)/.exec(t.reply)?.[1]; expect(id, t.reply).toBeTruthy();
    const row = getArtifact(db, id!) as unknown as Record<string, unknown>;
    expect(shown()).toHaveLength(1); expect(Object.values(row)).toContain(shown()[0]); expect(Object.values(row)).toContain('application/pdf');
    expect(fs.readFileSync(shown()[0]).equals(PDF)).toBe(true); expect(fs.readdirSync(t.box)).toEqual([]);
  }, 60_000);
  it('the file will not open, twice, but the answer is there: the request is answered, not failed', async () => {
    const t = await turn('tickets.pdf', show({ attachmentId: 'att7', twice: true }), PDF, 'Found them: 3 tickets for the garden show, entry at 10:00, booking 4711. The file itself would not open here, so take it from the mail.');
    expect(t.told.match(/NOT SHOWN/g)?.length).toBeGreaterThan(1); expect(t.unfinished).toEqual([]); expect(t.judged).toContain('"state":"answered"');
  }, 60_000);
  it('with several Google accounts, where each result begins with the name of its account, both ways work the same', async () => {
    const front = 'Google account: Home (me@example.com)\n';
    const t = await turn('order.pdf', save(), PDF, undefined, front); expect(t.told).toMatch(/the same as Gmail delivered/); expect(t.told).toContain('Google account: Home'); expect(t.told).not.toContain('REAL_ID'); expect(t.told).toContain('"received"');
    expect(fs.readFileSync(path.join(t.box, 'orders', 'order.pdf')).equals(PDF)).toBe(true);
    const s = await turn('tickets.pdf', show(), PDF, 'Your tickets for the garden show are ready.', front); expect(s.reply).toMatch(/\[tickets\.pdf\]\(artifact:/);
  }, 60_000);
  it('a page that only calls itself a PDF, and an attachment nobody listed, are not shown and leave nothing', async () => {
    const page = await turn('tickets.pdf', show(), Buffer.from('<html><script>1</script></html>'), 'It could not be shown.'); expect(page.told).toMatch(/NOT SHOWN: only a PDF or a picture/); expect(page.reply).not.toContain('artifact:');
    const other = await turn('tickets.pdf', show({ attachmentId: 'att7' }), PDF, 'It could not be shown.'); expect(other.told).toMatch(/NOT SHOWN/); expect(other.fetched).toEqual([]);
    expect(shown()).toEqual([]); expect(cards).toEqual([]);
  }, 60_000);
  it('the file stands on a line of its own, once', () => {
    const l = '[a.pdf](artifact:x1)';
    expect(withShownFiles(`Here:\n${l}\nBye`, [l])).toBe(`Here:\n${l}\nBye`); expect(withShownFiles('Ready.', [l])).toBe(`Ready.\n\n${l}`);
    expect(withShownFiles('- Tickets: [the tickets](artifact:x1), 3 of them', [l])).toBe(`- Tickets: the tickets, 3 of them\n\n${l}`);
    expect(withShownFiles('See ![p](artifact:x1) and [b](artifact:x2).', [l])).toBe(`See p and [b](artifact:x2).\n\n${l}`);
  });
  it('copies older than two weeks go, newer ones and foreign folders stay', () => {
    const data = path.join(dir, 'data'); const [old, fresh] = [shownCopyFile(data, 'a.pdf'), shownCopyFile(data, '..\\b?.pdf')]; for (const f of [old, fresh]) fs.writeFileSync(f, PDF);
    const other = path.join(data, 'mail-shown', 'mine'); fs.mkdirSync(other); const past = new Date(Date.now() - 15 * 86_400_000); for (const d of [path.dirname(old), other]) fs.utimesSync(d, past, past);
    shownCopyFile(data, 'c.pdf'); expect(fs.existsSync(old)).toBe(false); expect(fs.existsSync(fresh)).toBe(true); expect(fs.existsSync(other)).toBe(true); expect(path.basename(fresh)).toBe('b_.pdf');
  });
  it('a very long attachment name keeps its ending in the shown copy', () => {
    const f = shownCopyFile(dir, `${'x'.repeat(170)}.pdf`);
    expect(path.basename(f), path.basename(f)).toMatch(/\.pdf$/); expect(path.basename(f).length).toBeLessThanOrEqual(120);
  });
  it('declined: nothing is fetched and nothing is there', async () => {
    answer = 'rejected'; const t = await turn('order.pdf', save());
    expect(cards).toHaveLength(1); expect(t.fetched).toEqual([]); expect(fs.existsSync(path.join(t.box, 'orders'))).toBe(false);
  }, 60_000);
  it('an invented handle, a program and a folder elsewhere are refused without a card', async () => {
    for (const [name, args] of [['order.pdf', { attachmentId: 'att7' }], ['order.pdf', { attachmentId: 'https://mail.google.com/x' }], ['order.pdf', { messageId: 'other' }], ['order.exe', {}], ['order.pdf', { folder: 'C:\\Windows\\Temp' }]] as const) { const t = await turn(name, save(args)); expect(t.told, JSON.stringify(args)).toMatch(/NOT SAVED/); expect(t.fetched).toEqual([]); }
    expect(cards).toEqual([]);
  }, 120_000);
});
