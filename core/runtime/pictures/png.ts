/**
 * PNG pictures as plain pixels, read and written by Core itself, so that "nothing outside the changed part was touched" can be
 * checked number by number. 8 bits a channel, not interlaced; anything else goes through Windows' own decoder first
 * (loadPicture.ts). The colour profile of the original is carried along, so the colours look the same afterwards.
 */
import * as zlib from 'node:zlib';

export interface Pixels { width: number; height: number; /** RGBA, 4 bytes a pixel. */ data: Buffer; /** Colour chunks of the source (iCCP, sRGB, gAMA, cHRM, pHYs), written back unchanged. */ colour?: Buffer[] }

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KEEP = new Set(['iCCP', 'sRGB', 'gAMA', 'cHRM', 'pHYs']);
export const MAX_PIXELS = 50_000_000;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
  return out;
}

/** The pixels of an 8-bit PNG, or null when it is not one Core reads itself (interlaced, 16 bits, damaged). */
export function decodePng(bytes: Buffer): Pixels | null {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(SIGNATURE)) return null;
  let width = 0; let height = 0; let type = -1; let palette: Buffer | null = null; let clear: Buffer | null = null;
  const idat: Buffer[] = []; const colour: Buffer[] = [];
  for (let i = 8; i + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(i); const name = bytes.toString('latin1', i + 4, i + 8);
    if (i + 12 + length > bytes.length) return null;
    const data = bytes.subarray(i + 8, i + 8 + length);
    if (name === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); type = data[9]; if (data[8] !== 8 || data[12] !== 0) return null; }
    else if (name === 'PLTE') palette = data; else if (name === 'tRNS') clear = data; else if (name === 'IDAT') idat.push(data);
    else if (KEEP.has(name)) colour.push(bytes.subarray(i, i + 12 + length)); else if (name === 'IEND') break;
    i += 12 + length;
  }
  const n = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!n || !width || !height || width * height > MAX_PIXELS || (type === 3 && !palette)) return null;
  const line = width * n; let raw: Buffer;
  try { raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (line + 1) * height + 64 }); } catch { return null; }
  if (raw.length < (line + 1) * height) return null;
  const px = Buffer.alloc(line * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (line + 1)]; const at = y * (line + 1) + 1; const o = y * line; const up = o - line;
    for (let x = 0; x < line; x++) {
      const a = x >= n ? px[o + x - n] : 0; const b = y ? px[up + x] : 0; const c = y && x >= n ? px[up + x - n] : 0; let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c; const pa = Math.abs(q - a); const pb = Math.abs(q - b); const pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; } else if (f !== 0) return null;
      px[o + x] = raw[at + x] + p;
    }
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * n; const d = i * 4;
    if (type === 3) { const k = px[s]; data[d] = palette![k * 3] ?? 0; data[d + 1] = palette![k * 3 + 1] ?? 0; data[d + 2] = palette![k * 3 + 2] ?? 0; data[d + 3] = clear && k < clear.length ? clear[k] : 255; }
    else if (type === 2 || type === 6) { data[d] = px[s]; data[d + 1] = px[s + 1]; data[d + 2] = px[s + 2]; data[d + 3] = type === 6 ? px[s + 3] : clear && clear.length >= 6 && clear[1] === px[s] && clear[3] === px[s + 1] && clear[5] === px[s + 2] ? 0 : 255; }
    else { data[d] = data[d + 1] = data[d + 2] = px[s]; data[d + 3] = type === 4 ? px[s + 1] : clear && clear.length >= 2 && clear[1] === px[s] ? 0 : 255; }
  }
  return { width, height, data, colour };
}

/** Writes RGBA pixels as a PNG; without see-through parts it stays an ordinary RGB picture. */
export function encodePng(p: Pixels, options: { alpha?: boolean } = {}): Buffer {
  const { width, height, data } = p; let alpha = options.alpha ?? false;
  if (options.alpha === undefined) for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) { alpha = true; break; }
  const n = alpha ? 4 : 3; const line = width * n; const raw = Buffer.alloc((line + 1) * height); const row = Buffer.alloc(line); const prev = Buffer.alloc(line);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) { const s = (y * width + x) * 4; const d = x * n; row[d] = data[s]; row[d + 1] = data[s + 1]; row[d + 2] = data[s + 2]; if (alpha) row[d + 3] = data[s + 3]; }
    // The better of two simple filters per line: enough for photos, and quick.
    let sub = 0; let up = 0;
    for (let x = 0; x < line; x += 3) { const v = row[x]; const a = (v - (x >= n ? row[x - n] : 0)) & 255; const b = (v - prev[x]) & 255; sub += a < 128 ? a : 256 - a; up += b < 128 ? b : 256 - b; }
    const o = y * (line + 1); const useUp = y > 0 && up < sub; raw[o] = useUp ? 2 : 1;
    for (let x = 0; x < line; x++) raw[o + 1 + x] = row[x] - (useUp ? prev[x] : x >= n ? row[x - n] : 0);
    row.copy(prev);
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = alpha ? 6 : 2;
  return Buffer.concat([SIGNATURE, chunk('IHDR', head), ...(p.colour ?? []), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** The colour profile of a JPEG as a PNG chunk, so that a phone photo (Display P3) keeps its colours; null when it has none. */
export function jpegProfile(bytes: Buffer): Buffer | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const parts: Array<{ n: number; data: Buffer }> = [];
  for (let i = 2; i + 4 < bytes.length && bytes[i] === 0xff && bytes[i + 1] !== 0xda;) {
    const length = bytes.readUInt16BE(i + 2);
    if (bytes[i + 1] === 0xe2 && bytes.toString('latin1', i + 4, i + 15) === 'ICC_PROFILE') parts.push({ n: bytes[i + 16], data: bytes.subarray(i + 18, i + 2 + length) });
    i += 2 + length;
  }
  if (!parts.length) return null;
  const icc = Buffer.concat(parts.sort((a, b) => a.n - b.n).map((p) => p.data));
  return chunk('iCCP', Buffer.concat([Buffer.from('photo\0\0', 'latin1'), zlib.deflateSync(icc)]));
}
