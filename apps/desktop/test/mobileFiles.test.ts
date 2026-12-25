import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { AttachmentStaging } from '../src/host/desktopAttachments';
import { mockSession, pair, startServer, tempDir } from './mobileTestKit';

const dirs: string[] = []; const stops: Array<() => void> = [];
afterEach(() => { for (const s of stops.splice(0)) s(); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
async function phone(over: Record<string, unknown> = {}) {
  const staging = new AttachmentStaging(tempDir(dirs));
  const session = mockSession({ stageAttachmentBytesOwned: vi.fn((n: string, b: Uint8Array) => staging.stageBytesOwned(n, b)), releaseOwnedAttachments: vi.fn((items: Array<{ filePath: string }>) => staging.release(items)), ...over });
  const s = await startServer(dirs, { session }); stops.push(() => s.server.stop());
  const { cookie } = await pair(s.base, s.server.getPairingInfo().code);
  const up = (name: string, body: Buffer, type = 'application/octet-stream', withCookie = true) => fetch(`${s.base}/api/attachment`, { method: 'POST', headers: { 'Content-Type': type, 'X-File-Name': encodeURIComponent(name), ...(withCookie ? { Cookie: cookie } : {}) }, body: new Uint8Array(body) });
  const post = (path: string, json: unknown) => fetch(`${s.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(json) });
  return { ...s, session, staging, up, post };
}

describe('photos and files from the phone', () => {
  it('go up first, ride with the phone\'s message, never show in the PC\'s composer, and leave nothing behind', async () => {
    const p = await phone(); const r = await (await p.up('Ticket Straßburg.png', PNG)).json();
    expect(r).toMatchObject({ ok: true, name: 'Ticket Straßburg.png', kind: 'image' });
    expect(p.staging.list()).toEqual([]); expect(p.session.submitTask).not.toHaveBeenCalled();
    expect((await p.post('/api/submit', { message: 'What gate?', files: [r.id], clientMessageId: 'abcdefgh1' })).status).toBe(200);
    const sent = (p.session.submitTask.mock.calls[0] as unknown[])[4] as Array<{ id: string; filePath: string }>;
    expect(sent.map((f) => f.id)).toEqual([r.id]); expect(fs.existsSync(sent[0].filePath)).toBe(false);
  });
  it('a file alone is a message; a message without files keeps its old way', async () => {
    const p = await phone(); const r = await (await p.up('a.txt', Buffer.from('hello'))).json();
    await p.post('/api/submit', { message: '', files: [r.id] }); await p.post('/api/submit', { message: 'hi' });
    expect(p.session.submitTask.mock.calls.map((c) => [(c as unknown[])[0], ((c as unknown[])[4] as unknown[]).length])).toEqual([['Have a look at what I attached.', 1], ['hi', 0]]);
    expect((await p.post('/api/submit', { message: '' })).status).toBe(400);
  });
  it('while a task runs the phone hears at once that it waits', async () => {
    let done: (v: unknown) => void = () => undefined; const p = await phone({ isBusy: vi.fn(() => true), submitTask: vi.fn(() => new Promise((res) => { done = res; })) });
    const r = await (await p.up('a.png', PNG)).json();
    expect(await (await p.post('/api/submit', { message: 'this too', files: [r.id] })).json()).toMatchObject({ ok: true, routed: 'queued' });
    expect(p.session.sendWhileRunning).not.toHaveBeenCalled(); expect(p.session.releaseOwnedAttachments).not.toHaveBeenCalled();
    done({ requestId: 'r', attemptId: 'a', model: 'm' }); await vi.waitFor(() => expect(p.session.releaseOwnedAttachments).toHaveBeenCalledTimes(1));
  });
  it('a failed send keeps the file for another try; a removed one is gone', async () => {
    let fail = true; const p = await phone({ submitTask: vi.fn(async () => { if (fail) throw new Error('Core is away'); return { requestId: 'r', attemptId: 'a', model: 'm' }; }) });
    const r = await (await p.up('a.png', PNG)).json();
    expect((await p.post('/api/submit', { message: 'x', files: [r.id], clientMessageId: 'retryretry1' })).status).toBe(422);
    fail = false; expect((await p.post('/api/submit', { message: 'x', files: [r.id], clientMessageId: 'retryretry1' })).status).toBe(200);
    const b = await (await p.up('b.png', PNG)).json(); await p.post('/api/attachment/remove', { id: b.id });
    expect((await p.post('/api/submit', { message: 'x', files: [b.id] })).status).toBe(409);
  });
  it('no pairing, a program, an empty file, a wrong type or too many: refused with a reason', async () => {
    const p = await phone();
    expect((await p.up('a.png', PNG, 'application/octet-stream', false)).status).toBe(401);
    expect((await p.up('setup.exe', Buffer.from('MZ....'))).status).toBe(422);
    expect((await p.up('a.txt', Buffer.alloc(0))).status).toBe(422);
    expect((await p.up('a.png', PNG, 'text/plain')).status).toBe(415);
    for (let i = 0; i < 15; i++) expect((await p.up(`${i}.png`, PNG)).status).toBe(200);
    expect((await p.up('16.png', PNG)).status).toBe(429);
  });
});
