import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
// @ts-expect-error plain ESM module without types
import { checkCallbackUrl, createRoomEvents, EVENT_NAME, MAX_ATTEMPTS, nonPublicAddress, pinnedHttpsPost, secretKey, signature } from '../../panda-bridge/mcp-gateway/roomEvents.mjs';

const SECRET = `whsec_${crypto.randomBytes(32).toString('base64')}`;
const URL_OK = 'https://hooks.openai.example/mcp/events/abc';
const publicLookup = async () => [{ address: '93.184.216.34' }];

interface Msg { seq: number; id: string; kind: string; mentions: string[]; author: { id: string; label: string }; body: string; createdAt: string }
let dir: string; let messages: Msg[]; let paused: boolean; let calls: Array<{ url: string; headers: Record<string, string>; body: string }>;
let respond: (body: any) => { status: number; text: string };

const core = async (_m: string, p: string, _b: unknown, tok: string) => {
  if (tok !== 'pair-tok') return { status: 401, body: {} };
  const after = Number(new URL(`http://x${p}`).searchParams.get('after') ?? 0);
  const page = after === 0 && p.includes('limit=1') ? messages.slice(-1) : messages.filter((m) => m.seq > after);
  return { status: 200, body: { state: { paused }, messages: page, cursor: page.length ? page[page.length - 1].seq : after } };
};
const fetchFn = async (url: string, o: any) => {
  calls.push({ url, headers: o.headers, body: o.body });
  const r = respond(JSON.parse(o.body));
  return { status: r.status, text: async () => r.text };
};
const echo = (b: any) => (b.type === 'verification' ? { status: 200, text: JSON.stringify({ challenge: b.challenge }) } : { status: 202, text: '' });
const make = (now = () => Date.now()) => createRoomEvents({
  dataDir: dir, core, fetchFn, lookup: publicLookup, now, audit: () => {},
  protect: async (p: string) => `none1:${Buffer.from(p).toString('base64')}`,
  unprotect: async (blobs: string[]) => new Map(blobs.map((b) => [b, Buffer.from(b.slice(6), 'base64').toString()])),
});
const msg = (seq: number, body: string, mentions: string[], author = { id: 'owner', label: 'You' }): Msg => ({ seq, id: `rmsg_${seq}`, kind: 'message', mentions, author, body, createdAt: new Date().toISOString() });
const subscribe = (ev: any) => ev.subscribe({ name: EVENT_NAME, arguments: {}, delivery: { mode: 'webhook', url: URL_OK, secret: SECRET } }, 'pair-tok');
const file = () => path.join(dir, 'mcp-events.json');

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-events-')); messages = [msg(1, 'old message @chatgpt', ['chatgpt'])]; paused = false; calls = []; respond = echo; });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Build 282: MCP Events for the Pandesh Room', () => {
  it('signs like Standard Webhooks: v1,<base64 HMAC-SHA256(key, id.timestamp.body)> with the whsec_ key', () => {
    const key = secretKey(SECRET)!;
    const expected = `v1,${crypto.createHmac('sha256', key).update('evt_1.1700000000.{"a":1}').digest('base64')}`;
    expect(signature([SECRET], 'evt_1', 1700000000, '{"a":1}')).toBe(expected);
    expect(secretKey('whsec_short')).toBeNull();
    expect(secretKey('nope')).toBeNull();
  });

  it('refuses a callback that is not https or not public', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.5', '172.20.0.1', '169.254.1.1', '100.100.1.1', '::1', 'fd00::1', 'fe80::1']) expect(nonPublicAddress(ip), ip).toBe(true);
    expect(nonPublicAddress('93.184.216.34')).toBe(false);
    await expect(checkCallbackUrl('http://hooks.example/x', publicLookup)).rejects.toThrow(/https/);
    await expect(checkCallbackUrl('https://intranet.example/x', async () => [{ address: '192.168.0.10' }])).rejects.toThrow(/public/);
    await expect(checkCallbackUrl(URL_OK, publicLookup)).resolves.toBe(URL_OK);
  });

  it('Build 333 review: every spelling of a non-public address is refused, only global addresses pass', () => {
    for (const ip of [
      '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:a00:1', '::1', '0:0:0:0:0:0:0:1', 'fe80::1', 'fc00::1', '2001:db8::1',
      '2002:7f00:1::1', '64:ff9b::7f00:1', '192.0.2.1', '240.0.0.1', '::', 'ff02::1', '2001::1', '3fff::1', '0.0.0.0', '198.19.0.1', 'not-an-ip', '',
    ]) expect(nonPublicAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808']) expect(nonPublicAddress(ip), ip).toBe(false);
  });

  it('Build 333 review: a host that resolves to a hex-form mapped loopback address is refused, and nothing is fetched', async () => {
    const fetched: string[] = [];
    const ev = createRoomEvents({
      dataDir: dir, core, now: () => Date.now(), audit: () => {}, lookup: async () => [{ address: '::ffff:7f00:1' }],
      fetchFn: async (url: string) => { fetched.push(url); return { status: 200, text: async () => '' }; },
      protect: async (p: string) => `none1:${Buffer.from(p).toString('base64')}`,
      unprotect: async (blobs: string[]) => new Map(blobs.map((b) => [b, Buffer.from(b.slice(6), 'base64').toString()])),
    });
    await expect(subscribe(ev)).rejects.toThrow(/public/);
    expect(fetched).toHaveLength(0);
    await expect(checkCallbackUrl('https://[::ffff:7f00:1]/x', publicLookup)).rejects.toThrow(/public/);
  });

  it('a new subscription proves the callback with a signed challenge and starts at the current Room cursor', async () => {
    const ev = make();
    const r = await subscribe(ev);
    expect(r).toMatchObject({ id: expect.stringMatching(/^sub_/), cursor: '1', truncated: false, refreshBefore: expect.any(String) });
    expect(calls).toHaveLength(1);
    const v = calls[0]!;
    expect(JSON.parse(v.body)).toMatchObject({ type: 'verification', challenge: expect.any(String) });
    expect(v.headers['webhook-signature']).toBe(signature([SECRET], v.headers['webhook-id'], Number(v.headers['webhook-timestamp']), v.body));
    // A callback that does not echo the challenge is refused with CallbackEndpointError.
    respond = () => ({ status: 200, text: '{"challenge":"wrong"}' });
    await expect(make().subscribe({ name: EVENT_NAME, arguments: { x: 1 }, delivery: { mode: 'webhook', url: URL_OK, secret: SECRET } }, 'pair-tok'))
      .rejects.toMatchObject({ code: -32015, data: { reason: 'challenge_failed' } });
  });

  it('delivers each new @chatgpt message once (not ChatGPT\'s own, not other mentions), signed, and a tick with nothing new writes nothing, across a restart too', async () => {
    const ev = make();
    await subscribe(ev); calls = [];
    messages.push(msg(2, '@chatgpt please review #30', ['chatgpt']), msg(3, '@opencode hi', ['opencode']), msg(4, 'My own reply @chatgpt', ['chatgpt'], { id: 'chatgpt', label: 'ChatGPT' }));
    await ev.tick();
    expect(calls).toHaveLength(1);
    const c = calls[0]!; const body = JSON.parse(c.body);
    expect(body).toMatchObject({ name: EVENT_NAME, eventId: c.headers['webhook-id'], cursor: '2', data: { messageId: 'rmsg_2', roomCursor: 2, from: 'You', text: '@chatgpt please review #30' } });
    expect(c.headers['webhook-signature']).toBe(signature([SECRET], c.headers['webhook-id'], Number(c.headers['webhook-timestamp']), c.body));
    expect(c.headers['x-mcp-subscription-id']).toMatch(/^sub_/);
    const mtime = fs.statSync(file()).mtimeMs; const text = fs.readFileSync(file(), 'utf8');
    for (let i = 0; i < 200; i++) await ev.tick();
    const again = make(); // a restart: a new instance over the same file
    for (let i = 0; i < 50; i++) await again.tick();
    expect(calls).toHaveLength(1);
    expect(fs.readFileSync(file(), 'utf8')).toBe(text);
    expect(fs.statSync(file()).mtimeMs).toBe(mtime);
  });

  it('Pause skips (nothing is sent or queued); failures retry with backoff and stop after the limit; 410 ends the subscription', async () => {
    let t = Date.now(); const ev = make(() => t);
    await subscribe(ev); calls = [];
    paused = true; messages.push(msg(2, '@chatgpt while paused', ['chatgpt'])); await ev.tick();
    expect(calls).toHaveLength(0);
    expect((await ev.status()).deliveries.at(-1)).toMatchObject({ state: 'skipped', reason: 'the Room is paused' });
    paused = false; respond = (b) => (b.type === 'verification' ? echo(b) : { status: 503, text: '' });
    messages.push(msg(3, '@chatgpt are you there', ['chatgpt']));
    for (let i = 0; i < 40; i++) { await ev.tick(); t += 10 * 60_000; }
    expect(calls).toHaveLength(MAX_ATTEMPTS);
    expect((await ev.status()).deliveries.at(-1)).toMatchObject({ state: 'failed', attempts: MAX_ATTEMPTS });
    respond = (b) => (b.type === 'verification' ? echo(b) : { status: 410, text: '' }); calls = [];
    messages.push(msg(4, '@chatgpt last one', ['chatgpt'])); await ev.tick(); await ev.tick();
    expect(calls).toHaveLength(1);
    expect((await ev.status()).subscriptions).toHaveLength(0);
  });

  it('a refresh keeps the subscription and its cursor; unsubscribe forgets it; a revoked pairing drops it', async () => {
    const ev = make();
    const first = await subscribe(ev);
    const again = await subscribe(ev);
    expect(again.id).toBe(first.id);
    expect(calls).toHaveLength(1); // a refresh does not re-verify
    expect(await ev.unsubscribe({ name: EVENT_NAME, arguments: {}, delivery: { mode: 'webhook', url: URL_OK } })).toEqual({});
    expect((await ev.status()).subscriptions).toHaveLength(0);
  });

  it('Build 333: the address is checked before every request, and a host that turns private later gets nothing', async () => {
    let answer = [{ address: '93.184.216.34' }];
    const seen: Array<string | undefined> = [];
    const ev = createRoomEvents({
      dataDir: dir, core, now: () => Date.now(), audit: () => {}, lookup: async () => answer,
      fetchFn: async (url: string, o: any, address?: string) => { seen.push(address); return fetchFn(url, o); },
      protect: async (p: string) => `none1:${Buffer.from(p).toString('base64')}`,
      unprotect: async (blobs: string[]) => new Map(blobs.map((b) => [b, Buffer.from(b.slice(6), 'base64').toString()])),
    });
    await subscribe(ev);
    messages.push(msg(2, '@chatgpt one', ['chatgpt'])); await ev.tick();
    expect(seen).toEqual(['93.184.216.34', '93.184.216.34']); // the challenge and the delivery each went to the checked address
    // The same name now answers with an address on the home network: nothing is signed or sent, and the delivery is not marked done.
    answer = [{ address: '192.168.1.20' }]; calls = [];
    messages.push(msg(3, '@chatgpt two', ['chatgpt'])); await ev.tick();
    expect(calls).toHaveLength(0);
    expect((await ev.status()).deliveries.at(-1)).toMatchObject({ state: 'pending', attempts: 1 });
    // One private address among public ones is refused too.
    answer = [{ address: '93.184.216.34' }, { address: '127.0.0.1' }];
    await expect(make().subscribe({ name: EVENT_NAME, arguments: { y: 1 }, delivery: { mode: 'webhook', url: URL_OK, secret: SECRET } }, 'pair-tok')).resolves.toBeTruthy(); // control: `make` uses the public lookup
    await expect(checkCallbackUrl(URL_OK, async () => answer)).rejects.toThrow(/public/);
  });

  it('Build 333: the built-in sender opens its connection to the address it is given, not to what the name resolves to', async () => {
    const server = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const connected = new Promise<boolean>((r) => server.once('connection', () => r(true)));
    const port = (server.address() as net.AddressInfo).port;
    // The name does not exist; only the given address can explain a connection. (The TLS handshake then fails: this is a plain socket.)
    await expect(pinnedHttpsPost(`https://no-such-host.invalid:${port}/x`, { headers: {}, body: '{}', signal: AbortSignal.timeout(5_000) }, '127.0.0.1')).rejects.toBeTruthy();
    expect(await connected).toBe(true);
    await new Promise((r) => server.close(r));
  });
});
