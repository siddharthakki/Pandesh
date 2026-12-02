/**
 * Build 250 (production 2026-12-02): a cloud GLM turn waited 6 minutes with no data and nothing ended it. A model call
 * that receives nothing for the silence limit (before the answer starts or between streamed chunks) is stopped with a
 * named cause, recorded on the call, and the turn's own Stop still works.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPiCloudFetch, ModelSilenceError, type PiCloudCall } from '../runtime/piCloudTarget';

let server: http.Server;
let url = '';
const open: http.ServerResponse[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    open.push(res);
    if (req.url === '/silent') return; // never answers
    if (req.url === '/headers-only') { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"choices":'); return; } // headers, then the body stalls
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { reasoning_content: 'Let me think' }, finish_reason: null }] })}\n\n`);
    if (req.url === '/stall') return; // one chunk, then silence
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  for (const res of open) { try { res.destroy(); } catch { /* closed */ } }
  await new Promise<void>((r) => server.close(() => r()));
});

const body = JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'hi' }] });

async function readAll(res: Response): Promise<string> {
  return await res.text();
}

describe('a model call that goes silent is stopped with the cause', () => {
  it('no answer at all: stopped after the limit, cause recorded', async () => {
    const calls: PiCloudCall[] = [];
    const f = createPiCloudFetch({ provider: 'nvidia', silenceLimitMs: 300, onCall: (c) => calls.push(c) });
    const started = Date.now();
    await expect(f(`${url}/silent`, { method: 'POST', body })).rejects.toBeInstanceOf(ModelSilenceError);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/no data from nvidia for 0 s waiting for the answer to start/) });
  });

  it('silence in the middle of a stream: stopped, cause recorded once', async () => {
    const calls: PiCloudCall[] = [];
    const f = createPiCloudFetch({ provider: 'nvidia', silenceLimitMs: 300, onCall: (c) => calls.push(c) });
    const res = await f(`${url}/stall`, { method: 'POST', body });
    expect(res.ok).toBe(true);
    await expect(readAll(res)).rejects.toThrow(/in the middle of the answer/);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/no data from nvidia/) });
  });

  it('a non-streamed answer whose body stalls after the headers is stopped too (review of #176)', async () => {
    const calls: PiCloudCall[] = [];
    const f = createPiCloudFetch({ provider: 'nvidia', silenceLimitMs: 300, onCall: (c) => calls.push(c) });
    const started = Date.now();
    await expect(f(url + '/headers-only', { method: 'POST', body: JSON.stringify({ model: 'm', stream: false, messages: [] }) })).rejects.toBeInstanceOf(ModelSilenceError);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/no data from nvidia/) });
  });

  it('a normal stream is untouched, and the turn\'s own Stop still aborts', async () => {
    const calls: PiCloudCall[] = [];
    const f = createPiCloudFetch({ provider: 'nvidia', silenceLimitMs: 300, onCall: (c) => calls.push(c) });
    const text = await readAll(await f(`${url}/ok`, { method: 'POST', body }));
    expect(text).toContain('[DONE]');
    expect(calls[0]).toMatchObject({ status: 200, finishReason: 'stop' });
    const stop = new AbortController();
    const pending = f(`${url}/silent`, { method: 'POST', body, signal: stop.signal });
    stop.abort(new Error('stopped by the user'));
    await expect(pending).rejects.toThrow(/stopped by the user/);
  });
});
