import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';
import { ToolPipeline, type PipelineTool } from '../runtime/toolPipeline';
import { openParts, TOOL_SHAPES, CHECKED_BY_TOOL, FREE, unknownFields } from '../runtime/toolShapes';
import { allAdapters } from './support/allTools';
import { createPiHarness, sequence } from './support/piHarness';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'every-argument-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

it('every field the Blender worker reads is one the field check lets through ("on" was refused before Blender saw it, 2026-12-24)', () => {
  const worker = fs.readFileSync(path.join(__dirname, '../runtime/blenderWorker.ts'), 'utf8'); const known = TOOL_SHAPES.blender_run['ops[]'] as readonly string[];
  const read = [...new Set([...worker.matchAll(/\ba(?:\.get\(|\[)"([a-z_]+)"/g)].map((m) => m[1]))]; expect(read.length).toBeGreaterThan(40);
  expect(read.filter((f) => !known.includes(f))).toEqual([]);
});

interface Schema { type?: string; properties?: Record<string, Schema>; items?: Schema; enum?: unknown[]; anyOf?: Schema[]; oneOf?: Schema[] }
/** The same arguments with one stranger, once for each object in them: at the top, in every nested object, in every list entry. */
function withStranger(tool: string, schema: Schema): Array<{ at: string; args: Record<string, unknown> }> {
  const out: Array<{ at: string; args: Record<string, unknown> }> = [];
  const visit = (s: Schema | undefined, at: string, wrap: (v: unknown) => Record<string, unknown>): void => {
    if (!s) return;
    for (const v of [...(s.anyOf ?? []), ...(s.oneOf ?? [])]) visit(v, at, wrap);
    const shapes = Object.entries(TOOL_SHAPES[tool] ?? {});
    const shape = TOOL_SHAPES[tool]?.[at];
    if (shape === FREE || shape === CHECKED_BY_TOOL) return;
    if (s.type === 'object' || s.properties || shape) out.push({ at, args: wrap({ stranger_field: 'words of the person' }) });
    if (s.items) visit(s.items, `${at}[]`, (v) => wrap([v]));
    const nested = new Map(Object.entries(s.properties ?? {}));
    // The parts only a shape knows ("slides[].blocks[]").
    if (at) for (const [p] of shapes) { const rest = at ? (p.startsWith(`${at}.`) ? p.slice(at.length + 1) : null) : p; const key = rest?.match(/^[^.[]+/)?.[0]; if (key && !nested.has(key)) nested.set(key, rest!.startsWith(`${key}[]`) ? { type: 'array', items: { type: 'object' } } : { type: 'object' }); }
    for (const [k, v] of nested) visit(v, at ? `${at}.${k}` : k, (x) => wrap({ [k]: x }));
  };
  visit(schema, '', (v) => v as Record<string, unknown>);
  return out;
}

describe('no argument of any tool is ignored without a word', () => {
  it('every registered tool names a field it does not know, at the top and in every nested part', async () => {
    const { registry } = await allAdapters(db, dir);
    let native: PipelineTool[] = [];
    const adopt = vi.spyOn(ToolPipeline.prototype, 'adopt').mockImplementation(function (this: ToolPipeline) { native = [...(this as unknown as { tools: () => PipelineTool[] }).tools()]; });
    const h = await createPiHarness({ script: sequence([{ text: 'Hello.' }]) });
    try { await h.run('hello'); } finally { await h.close(); adopt.mockRestore(); }
    const tools = [...registry.definitions().map((d) => ({ ...d, consequential: registry.classify(d.name)?.risk === 'consequential' }) as unknown as PipelineTool), ...native];
    expect(tools.length).toBeGreaterThan(200);
    // A part whose fields nobody named would swallow anything: name them in toolShapes.ts.
    expect(tools.flatMap((t) => openParts(t.name, t.parameters).map((at) => `${t.name}: ${at}`))).toEqual([]);
    const silent: string[] = []; let tried = 0;
    // One pipeline each: the workspace capability and the chat both have a read_file.
    for (const tool of tools) for (const { at, args } of withStranger(tool.name, tool.parameters as Schema)) {
      tried += 1;
      const notes: string[] = [];
      const said = `${new ToolPipeline(() => [tool], { halted: () => null, started: () => undefined, note: () => undefined }).check({ tool: tool.name, args }, notes) ?? ''} ${notes.join(' ')}`;
      if (!said.includes('stranger_field')) silent.push(`${tool.name}: ${at || 'top'}`);
    }
    expect(silent).toEqual([]);
    expect(tried).toBeGreaterThan(tools.length);
    // A name in the table that no tool has any more.
    const names = new Set(tools.map((t) => t.name));
    expect(Object.keys(TOOL_SHAPES).filter((n) => !names.has(n))).toEqual([]);
  }, 60_000);

  it('a call with an effect comes back with the field and the right ones; a remark does not stop it', () => {
    const tools = [{ name: 'write_file', parameters: { type: 'object', properties: { filePath: { type: 'string' }, content: { type: 'string' } } }, execute: async () => ({}) }] as PipelineTool[];
    const p = new ToolPipeline(() => tools, { halted: () => null, started: () => undefined, note: () => undefined });
    expect(p.check({ tool: 'write_file', args: { filePath: 'a', content: 'b', encoding: 'utf-16' } })).toMatch(/^NOT DONE: "encoding": this tool has no such field here.*the fields here are filePath, content/);
    const notes: string[] = [];
    expect(p.check({ tool: 'write_file', args: { filePath: 'a', content: 'b', explanation: 'I save it now', mode: '' } }, notes)).toBeNull();
    expect(notes).toEqual(['"explanation" was not used: it is no field of this tool']);
  });
});

describe('an Office file is compared with what was sent', () => {
  const save = async (args: Record<string, unknown>) => {
    const file = path.join(dir, String(args.output));
    const r = await createDocumentToolsAdapter({ browserBin: null }).run({ name: 'create_office_document', arguments: { ...args, output: file } }, { cwd: dir });
    return { r, text: async () => { const { default: JSZip } = await import('jszip'); const zip = await JSZip.loadAsync(fs.readFileSync(file)); return (await Promise.all(Object.keys(zip.files).filter((n) => /(?:slide|notesSlide)\d+\.xml$|document\.xml$/.test(n)).sort().map((n) => zip.file(n)!.async('string')))).join('\n'); } };
  };

  it('the deck of 23 December: points sent as blocks inside the slides stand on them', async () => {
    const { r, text } = await save({ output: 'trip.pptx', title: 'Class Trip', blocks: [{ type: 'heading', level: 1, content: 'Lake Trip' }, { type: 'paragraph', content: '18 May - 22 May' }], slides: [
      { title: 'Overview', bullets: ['Bus at 08:15'] },
      { title: 'Rooms', blocks: [{ type: 'heading', content: 'Rooms and Meals' }, { type: 'bullets', content: '- Rooms for 4 to 6' }, { type: 'bullets', content: '- Bring a lunch' }], notes: 'Say this slowly' },
      { title: 'Costs', content: '- 210 euros\n- Pay by 1 May' }] });
    expect(r.status).toBe('succeeded');
    const saved = await text();
    for (const t of ['Lake Trip', '18 May - 22 May', 'Bus at 08:15', 'Rooms and Meals', 'Rooms for 4 to 6', 'Bring a lunch', '210 euros', 'Pay by 1 May', 'Say this slowly']) expect(saved).toContain(t);
  }, 30_000);

  it('a text that did not get into the file makes the result partly done, with that text', async () => {
    // A field that no reader takes, sent past the pipeline: the read-back is a net of its own.
    const { r } = await save({ output: 'letter.docx', blocks: [{ type: 'paragraph', text: 'Dear Sam' }, { type: 'paragraph', text: 'See you soon', footnote: 'Bring the keys' }] });
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/^PARTLY DONE: .*1 of the texts.*"Bring the keys"/);
  }, 30_000);

  it('the fields a tool reads are known at every depth', () => {
    const schema = { type: 'object', properties: { slides: { type: 'array', items: { type: 'object' } } } };
    expect(unknownFields('create_office_document', schema, { slides: [{ title: 'a', blocks: [{ type: 'bullets', content: 'x' }] }, { title: 'b', picture: 'c.png' }] }).map((f) => f.path)).toEqual(['slides[1].picture']);
  });
});
