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
  });
});
