import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DesktopSession } from '../src/host/desktopSession';
import { AttachmentStaging } from '../src/host/desktopAttachments';
import { CapsuleAttachments } from '../src/host/capsuleAttachments';
import { clearVisionCapabilityCache } from '../src/host/desktopVision';
import { fileFingerprint, type SelectionRef } from '../../../core/shared/selectionRef';

// ChatGPT review, Room #434: a capsule's wand files must ride only with that capsule's own send. A refused or
// interleaved send must never hand them to another chat.

let dir: string;
let dataDir: string;
let files: string[];

function fileRef(p: string): SelectionRef {
  const st = fs.statSync(p);
  const modifiedAt = new Date(Math.floor(st.mtimeMs)).toISOString();
  return { kind: 'file', id: p, source: { app: 'explorer.exe', pid: 1, windowTitle: 'test' }, name: path.basename(p), meta: { size: st.size, modifiedAt }, accessScope: 'read', fingerprint: fileFingerprint(st.size, modifiedAt) } as SelectionRef;
}

beforeEach(() => {
  clearVisionCapabilityCache();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-files-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-files-session-'));
  files = ['quote-a.txt', 'quote-b.txt'].map((n, i) => { const p = path.join(dir, n); fs.writeFileSync(p, `Quote ${i}: 100 EUR\n`); return p; });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('capsule wand files are held per capsule', () => {
  it('never enter the shared staging, are staged once for a retry, and are deleted when dropped', () => {
    const staging = new AttachmentStaging(path.join(dataDir, 'stg'));
    const holder = new CapsuleAttachments((items) => staging.release(items));
    const stageOwned = vi.fn((p: string) => staging.stageFileOwned(p));
    const out = holder.stage('capA', files.map(fileRef), stageOwned);
    expect(out.attached).toEqual(['quote-a.txt', 'quote-b.txt']);
    expect(staging.list()).toEqual([]);
    expect(staging.take()).toEqual([]);
    expect(holder.forSend('capB')).toBeUndefined();
    expect(holder.forSend(null)).toBeUndefined();
    const held = holder.forSend('capA')!;
    expect(held.map((h) => h.name)).toEqual(['quote-a.txt', 'quote-b.txt']);
    // A retry stages nothing new.
    holder.stage('capA', files.map(fileRef), stageOwned);
    expect(stageOwned).toHaveBeenCalledTimes(2);
    holder.drop('capA');
    expect(held.every((h) => !fs.existsSync(h.filePath))).toBe(true);
    expect(holder.forSend('capA')).toBeUndefined();
  });
});

describe('a refused or interleaved send never hands a capsule\'s files to another chat', () => {
  let host: DesktopSession;
  let submits: Array<Record<string, any>>;
  let created: Array<Record<string, any>>;
  let failNext: boolean;

  beforeEach(() => {
    submits = []; created = []; failNext = false;
    host = new DesktopSession({ productRoot: process.cwd(), dataDir });
    const internal = host as unknown as Record<string, any>;
    internal.client = {
      createConversation: async () => ({ id: 'conv-1' }),
      createAttachment: async (_c: string, input: Record<string, any>) => { created.push(input); return { id: `att-${created.length}`, status: 'uploading' }; },
      uploadAttachmentBytes: async (id: string, stream: AsyncIterable<Buffer>) => { for await (const _ of stream) { /* drain */ } return { id, status: 'ready' }; },
      submit: async (input: Record<string, any>) => {
        if (failNext) { failNext = false; throw new Error('refused'); }
        submits.push(input);
        return { request: { id: `req-${submits.length}` }, attempt: { id: `run-${submits.length}` }, planningOnly: false, messageId: 'm', modelSelection: { selectedModel: 'x', requiredCapabilities: {} } };
      },
      listArtifacts: async () => ({ artifacts: [] }),
      executeAttempt: async () => ({}),
      getStopState: async () => ({ active: false }),
    };
    internal.coreState = 'connected';
    internal.provider = { model: 'lfm:24b', apiBase: 'http://127.0.0.1:11434', source: 'test' };
    internal.modelAvailable = true;
    internal.installedModels = ['lfm:24b'];
    internal.operatorSelectedModel = 'lfm:24b';
    vi.spyOn(internal, 'refreshProvider').mockImplementation(() => undefined);
    vi.spyOn(internal, 'refreshProviderSoft').mockImplementation(() => undefined);
    vi.spyOn(internal, 'refreshModelAvailability').mockResolvedValue(undefined);
    vi.stubGlobal('fetch', async (url: string) => (String(url).includes('/api/tags')
      ? { ok: true, json: async () => ({ models: [{ name: 'lfm:24b' }] }) }
      : { ok: true, json: async () => ({ capabilities: ['completion', 'tools'] }) }));
  });

  it('keeps the files with the capsule after a refused send, gives none to another send, and sends them on the retry', async () => {
    const holder = new CapsuleAttachments((items) => host.releaseOwnedAttachments(items));
    holder.stage('capA', files.map(fileRef), (p) => host.stageAttachmentFileOwned(p));

    // The capsule's send is refused by Core.
    failNext = true;
    await expect(host.submitTask('Compare these quotes', undefined, undefined, 'desktop', holder.forSend('capA'))).rejects.toThrow('refused');
    expect(host.snapshot().stagedAttachments).toEqual([]);
    expect(holder.forSend('capA')!.every((h) => fs.existsSync(h.filePath))).toBe(true);

    // Another window's ordinary send gets none of them (the refused send had already uploaded its own copies).
    created.length = 0;
    await host.submitTask('Summarize my plan for the garden project');
    expect(created).toEqual([]);
    expect(submits[0]?.attachmentIds ?? []).toEqual([]);

    // The capsule's retry carries exactly its own two files.
    (host as unknown as Record<string, any>).active = null;
    await host.submitTask('Compare these quotes', undefined, undefined, 'desktop', holder.forSend('capA'));
    holder.sent('capA');
    expect(created.map((c) => c.originalName)).toEqual(['quote-a.txt', 'quote-b.txt']);
    expect(holder.forSend('capA')).toBeUndefined();

    // Owner check 2026-12-18: two windows sending at the same moment. Capsule B (its own files) sends while capsule A's
    // send is still in flight: whatever the host does with B (runs it or refuses it while A is active), A's files
    // never go with B's turn, B's never with A's, and a refused B keeps its files for its own retry.
    const bFiles = ['invoice-x.txt', 'invoice-y.txt'].map((n) => { const p = path.join(dir, n); fs.writeFileSync(p, `${n}\n`); return p; });
    holder.stage('capA', files.map(fileRef), (p) => host.stageAttachmentFileOwned(p));
    holder.stage('capB', bFiles.map(fileRef), (p) => host.stageAttachmentFileOwned(p));
    created.length = 0; submits.length = 0; (host as unknown as Record<string, any>).active = null;
    const both = await Promise.allSettled([
      host.submitTask('Compare these quotes', undefined, undefined, 'desktop', holder.forSend('capA')),
      host.submitTask('Total these invoices', undefined, undefined, 'desktop', holder.forSend('capB')),
    ]);
    if (both[0].status === 'fulfilled') holder.sent('capA');
    if (both[1].status === 'fulfilled') holder.sent('capB');
    const names = created.map((c) => c.originalName);
    expect(names.filter((n) => n.startsWith('quote'))).toEqual(['quote-a.txt', 'quote-b.txt']); // A sent exactly its own
    if (both[1].status === 'fulfilled') {
      expect(names.filter((n) => n.startsWith('invoice'))).toEqual(['invoice-x.txt', 'invoice-y.txt']);
      expect(submits).toHaveLength(2);
      for (const s of submits) expect(s.attachmentIds).toHaveLength(2); // two each, never four or none
    } else {
      expect(names.some((n) => n.startsWith('invoice'))).toBe(false); // refused B uploaded nothing
      expect(holder.forSend('capB')!.map((h) => path.basename(h.originalName ?? h.filePath))).toHaveLength(2); // kept for B's retry
      expect(holder.forSend('capB')!.every((h) => fs.existsSync(h.filePath))).toBe(true);
    }
    expect(host.snapshot().stagedAttachments).toEqual([]); // nothing leaked into the shared staging either
    holder.drop('capB');

  });
});

describe('the destination is bound at the send boundary (ChatGPT review, Room #436)', () => {
  it('a selection change while a send is in progress moves neither its files nor its turn', async () => {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'capsule-bound-'));
    try {
      const host = new DesktopSession({ productRoot: process.cwd(), dataDir: dir2 });
      const internal = host as unknown as Record<string, any>;
      const created: Array<{ conv: string; name: string }> = [];
      const submitted: string[] = [];
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      let createdConvs = 0;
      let stopChecked = 0;
      internal.client = {
        createConversation: async () => ({ id: `conv-new-${++createdConvs}` }),
        createAttachment: async (conv: string, input: Record<string, any>) => { created.push({ conv, name: input.originalName }); return { id: `att-${created.length}`, status: 'uploading' }; },
        uploadAttachmentBytes: async (id: string, stream: AsyncIterable<Buffer>) => { for await (const _ of stream) { /* drain */ } return { id, status: 'ready' }; },
        submit: async (input: Record<string, any>) => { submitted.push(input.conversationId); return { request: { id: 'r' }, attempt: { id: `run-${submitted.length}` }, planningOnly: false, messageId: 'm', modelSelection: { selectedModel: 'x', requiredCapabilities: {} } }; },
        listArtifacts: async () => ({ artifacts: [] }), executeAttempt: async () => ({}),
        // The send's first await: held until the other window has changed the selection.
        getStopState: async () => { if (!stopChecked++) await held; return { active: false }; },
      };
      internal.coreState = 'connected';
      internal.provider = { model: 'lfm:24b', apiBase: 'http://127.0.0.1:11434', source: 'test' };
      internal.modelAvailable = true; internal.installedModels = ['lfm:24b']; internal.operatorSelectedModel = 'lfm:24b';
      vi.spyOn(internal, 'refreshProvider').mockImplementation(() => undefined);
      vi.spyOn(internal, 'refreshProviderSoft').mockImplementation(() => undefined);
      vi.spyOn(internal, 'refreshModelAvailability').mockResolvedValue(undefined);
      vi.stubGlobal('fetch', async (url: string) => (String(url).includes('/api/tags') ? { ok: true, json: async () => ({ models: [{ name: 'lfm:24b' }] }) } : { ok: true, json: async () => ({ capabilities: ['completion', 'tools'] }) }));
      const holder = new CapsuleAttachments((items) => host.releaseOwnedAttachments(items));

      // 1. Bound to an existing conversation: another window selects conv-OTHER while the send is still at its first await.
      internal.selectedConversationId = 'conv-A';
      holder.stage('capA', files.map(fileRef), (p) => host.stageAttachmentFileOwned(p));
      const send = host.submitTask('Compare these quotes', undefined, undefined, 'desktop', holder.forSend('capA'), 'conv-A');
      await new Promise((r) => setTimeout(r, 20));
      internal.selectedConversationId = 'conv-OTHER';
      release();
      await send;
      expect(created.map((c) => c.conv)).toEqual(['conv-A', 'conv-A']);
      expect(submitted).toEqual(['conv-A']);

      // 2. A fresh capsule ('new'): the conversation this send creates gets the files and the turn, whatever is selected.
      created.length = 0; submitted.length = 0; internal.active = null;
      internal.selectedConversationId = 'conv-OTHER';
      holder.sent('capA');
      holder.stage('capB', files.map(fileRef), (p) => host.stageAttachmentFileOwned(p));
      await host.submitTask('Compare these quotes', undefined, undefined, 'desktop', holder.forSend('capB'), 'new');
      expect(created.map((c) => c.conv)).toEqual(['conv-new-1', 'conv-new-1']);
      expect(submitted).toEqual(['conv-new-1']);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });
});
