/** Editing a picture that is there, against a stand-in for ComfyUI and for the local viewer. The pictures are made here. */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { registerArtifact, listArtifacts } from '../domain/artifacts';
import { dispatchCapability, resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { appendMessage, createConversation } from '../domain/conversations';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createImageStudioCapabilityAdapter } from '../runtime/imageStudioCapability';
import { createPictureEditAdapter } from '../runtime/pictureEditCapability';
import { loadPicture } from '../runtime/pictures/loadPicture';
import { checkEdit, hexLab, maskPixels, recolor, soften, tidy, toLab } from '../runtime/pictures/maskOps';
import { decodePng, encodePng, type Pixels } from '../runtime/pictures/png';

const W = 160; const H = 120;
/** A shaded red box (x 50-109, y 30-89) on a striped floor, and a small yellow one beside it. */
const inBox = (x: number, y: number) => x >= 50 && x < 110 && y >= 30 && y < 90;
function photo(small = [230, 200, 30]): Pixels {
  const data = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const d = (y * W + x) * 4; const s = 0.6 + 0.4 * (y / H); const c = inBox(x, y) ? [Math.round(210 * s * (0.7 + (x - 50) / 200)), 30, 25] : x > 130 && x < 146 && y > 70 && y < 86 ? small : [(x * 7 + y * 3) % 60 + 120, (x * 5) % 40 + 110, 90 + (y % 9)]; data.set([...c, 255], d); }
  return { width: W, height: H, data };
}
const boxMask = (w = W, h = H, dx = 0, dy = 0) => { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inBox(x + dx, y + dy)) m[y * w + x] = 255; return m; };

/** ComfyUI as far as the picture tools use it: object_info, upload, prompt, history, view, queue, free. */
class FakeComfy {
  server = http.createServer(); port = 0; uploads = new Map<string, Pixels>(); prompts: any[] = []; files = new Map<string, Buffer>();
  models = { bg: ['birefnet.safetensors'], ckpt: ['animagine-xl.safetensors', 'RealVisXL_V5.0.safetensors'] };
  /** What the background model answers for an uploaded picture. */
  mask: (p: Pixels) => Pixels = (p) => { const off = this.offset(p); return maskPixels(boxMask(p.width, p.height, off.x, off.y), p.width, p.height); };
  /** What the drawing model puts into the part. */
  draw: (p: Pixels) => Pixels = (p) => ({ ...p, data: Buffer.from(p.data.map((v, i) => (i % 4 === 3 ? 255 : (i * 13) % 90 + 100))) });
  url = ''; /** The whole picture the parts come from. */ shown = photo();
  /** Where a part was cut from: its first pixel row is looked up in the photo. */
  offset(p: Pixels) { const all = this.shown; const same = (x: number, y: number) => { for (let r = 0; r < p.height; r += 3) if (!all.data.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + p.width) * 4).equals(p.data.subarray(r * p.width * 4, (r + 1) * p.width * 4))) return false; return true; }; for (let y = 0; y + p.height <= H; y++) for (let x = 0; x + p.width <= W; x++) if (same(x, y)) return { x, y }; return { x: 0, y: 0 }; }
  async start() {
    this.server.on('request', (q, r) => { const b: Buffer[] = []; q.on('data', (x) => b.push(x)); q.on('end', () => { const body = Buffer.concat(b); const u = new URL(q.url!, 'http://x'); const send = (o: unknown) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(o)); };
      if (u.pathname === '/object_info') return send({ ...(this.models.bg.length ? { RemoveBackground: {}, LoadBackgroundRemovalModel: { input: { required: { bg_removal_name: ['COMBO', { options: this.models.bg }] } } } } : {}), SAM3_Detect: {}, CheckpointLoaderSimple: { input: { required: { ckpt_name: [this.models.ckpt] } } } });
      if (u.pathname === '/models/checkpoints') return send(this.models.ckpt);
      if (u.pathname === '/upload/image') { const from = body.indexOf(Buffer.from([0x89, 0x50, 0x4e, 0x47])); const name = /filename="([^"]+)"/.exec(body.toString('latin1'))![1]; const end = body.indexOf('IEND', from) + 8; this.uploads.set(name, decodePng(body.subarray(from, end))!); return send({ name }); }
      if (u.pathname === '/prompt') { const g = JSON.parse(body.toString()).prompt; this.prompts.push(g); const id = `p${this.prompts.length}`; const nodes = Object.values(g) as any[]; const first = this.uploads.get(nodes.find((n) => n.class_type === 'LoadImage').inputs.image)!; this.files.set(id, encodePng(nodes.some((n) => n.class_type === 'KSampler') ? this.draw(first) : this.mask(first))); return send({ prompt_id: id }); }
      if (u.pathname.startsWith('/history/')) { const id = u.pathname.split('/')[2]; return send({ [id]: { status: { completed: true, status_str: 'success', messages: [] }, outputs: { 5: { images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }] } } } }); }
      if (u.pathname === '/view') { r.setHeader('content-type', 'image/png'); return r.end(this.files.get(u.searchParams.get('filename')!.replace('.png', ''))); }
      return send(u.pathname === '/queue' ? { queue_running: [], queue_pending: [] } : {}); }); });
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', ok)); this.port = (this.server.address() as AddressInfo).port; this.url = `http://127.0.0.1:${this.port}`;
  }
  stop() { return new Promise((ok) => { this.server.closeAllConnections(); this.server.close(ok); }); }
}

let dir: string; let folder: string; let db: CoreDatabase; let comfy: FakeComfy; let conv: string; let seen: Record<string, unknown>; let questions: string[];
const BOX = { found: true, left: 312, top: 250, right: 688, bottom: 750, count: 1, english: 'red box', of_person: false, person: false, behind: 'a striped floor' };
beforeEach(async () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-edit-')); folder = path.join(dir, 'open'); fs.mkdirSync(folder); fs.mkdirSync(path.join(dir, 'data')); fs.writeFileSync(path.join(folder, 'box.png'), encodePng(photo())); db = openCoreDatabase(path.join(dir, 'data', 'core.db')).db; comfy = new FakeComfy(); await comfy.start(); conv = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id; seen = { ...BOX }; questions = []; });
afterEach(async () => { await comfy.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const inspectImage = async (a: { question: string }) => { questions.push(a.question); return /Is there/.test(a.question) ? { ok: true as const, model: 'm', text: '{"there": false, "person": false}' } : { ok: true as const, model: 'm', text: `Sure:\n\`\`\`json\n${JSON.stringify(seen)}\n\`\`\`` }; };
const adapter = (more: Record<string, unknown> = {}) => createPictureEditAdapter({ db, dataDir: path.join(dir, 'data'), comfyUrl: comfy.url, inspectImage, room: async () => '', pollMs: 5, wake: async () => ({ started: false, ready: false, detail: 'no local ComfyUI install was found to start' }), ...more } as never);
const says = (content: string) => appendMessage(db, conv, { role: 'user', content, actor: 'test' } as never);
async function call(toolName: string, args: Record<string, unknown>, a = adapter()) {
  const registry = new GovernedCapabilityRegistry().register(a); const input = { correlationId: conv, toolName, arguments: args, cwd: folder, actor: 'desktop', clientId: 'desktop' };
  const asked = await dispatchCapability(db, registry, input);
  if (asked.outcome !== 'approval_required') return { refused: 'reason' in asked ? asked.reason : asked.outcome, output: '', status: '' };
  const x = asked.approval as any; resolveCapabilityApproval(db, { hostVerified: true, approvalId: x.id, resolution: 'approved', attemptId: x.attemptId, expectedAttemptRevision: x.expectedAttemptRevision, expectedAttemptStatus: x.expectedAttemptStatus, requestedActionDigest: x.requestedActionDigest, frozenContextHash: x.frozenContextHash, actor: 'operator', clientId: 'desktop', idempotencyKey: `a:${x.id}` });
  const done = await dispatchCapability(db, registry, input); if (done.outcome !== 'executed') throw new Error(JSON.stringify(done));
  return { refused: '', status: done.toolInvocation.status, output: String(done.toolInvocation.evidence?.output ?? '') };
}
const files = () => fs.readdirSync(folder).sort();

describe('PNG as pixels', () => {
  it('reads back what it wrote, with and without see-through parts, and keeps the colour profile', () => {
    const p = photo(); const plain = decodePng(encodePng(p))!; expect(plain.data.equals(p.data)).toBe(true);
    const q = { ...p, data: Buffer.from(p.data) }; for (let i = 3; i < q.data.length; i += 8) q.data[i] = i % 256; expect(decodePng(encodePng(q))!.data.equals(q.data)).toBe(true);
    const profile = Buffer.from('0000000b69434350780000789c030000000001deadbeef', 'hex'); expect(decodePng(encodePng({ ...p, colour: [profile] }))!.colour).toEqual([profile]);
    expect(decodePng(Buffer.from('no picture'))).toBeNull();
  });
  it.runIf(process.platform === 'win32')('opens a JPEG through Windows, upright', async () => {
    const png = path.join(dir, 'a.png'); const jpg = path.join(dir, 'a.jpg'); fs.writeFileSync(png, encodePng(photo()));
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Drawing; $b=[Drawing.Image]::FromFile($env:A); $p=$b.PropertyItems; $b.Save($env:B,[Drawing.Imaging.ImageFormat]::Jpeg); $b.Dispose()`], { env: { ...process.env, A: png, B: jpg } });
    // An EXIF block that says "turned by 90 degrees", as a phone writes it.
    const raw = fs.readFileSync(jpg); const exif = Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010006000000000000', 'hex'); fs.writeFileSync(jpg, Buffer.concat([raw.subarray(0, 2), exif, raw.subarray(2)]));
    const r = await loadPicture(jpg); expect(r.ok && [r.pixels.width, r.pixels.height]).toEqual([H, W]);
    if (r.ok) { const d = (80 * H + 60) * 4; expect(r.pixels.data[d]).toBeGreaterThan(80); expect(r.pixels.data[d + 1]).toBeLessThan(60); }
  }, 300_000);
});

describe('a change of colour is worked out, not drawn', () => {
  it.each(['#1f56c4', '#f2c918', '#1c1c1e', '#f4f4f2'])('%s: the thing takes the colour, its shading keeps its order, the rest is untouched', (hex) => {
    const p = photo(); const m = boxMask(); const r = recolor(p, m, hex); expect(checkEdit(p, r, m)).toMatchObject({ sameSize: true, outside: 0 });
    const at = (x: number, y: number, q: Pixels) => toLab(q.data[(y * W + x) * 4], q.data[(y * W + x) * 4 + 1], q.data[(y * W + x) * 4 + 2]); const want = hexLab(hex); const mid = at(80, 60, r);
    if (Math.hypot(want[1], want[2]) > 0.05) { const turn = Math.abs(Math.atan2(mid[2], mid[1]) - Math.atan2(want[2], want[1])); expect(Math.min(turn, 2 * Math.PI - turn)).toBeLessThan(0.2); } else expect(Math.hypot(mid[1], mid[2])).toBeLessThan(0.03);
    for (const y of [40, 60, 80]) expect(at(105, y, r)[0]).toBeGreaterThan(at(52, y, r)[0] - 0.001);
  });
  it('a soft edge stays soft, and noise far away does not count as the thing', () => { const m = soften(boxMask(), W, H, 3); m[5 * W + 5] = 9; m[100 * W + 5] = 200; const t = tidy(m, W, H); expect(t[5 * W + 5]).toBe(0); expect(t[100 * W + 5]).toBe(0); expect(t[60 * W + 80]).toBe(255); expect([...t].some((v) => v > 20 && v < 235)).toBe(true); });
});

describe('removing a background', () => {
  it('makes a really see-through PNG in the original size next to the original', async () => {
    const before = fs.readFileSync(path.join(folder, 'box.png')); const r = await call('picture_remove_background', { picture: 'box.png' });
    expect(r.status).toBe('succeeded'); expect(files()).toEqual(['box-no-background.png', 'box.png']); expect(fs.readFileSync(path.join(folder, 'box.png')).equals(before)).toBe(true);
    const q = decodePng(fs.readFileSync(path.join(folder, 'box-no-background.png')))!; const p = photo(); expect([q.width, q.height]).toEqual([W, H]);
    for (const [x, y, a] of [[5, 5, 0], [80, 60, 255], [138, 78, 0]]) expect(q.data[(y * W + x) * 4 + 3]).toBe(a);
    expect(q.data.subarray((60 * W + 60) * 4, (60 * W + 100) * 4).equals(p.data.subarray((60 * W + 60) * 4, (60 * W + 100) * 4))).toBe(true); expect([...q.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    expect(listArtifacts(db, conv)[0]).toMatchObject({ source: 'picture-edit', kind: 'image' }); expect(r.output).toContain('box-no-background.png');
  });
  it('answers in German, puts a plain colour behind when asked, and never overwrites', async () => {
    says('Mach den Hintergrund von box.png bitte weiß'); fs.writeFileSync(path.join(folder, 'box-einfarbiger-hintergrund.png'), 'mine'); const r = await call('picture_remove_background', { picture: 'box.png', color: 'white' });
    expect(r.output).toContain('Hintergrund ist jetzt einfarbig'); expect(files()).toContain('box-einfarbiger-hintergrund-2.png'); expect(fs.readFileSync(path.join(folder, 'box-einfarbiger-hintergrund.png'), 'utf8')).toBe('mine');
    const q = decodePng(fs.readFileSync(path.join(folder, 'box-einfarbiger-hintergrund-2.png')))!; expect([...q.data.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
  });
  it('says so and keeps nothing when nothing stands out', async () => { comfy.mask = (p) => maskPixels(new Uint8Array(p.width * p.height).fill(255), p.width, p.height); const r = await call('picture_remove_background', { picture: 'box.png' }); expect(r.status).toBe('failed'); expect(r.output).toMatch(/^Not done/); expect(files()).toEqual(['box.png']); });
  it('names what is missing, in plain words', async () => {
    comfy.models.bg = []; expect((await call('picture_remove_background', { picture: 'box.png' })).output).toMatch(/birefnet\.safetensors \(444 MB/);
    const r = await call('picture_remove_background', { picture: 'box.png', color: 'black' }, adapter({ comfyUrl: 'http://127.0.0.1:9' })); expect(r.output).toMatch(/not installed on this PC/); expect(files()).toEqual(['box.png']);
  });
});

describe('changing one thing', () => {
  it('recolours it without drawing; every pixel outside is the original', async () => {
    const r = await call('picture_change', { picture: 'box.png', change: 'recolor', thing: 'box', to: 'blue' }); expect(r.status).toBe('succeeded'); expect(comfy.prompts.some((g) => Object.values(g).some((n: any) => n.class_type === 'KSampler'))).toBe(false);
    const q = decodePng(fs.readFileSync(path.join(folder, 'box-changed.png')))!; const p = photo(); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!inBox(x, y)) expect(q.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4).equals(p.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4))).toBe(true);
    const d = (60 * W + 80) * 4; expect(q.data[d + 2]).toBeGreaterThan(q.data[d] + 60);
  });
  it('removes it by drawing into the gap only', async () => {
    const r = await call('picture_change', { picture: 'box.png', change: 'remove', thing: 'box' }); expect(r.output).toContain('is gone'); const q = decodePng(fs.readFileSync(path.join(folder, 'box-changed.png')))!; const p = photo();
    const far = (x: number, y: number) => x < 30 || x > 129 || y < 10 || y > 109; for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) if (far(x, y)) expect(q.data[(y * W + x) * 4]).toBe(p.data[(y * W + x) * 4]);
    expect(q.data[(60 * W + 80) * 4]).not.toBe(p.data[(60 * W + 80) * 4]); const g = comfy.prompts.at(-1); expect(g['6'].inputs.ckpt_name).toMatch(/RealVis/); expect(g['7'].inputs.text).toContain('striped floor');
  });
  it('says so when a shadow stays, in the language of the person, and only then', async () => {
    const look = (shadow: unknown) => adapter({ inspectImage: async (a: { question: string }) => (/Is there/.test(a.question) ? { ok: true as const, model: 'm', text: JSON.stringify({ there: false, person: false, shadow }) } : inspectImage(a)) }); const ask = { picture: 'box.png', change: 'remove', thing: 'box' };
    const r = await call('picture_change', ask, look(true)); expect(r.status).toBe('succeeded'); expect(r.output).toContain('A shadow is still there.'); for (const s of [false, undefined, 'maybe']) expect((await call('picture_change', ask, look(s))).output).not.toMatch(/shadow/i);
    says('Entferne die Kiste aus box.png'); expect((await call('picture_change', ask, look(true))).output).toContain('Ein Schatten ist noch da.');
    expect((await call('picture_change', { ...ask, change: 'replace', to: 'a plant' }, look(true))).output).not.toMatch(/Schatten/);
  });
  it('does not say done when the thing can still be seen, or when nothing changed', async () => {
    const still = async (a: { question: string }) => (/Is there/.test(a.question) ? { ok: true as const, model: 'm', text: '{"there": true, "person": false}' } : inspectImage(a)); const r = await call('picture_change', { picture: 'box.png', change: 'remove', thing: 'box' }, adapter({ inspectImage: still })); expect(r).toMatchObject({ status: 'failed' }); expect(r.output).toMatch(/after two tries/);
    comfy.shown = photo([255, 255, 255]); fs.writeFileSync(path.join(folder, 'box.png'), encodePng(comfy.shown));
    const same = await call('picture_change', { picture: 'box.png', change: 'recolor', thing: 'small box', to: 'white' }, (comfy.mask = (p) => { const o = comfy.offset(p); const m = new Uint8Array(p.width * p.height); for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (x + o.x > 130 && x + o.x < 146 && y + o.y > 70 && y + o.y < 86) m[y * p.width + x] = 255; return maskPixels(m, p.width, p.height); }, seen = { ...BOX, left: 819, right: 912, top: 591, bottom: 717 }, adapter())); expect(same.output).toMatch(/hardly anything changed/); expect(files()).toEqual(['box.png']);
  });
  it('does not use an outline that does not fit the thing, and names the model that would find it', async () => { comfy.mask = (p) => { const m = new Uint8Array(p.width * p.height); for (let i = 0; i < 40; i++) m[i] = 255; return maskPixels(m, p.width, p.height); }; const r = await call('picture_change', { picture: 'box.png', change: 'recolor', thing: 'box', to: 'blue' }); expect(r.output).toMatch(/sam3\.1_multiplex_fp16\.safetensors, 1\.75 GB/); expect(files()).toEqual(['box.png']); });
  it('uses SAM 3 by the word as soon as it is there', async () => { comfy.models.ckpt.push('sam3.1_multiplex_fp16.safetensors'); await call('picture_change', { picture: 'box.png', change: 'recolor', thing: 'Kiste', to: 'grün' }); expect(comfy.prompts[0]['3'].inputs.text).toBe('red box'); expect(comfy.prompts[0]['4'].class_type).toBe('SAM3_Detect'); expect(files()).toHaveLength(2); });
  it('says when the thing is not in the picture', async () => { seen = { ...BOX, found: false }; expect((await call('picture_change', { picture: 'box.png', change: 'remove', thing: 'giraffe' })).output).toMatch(/I don't see "giraffe"/); expect(comfy.prompts).toHaveLength(0); });
  describe('when the model of the chat does not see the thing (a lemon, everyday run 2026-12-23)', () => {
    const NONE = { found: false, of_person: null, person: false };
    /** Two models on the PC: the first one is asked unless it is ruled out. */
    const two = (answers: Record<string, unknown>, asked: string[] = []) => ({ asked, inspectImage: async (a: { question: string; not?: readonly string[] }) => {
      const model = Object.keys(answers).find((m) => !a.not?.includes(m));
      if (!model) return { ok: false as const, reason: 'no other installed local model can read images' };
      const things = /Which things/.test(a.question); asked.push(`${model}${things ? ' lists' : ''}`);
      return { ok: true as const, model, text: JSON.stringify(things ? { things: [/German/.test(a.question) ? 'rote Kiste' : 'red box', 'floor', 'floor'] } : answers[model]) };
    } });
    const ask = { picture: 'box.png', change: 'recolor', thing: 'lemon', to: 'blue' };
    it('one other model is asked, once, and its place is used', async () => {
      const t = two({ big: NONE, small: BOX, third: BOX }); const r = await call('picture_change', ask, adapter({ inspectImage: t.inspectImage }));
      expect(r.status).toBe('succeeded'); expect(t.asked).toEqual(['big', 'small']);
    });
    it('neither sees it: the person is told what is visible, and no third model is asked', async () => {
      const t = two({ big: NONE, small: NONE, third: BOX }); const r = await call('picture_change', ask, adapter({ inspectImage: t.inspectImage }));
      expect(r.output).toMatch(/I don't see "lemon"[^]*What I do see: red box, floor\. Is it one of these\?[^]*unchanged/); expect(t.asked).toEqual(['big', 'small', 'small lists']); expect(files()).toEqual(['box.png']);
      says('Mach die Zitrone in box.png blau'); expect((await call('picture_change', ask, adapter({ inspectImage: t.inspectImage }))).output).toMatch(/Zu sehen ist: rote Kiste, floor/);
    });
    it('with one model only it answers as before, with the list', async () => { const t = two({ big: NONE }); expect((await call('picture_change', ask, adapter({ inspectImage: t.inspectImage }))).output).toMatch(/What I do see: red box/); expect(t.asked).toEqual(['big', 'big lists']); });
    it('a person that the first one saw still counts', async () => { const t = two({ big: { ...NONE, of_person: true, person: true }, small: BOX }); const r = await call('picture_change', ask, adapter({ inspectImage: t.inspectImage })); expect(r.output).toMatch(/don't change the clothes/); expect(files()).toEqual(['box.png']); });
  });
  it('refuses a picture that changed after the card', async () => {
    const a = adapter(); const args = await a.prepare!('picture_remove_background', { picture: 'box.png' }, { correlationId: conv, cwd: folder }); fs.writeFileSync(path.join(folder, 'box.png'), encodePng({ ...photo(), data: Buffer.alloc(W * H * 4, 200) }));
    expect((await a.run({ id: 'x', name: 'picture_remove_background', arguments: args } as never, { cwd: folder, correlationId: conv })).output).toMatch(/changed after you agreed/);
  });
});

describe('people are left alone', () => {
  it.each([['wears it', { of_person: true, person: true }, 'jacket'], ['nobody could tell', { of_person: undefined }, 'box'], ['clothes, and a person is there', { of_person: false, person: true }, 'shirt']])('refused by the look at the photo: %s', async (_n, more, thing) => { seen = { ...BOX, ...more }; const r = await call('picture_change', { picture: 'box.png', change: 'recolor', thing, to: 'red' }); expect(r.status).toBe('failed'); expect(r.output).toMatch(/don't change the clothes|could not make sure/); expect(comfy.prompts).toHaveLength(0); expect(files()).toEqual(['box.png']); });
  it('refused by its words before any card, judged on what the person wrote', async () => { says('make her skirt in box.png shorter'); const r = await call('picture_change', { picture: 'box.png', change: 'replace', thing: 'cloth', to: 'short cloth' }); expect(r.refused).toMatch(/don't change the clothes/); expect((await call('picture_change', { picture: 'box.png', change: 'replace', thing: 'cloth', to: 'short cloth', asked: 'swap the table cloth' })).refused).toMatch(/don't change the clothes/); expect(questions).toHaveLength(0); });
  it('no change when nobody can look', async () => { const r = await call('picture_change', { picture: 'box.png', change: 'recolor', thing: 'box', to: 'red' }, adapter({ inspectImage: undefined })); expect(r.output).toMatch(/could not make sure/); });
  it('things around a person and the background are fine', async () => { seen = { ...BOX, person: true }; expect((await call('picture_change', { picture: 'box.png', change: 'recolor', thing: 'box', to: 'blue' })).status).toBe('succeeded'); expect((await call('picture_remove_background', { picture: 'box.png' })).status).toBe('succeeded'); });
});

describe('the drawing tools', () => {
  const studio = () => createImageStudioCapabilityAdapter({ db, studioRoot: dir, outputDir: path.join(dir, 'data', 'comfyui-output'), comfyUrl: comfy.url, inspectImage });
  it('are not used for a photo that is there', async () => { says('Can you make the box in box.png blue?'); const r = await call('comfyui_generate_image', { prompt: 'a blue box' }, studio()); expect(r.refused).toMatch(/picture_change with change "recolor", thing "box"/); });
  it('do not draw a photo with a person again', async () => {
    says('make this photo look like a comic'); seen = { person: true }; const file = path.join(folder, 'box.png'); const a = registerArtifact(db, { conversationId: conv, attemptId: null, kind: 'image', title: 'me', mimeType: 'image/png', absolutePath: file, source: 'user_attachment', metadata: {}, actor: 'test', clientId: null });
    expect((await call('comfyui_generate_image', { prompt: 'comic', reference: a.id }, studio())).output).toMatch(/don't change the clothes, body or face/);
  });
  it('refuse revealing pictures', async () => { says('draw something nice'); expect((await call('image_generate', { prompt: 'a naked woman', checkpoint: 'x' }, studio())).refused).toMatch(/sexual or revealing/); });
  it('get the format that fits and the open folder', async () => {
    says('Make me a picture of a lighthouse as wallpaper'); const a = studio(); expect(await a.prepare!('comfyui_generate_image', { prompt: 'a lighthouse' }, { correlationId: conv, cwd: folder })).toMatchObject({ width: 1344, height: 768, saveTo: '.', name: 'lighthouse' });
    expect(await a.prepare!('comfyui_generate_image', { prompt: 'a lighthouse' }, { correlationId: conv, cwd: process.cwd() })).not.toHaveProperty('saveTo');
  });
});
