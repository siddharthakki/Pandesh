/** Printing what was made or sent in a chat, and orders that were only answered. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { registerArtifact } from '../domain/artifacts';
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { appendMessage, createConversation } from '../domain/conversations';
import { acquireFence } from '../domain/fence';
import { submitRequest } from '../domain/submission';
import { groupsForText } from '../runtime/chatToolSelection';
import { orderGap, ordersPrinting } from '../runtime/orderedWork';
import { newestPrintable, printJobFor, printKindOf, usualPrinter } from '../runtime/printFile';
import type { InstalledPrinter, PowerShellRunner } from '../runtime/windowsPrinting';
import { EventBroadcaster } from '../ws/broadcaster';
import { startScriptedOllama, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

const printer = (name: string, isDefault = false): InstalledPrinter => ({ name, driver: null, port: null, status: 'idle', isDefault });
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'print-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('which printer', () => {
  it('the usual one when it prints on paper; never a file, a fax or a notebook', () => {
    const virtual = [printer('Microsoft Print to PDF', true), printer('OneNote (Desktop)'), printer('Acme PC-FAX v.3')];
    expect(usualPrinter([...virtual, printer('Acme L200 series')])?.name).toBe('Acme L200 series');
    expect(usualPrinter([...virtual, printer('Acme L200 series Printer'), printer('Acme L200 series')])?.name).toBe('Acme L200 series');
    expect(usualPrinter([printer('Acme L200'), printer('Other X1', true)])?.name).toBe('Other X1');
    expect(usualPrinter([printer('Acme L200'), printer('Other X1')])).toBeNull();
    expect(usualPrinter(virtual)).toBeNull();
  });
});

describe('what is printed', () => {
  it('the newest thing that can be printed and is there, or the one that was named', () => {
    const at = (n: string, t: string) => { const p = path.join(dir, n); fs.writeFileSync(p, 'x'); return { path: p, name: n, at: t }; };
    const all = [at('old.png', '2027-01-01'), at('new.png', '2027-01-02'), at('clip.mp4', '2027-01-03'), { path: path.join(dir, 'gone.pdf'), name: 'gone.pdf', at: '2027-01-04' }];
    expect(newestPrintable(all)?.name).toBe('new.png');
    expect(newestPrintable(all, 'old')?.name).toBe('old.png');
    expect(newestPrintable(all, 'letter')).toBeNull();
    expect(['a.PNG', 'a.pdf', 'a.txt', 'a.docx', 'a.exe'].map(printKindOf)).toEqual(['picture', 'pdf', 'text', null, null]);
  });
  it('a name never becomes a part of the script', () => {
    const job = printJobFor("C:\\x\\a'; Remove-Item *.png", 'picture', 500);
    expect(job.script).not.toContain('Remove-Item'); expect(job.env).toMatchObject({ PANDESH_FILE: "C:\\x\\a'; Remove-Item *.png", PANDESH_COPIES: '20' });
  });
});

describe('an order that was only answered', () => {
  const has = () => true;
  it('knows an order to print from talk about printing', () => {
    for (const q of ['print it please', 'Print the picture', 'ok, print it', 'can you print this?', 'druck es bitte aus', 'print it on my Acme printer']) expect(ordersPrinting(q), q).toBe(true);
    for (const q of ['why does my printer not work', 'print a test page', 'show the print queue', 'I printed it yesterday', 'print statement in python']) expect(ordersPrinting(q), q).toBe(false);
    expect(groupsForText('drucke das Bild').has('printing')).toBe(true);
  });
  it('is asked again when nothing was printed, and when a picture was refused unseen', () => {
    expect(orderGap('print it please', 'Here is your picture again.', [{ tool: 'image_generate' }], has)?.ask).toContain('print_file');
    expect(orderGap('print it please', 'Printed.', [{ tool: 'print_file' }], has)).toBeNull();
    expect(orderGap('draw me a unicorn to colour', 'The Image Studio is still offline. If you start ComfyUI, I can draw it.', [], has)?.ask).toContain('image_generate');
    expect(orderGap('draw me a unicorn to colour', 'ComfyUI is not running.', [{ tool: 'image_generate' }], has)).toBeNull();
    expect(orderGap('draw me a unicorn to colour', 'Which colours do you like?', [], has)).toBeNull();
    // A look at the installed models is no picture, and an order needs no second yes.
    expect(orderGap('draw me a unicorn to colour', 'I can use the clean-lines model.\n\nShall I go ahead and generate this for you?', [{ tool: 'comfyui_status' }], has)?.ask).toContain('Do not ask');
    expect(orderGap('draw me a unicorn to colour', 'Here it is. Shall I print it?', [{ tool: 'image_generate' }], has)).toBeNull();
    expect(orderGap('print it please', 'No.', [], () => false)).toBeNull();
  });
});

describe('print_file in a whole turn', () => {
  let model: ScriptedOllama; let engine: typeof import('../runtime/piAgentEngine'); let previousUrl: string | undefined; let steps: ScriptedReply[] = [];
  let db: CoreDatabase; let decider: NodeJS.Timeout; let cards: string[]; let sent: Array<Record<string, string>>;
  beforeAll(async () => {
    model = await startScriptedOllama(() => steps.shift() ?? { text: 'It is on its way to the printer.' });
    previousUrl = process.env.KARKEDIKHA_OLLAMA_URL; process.env.KARKEDIKHA_OLLAMA_URL = model.url;
    engine = await import('../runtime/piAgentEngine');
  }, 60_000);
  afterAll(async () => { if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl; await model.close(); });
  beforeEach(() => {
    db = openCoreDatabase(path.join(dir, 'core.db')).db; cards = []; sent = [];
    decider = setInterval(() => { for (const a of listPendingApprovals(db)) { cards.push(String((a.summary as { toolName?: string }).toolName)); resolveApproval(db, a.id, { hostVerified: true, resolution: 'approved', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test' } as Parameters<typeof resolveApproval>[2]); } }, 40);
  });
  afterEach(() => { clearInterval(decider); db.close(); });

  /** A spooler that takes every job at once. */
  const spooler: PowerShellRunner = async (script, env) => {
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', timedOut: false });
    if (env.PANDESH_FILE) { sent.push(env); return ok('SUBMITTED 1'); }
    if (script.includes('Get-PrintJob')) return ok(JSON.stringify({ Jobs: [], PrinterStatus: 3, Offline: false, Printed: sent.length, JobErrors: 0 }));
    return ok(JSON.stringify([{ Name: 'Microsoft Print to PDF', Status: 3, Default: true }, { Name: 'Acme L200 series', Status: 3, Default: false }]));
  };

  it.runIf(process.platform === 'win32')('"print it": the picture of this chat, one card, one page, also when the model only talks at first or asks twice', async () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user' }); const message = 'print it please';
    const picture = path.join(dir, 'unicorn.png'); fs.writeFileSync(picture, 'png');
    const made = registerArtifact(db, { conversationId: conv.id, attemptId: null, kind: 'image', title: 'A unicorn to colour', mimeType: 'image/png', absolutePath: picture, source: 'test', metadata: {}, actor: 'test', clientId: null });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const { attempt, request } = submitRequest(db, { clientId: 'desktop', currentMessage: message, requestedMode: 'baat_kar', conversationId: conv.id, requestedProvider: 'ollama', selectedModel: 'fake-model', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: false, gitCapable: false }, correlationId: 'c' } as Parameters<typeof submitRequest>[1]);
    const fence = acquireFence(db, attempt.id, { owner: 'test', actor: 'test' });
    steps = [{ text: 'Sure, shall I make the picture again?' }, { tool: { name: 'print_file', args: { file: made.id } } }, { tool: { name: 'print_file', args: { copies: 2 } } }];
    await new engine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: attempt.id, requestId: request.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', dataDir: dir, powerShellRunner: spooler } as Parameters<InstanceType<typeof engine.PiAgentEngine>['executeAssistantTurn']>[0]);
    expect(cards).toEqual(['print_file']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ PANDESH_FILE: picture, PANDESH_KIND: 'picture', PANDESH_COPIES: '1', PANDESH_PRINTER: 'Acme L200 series' });
  }, 60_000);
});
