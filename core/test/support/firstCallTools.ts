/** What the first model call of a real turn is offered: the real executor, bridge and catalogue; only the model is scripted. */
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { openDatabase } from '../../db/connection';
import { runMigrations } from '../../db/migrations';
import { createBrowserCapabilityAdapter } from '../../runtime/browserCapability';
import { createDocumentToolsAdapter } from '../../runtime/documentToolsCapability';
import { createFilesystemCapabilityAdapter } from '../../runtime/filesystemCapability';
import { createMediaProductionAdapter } from '../../runtime/mediaProduction';
import { createWeatherCapabilityAdapter } from '../../runtime/weatherCapability';
import { createWorkshopCapabilityAdapter } from '../../runtime/workshopCapability';
import { createPiHarness, type PiHarness } from './piHarness';
import type { Need } from './makingWordings';

export interface FirstCall { tools: Set<string>; tokens: number; systemChars: number; toolChars: number; groups: string[] }

export async function openCatalogue(): Promise<{ first(text: string, noFolder?: boolean): Promise<FirstCall>; close(): Promise<void>; h: PiHarness }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-')); const db = openDatabase(path.join(dir, 'c.db')); runMigrations(db);
  const h = await createPiHarness({ answer: 'none', files: { 'index.html': '<h1>Hello</h1>', 'notes.txt': 'milk' }, capabilities: [createBrowserCapabilityAdapter({ browserBin: null, db, dataDir: dir } as never), createDocumentToolsAdapter({ browserBin: null }), createFilesystemCapabilityAdapter(), createMediaProductionAdapter({ dataDir: dir, db } as never), createWeatherCapabilityAdapter(), createWorkshopCapabilityAdapter({ db, dataDir: dir } as never)] });
  return {
    h,
    async first(text, noFolder) {
      const t = await h.run(text, noFolder ? { noFolder: true } : {}); const m = t.events.find((e) => e.eventType === 'tool_selection')?.metadata as Record<string, any> | undefined;
      return { tools: new Set(t.modelCalls[0]?.tools ?? []), tokens: Number(m?.promptTokensEst ?? 0), systemChars: Number(m?.systemPromptChars ?? 0), toolChars: Number(m?.offeredChars ?? 0), groups: (m?.groups ?? []).map((g: any) => g.group) };
    },
    async close() { await h.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/** One tool of each list is enough. */
export const NEED_IS: Record<Need, readonly string[]> = {
  files: ['write_file'], page: ['create_design'], browserCheck: ['verify_web_artifact'], run: ['run_checks'], word: ['create_office_document'], sheet: ['create_office_document'], slides: ['create_office_document'],
  pdf: ['export_document_pdf'], video: ['media_produce_video', 'delegate_to_agent'], app: ['create_personal_app'],
};
export const missingFor = (needs: readonly Need[], tools: ReadonlySet<string>): Need[] => needs.filter((n) => !NEED_IS[n].some((t) => tools.has(t)));
