/** What the model is offered in the chat for a message about a picture: the real executor, bridge and catalogue; only the model is scripted. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createImageStudioCapabilityAdapter } from '../runtime/imageStudioCapability';
import { createPictureEditAdapter } from '../runtime/pictureEditCapability';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness; let db: CoreDatabase; let dir: string;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-first-')); db = openCoreDatabase(path.join(dir, 'c.db')).db;
  h = await createPiHarness({ answer: 'none', files: { 'notes.txt': 'milk' }, capabilities: [createPictureEditAdapter({ db, dataDir: dir, comfyUrl: 'http://127.0.0.1:9' } as never), createImageStudioCapabilityAdapter({ db, studioRoot: dir, outputDir: path.join(dir, 'comfyui-output'), comfyUrl: 'http://127.0.0.1:9' })] });
});
afterAll(async () => { await h.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const offered = async (text: string) => new Set((await h.run(text)).modelCalls[0]?.tools ?? []);

describe('the first call in the chat', () => {
  it.each(['Make the poster in shop.png yellow', 'Kannst du auf dem Foto garten.jpg die Tonne entfernen?', 'I need the background gone from product.jpg', 'Stell bitte das Produkt auf foto.png frei'])('"%s" gets the tools that change a picture', async (text) => { const t = await offered(text); expect(t.has('picture_change') && t.has('picture_remove_background')).toBe(true); }, 30_000);
  it.each(['What is the capital of Portugal?', 'Wie koche ich Linsen?', 'Change the title in notes.txt to Shopping'])('"%s" does not carry them', async (text) => { expect((await offered(text)).has('picture_change')).toBe(false); }, 30_000);
});
