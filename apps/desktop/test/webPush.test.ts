import * as crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { newVapidKeys, parsePushTarget, sendPush, vapidHeader } from '../src/host/webPush';
import { browser } from './mobileTestKit';

const b = (s: string) => Buffer.from(s, 'base64url');
describe('a message only the phone can read', () => {
  it('arrives as it was sent, and a short and a long one have the same size', async () => {
    const phone = browser(); const target = parsePushTarget(phone.subscription)!; const sizes: number[] = [];
    for (const body of ['ok', 'Grüße 🐼 '.repeat(40)]) {
      const fetchFn = (async (_u: unknown, init: any) => { sizes.push(init.body.length); expect(phone.read(init.body)).toEqual({ id: 'n1', title: 'Done', body }); expect(Buffer.from(init.body).toString('latin1')).not.toContain('Done'); expect(init.redirect).toBe('manual'); return new Response(null, { status: 201 }); }) as typeof fetch;
      expect(await sendPush(target, { id: 'n1', title: 'Done', body }, newVapidKeys(), { fetchFn })).toEqual({ ok: true });
    }
    expect(sizes[0]).toBe(sizes[1]);
  });
  it('is signed by this PC, and the signature names nobody', () => {
    const keys = newVapidKeys(); const [, t, k] = /^vapid t=(\S+), k=(\S+)$/.exec(vapidHeader('https://web.push.apple.com/x/y', keys, 1_800_000_000_000))!; const [h, c, s] = t.split('.');
    expect(k).toBe(keys.publicKey); expect(JSON.parse(b(c).toString())).toEqual({ aud: 'https://web.push.apple.com', exp: 1_800_043_200, sub: 'mailto:push@example.com' });
    const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b(k).subarray(1, 33).toString('base64url'), y: b(k).subarray(33).toString('base64url') } });
    expect(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, b(s))).toBe(true);
  });
  it('a phone that took its permission back is told apart from a service that is down', async () => {
    const t = parsePushTarget(browser().subscription)!; const at = (status: number) => sendPush(t, { id: 'n', title: 't', body: 'b' }, newVapidKeys(), { fetchFn: (async () => new Response(null, { status })) as typeof fetch });
    expect(await at(410)).toMatchObject({ ok: false, gone: true }); expect(await at(503)).toMatchObject({ ok: false, gone: false }); expect(await at(302)).toMatchObject({ ok: false, gone: false });
    expect(await sendPush(t, { id: 'n', title: 't', body: 'b' }, newVapidKeys(), { fetchFn: (async () => { throw new Error('getaddrinfo secret-host'); }) as typeof fetch })).toEqual({ ok: false, gone: false, error: 'the push service could not be reached' });
  });
});

describe('where a phone may be reached', () => {
  const at = (endpoint: string) => parsePushTarget(browser(endpoint).subscription);
  it.each(['https://fcm.googleapis.com/fcm/send/a', 'https://updates.push.services.mozilla.com/wpush/v2/a', 'https://web.push.apple.com/a', 'https://db5p.notify.windows.com/w/?token=a'])('%s', (u) => { expect(at(u)?.endpoint).toBe(u); });
  it.each(['http://fcm.googleapis.com/a', 'https://127.0.0.1/a', 'https://192.168.1.1/a', 'https://fcm.googleapis.com.evil.example/a', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com:8443/a', 'https://u:p@fcm.googleapis.com/a', 'https://notify.windows.com/a', 'nonsense'])('not %s', (u) => { expect(at(u)).toBeNull(); });
  it('not without proper keys', () => { const s = browser().subscription; expect(parsePushTarget({ ...s, keys: { ...s.keys, auth: 'AAAA' } })).toBeNull(); expect(parsePushTarget({ endpoint: s.endpoint })).toBeNull(); expect(parsePushTarget(null)).toBeNull(); });
});
