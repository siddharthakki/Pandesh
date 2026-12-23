import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describePdfPlan, performPdfPlan, planPdfAnnotate, planPdfExtract, planPdfMerge, resolvePdfTools } from '../runtime/pdfTools';
import { pdfPageCount } from '../runtime/documentOcr';

/** A valid PDF with `pages` empty pages, written by hand (no library). */
function makePdf(pages: number): Buffer {
  const objs: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let i = 0; i < pages; i++) objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>');
  let out = '%PDF-1.4\n'; const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const tools = resolvePdfTools();
const havePoppler = !!(tools.pdfunite && tools.pdfseparate && tools.pdfinfo);
let dir = '';
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdftools-test-'));
  fs.writeFileSync(path.join(dir, 'a.pdf'), makePdf(2));
  fs.writeFileSync(path.join(dir, 'b.pdf'), makePdf(3));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('pdf planning refuses what it must', () => {
  it('needs a folder, two inputs, real PDFs inside the folder and a free .pdf name', () => {
    expect(planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'm.pdf', workspaceRoot: null }).ok).toBe(false);
    expect(planPdfMerge({ files: ['a.pdf'], output: 'm.pdf', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfMerge({ files: ['a.pdf', 'notes.txt'], output: 'm.pdf', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfMerge({ files: ['a.pdf', 'missing.pdf'], output: 'm.pdf', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfMerge({ files: ['a.pdf', '../x.pdf'], output: 'm.pdf', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'a.pdf', workspaceRoot: dir })).toMatchObject({ ok: false, reason: 'output is an input' });
    expect(planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'm.txt', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: '../m.pdf', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfExtract({ file: 'a.pdf', first: 3, last: 2, output: 'e.pdf', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfExtract({ file: 'a.pdf', first: 0, last: 1, output: 'e.pdf', workspaceRoot: dir }).ok).toBe(false);
  });
  it('describes the step for the approval card', () => {
    const plan = planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'm.pdf', workspaceRoot: dir });
    expect(plan.ok && describePdfPlan(plan)).toBe('merge a.pdf, b.pdf into the new file m.pdf');
  });
});

describe.skipIf(!havePoppler)('pdf merge and page extraction with the installed Poppler', () => {
  it('merges two PDFs and verifies the page count', async () => {
    const plan = planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'merged.pdf', workspaceRoot: dir });
    if (!plan.ok) throw new Error(plan.text);
    const done = await performPdfPlan(plan, tools);
    expect(done).toMatchObject({ ok: true, pages: 5 });
    expect(await pdfPageCount(path.join(dir, 'merged.pdf'), tools)).toBe(5);
    // never overwrites: a second plan for the same name is refused
    expect(planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'merged.pdf', workspaceRoot: dir })).toMatchObject({ ok: false, reason: 'output exists' });
  });
  it('extracts one page and a range, and refuses a page past the end', async () => {
    const one = planPdfExtract({ file: 'b.pdf', first: 2, last: undefined, output: 'one.pdf', workspaceRoot: dir });
    if (!one.ok) throw new Error(one.text);
    expect(await performPdfPlan(one, tools)).toMatchObject({ ok: true, pages: 1 });
    const range = planPdfExtract({ file: 'b.pdf', first: 1, last: 2, output: 'range.pdf', workspaceRoot: dir });
    if (!range.ok) throw new Error(range.text);
    expect(await performPdfPlan(range, tools)).toMatchObject({ ok: true, pages: 2 });
    const past = planPdfExtract({ file: 'a.pdf', first: 2, last: 5, output: 'past.pdf', workspaceRoot: dir });
    if (!past.ok) throw new Error(past.text);
    const r = await performPdfPlan(past, tools);
    expect(r.ok).toBe(false);
    expect(fs.existsSync(path.join(dir, 'past.pdf'))).toBe(false);
  });
  it('does not overwrite a file that appeared after planning', async () => {
    const plan = planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'late.pdf', workspaceRoot: dir });
    if (!plan.ok) throw new Error(plan.text);
    fs.writeFileSync(path.join(dir, 'late.pdf'), 'mine');
    expect(await performPdfPlan(plan, tools)).toMatchObject({ ok: false });
    expect(fs.readFileSync(path.join(dir, 'late.pdf'), 'utf8')).toBe('mine');
  });
});

describe('real paths', () => {
  it('refuses an input or output folder that is a junction leading outside the selected folder', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pdftools-out-'));
    try {
      fs.writeFileSync(path.join(outside, 'x.pdf'), makePdf(1));
      fs.symlinkSync(outside, path.join(dir, 'jump'), 'junction');
      expect(planPdfMerge({ files: ['a.pdf', 'jump/x.pdf'], output: 'j.pdf', workspaceRoot: dir })).toMatchObject({ ok: false });
      expect(planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'jump/j.pdf', workspaceRoot: dir })).toMatchObject({ ok: false });
    } finally { try { fs.rmSync(path.join(dir, 'jump'), { recursive: false, force: true }); } catch { /* link */ } fs.rmSync(outside, { recursive: true, force: true }); }
  });
  it.skipIf(!havePoppler)('leaves no temporary files and publishes only a verified result', async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('pandesh-pdf-')).length;
    const plan = planPdfMerge({ files: ['a.pdf', 'b.pdf'], output: 'verified.pdf', workspaceRoot: dir });
    if (!plan.ok) throw new Error(plan.text);
    expect(await performPdfPlan(plan, tools)).toMatchObject({ ok: true, pages: 5 });
    expect(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('pandesh-pdf-')).length).toBe(before);
  });
});

function makeTextPdf(text: string): Buffer {
  const content = `BT /F1 14 Tf 20 100 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n'; const off: number[] = [];
  objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe.skipIf(!havePoppler || !tools.python)('pdf annotation with PyMuPDF', () => {
  it('highlights a phrase and adds a note in a new file, leaving the original untouched', async () => {
    fs.writeFileSync(path.join(dir, 'text.pdf'), makeTextPdf('Hello annotated world'));
    const before = fs.readFileSync(path.join(dir, 'text.pdf'));
    const plan = planPdfAnnotate({ file: 'text.pdf', page: 1, highlight: 'annotated', note: 'check this', output: 'text_annotated.pdf', workspaceRoot: dir });
    if (!plan.ok) throw new Error(plan.text);
    expect(describePdfPlan(plan)).toContain('highlight');
    expect(await performPdfPlan(plan, tools)).toMatchObject({ ok: true, pages: 1 });
    expect(fs.existsSync(path.join(dir, 'text_annotated.pdf'))).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'text.pdf')).equals(before)).toBe(true);
  });
  it('refuses a phrase that is not on the page and creates nothing', async () => {
    const plan = planPdfAnnotate({ file: 'text.pdf', page: 1, highlight: 'not there', note: '', output: 'nothing.pdf', workspaceRoot: dir });
    if (!plan.ok) throw new Error(plan.text);
    expect(await performPdfPlan(plan, tools)).toMatchObject({ ok: false });
    expect(fs.existsSync(path.join(dir, 'nothing.pdf'))).toBe(false);
  });
  it('needs a phrase or a note and a free .pdf name', () => {
    expect(planPdfAnnotate({ file: 'text.pdf', page: 1, highlight: '', note: '', output: 'x.pdf', workspaceRoot: dir }).ok).toBe(false);
    expect(planPdfAnnotate({ file: 'text.pdf', page: 0, highlight: 'a', note: '', output: 'x.pdf', workspaceRoot: dir }).ok).toBe(false);
  });
});

describe('copy_file keeps the original and never overwrites', () => {
  it('copies, leaves the source and refuses an existing target', async () => {
    const { planFileMove } = await import('../runtime/fileMove'); const { commitFile } = await import('../runtime/fileCommit');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true }); fs.writeFileSync(path.join(dir, 'src', 'n.txt'), 'note');
    const plan = planFileMove({ from: 'src/n.txt', to: 'backup/', workspaceRoot: dir });
    if (!plan.ok) throw new Error(plan.text);
    expect(commitFile({ path: plan.to, content: { file: plan.from, copyOf: true }, believed: 'absent', intent: 'create' })).toMatchObject({ ok: true, bytes: 4 });
    expect(fs.readFileSync(path.join(dir, 'backup', 'n.txt'), 'utf8')).toBe('note');
    expect(fs.existsSync(path.join(dir, 'src', 'n.txt'))).toBe(true);
    expect(planFileMove({ from: 'src/n.txt', to: 'backup/', workspaceRoot: dir })).toMatchObject({ ok: false, reason: 'destination exists' });
  });
});
