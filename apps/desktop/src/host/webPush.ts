/**
 * A message to a phone that is not looking at Pandesh: Web Push, with nothing but Node's own crypto.
 *
 * The phone's browser names an address at its maker's push service (Google, Mozilla, Apple, Microsoft). The text is encrypted on this PC with
 * keys that only that browser holds (RFC 8291), so the service carries it and cannot read it. What it does see: that something was sent to
 * this phone, when, and its size; the texts are padded to one size.
 */
import * as crypto from 'node:crypto';

export interface VapidKeys { publicKey: string; privateKey: string }
export interface PushTarget { endpoint: string; p256dh: string; auth: string }

/** The push services of the browsers. An address anywhere else is refused: a paired phone must not make this PC call other computers. */
const SERVICES = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^(?:[a-z0-9-]+\.)*push\.apple\.com$/, /^(?:[a-z0-9-]+\.)+notify\.windows\.com$/];
const RECORD = 4096;
/** Every message is this long before it is encrypted. */
const PADDED = 2048;

const b64 = (b: Buffer): string => b.toString('base64url');
const hmac = (key: Buffer, data: Buffer): Buffer => crypto.createHmac('sha256', key).update(data).digest();

export function parsePushTarget(input: unknown): PushTarget | null {
  const s = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (typeof s?.endpoint !== 'string' || s.endpoint.length > 1_000 || typeof s.keys?.p256dh !== 'string' || typeof s.keys.auth !== 'string') return null;
  let url: URL; try { url = new URL(s.endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !SERVICES.some((r) => r.test(url.hostname))) return null;
  const p256dh = Buffer.from(s.keys.p256dh, 'base64url'); const auth = Buffer.from(s.keys.auth, 'base64url');
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  return { endpoint: url.href, p256dh: b64(p256dh), auth: b64(auth) };
}

export function newVapidKeys(): VapidKeys {
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  return { publicKey: b64(e.getPublicKey()), privateKey: b64(Buffer.concat([Buffer.alloc(32), e.getPrivateKey()]).subarray(-32)) };
}

/** RFC 8291 with one record. Compared byte for byte with the example in its appendix A on 25 December 2026. */
function encryptForPhone(plain: Buffer, target: Pick<PushTarget, 'p256dh' | 'auth'>): Buffer {
  const own = crypto.createECDH('prime256v1'); own.generateKeys(); const salt = crypto.randomBytes(16);
  const theirs = Buffer.from(target.p256dh, 'base64url'); const mine = own.getPublicKey(); const one = Buffer.from([1]);
  const ikm = hmac(hmac(Buffer.from(target.auth, 'base64url'), own.computeSecret(theirs)), Buffer.concat([Buffer.from('WebPush: info\0'), theirs, mine, one]));
  const prk = hmac(salt, ikm);
  const key = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), one])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), one])).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', key, nonce);
  const size = Buffer.alloc(4); size.writeUInt32BE(RECORD);
  // 2 ends the last record; zeros after it are padding.
  const text = Buffer.concat([plain, Buffer.from([2]), Buffer.alloc(Math.max(0, PADDED - plain.length - 1))]);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, c.update(text), c.final(), c.getAuthTag()]);
}

/** Says to the push service that both this message and the phone's permission come from the same Pandesh (RFC 8292). No name, no address. */
export function vapidHeader(endpoint: string, keys: VapidKeys, nowMs: number): string {
  const part = (o: unknown) => b64(Buffer.from(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: 'mailto:push@example.com' })}`;
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)), d: keys.privateKey } });
  return `vapid t=${unsigned}.${b64(crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }))}, k=${keys.publicKey}`;
}

/** `gone`: the phone took its permission back or removed the app; its address is of no use any more. */
export type PushResult = { ok: true } | { ok: false; gone: boolean; error: string };

export async function sendPush(target: PushTarget, message: { title: string; body: string; id: string }, keys: VapidKeys, deps: { fetchFn?: typeof fetch; now?: () => number } = {}): Promise<PushResult> {
  try {
    const res = await (deps.fetchFn ?? fetch)(target.endpoint, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: '43200', Urgency: 'high', Authorization: vapidHeader(target.endpoint, keys, (deps.now ?? Date.now)()) },
      body: new Uint8Array(encryptForPhone(Buffer.from(JSON.stringify(message)), target)),
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, gone: res.status === 404 || res.status === 410, error: `the push service answered HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, gone: false, error: err instanceof Error && err.name === 'TimeoutError' ? 'the push service did not answer within 10 s' : 'the push service could not be reached' };
  }
}
