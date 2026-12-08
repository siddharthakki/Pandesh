/**
 * Build 304: download_file. Live acceptance "download a public file and verify its SHA-256" failed in every run: Pandesh
 * had no download tool, the model ran a PowerShell command that saved into the owner's real Downloads folder, and nothing
 * could be checked. The tool saves where the person approved, executes nothing, and reports the size and hash it measured.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { downloadPublicFile } from '../runtime/publicFileDownload';
import { groupsForText } from '../runtime/chatToolSelection';

const BODY = Buffer.from('Pandesh download test\n'.repeat(500));
const SHA = crypto.createHash('sha256').update(BODY).digest('hex');
let server: http.Server; let base = '';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-dl-'));

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/file.txt') { res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(BODY.length) }); res.end(BODY); return; }
    if (req.url === '/moved') { res.writeHead(302, { location: '/file.txt' }); res.end(); return; }
    if (req.url === '/to-private') { res.writeHead(302, { location: 'http://10.0.0.5/secret' }); res.end(); return; }
    res.writeHead(404); res.end('no');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://files.example.test:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

// The test server is on this PC; the real vetting refuses that. Here "files.example.test" counts as public and maps to it.
const vet = async (host: string) => (host === 'files.example.test' ? { ok: true as const, address: '127.0.0.1' } : { ok: false as const, reason: `${host} is a private or local address` });
const adapter = () => createDocumentToolsAdapter({ browserBin: null, downloadVet: vet });
const call = (args: Record<string, unknown>) => ({ id: 'c', name: 'download_file', arguments: args }) as never;

describe('download_file', () => {
  it('asks the person first, and is offered for download and checksum requests', () => {
    expect(adapter().classify('download_file')).toBe('consequential');
    for (const ask of ['Download https://example.com/LICENSE into downloads/license.txt and verify its SHA-256', 'fetch that file and check the checksum']) expect(groupsForText(ask).has('documents'), ask).toBe(true);
  });

  it('saves a relative path inside the selected folder (creating the subfolder), and reports the size and SHA-256 it measured', async () => {
    const r = await adapter().run(call({ url: `${base}/file.txt`, output: 'downloads/file.txt', sha256: SHA }), { cwd: dir } as never);
    expect(r.status, r.output).toBe('succeeded');
    const saved = path.join(dir, 'downloads', 'file.txt');
    expect(fs.readFileSync(saved).equals(BODY)).toBe(true);
    expect(r.output).toContain(`(${BODY.length} bytes)`);
    expect(r.output).toContain(SHA);
    expect(r.output).toMatch(/matches the expected SHA-256/);
    expect(fs.existsSync(`${saved}.part`)).toBe(false);
  });

  it('says so when the hash does not match, follows a redirect, and never replaces a file unasked', async () => {
    const wrong = await adapter().run(call({ url: `${base}/moved`, output: 'downloads/moved.txt', sha256: 'a'.repeat(64) }), { cwd: dir } as never);
    expect(wrong.status).toBe('failed');
    expect(wrong.output).toMatch(/DOES NOT MATCH/);
    expect(wrong.output).toContain(SHA);
    const again = await adapter().run(call({ url: `${base}/file.txt`, output: 'downloads/file.txt' }), { cwd: dir } as never);
    expect(again.output).toMatch(/already exists and was left unchanged/);
  });

  it('refuses this PC, a private address behind a redirect, protected locations and anything that is not http(s); nothing is left behind', async () => {
    const real = createDocumentToolsAdapter({ browserBin: null }); // real vetting
    expect((await real.run(call({ url: 'http://127.0.0.1:1/x', output: 'x.bin' }), { cwd: dir } as never)).output).toMatch(/local or private|private or local/);
    const hop = await adapter().run(call({ url: `${base}/to-private`, output: 'hop.bin' }), { cwd: dir } as never);
    expect(hop.output).toMatch(/NOT SAVED: 10\.0\.0\.5 was refused/);
    expect(fs.existsSync(path.join(dir, 'hop.bin'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'hop.bin.part'))).toBe(false);
    expect((await adapter().run(call({ url: 'file:///C:/Windows/win.ini', output: 'w.ini' }), { cwd: dir } as never)).output).toMatch(/only http\(s\)/);
    expect((await adapter().run(call({ url: `${base}/file.txt`, output: path.join(os.homedir(), '.ssh', 'id_rsa') }), { cwd: dir } as never)).output).toMatch(/credentials or protected/);
    expect((await adapter().run(call({ url: `${base}/nope`, output: 'nope.txt' }), { cwd: dir } as never)).output).toMatch(/HTTP 404/);
    expect(adapter().precheck!('download_file', { url: 'ftp://x/y', output: 'a.txt' })).toMatch(/NOT DONE/);
  });

  it('stops at the size limit and keeps nothing', async () => {
    const got = await downloadPublicFile(`${base}/file.txt`, path.join(dir, 'big.txt'), { vet, maxBytes: 100 });
    expect(got).toMatchObject({ ok: false, category: 'too_large' });
    expect(fs.existsSync(path.join(dir, 'big.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'big.txt.part'))).toBe(false);
  });
});
