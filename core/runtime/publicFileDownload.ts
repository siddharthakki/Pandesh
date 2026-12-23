/**
 * Build 304: download ONE file from a public http(s) address to a path, and measure it.
 *
 * Pandesh had no tool for "download this address into this folder": in the live acceptance runs of 2026-12-07 and
 * 2026-12-08 the model improvised a PowerShell command instead, which saved into the owner's real Downloads folder and
 * could not be checked. This is the plain version: no shell, nothing is executed, the bytes go to the file the person
 * approved, and the size and SHA-256 are computed by Core while writing.
 *
 * Network rule (the same one the browser and media download use): every hop must resolve to public addresses only, and the
 * connection is made to exactly the address that was vetted (the lookup is pinned), so a name cannot answer "public" for the
 * check and "this PC" for the request. Redirects are followed by hand, at most five, each one vetted again.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as path from 'node:path';
import { vetHost, type VettedAddress } from './browserEgressProxy';
import { commitFile, type CommitInput } from './fileCommit';

export const MAX_PUBLIC_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_REDIRECTS = 5;

export type PublicDownloadResult =
  | { ok: true; file: string; undoId: string | null; bytes: number; sha256: string; finalUrl: string; contentType: string | null }
  | { ok: false; reason: string; category: 'refused' | 'http_error' | 'too_large' | 'network' | 'cancelled' | 'write_failed' };

export interface PublicDownloadOptions {
  maxBytes?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** How the finished file takes its place. Default: a new file, never over one that is there. */
  save?: Pick<CommitInput, 'believed' | 'intent' | 'order' | 'undo'>;
  /** Injected in tests; defaults to the real DNS vetting. */
  vet?: (host: string) => Promise<VettedAddress>;
}

function requestOnce(url: URL, address: string, opts: { signal?: AbortSignal; timeoutMs: number }): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const family = net.isIP(address) || 4;
    const req = lib.request({
      protocol: url.protocol, hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, path: `${url.pathname}${url.search}`, method: 'GET',
      headers: { 'user-agent': 'Pandesh/1.0 (file download)', accept: '*/*' },
      // The connection goes to the vetted address; TLS still checks the certificate against the host name.
      lookup: ((_host: string, options: unknown, cb: (err: Error | null, addr: unknown, fam?: number) => void) => {
        const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
        if (all) cb(null, [{ address, family }]); else cb(null, address, family);
      }) as never,
      signal: opts.signal, timeout: opts.timeoutMs,
    }, resolve);
    req.on('timeout', () => req.destroy(new Error(`no answer from ${url.hostname} within ${Math.round(opts.timeoutMs / 1000)} s`)));
    req.on('error', reject);
    req.end();
  });
}

/** Downloads `rawUrl` beside `file` first; the finished download then takes its place (fileCommit). The folder must already exist. */
export async function downloadPublicFile(rawUrl: string, file: string, options: PublicDownloadOptions = {}): Promise<PublicDownloadResult> {
  const maxBytes = options.maxBytes ?? MAX_PUBLIC_DOWNLOAD_BYTES;
  const vet = options.vet ?? ((host: string) => vetHost(host));
  let url: URL;
  try { url = new URL(rawUrl); } catch { return { ok: false, reason: 'that is not a valid address', category: 'refused' }; }
  const part = `${file}.${crypto.randomBytes(4).toString('hex')}.part`;
  try {
    let response: http.IncomingMessage | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: `only http and https addresses can be downloaded (not ${url.protocol})`, category: 'refused' };
      if (url.username || url.password) return { ok: false, reason: 'an address with a user name or password in it is not downloaded', category: 'refused' };
      const vetted = await vet(url.hostname);
      if (!vetted.ok) return { ok: false, reason: `${url.hostname} was refused: ${vetted.reason}`, category: 'refused' };
      const res = await requestOnce(url, vetted.address, { signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000 });
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (hop === MAX_REDIRECTS) return { ok: false, reason: `more than ${MAX_REDIRECTS} redirects`, category: 'http_error' };
        url = new URL(res.headers.location, url);
        continue;
      }
      if (status < 200 || status >= 300) { res.resume(); return { ok: false, reason: `the server answered HTTP ${status}`, category: 'http_error' }; }
      response = res;
      break;
    }
    if (!response) return { ok: false, reason: 'no answer', category: 'network' };
    const declared = Number(response.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) { response.destroy(); return { ok: false, reason: `the file is ${declared} bytes, over the limit of ${maxBytes}`, category: 'too_large' }; }
    const hash = crypto.createHash('sha256');
    let bytes = 0;
    const out = fs.createWriteStream(part, { flags: 'wx' });
    try {
      await new Promise<void>((resolve, reject) => {
        response!.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxBytes) { response!.destroy(new Error('too_large')); return; }
          hash.update(chunk);
          if (!out.write(chunk)) { response!.pause(); out.once('drain', () => response!.resume()); }
        });
        response!.on('end', () => out.end(() => resolve()));
        response!.on('error', reject);
        out.on('error', reject);
      });
    } catch (err) {
      out.destroy();
      fs.rmSync(part, { force: true });
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'too_large') return { ok: false, reason: `the file is larger than the limit of ${maxBytes} bytes`, category: 'too_large' };
      if (options.signal?.aborted) return { ok: false, reason: 'stopped before the download finished; nothing was kept', category: 'cancelled' };
      return { ok: false, reason: `the download broke off: ${message}; nothing was kept`, category: 'network' };
    }
    const saved = commitFile({ believed: 'absent', intent: 'create', ...options.save, path: file, content: { file: part, take: true } });
    fs.rmSync(part, { force: true });
    if (!saved.ok) return { ok: false, reason: `could not save ${path.basename(file)}: ${saved.message}`, category: 'write_failed' };
    if (saved.after !== hash.digest('hex')) return { ok: false, reason: `${path.basename(file)} is not on the disk as it was received`, category: 'write_failed' };
    return { ok: true, file, undoId: saved.undoId, bytes, sha256: saved.after, finalUrl: url.toString(), contentType: typeof response.headers['content-type'] === 'string' ? response.headers['content-type'] : null };
  } catch (err) {
    fs.rmSync(part, { force: true });
    if (options.signal?.aborted) return { ok: false, reason: 'stopped before the download finished; nothing was kept', category: 'cancelled' };
    return { ok: false, reason: `could not reach the address: ${err instanceof Error ? err.message : String(err)}`, category: 'network' };
  }
}
