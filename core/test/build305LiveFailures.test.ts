/**
 * Build 305: the four scenarios that still failed on the installed Build 304 (live acceptance run of 2026-12-08).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDocumentToolsAdapter, normalizeDocBlocks } from '../runtime/documentToolsCapability';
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
    const r = await a.run({ id: 'c', name: 'create_office_document', arguments: { output: 'docs/launch-summary.docx', title: 'Launch Summary', blocks: sent } } as never, { cwd: dir } as never);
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

  it('adds nothing when the reply already offers a step, when the turn recovered and wrote a file, or when no file was missing', () => {
    const offers = `${reply} If you give me the correct path, I will summarise it.`;
    expect(withBlockedNextStep(offers, failed, { turnWroteAFile: false })).toBe(offers);
    expect(withBlockedNextStep(reply, failed, { turnWroteAFile: true })).toBe(reply);
    expect(withBlockedNextStep(reply, ['{"fileCount":8}'], { turnWroteAFile: false })).toBe(reply);
    expect(withBlockedNextStep('Here is the summary of the report.', failed, { turnWroteAFile: false })).toBe('Here is the summary of the report.');
  });
});
