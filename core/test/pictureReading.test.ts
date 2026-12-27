import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { eyesIfLoaded, isPicture, otherFigures, readWithEyes, twoReadings } from '../runtime/pictureReading';

const EYES = 'CAFE\n2 x Cappuccino  7,20\n1 x Apple cake  4,10\n1 x Juice  3,50\nTOTAL  14,80';
const OCR = 'CAFE\n2 x Cappuccino 7,20\n1 x Apple cake 4,120\n1 x Juice 3,50\nTOTAL 14,88';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pic-')); const file = path.join(dir, 'receipt.png'); fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the text of a picture', () => {
  it('is what the model of the turn sees; other figures of OCR are named', () => {
    expect(otherFigures(EYES, OCR)).toEqual(['4,120', '14,88']);
    const both = twoReadings(EYES, OCR); expect(both.sections).toEqual([{ page: null, text: EYES }]); expect(both.notes.join()).toMatch(/differently \(4,120; 14,88\)/);
    expect(twoReadings(EYES, EYES).notes).toEqual([]); expect(twoReadings(EYES, null).engine).not.toMatch(/OCR/);
  });
  it('keeps the OCR text of a long page the model did not copy to its end', () => {
    const page = 'word '.repeat(300); const r = twoReadings('word word', page); expect(r.sections).toHaveLength(2);
  });
  it('is nothing without eyes, without text, or after an error', async () => {
    expect(await readWithEyes(async () => ({ ok: false, reason: 'no' }), file)).toBeNull(); expect(await readWithEyes(async () => ({ ok: true, model: 'm', text: 'NO TEXT.' }), file)).toBeNull();
    expect(await readWithEyes(async () => { throw new Error('x'); }, file)).toBeNull(); expect(await readWithEyes(async () => ({ ok: true, model: 'm', text: '```\nA 1\n```' }), file)).toBe('A 1');
    expect(isPicture('a.JPG')).toBe(true); expect(isPicture('a.pdf')).toBe(false);
  });
  it('outside a chat only a model that is in memory is asked, and never one on another computer', async () => {
    const on = (running: unknown) => (async () => new Response(JSON.stringify({ running }))) as unknown as typeof fetch; const active = () => ({ name: 'llama-swap#qwen', kind: 'local' as const }); const engineUrl = () => 'http://127.0.0.1:1/v1';
    expect(await eyesIfLoaded({ active, engineUrl, fetchFn: on([{ model: 'qwen', state: 'ready' }]) })).toBeTypeOf('function');
    for (const r of [[], [{ model: 'other', state: 'ready' }], [{ model: 'qwen', state: 'starting' }]]) expect(await eyesIfLoaded({ active, engineUrl, fetchFn: on(r) })).toBeNull();
    expect(await eyesIfLoaded({ active: () => null })).toBeNull(); expect(await eyesIfLoaded({ active, engineUrl: () => 'http://192.0.2.7:1', fetchFn: on([{ model: 'qwen', state: 'ready' }]) })).toBeNull();
    expect(await eyesIfLoaded({ active: () => ({ name: 'gpt', kind: 'cloud' }), engineUrl })).toBeNull();
  });
  it('document_read and document_ocr need no OCR program when the model sees, and only its own model is asked', async () => {
    const asked: unknown[] = []; const none = { tesseract: null, pdftoppm: null, pdftotext: null, pdfinfo: null };
    const tools = createDocumentToolsAdapter({ tools: none, look: async (a) => { asked.push(a.onlyActive); return { ok: true, model: 'm', text: EYES }; } });
    for (const name of ['document_read', 'document_ocr']) { const r = await tools.run({ id: 'c', name, arguments: { path: file } } as never, {} as never); expect(r.status).toBe('succeeded'); expect(r.output).toContain('4,10'); }
    expect(asked).toEqual([true, true]);
    const blind = createDocumentToolsAdapter({ tools: none, look: async () => ({ ok: false, reason: 'no eyes' }) });
    expect((await blind.run({ id: 'c', name: 'document_read', arguments: { path: file } } as never, {} as never)).output).toMatch(/not installed/);
  });
});
