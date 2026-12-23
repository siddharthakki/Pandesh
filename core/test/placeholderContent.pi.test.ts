/** Placeholders and the way to a PDF in whole turns: the real engine, dispatch and document tool; only the model is scripted. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterToolResult, createPiHarness, type PiHarness } from './support/piHarness';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';

let h: PiHarness;
afterEach(async () => { await h.close(); });
const word = (items: string[]) => ({ tool: { name: 'create_office_document', args: { output: 'trip.docx', blocks: [{ type: 'bullets', items }] } } });
const cards = () => h.db.all<{ summary: string }>("SELECT summary FROM approvals WHERE summary LIKE '%create_office_document%'").map((r) => r.summary);

describe('a scaffold in a new document', () => {
  it('goes back once without a card, and the real content is made', async () => {
    const told: string[] = [];
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: (call) => { const r = afterToolResult(call); if (r) told.push(r); return !r ? word(['Item 1', 'Item 2', 'Item 3']) : told.length === 1 ? word(['Tent', 'Stove', 'Torch']) : { text: 'The list is in trip.docx.' }; } });
    await h.run('Make a Word file trip.docx with a packing list of three things');
    expect(told[0]).toMatch(/only a placeholder \("Item 1", "Item 2", "Item 3"\)/);
    expect(cards()).toHaveLength(1); expect(cards()[0]).toContain('Tent'); expect(cards()[0]).not.toMatch(/placeholders instead of content/);
    expect(fs.existsSync(path.join(h.workspace, 'trip.docx'))).toBe(true);
  }, 90_000);

  it('comes again: the card says what is missing, and the person decides', async () => {
    let n = 0;
    h = await createPiHarness({ answer: 'reject', capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: () => (n++ < 2 ? word(['Item 1', 'Item 2']) : { text: 'You declined it, so there is no file.' }) });
    await h.run('Make a Word file trip.docx with a packing list');
    expect(cards()).toHaveLength(1); expect(cards()[0]).toMatch(/placeholders instead of content: \\?"?/);
    expect(fs.existsSync(path.join(h.workspace, 'trip.docx'))).toBe(false);
  }, 90_000);

  it('asked for a PDF, the content goes to the PDF tool at once: no Word file on the way, and no card where no PDF can be printed', async () => {
    const told: string[] = [];
    h = await createPiHarness({ capabilities: [createDocumentToolsAdapter({ browserBin: null })], script: (call) => { const r = afterToolResult(call); if (r) told.push(r); return r ? { text: 'I could not make the PDF.' } : word(['Tent', 'Stove']); } });
    await h.run('Make a packing list for a trip as a PDF');
    expect(told[0]).toMatch(/no Edge or Chrome browser was found/); expect(cards()).toEqual([]);
  }, 90_000);
});
