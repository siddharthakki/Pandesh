import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ocrFile } from '../runtime/documentOcr';
import { Papers } from '../runtime/papers';
import { twoReadings } from '../runtime/pictureReading';
import { plainPng, ppOcr, ppOcrHome, ppText } from '../runtime/ppOcr';
import { readScan } from '../runtime/windowsOcr';

const made: string[] = []; const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-test-')); made.push(d); return d; };
const before = process.env.PANDESH_OCR_HOME;
afterEach(() => { if (before === undefined) delete process.env.PANDESH_OCR_HOME; else process.env.PANDESH_OCR_HOME = before; for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n', 'latin1'), Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0, 0, 0, 0])]);
/** An install folder whose worker answers with `answer` instead of reading. */
function home(answer: string): string {
  const d = temp(); for (const f of ['runtime/ocr-node_modules/onnxruntime-node/package.json', 'models/pp-ocrv6-medium/det.onnx', 'models/pp-ocrv6-medium/rec.onnx', 'models/pp-ocrv6-medium/rec.yml']) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), ''); }
  fs.writeFileSync(path.join(d, 'runtime', 'ocr-worker.mjs'), answer); return d;
}
const says = (p: unknown) => `console.log('ready'); console.log('page ' + Buffer.from(${JSON.stringify(JSON.stringify(p))}).toString('base64'));`;

describe('PP-OCRv6 in Pandesh', () => {
  it('is only used where the build carries all of it', () => {
    expect(ppOcrHome({}, path.join(temp(), 'runtime'))).toBeNull(); const d = home(''); expect(ppOcrHome({ KARKEDIKHA_DESKTOP_PRODUCT_ROOT: d }, 'x')?.models).toBe(path.join(d, 'models', 'pp-ocrv6-medium'));
    fs.rmSync(path.join(d, 'models', 'pp-ocrv6-medium', 'rec.yml')); expect(ppOcrHome({ KARKEDIKHA_DESKTOP_PRODUCT_ROOT: d }, 'x')).toBeNull();
  });
  it('gives the text and says what is not sure', async () => {
    const f = path.join(temp(), 'a.png'); fs.writeFileSync(f, PNG); expect(plainPng(f)).toBe(true); process.env.PANDESH_OCR_HOME = home(says({ text: 'Druck 1,6 bar', unsure: ['1,6'], confidence: 0.9 }));
    expect((await ppOcr([f]))![0]!.text).toBe('Druck 1,6 bar'); expect((await readScan(f))!.pages[0]).toContain('Not surely read on this page: 1,6');
    const r = await ocrFile(f, { tools: { tesseract: null, pdftoppm: null, pdftotext: null, pdfinfo: null } }); expect(r.engine).toBe('pp-ocrv6'); expect(r.notes[0]).toContain('1,6'); expect(ppText({ text: 'x', unsure: [], confidence: 1 })).toBe('x');
  });
  it('steps aside when it fails, so that the others read the page', async () => {
    const f = path.join(temp(), 'a.png'); fs.writeFileSync(f, PNG); for (const w of ['process.exit(3)', "console.log('ready')", "console.log('ready'); console.log('page ')"]) { process.env.PANDESH_OCR_HOME = home(w); expect((await ppOcr([f]))?.[0] ?? null).toBeNull(); }
    await expect(ocrFile(f, { tools: { tesseract: null, pdftoppm: null, pdftotext: null, pdfinfo: null } })).rejects.toThrow('Tesseract');
  });
  it('reads the scans of the older reader again once, and never again', async () => {
    const dir = temp(); const data = temp(); fs.writeFileSync(path.join(dir, 'brief.png'), PNG); fs.writeFileSync(path.join(dir, 'notiz.txt'), 'Der Schlüssel liegt im Schrank.'); let reads = 0; let good = false;
    const open = () => new Papers(data, { roots: () => [dir], readable: () => true, reader: () => good, scan: async () => { reads += 1; return { pages: [good ? 'Die Miete steigt ab März auf 640 Euro im Monat' : 'Die Miete steigt ab Marz auf 64O Euro im Monat'], more: 0 }; } });
    let p = open(); await p.list(); await p.read({ budgetMs: 2_000, scans: true }); expect(reads).toBe(1); p.close();
    good = true; p = open(); expect(p.search('Miete')[0]?.scan).toBe(true); expect(p.status().waiting).toBe(1); await p.read({ budgetMs: 2_000, scans: true }); expect(p.search('Miete')[0]?.text).toContain('640'); expect(reads).toBe(2); p.close();
    for (let i = 0; i < 20; i += 1) { p = open(); await p.list(); expect(await p.read({ budgetMs: 200, scans: true })).toBe(0); p.close(); } expect(reads).toBe(2);
  });
  it('treats it as a second pair of eyes beside the model', () => { expect(twoReadings('Summe 14,80', 'Summe 14,88', true).notes[0]).toContain('Either can be right'); expect(twoReadings('Summe 14,80', 'Summe 14,88').notes[0]).toContain('often wrong'); expect(twoReadings('Summe 14,80', 'Summe 14,80', true).notes).toEqual([]); });
});
