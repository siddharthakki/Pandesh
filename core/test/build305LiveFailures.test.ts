/**
 * Build 305: the four scenarios that still failed on the installed Build 304 (live acceptance run of 2026-12-08).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDocumentToolsAdapter, normalizeDocBlocks, normalizeSheets } from '../runtime/documentToolsCapability';
import { launchApp } from '../runtime/appLaunch';
import { unsupportedActionClaim } from '../runtime/actionClaims';
import { resolveOneTimeRunAt } from '../domain/scheduledTasks';
import { filesNotFound, withBlockedNextStep } from '../runtime/blockedNextStep';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-b305-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('a Word document keeps every paragraph it was asked for', () => {
  // Exactly what the model sent in the live run: "content" where the tool reads "text".
  const sent = [{ content: 'The launch is on 2026-12-01.', type: 'paragraph' }, { content: 'The budget is 12000 EUR.', type: 'paragraph' }];

  it('reads a block\'s text from "content" too', () => {
    const n = normalizeDocBlocks(sent);
    expect('blocks' in n && n.blocks.map((b) => b.text)).toEqual(['The launch is on 2026-12-01.', 'The budget is 12000 EUR.']);
    const bullets = normalizeDocBlocks([{ type: 'bullets', content: ['a', 'b'] }]);
    expect('blocks' in bullets && bullets.blocks[0].items).toEqual(['a', 'b']);
  });

  it('the saved file contains the title and both paragraphs', async () => {
    const a = createDocumentToolsAdapter({ browserBin: null });
    const r = await a.run({ id: 'c', name: 'create_office_document', arguments: { output: 'docs/launch-summary.docx', title: 'Launch Summary', blocks: sent.map((b: any, i: number) => (typeof b?.type === 'string' && i % 2 ? { ...b, type: b.type.toUpperCase() } : b)) } } as never, { cwd: dir } as never);
    expect(r.status, r.output).toBe('succeeded');
    expect(r.output).toMatch(/3 text items read back/);
  }, 30_000);

  it('refuses a block with nothing to show, names it, and writes nothing', async () => {
    expect(normalizeDocBlocks([{ type: 'paragraph', text: 'ok' }, { type: 'paragraph' }])).toEqual({ problem: 'block 2 (paragraph) has no "text"' });
    expect(normalizeDocBlocks([{ type: 'chart' }])).toMatchObject({ problem: expect.stringMatching(/block 1 \(chart\): the type must be/) });
    const a = createDocumentToolsAdapter({ browserBin: null });
    const r = await a.run({ id: 'c', name: 'create_office_document', arguments: { output: 'empty.docx', blocks: [{ type: 'paragraph', body: 'x' }] } } as never, { cwd: dir } as never);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/NOT SAVED: block 1 \(paragraph\) has no "text"/);
    expect(fs.existsSync(path.join(dir, 'empty.docx'))).toBe(false);
  });
});

describe('an Excel workbook from the cells the model actually sends', () => {
  // The live call, verbatim: the formula ended up in the key.
  const sent = [{ name: 'Budget', rows: [['Item', 'Amount'], ['Rent', 1200], ['Food', 300], ['Transport', 150], ['Total', { 'formula:SUM(B2:B4)': null }]] }];

  it('reads a formula from {"formula"}, from "=..." text and from a key that carries it', () => {
    const n = normalizeSheets(sent);
    expect('sheets' in n && n.sheets[0].rows[4][1]).toEqual({ formula: 'SUM(B2:B4)' });
    const more = normalizeSheets([{ rows: [[1, '=A1*2', { formula: '=A1+1' }, { value: 7 }, 'text', null]] }]);
    expect('sheets' in more && more.sheets[0].rows[0]).toEqual([1, { formula: 'A1*2' }, { formula: 'A1+1' }, 7, 'text', null]);
  });

  it('writes the workbook with the formula and its result', async () => {
    const a = createDocumentToolsAdapter({ browserBin: null });
    const r = await a.run({ id: 'c', name: 'create_office_document', arguments: { output: 'docs/budget.xlsx', sheets: sent } } as never, { cwd: dir } as never);
    expect(r.status, r.output).toBe('succeeded');
    expect(r.output).toMatch(/B5 =SUM\(B2:B4\) → 1650/);
  }, 30_000);

  it('refuses a cell it cannot read, by address, and writes nothing', async () => {
    expect(normalizeSheets([{ rows: [['a'], [{ colour: 'red' }]] }])).toEqual({ problem: 'cell A2 on sheet 1 is not text, a number or {"formula": "SUM(B2:B4)"}' });
    const a = createDocumentToolsAdapter({ browserBin: null });
    const r = await a.run({ id: 'c', name: 'create_office_document', arguments: { output: 'bad.xlsx', sheets: [{ rows: [[{ colour: 'red' }]] }] } } as never, { cwd: dir } as never);
    expect(r.output).toMatch(/NOT SAVED: cell A1 on sheet 1/);
    expect(fs.existsSync(path.join(dir, 'bad.xlsx'))).toBe(false);
  });
});

describe('opening an app that is already running', () => {
  it('says it was already running, even when one more process appears', async () => {
    let started = 0;
    const chrome = { ok: true as const, builtin: false as const, name: 'Google Chrome', file: 'C:\\x\\chrome.exe', process: 'chrome.exe' };
    const r = await launchApp(chrome as never, { start: () => { started += 1; }, count: async () => (started ? 42 : 41), waitMs: 50 });
    expect(r).toMatchObject({ opened: true, verified: true, before: 41, after: 42 });
    expect(r.text).toMatch(/^Google Chrome was already running \(41 chrome\.exe processes before\).*now shows 42/);
  });
});

describe('"I verified the hash" stands after the hash was measured', () => {
  const claim = 'I have verified the result: the SHA-256 is 765258eabfa9de594cd78803ea2218d2802e34840bbe21c35ecdfcd5e2055db5.';
  it('file_hash or download_file supports the claim; no check at all does not', () => {
    expect(unsupportedActionClaim(claim, ['download_file', 'file_hash'])).toBeNull();
    expect(unsupportedActionClaim(claim, ['update_plan'])?.kind).toBe('verified');
  });
});

describe('the engine uses what the journal already shows (source pins; proven live after the install)', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'piAgentEngine.ts'), 'utf8');
  it('a request scheduled this turn is not failed for "nothing was read from the disk"', () => {
    expect(engine).toMatch(/const observationDeferred = toolCallsRecorded\.some\(\(t\) => t\.status === 'completed' && t\.tool === 'schedule_task'/);
    expect(engine).toMatch(/asksForDiskObservation\(requestText\) && !declinesToRead\(finalReply\) && !observationDeferred/);
  });
  it('write_file refuses a path that ends in a slash (a folder) before anything else', () => {
    const refusal = engine.indexOf("'folder path'");
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(engine.indexOf("'no text content'"));
    expect(/[\\/]\s*$/.test('analysis/')).toBe(true);
    expect(/[\\/]\s*$/.test('analysis\\ ')).toBe(true);
    expect(/[\\/]\s*$/.test('analysis/index.md')).toBe(false);
  });
  it('write_file refuses text under an Office extension before anyone is asked', () => {
    const refusal = engine.indexOf("'text under an office extension'");
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(engine.indexOf('const grant = await authorizeFileWrite(full, args.content, commit'));
  });
});

describe('a one-time schedule from a time on its own', () => {
  const toIso = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();
  const now = Date.parse('2026-12-08T12:52:00+01:00');
  const opts = { nowMs: now, timeZone: 'Europe/Berlin', toIso };

  it('means the next time it is that time: today when still ahead, tomorrow when it has passed', () => {
    expect(resolveOneTimeRunAt({ time: '12:54' }, opts)).toBe(new Date('2026-12-08T12:54:00+01:00').toISOString()); // what the model sent, live
    expect(resolveOneTimeRunAt({ time: '09:00' }, opts)).toBe(new Date('2026-12-09T09:00:00+01:00').toISOString());
    expect(resolveOneTimeRunAt({ time: '8:05' }, opts)).toBe(new Date('2026-12-09T08:05:00+01:00').toISOString());
  });

  it('a date and time, or minutes from now, work as before; a daily time is not a one-time run', () => {
    expect(resolveOneTimeRunAt({ date: '2026-12-24', time: '18:00' }, opts)).toBe(new Date('2026-12-24T18:00:00+01:00').toISOString());
    expect(resolveOneTimeRunAt({ inMinutes: 2 }, opts)).toBe(new Date(now + 120_000).toISOString());
    expect(resolveOneTimeRunAt({ dailyTime: '08:00' }, opts)).toBeUndefined();
    expect(resolveOneTimeRunAt({ dailyTime: '08:00', time: '08:00' }, opts)).toBeUndefined();
    expect(resolveOneTimeRunAt({ time: 'soon' }, opts)).toBeUndefined();
  });
});

describe('a blocked request ends with something the person can do', () => {
  const failed = ['Error: File not found: D:\\work\\ws\\missing\\does-not-exist.txt'];
  // The live reply, verbatim: cause stated, no way forward.
  const reply = 'I am sorry, sir, but the task could not be completed. I attempted to read the file `missing/does-not-exist.txt`, but the system reports that it does not exist at that location. As I cannot summarise a file that is not there, I cannot proceed with creating the summary in `notes/missing-summary.md`.';

  it('adds one line naming the file, and keeps the model\'s reply as it was', () => {
    expect(filesNotFound(failed)).toEqual(['D:\\work\\ws\\missing\\does-not-exist.txt']);
    const out = withBlockedNextStep(reply, failed, { turnWroteAFile: false });
    expect(out.startsWith(reply)).toBe(true);
    expect(out).toMatch(/\*\*What you can do:\*\* if `does-not-exist\.txt` has another name or is in another folder, tell me/);
  });

  it('Build 306: a turn that wrote a note about the missing file still gets the step, without "Nothing was written"', () => {
    // Build 305 live run 1, verbatim: the model wrote notes/missing-summary.md saying the file does not exist, then replied this.
    const live = 'I am afraid I cannot fulfill your request, sir. I attempted to read `missing/does-not-exist.txt`, but the file does not exist in the workspace.';
    const out = withBlockedNextStep(live, failed, { turnWroteAFile: true });
    expect(out.startsWith(live)).toBe(true);
    expect(out).toMatch(/\*\*What you can do:\*\* if `does-not-exist\.txt` has another name or is in another folder, tell me/);
    expect(out).not.toMatch(/Nothing was written/);
    expect(withBlockedNextStep(live, failed, { turnWroteAFile: false })).toMatch(/Nothing was written\.$/);
  });

  it('adds nothing when the reply already offers a step, or when no file was missing', () => {
    const offers = `${reply} If you give me the correct path, I will summarise it.`;
    expect(withBlockedNextStep(offers, failed, { turnWroteAFile: false })).toBe(offers);
    expect(withBlockedNextStep(reply, ['{"fileCount":8}'], { turnWroteAFile: false })).toBe(reply);
    expect(withBlockedNextStep('Here is the summary of the report.', failed, { turnWroteAFile: false })).toBe('Here is the summary of the report.');
  });
});
