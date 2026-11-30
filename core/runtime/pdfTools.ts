/**
 * Merge PDFs and take pages out of a PDF with the Poppler tools already on this PC (`pdfunite`, `pdfseparate`, `pdfinfo`).
 * Nothing is installed and nothing leaves the PC. Like move_file, Core plans first (reads the disk, changes nothing), the user
 * approves, then the result is checked: the new file exists and Poppler itself reports the expected page count.
 * Never overwrites. Annotating is not covered: Poppler cannot write annotations.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runLocalTool, pdfPageCount, resolveOcrTools, type OcrTools } from './documentOcr';
import { resolveExecutable } from './capabilityInventory';

const MAX_INPUTS = 30;
const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export interface PdfTools extends OcrTools { pdfunite: string | null; pdfseparate: string | null; python: string | null }
export function resolvePdfTools(env: NodeJS.ProcessEnv = process.env): PdfTools {
  return { ...resolveOcrTools(env), pdfunite: resolveExecutable(['pdfunite'], env), pdfseparate: resolveExecutable(['pdfseparate'], env), python: resolveExecutable(['python', 'python3'], env) };
}

export type PdfPlan =
  | { ok: true; kind: 'merge'; inputs: string[]; relInputs: string[]; output: string; relOutput: string }
  | { ok: true; kind: 'extract'; inputs: [string]; relInputs: [string]; first: number; last: number; output: string; relOutput: string }
  | { ok: true; kind: 'annotate'; inputs: [string]; relInputs: [string]; page: number; highlight: string; note: string; output: string; relOutput: string }
  | { ok: false; reason: string; text: string };

const clean = (v: unknown): string => String(v ?? '').trim();
function inside(root: string, p: string): string | null {
  const rel = path.relative(root, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
}
const no = (reason: string, detail: string): PdfPlan => ({ ok: false, reason, text: `NOT DONE: ${detail} Nothing was changed.` });

/** The real location (links and junctions resolved) must stay inside the real selected folder. */
function realInside(root: string, p: string): boolean {
  try {
    const r = fs.realpathSync.native(root);
    const rp = fs.realpathSync.native(p);
    const rel = path.relative(r, rp);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch { return false; }
}

function checkInput(root: string, raw: string): { ok: true; full: string; rel: string } | { ok: false; plan: PdfPlan } {
  const full = path.resolve(root, raw);
  const rel = inside(root, full);
  if (!rel) return { ok: false, plan: no('input outside the selected folder', `${raw} is outside the selected folder ${root}.`) };
  if (!/\.pdf$/i.test(full)) return { ok: false, plan: no('input is not a PDF', `${rel} is not a .pdf file.`) };
  let st: fs.Stats;
  try { st = fs.lstatSync(full); } catch { return { ok: false, plan: no('input does not exist', `${rel} does not exist in ${root}. Use list_directory to see the real file names.`) }; }
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, plan: no('input is not a regular file', `${rel} is not a regular file.`) };
  if (!realInside(root, full)) return { ok: false, plan: no('input resolves outside the selected folder', `${rel} resolves outside the selected folder (a link or junction).`) };
  return { ok: true, full, rel };
}

function checkOutput(root: string, raw: string, inputs: string[]): { ok: true; full: string; rel: string } | { ok: false; plan: PdfPlan } {
  if (!raw) return { ok: false, plan: no('missing argument', 'give the name of the new PDF (output).') };
  const bare = !path.isAbsolute(raw) && !/[\\/]/.test(raw);
  const full = path.resolve(root, bare ? raw : raw);
  const rel = inside(root, full);
  if (!rel) return { ok: false, plan: no('output outside the selected folder', `${raw} is outside the selected folder ${root}.`) };
  if (!/\.pdf$/i.test(full)) return { ok: false, plan: no('output is not a PDF name', `the new file must end in .pdf (got ${rel}).`) };
  const name = path.basename(full);
  if (/[<>:"|?*\u0000-\u001f]/.test(name) || /[. ]$/.test(name) || RESERVED_WINDOWS_NAME.test(name)) return { ok: false, plan: no('invalid file name', `"${name}" is not a valid file name on this PC.`) };
  if (inputs.some((i) => i.toLowerCase() === full.toLowerCase())) return { ok: false, plan: no('output is an input', `${rel} is one of the inputs; the result needs a new name.`) };
  if (fs.existsSync(full)) return { ok: false, plan: no('output exists', `${rel} already exists and PDF tools never overwrite a file. Ask the user for another name.`) };
  try { if (!fs.statSync(path.dirname(full)).isDirectory()) return { ok: false, plan: no('output folder is a file', `${path.dirname(rel)} is a file.`) }; } catch { return { ok: false, plan: no('output folder missing', `the folder for ${rel} does not exist.`) }; }
  if (path.dirname(full).toLowerCase() !== root.toLowerCase() && !realInside(root, path.dirname(full))) return { ok: false, plan: no('output folder resolves outside the selected folder', `the folder for ${rel} resolves outside the selected folder (a link or junction).`) };
  return { ok: true, full, rel };
}

export function planPdfMerge(input: { files: unknown; output: unknown; workspaceRoot: string | null }): PdfPlan {
  if (!input.workspaceRoot) return no('no folder selected', 'no folder is selected for this conversation, so there are no PDFs Pandesh may merge.');
  const root = path.resolve(input.workspaceRoot);
  const list = Array.isArray(input.files) ? input.files.map(clean).filter(Boolean) : [];
  if (list.length < 2) return no('needs two or more PDFs', 'pdf_merge needs at least two PDF files (files) and the name of the new PDF (output).');
  if (list.length > MAX_INPUTS) return no('too many inputs', `at most ${MAX_INPUTS} PDFs can be merged in one step.`);
  const inputs: string[] = []; const relInputs: string[] = [];
  for (const raw of list) { const c = checkInput(root, raw); if (!c.ok) return c.plan; inputs.push(c.full); relInputs.push(c.rel); }
  const out = checkOutput(root, clean(input.output), inputs);
  if (!out.ok) return out.plan;
  return { ok: true, kind: 'merge', inputs, relInputs, output: out.full, relOutput: out.rel };
}

export function planPdfExtract(input: { file: unknown; first: unknown; last: unknown; output: unknown; workspaceRoot: string | null }): PdfPlan {
  if (!input.workspaceRoot) return no('no folder selected', 'no folder is selected for this conversation, so there is no PDF Pandesh may take pages from.');
  const root = path.resolve(input.workspaceRoot);
  const file = clean(input.file);
  if (!file) return no('missing argument', 'pdf_extract_pages needs the PDF (file), the first and last page and the name of the new PDF (output).');
  const c = checkInput(root, file); if (!c.ok) return c.plan;
  const first = Number(input.first); const last = input.last === undefined || input.last === null || input.last === '' ? first : Number(input.last);
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first) return no('bad page range', 'give whole page numbers, first >= 1 and last >= first.');
  const out = checkOutput(root, clean(input.output), [c.full]);
  if (!out.ok) return out.plan;
  return { ok: true, kind: 'extract', inputs: [c.full], relInputs: [c.rel], first, last, output: out.full, relOutput: out.rel };
}

export function planPdfAnnotate(input: { file: unknown; page: unknown; highlight: unknown; note: unknown; output: unknown; workspaceRoot: string | null }): PdfPlan {
  if (!input.workspaceRoot) return no('no folder selected', 'no folder is selected for this conversation, so there is no PDF Pandesh may annotate.');
  const root = path.resolve(input.workspaceRoot);
  const file = clean(input.file);
  if (!file) return no('missing argument', 'pdf_annotate needs the PDF (file), the page, a highlight phrase and/or a note, and the name of the new PDF (output).');
  const c = checkInput(root, file); if (!c.ok) return c.plan;
  const page = Number(input.page === undefined || input.page === null || input.page === '' ? 1 : input.page);
  if (!Number.isInteger(page) || page < 1) return no('bad page', 'give a whole page number, 1 or more.');
  const highlight = clean(input.highlight).slice(0, 200); const note = clean(input.note).slice(0, 1000);
  if (!highlight && !note) return no('nothing to add', 'give the phrase to highlight and/or the text of a note.');
  const out = checkOutput(root, clean(input.output), [c.full]);
  if (!out.ok) return out.plan;
  return { ok: true, kind: 'annotate', inputs: [c.full], relInputs: [c.rel], page, highlight, note, output: out.full, relOutput: out.rel };
}

export function describePdfPlan(plan: Extract<PdfPlan, { ok: true }>): string {
  if (plan.kind === 'annotate') return `add ${[plan.highlight ? `a highlight of "${plan.highlight}"` : '', plan.note ? 'a note' : ''].filter(Boolean).join(' and ')} on page ${plan.page} of ${plan.relInputs[0]} and save it as the new file ${plan.relOutput}`;
  return plan.kind === 'merge'
    ? `merge ${plan.relInputs.join(', ')} into the new file ${plan.relOutput}`
    : `copy ${plan.first === plan.last ? `page ${plan.first}` : `pages ${plan.first}-${plan.last}`} of ${plan.relInputs[0]} into the new file ${plan.relOutput}`;
}

/** PyMuPDF (already installed): highlight a phrase and/or add a note on one page, then check the annotation really exists in the saved file. Fixed script: nothing the model writes is run. */
const ANNOTATE_SCRIPT = [
  'import sys, fitz',
  'src, dst, page, hl, note = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4], sys.argv[5]',
  'd = fitz.open(src)',
  'if page > len(d): sys.exit("the PDF has " + str(len(d)) + " pages, so page " + str(page) + " does not exist")',
  'p = d[page - 1]; want = 0',
  'if hl:',
  '    q = p.search_for(hl, quads=True)',
  '    if not q: sys.exit("the phrase was not found on page " + str(page))',
  '    p.add_highlight_annot(q); want += 1',
  'if note:',
  '    p.add_text_annot(fitz.Point(40, 40), note); want += 1',
  'd.save(dst, garbage=3, deflate=True); d.close()',
  'n = len(list(fitz.open(dst)[page - 1].annots()))',
  'if n < want: sys.exit("the annotation was not saved")',
].join(String.fromCharCode(10));

/** Does it and checks the result with Poppler; a result that fails the check is removed again. */
export async function performPdfPlan(plan: Extract<PdfPlan, { ok: true }>, tools: PdfTools = resolvePdfTools(), options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ ok: true; pages: number; bytes: number } | { ok: false; error: string }> {
  if (!tools.pdfunite || !tools.pdfinfo) return { ok: false, error: 'Poppler (pdfunite, pdfinfo) is not installed on this PC' };
  if (plan.kind === 'extract' && !tools.pdfseparate) return { ok: false, error: 'Poppler (pdfseparate) is not installed on this PC' };
  if (fs.existsSync(plan.output)) return { ok: false, error: `${plan.relOutput} appeared in the meantime; nothing was overwritten` };
  const timeoutMs = options.timeoutMs ?? 60_000;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-pdf-'));
  try {
    let expected = 0;
    const staged = path.join(tmp, 'result.pdf');
    if (plan.kind === 'merge') {
      for (const i of plan.inputs) { const n = await pdfPageCount(i, tools, { signal: options.signal }); if (!n) return { ok: false, error: `${path.basename(i)} could not be read as a PDF (encrypted or damaged)` }; expected += n; }
      const r = await runLocalTool(tools.pdfunite, [...plan.inputs, staged], { timeoutMs, signal: options.signal });
      if (r.code !== 0) return { ok: false, error: `pdfunite failed: ${r.stderr.trim().slice(0, 200) || `exit ${r.code}`}` };
    } else if (plan.kind === 'annotate') {
      if (!tools.python) return { ok: false, error: 'Python with PyMuPDF is not installed on this PC' };
      const r = await runLocalTool(tools.python, ['-I', '-W', 'ignore', '-c', ANNOTATE_SCRIPT, plan.inputs[0], staged, String(plan.page), plan.highlight, plan.note], { timeoutMs, signal: options.signal });
      if (r.code !== 0) return { ok: false, error: `annotation failed: ${(r.stderr || r.stdout).trim().split(String.fromCharCode(10)).pop()?.slice(0, 200) || `exit ${r.code}`}` };
      expected = await pdfPageCount(plan.inputs[0], tools, { signal: options.signal }) ?? 0;
      if (!expected) return { ok: false, error: `${path.basename(plan.inputs[0])} could not be read as a PDF` };
    } else {
      const total = await pdfPageCount(plan.inputs[0], tools, { signal: options.signal });
      if (!total) return { ok: false, error: `${path.basename(plan.inputs[0])} could not be read as a PDF (encrypted or damaged)` };
      if (plan.last > total) return { ok: false, error: `the PDF has ${total} page${total === 1 ? '' : 's'}, so page ${plan.last} does not exist` };
      expected = plan.last - plan.first + 1;
      const sep = await runLocalTool(tools.pdfseparate!, ['-f', String(plan.first), '-l', String(plan.last), plan.inputs[0], path.join(tmp, 'p-%d.pdf')], { timeoutMs, signal: options.signal });
      if (sep.code !== 0) return { ok: false, error: `pdfseparate failed: ${sep.stderr.trim().slice(0, 200) || `exit ${sep.code}`}` };
      const parts = Array.from({ length: expected }, (_, k) => path.join(tmp, `p-${plan.first + k}.pdf`));
      if (parts.some((p) => !fs.existsSync(p))) return { ok: false, error: 'pdfseparate did not produce every page' };
      if (parts.length === 1) fs.copyFileSync(parts[0], staged, fs.constants.COPYFILE_EXCL);
      else {
        const r = await runLocalTool(tools.pdfunite, [...parts, staged], { timeoutMs, signal: options.signal });
        if (r.code !== 0) return { ok: false, error: `pdfunite failed: ${r.stderr.trim().slice(0, 200) || `exit ${r.code}`}` };
      }
    }
    // Verified in temporary storage first; only a verified file is published, by exclusive creation (never replaces a file).
    const got = await pdfPageCount(staged, tools, { signal: options.signal });
    if (got !== expected) return { ok: false, error: `the new PDF would have ${got ?? 'an unreadable number of'} pages, expected ${expected}; nothing was created` };
    try { fs.copyFileSync(staged, plan.output, fs.constants.COPYFILE_EXCL); } catch (e: any) {
      return { ok: false, error: e?.code === 'EEXIST' ? `${plan.relOutput} appeared in the meantime; nothing was overwritten` : `the file could not be created: ${e?.message ?? e}` };
    }
    const bytes = fs.statSync(plan.output).size;
    if (bytes !== fs.statSync(staged).size) { try { fs.rmSync(plan.output, { force: true }); } catch { /* best effort */ } return { ok: false, error: 'the published file differs from the verified one; it was removed' }; }
    return { ok: true, pages: got, bytes };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ }
  }
}
