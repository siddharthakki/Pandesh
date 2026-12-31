/**
 * Documents and media download, as governed capabilities.
 *
 * Three binaries that were already installed on this PC become real tools:
 *
 *   - Tesseract + Poppler read a SCANNED document (a PDF with no text layer
 *     is a picture of a page, and a picture has to be read by OCR);
 *   - Poppler's `pdftotext` reads the TEXT LAYER of a text PDF;
 *   - yt-dlp fetches a media file from a URL the person named.
 *
 * Everything runs locally. No document byte and no media byte is sent to a
 * model, a cloud service or an API. The download path is deliberately narrow:
 * one http(s) URL, no playlist, a size cap, and a destination inside the one
 * downloads folder Pandesh owns — Pandesh never fetches and runs anything.
 *
 * A direct read names one file and is gated by a per-file approval: that
 * approval IS the person's consent for that file. The household
 * document-reading grants govern unattended scans and routines, where no one
 * is present to approve a file; they are deliberately not a second gate on a
 * read a person already approved.
 */
import { closeShownOfficeFile, checkOfficeResult, officeAppOf, officeExePath, officeFileBusy, officeJobProblem, runOfficeJob, showInOfficeApp, type OfficeJob, type OfficeOp } from './officeCom';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { problemText } from './toolPipeline';
import * as path from 'node:path';
import type { GovernedCapabilityAdapter } from './governedCapability';
import type { ModelToolCall } from './modelBackend';
import type { ToolExecutionResult } from './toolRunner';
import { excelOpLine } from './officeExcelOps';
import { believedNow, checkCommit, commitFile, diskState, type CommitInput, undoOf, requestSaid } from './fileCommit';
import { restOfWorkbook } from '../attachments/spreadsheetText';
import { readFileTextForModel } from './readFileText';
import { nowIso } from '../domain/ids';
import { isCredentialFilePath, redactSecrets } from '../platform/credentialStore';
import { createLocalVisionInspector, type ImageInspector } from './localVisionInspector';
import { isPicture, readWithEyes, twoReadings } from './pictureReading';
import { ppOcrHome } from './ppOcr';
import { OcrError, ocrFile, resolveOcrTools, runLocalTool, type OcrTools } from './documentOcr';
import { isNonPublicAddress } from './browserHostPolicy';
import { startEgressProxy, vetHost, type EgressProxy } from './browserEgressProxy';
import { EXPORTABLE_SOURCE_EXTENSIONS, PdfExportError, printHtmlToPdf, renderReportHtml } from './documentExport';
import { resolveHostBrowserBin } from './hostBrowserBin';
import { textsSent, verifyOfficeFile, verifyPdfExport } from './callVerifiers';
import { downloadPublicFile, MAX_PUBLIC_DOWNLOAD_BYTES } from './publicFileDownload';
import { formatOfficeReport, formulaSyntaxProblem, officeKindOf, printsTitle, type OfficeReport, writeDocx, writePptx, writeXlsx, type DocBlock, type OfficeKind, type SheetInput, type SlideInput } from './officeDocuments';
import { fixedFiguresNote } from './sheetRecalc';
import { bakedInNumbers, circularFormula, liveFiguresNote, pulledIntoColumns, withLiveFigures } from './liveFigures';
import { slidesAsked } from './plainTextContent';

const MAX_OCR_CHARS = 120_000;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;

const PROTECTED_PATH_RE = /(^|[\\/])(\.git|\.karkedikha|\.ssh|\.gnupg|\.aws|\.azure|\.config[\\/]gcloud)([\\/]|$)/i;

function failure(output: string, category: string): ToolExecutionResult {
  return { status: 'failed', exitCode: null, output, resultCategory: category };
}

export function isProtectedDocumentPath(filePath: string): boolean {
  if (isCredentialFilePath(filePath)) return true;
  if (PROTECTED_PATH_RE.test(filePath)) return true;
  try {
    const canonical = fs.realpathSync.native(filePath);
    if (isCredentialFilePath(canonical) || PROTECTED_PATH_RE.test(canonical)) return true;
  } catch {
    /* not on disk or unresolvable */
  }
  return false;
}

/** Only an absolute path to an existing file may be read. */
function resolveDocumentPath(raw: unknown): { path?: string; error?: ToolExecutionResult } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { error: failure('path is required', 'invalid_arguments') };
  // Audit D10: a relative path used to resolve against the install folder. The chat engine resolves it against the
  // selected workspace before dispatch; anything still relative here has no base to resolve against.
  if (!path.isAbsolute(trimmed)) return { error: failure(`"${trimmed}" is a relative path and no folder is selected to resolve it against; give the full path`, 'invalid_arguments') };
  const resolved = path.resolve(trimmed);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { error: failure(`"${resolved}" does not exist`, 'document_not_found') };
  }
  if (!stat.isFile()) return { error: failure(`"${resolved}" is not a file`, 'document_not_a_file') };
  // The same invariant the filesystem capability enforces: a credential file
  // or protected application data is never read into the conversation.
  if (isProtectedDocumentPath(resolved)) {
    return { error: failure(`"${path.basename(resolved)}" holds credentials or protected application data. Protected files are never read into the conversation.`, 'document_credential_file_refused') };
  }
  return { path: resolved };
}

/** Downloads stay inside the one folder Pandesh owns; the model may name a
 * subfolder, never an arbitrary directory such as a Windows startup folder. */
function resolveDownloadDirectory(raw: unknown, root: string): { directory?: string; error?: ToolExecutionResult } {
  let canonicalRoot: string;
  try {
    canonicalRoot = fs.existsSync(root) ? fs.realpathSync.native(root) : path.resolve(root);
  } catch {
    canonicalRoot = path.resolve(root);
  }
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  const resolved = trimmed ? (path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(canonicalRoot, trimmed)) : canonicalRoot;

  let canonicalTarget = resolved;
  try {
    if (fs.existsSync(resolved)) {
      canonicalTarget = fs.realpathSync.native(resolved);
    } else {
      let cur = path.dirname(resolved);
      while (cur && cur !== path.dirname(cur)) {
        if (fs.existsSync(cur)) {
          const c = fs.realpathSync.native(cur);
          const r = path.relative(canonicalRoot, c);
          if (r !== '' && (r.startsWith('..') || path.isAbsolute(r))) {
            return { error: failure(`Pandesh only writes downloads inside its downloads folder (${root}); "${resolved}" escapes via symlink to "${c}".`, 'media_download_outside_downloads') };
          }
          break;
        }
        cur = path.dirname(cur);
      }
    }
  } catch {
    /* ignore */
  }

  const relative = path.relative(canonicalRoot, canonicalTarget);
  if (relative !== '' && (relative.startsWith('..') || path.isAbsolute(relative))) {
    return { error: failure(`Pandesh only writes downloads inside its downloads folder (${root}); "${resolved}" is outside it.`, 'media_download_outside_downloads') };
  }
  return { directory: resolved };
}

/** A media URL is only ever an http(s) URL pointing to a public site. */
function resolveMediaUrl(raw: unknown): { url?: string; parsed?: URL; error?: ToolExecutionResult } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { error: failure('url is required', 'invalid_arguments') };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { error: failure('the URL could not be parsed', 'invalid_arguments') };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: failure(`only http(s) URLs are allowed; "${parsed.protocol}" is not`, 'media_url_refused') };
  }
  if (parsed.username || parsed.password) {
    return { error: failure('URLs with embedded credentials are not allowed', 'media_url_refused') };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isIpLiteral = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.') ||
    (isIpLiteral && isNonPublicAddress(host))
  ) {
    return { error: failure(`host '${host}' is a local or private-network address; media downloads only fetch from public sites`, 'media_url_refused') };
  }
  return { url: parsed.toString(), parsed };
}

export interface DocumentToolsOptions {
  /** Where a governed download may be written. */
  downloadsDir?: string;
  /** Pandesh's data folder: where the previous version of a file it replaces is kept, with the undo receipt. */
  dataDir?: string;
  /** Test seam: the binaries to use. */
  tools?: OcrTools;
  /** Test seam: the eyes of the model that runs the turn. */
  look?: ImageInspector;
  /** Test seam: how download_file vets a host (the real one refuses this PC, which is where a test server runs). */
  downloadVet?: (host: string) => Promise<import('./browserEgressProxy').VettedAddress>;
  /** Test seam: the yt-dlp binary. */
  ytdlp?: string | null;
  /** Test seam: the headless browser that prints PDFs. */
  browserBin?: string | null;
  /** Test seams for office_app_edit: the COM job, showing a file on screen, and closing the shown copy (no Office is started in tests). */
  officeRun?: typeof runOfficeJob;
  officeShow?: typeof showInOfficeApp;
  officeClose?: typeof closeShownOfficeFile;
}

export interface DocumentReadResult {
  engine: string;
  pageCount: number | null;
  sections: Array<{ page: number | null; text: string }>;
  notes: string[];
  truncated: boolean;
}

/**
 * Reads a document the honest way: the text layer first (fast and exact),
 * and OCR only when the text layer has nothing to say. A scan therefore
 * produces text instead of an empty result, and the engine that produced
 * every section is reported.
 */
export async function readDocument(filePath: string, options: { tools?: OcrTools; signal?: AbortSignal; maxChars?: number } = {}): Promise<DocumentReadResult> {
  const tools = options.tools ?? resolveOcrTools();
  const maxChars = options.maxChars ?? MAX_OCR_CHARS;
  const extension = path.extname(filePath).toLowerCase();
  const isPdf = extension === '.pdf';

  if (!isPdf) {
    const result = await ocrFile(filePath, { tools, maxChars, signal: options.signal });
    return { engine: result.engine, pageCount: result.pageCount, sections: result.sections.map((s) => ({ page: s.page, text: s.text })), notes: result.notes, truncated: result.truncated };
  }

  // The text layer first.
  let textLayer = '';
  if (tools.pdftotext) {
    const run = await runLocalTool(tools.pdftotext, ['-layout', '-enc', 'UTF-8', filePath, '-'], { timeoutMs: 60_000, signal: options.signal }).catch(() => null);
    if (run && run.code === 0) textLayer = run.stdout;
  }
  const textChars = textLayer.replace(/\s+/g, '').length;
  if (textChars > 20) {
    const trimmed = textLayer.trim();
    return {
      engine: 'pdftotext',
      pageCount: null,
      sections: [{ page: null, text: trimmed.slice(0, maxChars) }],
      notes: [],
      truncated: trimmed.length > maxChars,
    };
  }

  // Nothing in the text layer: this is a scan. OCR it.
  const notes: string[] = [];
  if (!tools.tesseract && !ppOcrHome()) {
    notes.push('the PDF has no text layer and Tesseract OCR is not installed, so there is nothing to read');
    return { engine: 'none', pageCount: null, sections: [], notes, truncated: false };
  }
  const ocr = await ocrFile(filePath, { tools, maxChars, signal: options.signal });
  notes.push('the PDF has no text layer; the text below was read by OCR from the page images');
  for (const note of ocr.notes) notes.push(note);
  return { engine: ocr.engine, pageCount: ocr.pageCount, sections: ocr.sections.map((s) => ({ page: s.page, text: s.text })), notes, truncated: ocr.truncated };
}

/** The text of a read result, bounded, with the page each part came from. */
export function renderDocumentRead(result: DocumentReadResult): string {
  const lines: string[] = [
    `engine: ${result.engine}${result.pageCount ? ` · ${result.pageCount} page(s)` : ''}${result.truncated ? ' · truncated' : ''}`,
  ];
  for (const note of result.notes) lines.push(`note: ${note}`);
  for (const section of result.sections) {
    if (!section.text) continue;
    lines.push(section.page ? `--- page ${section.page} ---` : '--- text ---', section.text);
  }
  const totalChars = result.sections.reduce((sum, section) => sum + section.text.length, 0);
  lines.push(`(${totalChars} characters read locally)`);
  return lines.join('\n');
}

export function createDocumentToolsAdapter(options: DocumentToolsOptions = {}): GovernedCapabilityAdapter {
  const downloadsDir = options.downloadsDir ?? path.join(os.tmpdir(), 'pandesh-downloads');
  const tools = options.tools;

  function toolsFor(): OcrTools {
    return tools ?? resolveOcrTools();
  }

  type RunContext = { signal?: AbortSignal; cwd?: string; correlationId?: string; attemptId?: string; turnAttemptId?: string };
  const REPLACES = 'REPLACE this file (the version before is kept, so it can be undone):';
  const undone = (undoId: string | null | undefined) => (undoId ? ` Undo available (receipt ${undoId}).` : '');
  /**
   * How a finished document takes its place: a new file, the file the person agreed to replace, or Pandesh's own file whose check had failed.
   * "overwrite" is the model's word; what may go is the file as it was when the card was shown (replacesSha256, frozen by prepare).
   */
  function placeFor(file: string, args: Record<string, unknown>, ctx?: RunContext): Pick<CommitInput, 'believed' | 'intent' | 'order' | 'undo'> {
    const undo = { ...undoOf(ctx), dataDir: options.dataDir };
    const state = diskState(file);
    if (state.kind === 'file' && madeAndFailed(file)) return { believed: { sha256: state.sha256 }, intent: 'edit', order: { by: 'approval', namedLoss: true }, undo };
    if (state.kind === 'absent' || args.overwrite !== true) return { believed: 'absent', intent: 'create', undo };
    return { believed: typeof args.replacesSha256 === 'string' ? { sha256: args.replacesSha256 } : believedNow(state), intent: 'replace', order: { by: 'approval' }, undo };
  }
  /** Puts what a call would replace into the arguments the person approves; never taken from the model. */
  function withReplaced(toolName: string, args: Record<string, unknown>, cwd?: string): Record<string, unknown> {
    const given = 'replacesSha256' in args ? Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'replacesSha256')) : args;
    if (args.overwrite !== true || !['create_office_document', 'export_document_pdf', 'download_file'].includes(toolName)) return given;
    const raw = typeof args.output === 'string' && args.output.trim() ? args.output.trim() : toolName === 'export_document_pdf' && typeof args.source === 'string' ? args.source.trim().replace(/\.[^.\\/]+$/, '.pdf') : '';
    if (!raw || (!path.isAbsolute(raw) && !cwd)) return given;
    const file = path.isAbsolute(raw) ? raw : path.resolve(cwd!, raw); const state = diskState(file);
    return state.kind === 'file' ? { ...given, replacesSha256: state.sha256, ...(toolName === 'create_office_document' ? {} : { card: `${REPLACES}\n${file}\n\n${toolName === 'download_file' ? `with the download from ${String(args.url ?? '')}` : String(args.markdown ?? `the PDF of ${String(args.source ?? '')}`).slice(0, 1500)}` }) } : given;
  }

  /** A picture: the model's own eyes and OCR at the same time. Null when nothing here can see it; then OCR alone decides, as before. */
  async function pictureText(file: string, language: string | undefined, signal?: AbortSignal): Promise<DocumentReadResult | null> {
    if (!isPicture(file)) return null;
    const [eyes, ocr] = await Promise.all([
      readWithEyes(options.look ?? createLocalVisionInspector(), file, signal),
      ocrFile(file, { tools: toolsFor(), language, maxChars: MAX_OCR_CHARS, signal }).then((r) => ({ text: r.sections.map((s) => s.text).join('\n').trim(), good: r.engine === 'pp-ocrv6' }), () => null),
    ]);
    return eyes ? { ...twoReadings(eyes, ocr?.text || null, ocr?.good), pageCount: null, truncated: false } : null;
  }

  async function runOcr(call: ModelToolCall, signal?: AbortSignal): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    const resolved = resolveDocumentPath(args.path);
    if (resolved.error) return resolved.error;
    const firstPage = args.firstPage === undefined ? undefined : Number(args.firstPage);
    const lastPage = args.lastPage === undefined ? undefined : Number(args.lastPage);
    try {
      const seen = await pictureText(resolved.path!, typeof args.language === 'string' ? args.language : undefined, signal);
      if (seen) return { status: 'succeeded', exitCode: 0, output: redactSecrets(renderDocumentRead(seen)), resultCategory: 'document_ocr_completed', normalizedArguments: { path: resolved.path } };
      const result = await ocrFile(resolved.path!, {
        tools: toolsFor(),
        language: typeof args.language === 'string' ? args.language : undefined,
        firstPage: Number.isFinite(firstPage) ? firstPage : undefined,
        lastPage: Number.isFinite(lastPage) ? lastPage : undefined,
        maxChars: MAX_OCR_CHARS,
        signal,
      });
      const chars = result.sections.reduce((sum, section) => sum + section.text.length, 0);
      if (chars === 0) {
        return failure(
          `OCR ran but found no text in "${path.basename(resolved.path!)}"${result.notes.length ? ` (${result.notes.join('; ')})` : ''}. The page may be blank, or the text may be in a language no OCR language pack covers.`,
          'document_ocr_no_text',
        );
      }
      return {
        status: 'succeeded', exitCode: 0,
        output: redactSecrets(renderDocumentRead({ engine: result.engine, pageCount: result.pageCount, sections: result.sections.map((s) => ({ page: s.page, text: s.text })), notes: result.notes, truncated: result.truncated })),
        resultCategory: 'document_ocr_completed',
        normalizedArguments: { path: resolved.path },
      };
    } catch (error) {
      if (error instanceof OcrError) {
        return failure(error.message, `document_ocr_${error.reason}`);
      }
      return failure(error instanceof Error ? error.message : String(error), 'document_ocr_failed');
    }
  }

  async function runRead(call: ModelToolCall, signal?: AbortSignal): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    const resolved = resolveDocumentPath(args.path);
    if (resolved.error) return resolved.error;
    try {
      const result = await pictureText(resolved.path!, undefined, signal) ?? await readDocument(resolved.path!, { tools: toolsFor(), signal });
      if (result.sections.every((section) => !section.text.trim())) {
        return failure(
          `"${path.basename(resolved.path!)}" produced no text. ${result.notes.join('; ') || 'The file may be empty or unreadable.'}`,
          'document_no_text',
        );
      }
      return {
        status: 'succeeded', exitCode: 0,
        output: redactSecrets(renderDocumentRead(result)),
        resultCategory: 'document_read_completed',
        normalizedArguments: { path: resolved.path },
      };
    } catch (error) {
      if (error instanceof OcrError) return failure(error.message, `document_read_${error.reason}`);
      return failure(error instanceof Error ? error.message : String(error), 'document_read_failed');
    }
  }

  async function runDownload(call: ModelToolCall, signal?: AbortSignal): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    const resolvedUrl = resolveMediaUrl(args.url);
    if (resolvedUrl.error) return resolvedUrl.error;

    // DNS pre-flight verification ensures the hostname resolves exclusively to public IPs
    const vetted = await vetHost(resolvedUrl.parsed!.hostname);
    if (!vetted.ok) {
      return failure(`media download target refused: ${vetted.reason}`, 'media_url_refused');
    }

    const resolvedDir = resolveDownloadDirectory(args.directory, downloadsDir);
    if (resolvedDir.error) return resolvedDir.error;
    const targetDir = resolvedDir.directory!;
    const ytdlp = options.ytdlp ?? resolveDownloadBinary();
    if (!ytdlp) {
      return failure('yt-dlp is not installed on this PC, so Pandesh cannot download media.', 'media_download_unavailable');
    }
    try {
      fs.mkdirSync(targetDir, { recursive: true });
    } catch {
      return failure(`the download folder "${targetDir}" could not be created`, 'media_download_unavailable');
    }
    const snapshot = (): Map<string, string> => new Map(fs.readdirSync(targetDir).map((name) => {
      try {
        const stat = fs.statSync(path.join(targetDir, name));
        return [name, `${stat.size}:${stat.mtimeMs}`];
      } catch {
        return [name, 'missing'];
      }
    }));
    const before = snapshot();

    let proxy: EgressProxy | null = null;
    try {
      proxy = await startEgressProxy();
    } catch (e) {
      return failure(`could not initialize egress security proxy: ${e instanceof Error ? e.message : String(e)}`, 'media_download_unavailable');
    }

    const argv = [
      '--no-playlist',
      '--no-exec',
      '--no-progress',
      '--newline',
      '--max-filesize', String(MAX_DOWNLOAD_BYTES),
      '--socket-timeout', '30',
      '--retries', '2',
      '--proxy', `http://127.0.0.1:${proxy.port}`,
      '-o', path.join(targetDir, '%(title).80s.%(ext)s'),
    ];
    if (typeof args.format === 'string' && args.format.trim()) argv.push('-f', args.format.trim());
    argv.push(resolvedUrl.url!);
    try {
      const run = await runLocalTool(ytdlp, argv, { timeoutMs: 15 * 60_000, signal, cwd: targetDir });
      if (run.code !== 0) {
        return failure(`yt-dlp could not fetch that URL (exit ${run.code ?? 'none'}): ${run.stderr.trim().split(/\r?\n/).slice(-3).join(' ')}`.slice(0, 400), 'media_download_failed');
      }
      // Report only what THIS download wrote; files already in the folder are
      // not evidence of this call.
      const files = [...snapshot()].filter(([name, signature]) => (
        !name.endsWith('.part') && !name.endsWith('.ytdl') && before.get(name) !== signature
      )).map(([name]) => name);
      if (files.length === 0) {
        return failure('yt-dlp reported success but no new file was written.', 'media_download_no_file');
      }
      const written = files.map((name) => {
        const full = path.join(targetDir, name);
        const size = fs.existsSync(full) ? fs.statSync(full).size : 0;
        return { name, bytes: size, path: full };
      });
      return {
        status: 'succeeded', exitCode: 0,
        output: `Downloaded ${written.length} file(s) into ${targetDir}:\n${written.map((f) => `- ${f.name} (${f.bytes} bytes)`).join('\n')}\nThe person is responsible for the rights to the material that was downloaded.`,
        resultCategory: 'media_download_completed',
        normalizedArguments: { url: resolvedUrl.url, directory: targetDir },
      };
    } catch (error) {
      if (error instanceof OcrError) return failure(error.message, `media_download_${error.reason}`);
      return failure(error instanceof Error ? error.message : String(error), 'media_download_failed');
    } finally {
      if (proxy) await proxy.close();
    }
  }

  /**
   * Every deterministic check of an export, in one place. The run and the pre-approval precheck both use it, so an
   * export that cannot happen never gets an approval card, and the two can never disagree.
   */
  function validateExport(args: Record<string, unknown>):
    | { error: ToolExecutionResult }
    | { sourcePath: string | null; content: string; outputPath: string; browserBin: string } {
    const markdownArg = typeof args.markdown === 'string' ? args.markdown : '';
    const sourceArg = typeof args.source === 'string' ? args.source.trim() : '';
    if (!!markdownArg.trim() === !!sourceArg) {
      return { error: failure('give exactly one of "source" (a .md or .txt file) or "markdown" (the report text)', 'invalid_arguments') };
    }
    let content = markdownArg;
    let sourcePath: string | null = null;
    if (sourceArg) {
      const resolved = resolveDocumentPath(sourceArg);
      if (resolved.error) return { error: resolved.error };
      sourcePath = resolved.path!;
      const extension = path.extname(sourcePath).toLowerCase();
      if (!EXPORTABLE_SOURCE_EXTENSIONS.has(extension)) {
        return { error: failure(`only Markdown or plain-text files can be exported to PDF; "${path.basename(sourcePath)}" is ${extension || 'unknown'}`, 'pdf_export_unsupported_source') };
      }
      if (fs.statSync(sourcePath).size > 2 * 1024 * 1024) return { error: failure('the source file is larger than 2 MB', 'pdf_export_source_too_large') };
      content = fs.readFileSync(sourcePath, 'utf8');
    }
    if (!content.trim()) return { error: failure('there is no text to put in the PDF', 'invalid_arguments') };

    const outputArg = typeof args.output === 'string' ? args.output.trim() : '';
    const outputRaw = outputArg || (sourcePath ? sourcePath.replace(/\.[^.\\/]+$/, '.pdf') : '');
    if (!outputRaw) return { error: failure('"output" is required when exporting text: the full path of the .pdf to write', 'invalid_arguments') };
    if (!path.isAbsolute(outputRaw)) return { error: failure(`"${outputRaw}" is a relative path and no folder is selected to resolve it against; give the full path`, 'invalid_arguments') };
    const outputPath = path.resolve(outputRaw);
    if (path.extname(outputPath).toLowerCase() !== '.pdf') return { error: failure('the output file must end in .pdf', 'invalid_arguments') };
    if (isProtectedDocumentPath(outputPath)) return { error: failure('that location holds credentials or protected application data; PDFs are never written there', 'pdf_export_refused') };
    if (!fs.existsSync(path.dirname(outputPath))) return { error: failure(`the folder "${path.dirname(outputPath)}" does not exist`, 'pdf_export_no_folder') };
    if (fs.existsSync(outputPath) && args.overwrite !== true) {
      return { error: failure(`"${path.basename(outputPath)}" already exists and was left unchanged; pass overwrite=true only if the person asked to replace it`, 'pdf_export_exists') };
    }
    const browserBin = options.browserBin === undefined ? resolveHostBrowserBin() : options.browserBin;
    if (!browserBin) return { error: failure('no Edge or Chrome browser was found on this PC, so a PDF cannot be printed', 'pdf_export_unavailable') };
    return { sourcePath, content, outputPath, browserBin };
  }

  /** Audit D5: Markdown or a text report becomes a verified PDF, printed locally by the browser Windows ships. */
  async function runExport(call: ModelToolCall, ctx?: RunContext): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    const checked = validateExport(args);
    if ('error' in checked) return checked.error;
    const { sourcePath, content, outputPath, browserBin } = checked;

    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : path.basename(outputPath, '.pdf');
    const plainText = sourcePath ? path.extname(sourcePath).toLowerCase() === '.txt' : false;
    const ocr = toolsFor();
    try {
      const html = renderReportHtml(content, title, plainText);
      const verified = await printHtmlToPdf(html, outputPath, {
        browserBin, pdftotext: ocr.pdftotext, pdfinfo: ocr.pdfinfo, signal: ctx?.signal, save: placeFor(outputPath, args, ctx),
      });
      const facts = [`${verified.bytes} bytes`, verified.pages !== null ? `${verified.pages} page(s)` : null, verified.textChars !== null ? `${verified.textChars} characters of text verified` : null].filter(Boolean).join(', ');
      return {
        status: 'succeeded', exitCode: 0,
        output: `Saved PDF: ${outputPath} (${facts}). Printed locally${sourcePath ? ` from ${path.basename(sourcePath)}` : ''}; nothing was sent off this PC.${undone(verified.undoId)}`,
        resultCategory: 'pdf_export_completed',
        normalizedArguments: { source: sourcePath, output: outputPath },
        // Verified completion: the saved file read back from disk, with the export's own page and text checks.
        // Only a source-file export can be confirmed, against what Pandesh rendered from it; inline Markdown stays executed_unverified.
        verification: verifyPdfExport(outputPath, verified, sourcePath ? html : null),
      };
    } catch (error) {
      if (error instanceof PdfExportError) return failure(`NOT SAVED: ${error.message}`, `pdf_export_${error.reason}`);
      return failure(`NOT SAVED: ${error instanceof Error ? error.message : String(error)}`, 'pdf_export_failed');
    }
  }

  /** S2 (Build 256): checks a create_office_document call without writing anything; the error or the resolved output. */
  function validateOffice(args: Record<string, unknown>, cwd?: string): { error: ToolExecutionResult } | { file: string; kind: OfficeKind } {
    const raw = typeof args.output === 'string' ? args.output.trim() : '';
    if (!raw) return { error: failure('"output" is required: the .docx, .xlsx or .pptx file to write', 'invalid_arguments') };
    const file = path.isAbsolute(raw) ? path.resolve(raw) : cwd ? path.resolve(cwd, raw) : '';
    if (!file) return { error: failure(`"${raw}" is a relative path and no folder is selected; give the full path`, 'invalid_arguments') };
    const kind = officeKindOf(file);
    if (!kind) return { error: failure('the output must end in .docx (Word), .xlsx (Excel) or .pptx (PowerPoint); for a PDF use export_document_pdf', 'invalid_arguments') };
    if (isProtectedDocumentPath(file)) return { error: failure('that location holds credentials or protected application data; nothing is written there', 'office_write_refused') };
    // A folder that does not exist yet is created when the document is written (runOffice), as write_file does. Refusing here
    // failed "create docs/launch-summary.docx" in every live acceptance run (2026-12-07 and 2026-12-08): the model then wrote
    // the file somewhere else or gave up.
    if (fs.existsSync(file) && args.overwrite !== true && !madeAndFailed(file)) return { error: failure(`"${path.basename(file)}" already exists and was left unchanged; pass overwrite=true only if the person asked to replace it`, 'office_exists') };
    const need = kind === 'docx' ? 'blocks' : kind === 'xlsx' ? 'sheets' : 'slides';
    // Everything in the content that would be refused is refused here, before the person is asked (23 Dec 2026: yes to a card, then "block 4 has no text").
    const content = officeContent(kind, args);
    if ('problem' in content) return { error: failure(`NOT SAVED: ${content.problem}. Nothing was written`, 'invalid_arguments') };
    return { file, kind };
  }

  /** download_file: where the bytes go and what is asked for. Full paths are judged before the card; relative ones when it runs. */
  function validateFileDownload(args: Record<string, unknown>, cwd?: string): { error: ToolExecutionResult } | { url: string; file: string; expected: string | null } {
    const resolvedUrl = resolveMediaUrl(args.url);
    if (resolvedUrl.error) return { error: resolvedUrl.error };
    const raw = typeof args.output === 'string' ? args.output.trim() : '';
    if (!raw) return { error: failure('"output" is required: the file to save the download as', 'invalid_arguments') };
    const file = path.isAbsolute(raw) ? path.resolve(raw) : cwd ? path.resolve(cwd, raw) : '';
    if (!file) return { error: failure(`"${raw}" is a relative path and no folder is selected; give the full path`, 'invalid_arguments') };
    if (isProtectedDocumentPath(file)) return { error: failure('that location holds credentials or protected application data; nothing is written there', 'download_write_refused') };
    if (fs.existsSync(file) && args.overwrite !== true) return { error: failure(`"${path.basename(file)}" already exists and was left unchanged; pass overwrite=true only if the person asked to replace it`, 'download_exists') };
    const expected = typeof args.sha256 === 'string' && args.sha256.trim() ? args.sha256.trim().toLowerCase() : null;
    if (expected && !/^[0-9a-f]{64}$/.test(expected)) return { error: failure('"sha256" must be 64 hexadecimal characters', 'invalid_arguments') };
    return { url: resolvedUrl.url!, file, expected };
  }

  async function runFileDownload(call: ModelToolCall, ctx?: RunContext): Promise<ToolExecutionResult> {
    const checked = validateFileDownload(call.arguments ?? {}, ctx?.cwd);
    if ('error' in checked) return checked.error;
    const { url, file, expected } = checked;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { return failure(`the folder "${path.dirname(file)}" could not be created`, 'download_failed'); }
    const got = await downloadPublicFile(url, file, { signal: ctx?.signal, save: placeFor(file, call.arguments ?? {}, ctx), ...(options.downloadVet ? { vet: options.downloadVet } : {}) });
    if (!got.ok) return failure(`NOT SAVED: ${got.reason}.`, `download_${got.category}`);
    const measured = `Saved: ${got.file} (${got.bytes} bytes). SHA-256 measured by Pandesh while writing: ${got.sha256}.${undone(got.undoId)}`;
    if (expected && expected !== got.sha256) {
      return { status: 'failed', exitCode: 1, output: `${measured} It DOES NOT MATCH the expected SHA-256 ${expected}. The file was kept so it can be inspected; do not trust or run it.`, resultCategory: 'download_hash_mismatch', normalizedArguments: { url, output: file } };
    }
    return { status: 'succeeded', exitCode: 0, output: `${measured}${expected ? ' It matches the expected SHA-256.' : ''}`, resultCategory: 'download_completed', normalizedArguments: { url, output: file } };
  }

  /**
   * Formulas Pandesh cannot evaluate itself (lookups, other sheets): Excel, when it is installed, calculates and saves the new
   * file, and the results are read back. Without Excel, or when it does not answer, the file stays as written and says so.
   */
  async function calculateWithExcel(report: OfficeReport, signal?: AbortSignal): Promise<OfficeReport> {
    const open = report.unchecked ?? [];
    if (!report.verified || !open.length) return report;
    // A function Pandesh does not know is Excel's to judge; when Excel does not, it is reported, never taken as fine.
    const strange = (report.unknown ?? []).slice(0, 8).map((u) => `${u}: not an Excel function or name Pandesh knows, and stored as written (Excel shows #NAME? when it does not know it either)`);
    const later = (why: string): OfficeReport => ({ ...report, ...(strange.length ? { verified: false, problems: strange } : {}), facts: [...report.facts, `${why}, so Excel calculates ${open.length === 1 ? 'that cell' : 'those cells'} when the person opens the file: do not state ${open.length === 1 ? 'its result' : 'their results'}`] });
    if (!options.officeRun && !officeExePath('excel')) return later('Excel is not installed on this PC');
    const file = path.resolve(report.file); const temp = nextVersionOf(file);
    try {
      fs.rmSync(temp, { force: true });
      const job: OfficeJob = { app: 'excel', source: file, output: temp, operations: [], recalc: open.slice(0, 400).map((a) => { const cut = a.lastIndexOf('!'); return { sheet: a.slice(0, cut), cell: a.slice(cut + 1) }; }) };
      const r = await (options.officeRun ?? runOfficeJob)(job, { signal, timeoutMs: 90_000 });
      if (!r.result?.after || !fs.existsSync(temp)) return later('Excel did not answer now');
      const check = checkOfficeResult(job, r.result);
      fs.copyFileSync(temp, file); // the staged file of runOffice, not the person's
      return { ...report, bytes: fs.statSync(file).size, verified: check.problems.length === 0, problems: check.problems.length ? [...check.problems, ...strange] : [], facts: [...report.facts.filter((f) => !f.startsWith('not checked')), ...check.facts] };
    } catch (e) { return later(`Excel could not calculate the file (${e instanceof Error ? e.message : String(e)})`); } finally { try { fs.rmSync(temp, { force: true }); } catch { /* replaced by the next write */ } }
  }

  async function runOffice(call: ModelToolCall, ctx?: RunContext): Promise<ToolExecutionResult> {
    const args = call.arguments ?? {};
    const checked = validateOffice(args, ctx?.cwd);
    if ('error' in checked) return checked.error;
    const { file, kind } = checked;
    const content = officeContent(kind, args); // checked already: a relative output is judged only here
    if ('problem' in content) return failure(`NOT SAVED: ${content.problem}. Nothing was written.`, 'invalid_arguments');
    Object.assign(args, content);
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
    // A deck's title (or a heading given as blocks) that no slide carries is the title slide the person asked for (round 2,
    // 2026-12-13: "a title slide 'Q4 Review' and a second slide 'Totals'" came as title + blocks + one slide, and the deck had
    // only the Totals slide; the title went into the file's metadata).
    if (kind === 'pptx' && Array.isArray(args.slides)) {
      const slides = args.slides as SlideInput[];
      const heading = Array.isArray(args.blocks) ? (args.blocks as Array<Record<string, unknown>>).find((b) => /heading|title/i.test(String(b.type ?? '')) && typeof b.text === 'string')?.text as string | undefined : undefined;
      const deckTitle = title ?? heading;
      // "Five slides", and five were sent: a sixth on top of them is not what was asked (23 December 2026).
      const wanted = slidesAsked(requestSaid(ctx?.correlationId));
      if (deckTitle && !(wanted && slides.length >= wanted) && !slides.some((x) => String(x.title ?? '').trim().toLowerCase() === deckTitle.trim().toLowerCase())) args.slides = [{ title: deckTitle }, ...slides];
    }
    // Written beside the place it goes to, checked there, and only then put in it.
    const place = placeFor(file, args, ctx); const draft = nextVersionOf(file);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.rmSync(draft, { force: true });
      const written = kind === 'docx' ? await writeDocx(draft, title, args.blocks as DocBlock[])
        : kind === 'xlsx' ? await calculateWithExcel(await writeXlsx(draft, args.sheets as SheetInput[], title), ctx?.signal)
          : await writePptx(draft, title, args.slides as SlideInput[]);
      const report = { ...written, file };
      const asked = kind === 'pptx' ? slidesAsked(requestSaid(ctx?.correlationId)) : null;
      if (asked && asked !== (args.slides as SlideInput[]).length) report.facts.push(`the user asked for ${asked} slides, and this has ${(args.slides as SlideInput[]).length}`);
      const note = kind === 'xlsx' ? fixedFiguresNote(args.sheets as SheetInput[]) : null; if (note) report.facts.push(note);
      const live = kind === 'xlsx' ? liveFiguresNote(args.sheets as SheetInput[]) : null; if (live) report.facts.push(live);
      const output = formatOfficeReport(report);
      const failedCheck: ToolExecutionResult = { status: 'failed', exitCode: 1, output: `NOT VERIFIED: ${output}`, resultCategory: 'office_document_check_failed', normalizedArguments: { output: file, kind } };
      if (!fs.existsSync(draft)) return failedCheck; // refused before anything was written
      // A file that is there is never replaced by one that did not come out right.
      if (!report.verified && place.intent === 'replace') return { ...failedCheck, output: `NOT SAVED: ${path.basename(file)} was left as it was, because the new one did not come out right. ${output}` };
      const saved = commitFile({ ...place, path: file, content: { file: draft, take: true } });
      if (!saved.ok) return failure(saved.code === 'exists' ? `"${path.basename(file)}" was made by something else meanwhile and was left unchanged` : `NOT SAVED: ${saved.message}`, saved.code === 'exists' ? 'office_exists' : 'office_document_failed');
      if (report.verified) failedHere.delete(fileKey(file)); else failedHere.set(fileKey(file), saved.after);
      return report.verified
        ? { status: 'succeeded', exitCode: 0, output: `${output}${undone(saved.undoId)}${saved.note ? ` ${saved.note}` : ''}`, resultCategory: 'office_document_verified', normalizedArguments: { output: file, kind } }
        : failedCheck;
    } catch (error) {
      return failure(`NOT SAVED: ${error instanceof Error ? error.message : String(error)}`, 'office_document_failed');
    } finally { try { fs.rmSync(draft, { force: true }); } catch { /* the next write removes it */ } }
  }

  /** office_app_edit: the job, with relative paths resolved against the selected folder, or the problem. */
  function officeJobOf(args: Record<string, unknown>, cwd?: string): { job: OfficeJob } | { problem: string } {
    const abs = (v: unknown) => { const raw = typeof v === 'string' ? v.trim().replace(/^"|"$/g, '') : ''; return !raw ? '' : path.isAbsolute(raw) ? path.resolve(raw) : cwd ? path.resolve(cwd, raw) : raw; };
    const output = abs(args.output);
    const app = officeAppOf(args.app) ?? (/\.docx$/i.test(output) ? 'word' : /\.xlsx$/i.test(output) ? 'excel' : /\.pptx$/i.test(output) ? 'powerpoint' : null);
    if (!app) return { problem: '"app" must be word, excel or powerpoint' };
    // Steps the tool does itself (open the source, save, reopen) are not operations; an "open" step names the source
    // (Excel chat run 2026-12-13: {op:"open_file", text:"<the file>"} with the source as output).
    let openStep = '';
    const rawOps = (Array.isArray(args.operations) ? args.operations : []).filter((o) => {
      const x = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
      const op = String(x.op ?? x.operation ?? x.action ?? '').trim().toLowerCase();
      if (/^(?:open|open_file|open_document|open_workbook|load)$/.test(op)) { openStep = abs(x.path ?? x.file ?? x.text ?? x.source); return false; }
      return !/^(?:save|save_as|saveas|reopen|close|verify|check|read)$/.test(op);
    });
    const ops = rawOps.map((o) => {
      const x = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
      // {cell, value} or {cell, formula} and nothing else has one meaning (doc-budget, 23 December 2026: three refused calls).
      const onlyACell = Object.keys(x).every((k) => ['sheet', 'cell', 'value', 'formula'].includes(k)) && typeof x.cell === 'string' && (x.value !== undefined) !== (x.formula !== undefined);
      const op = String(x.op ?? x.operation ?? x.action ?? (onlyACell ? 'set_cell' : '')).trim().toLowerCase();
      // {op:"set_paragraph", type:"heading", level:1} (Word chat run 2026-12-13) names the first heading of that level's order.
      const headingWord = /^heading/i.test(String(x.type ?? x.style ?? ''));
      const pick = op === 'set_paragraph' && headingWord && x.match === undefined && x.index === undefined && x.heading === undefined ? { heading: 1 } : {};
      // Excel: a value written as "=B2*C2" is a formula, and "text" is a value (Excel chat run 2026-12-13).
      const cellFix: Record<string, unknown> = {};
      if (op === 'set_cell') {
        const v = x.value !== undefined ? x.value : x.text;
        if (x.formula === undefined && typeof v === 'string' && v.trim().startsWith('=')) cellFix.formula = v.trim();
        else if (x.value === undefined && x.text !== undefined) cellFix.value = x.text;
        if (cellFix.formula !== undefined) cellFix.value = undefined;
      }
      return { ...x, op, ...pick, ...cellFix, ...(typeof x.image === 'string' ? { image: abs(x.image) } : {}) } as unknown as OfficeOp;
    });
    const source = abs(args.source) || (openStep && fs.existsSync(openStep) ? openStep : '');
    // "Change it in place" without saying what: a new file with one cell in it was made and reported as the finished budget (2026-12-23).
    if (args.replace_source === true && !source && output && !fs.existsSync(output)) return { problem: `replace_source changes a file that is there, but no "source" was given and ${path.basename(output)} does not exist, so the result would hold only these changes and nothing of the file you mean. Give the file to change as "source"` };
    // The source named as the output too: the output must be the new copy.
    if (source && output && ops.length > 0 && path.resolve(source).toLowerCase() === path.resolve(output).toLowerCase()) return { problem: `output is the file to open (${path.basename(source)}); give the NEW file as output and the existing one as source${app === 'excel' ? ', or, when the person asked to change this file itself, leave output out and pass replace_source: true' : ''}` };
    if (output && isProtectedDocumentPath(output)) return { problem: 'that location holds credentials or protected application data; nothing is written there' };
    // Only a source, no changes and no new file: read it in the app (the "reopen and check" a request asks for).
    const inspect = !!source && ops.length === 0 && (!output || path.resolve(output).toLowerCase() === path.resolve(source).toLowerCase());
    const job: OfficeJob = { app, output: inspect ? '' : output, operations: ops, ...(source ? { source } : {}), ...(args.visible === true ? { visible: true } : {}), ...(inspect ? { inspect: true } : {}) };
    // Chat run 2026-12-13 (round 2): "show me" on a deck that already existed came with restated operations and no output.
    if (source && !output && ops.length > 0 && (args.show === true || args.visible === true)) return { problem: `to show ${path.basename(source)} on the screen as it is, call office_app_edit with only {app, source, show: true} and no operations; to change it, also give "output" (the new file)` };
    const problem = officeJobProblem(job, { overwrite: args.overwrite === true });
    return problem ? { problem } : { job };
  }

  /**
   * office_app_edit with only a file: the model wants to know what it holds. Core reads a workbook or a Word document itself,
   * so this needs no card and no Office (live 2026-12-22: "which region sold best in sales.xlsx?" stopped at a card, three
   * times out of three). A file to be SHOWN, a change, and the formats Core cannot read keep the app and the card.
   */
  function lookedAt(args: Record<string, unknown>, cwd?: string): string | null {
    if (args.show === true || args.visible === true) return null;
    const built = officeJobOf(args, cwd);
    return 'job' in built && built.job.inspect && /\.(?:xlsx|xlsm|docx)$/i.test(built.job.source ?? '') ? built.job.source! : null;
  }
  async function readOfficeFile(file: string): Promise<ToolExecutionResult> {
    if (isProtectedDocumentPath(file)) return failure('that location holds credentials or protected application data; it is not read', 'office_read_refused');
    try {
      const lines = (await readFileTextForModel(file, fs.statSync(file).size)).split(/\r?\n/);
      const end = Math.min(lines.length, 400);
      const rest = end >= lines.length ? '' : /\.xls[xm]$/i.test(file) ? restOfWorkbook(lines, end).replace('Read on with', 'Read on with read_file,') : `\n[NOT SHOWN YET: lines ${end + 1}-${lines.length}. Read on with read_file, startLine and endLine.]`;
      return { status: 'succeeded', exitCode: 0, output: `Read ${file} from disk; nothing was changed, and no Office app was started.\n${redactSecrets(lines.slice(0, end).map((l, i) => `${i + 1}: ${l}`).join('\n'))}${rest}`, resultCategory: 'office_file_read', normalizedArguments: { source: file, performedBy: 'core' } };
    } catch (e) { return failure(`NOT READ: ${path.basename(file)}: ${e instanceof Error ? e.message : String(e)}.`, 'office_read_failed'); }
  }

  /**
   * Office files Pandesh made in each conversation (office_app_edit / create_office_document), and whether one was shown.
   * PowerPoint run pptR1 (2026-12-14): a new deck was made with its title slide and shown; adding the second slide then
   * demanded a NEW output, so the deck ended as deck-review-final.pptx (not the asked name) and was never shown again.
   * A file Pandesh made in this chat is its own work in progress: it is continued in place, and shown again if it was shown.
   */
  const ownOffice = new Map<string, Map<string, { shown: boolean }>>();
  const fileKey = (p: string) => path.resolve(p).toLowerCase();
  /** New files Pandesh saved whose check failed, with what it wrote: written again only while they still hold exactly that. */
  const failedHere = new Map<string, string>();
  const madeAndFailed = (file: string) => { const sha = failedHere.get(fileKey(file)); const now = sha ? diskState(file) : null; return now?.kind === 'file' && now.sha256 === sha; };
  const madeHere = (p: string) => [...ownOffice.values()].some((m) => m.has(fileKey(p)));
  const ownIn = (conv: string) => { let m = ownOffice.get(conv); if (!m) { m = new Map(); ownOffice.set(conv, m); } return m; };

  /** The person's own workbook a call changes in place (replace_source), or null. Files Pandesh made are continued as before. */
  function replacedSource(args: Record<string, unknown>, cwd?: string): string | null {
    const abs = (v: unknown) => { const raw = typeof v === 'string' ? v.trim().replace(/^"|"$/g, '') : ''; return !raw ? '' : path.isAbsolute(raw) ? path.resolve(raw) : cwd ? path.resolve(cwd, raw) : raw; };
    const src = abs(args.source); const out = abs(args.output);
    if (!src || !Array.isArray(args.operations) || !args.operations.length || (out && fileKey(out) !== fileKey(src))) return null;
    return args.replace_source === true || (Boolean(out) && args.overwrite === true && /\.xls[xm]$/i.test(src)) ? src : null;
  }
  /** Why the person's own file cannot be changed in place now, before a card is shown; or null. */
  function replaceProblem(file: string): string | null {
    const name = path.basename(file);
    if (!fs.existsSync(file)) return `"${file}" does not exist`;
    if (isProtectedDocumentPath(file)) return 'that location holds credentials or protected application data; nothing is written there';
    if (!/\.xls[xm]$/i.test(file)) return `only an .xlsx or .xlsm workbook is changed in place; save the changed ${name} as a new file ("output")`;
    return officeFileBusy(file);
  }
  const nextVersionOf = (file: string) => path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.pandesh-next${path.extname(file)}`);

  /** The approval card of an Office call in plain words: which file is written or changed, and with what. */
  function officeCard(toolName: string, args: Record<string, unknown>): string {
    const name = (v: unknown) => String(v ?? '').trim().replace(/^"|"$/g, '');
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>> : []);
    const lines: string[] = [];
    if (toolName === 'create_office_document') {
      lines.push(`${args.replacesSha256 ? REPLACES : 'Create this file:'}\n${name(args.output)}`, '', ...(typeof args.placeholders === 'string' ? [args.placeholders, ''] : []));
      for (const s of list(args.sheets)) lines.push(`Sheet "${String(s.name ?? 'Sheet')}": ${Array.isArray(s.rows) ? s.rows.length : 0} rows`);
      for (const b of list(args.blocks)) lines.push(`${String(b.type ?? 'text')}: ${String(b.text ?? (Array.isArray(b.items) ? b.items.join('; ') : Array.isArray(b.rows) ? `${b.rows.length} rows` : '')).slice(0, 160)}`);
      list(args.slides).forEach((s, i) => lines.push(`Slide ${i + 1}: ${String(s.title ?? '').slice(0, 120)}`));
    } else {
      const replaced = replacedSource(args); const ops = list(args.operations);
      if (replaced) lines.push(`CHANGE THIS FILE ITSELF:\n${replaced}`, 'The version before is kept, so it can be undone.');
      else if (!ops.length) lines.push(`Open and read, change nothing:\n${name(args.source)}`);
      else if (args.source && !args.output) lines.push(`Continue the file Pandesh made in this chat:\n${name(args.source)}`);
      else lines.push(`Save a new file:\n${name(args.output)}`, ...(args.source ? [`Made from (stays as it is):\n${name(args.source)}`] : []));
      if (ops.length) lines.push('', 'Changes:');
      ops.slice(0, 25).forEach((o, i) => lines.push(`${i + 1}. ${/^(?:set_cell|set_range|append_rows|fill_down|number_format|add_sheet|rename_sheet|totals_row)$/.test(String(o.op)) ? excelOpLine(o as unknown as OfficeOp) : `${String(o.op ?? '')} ${String(o.title ?? o.text ?? '').slice(0, 160)}`}`));
      if (ops.length > 25) lines.push(`and ${ops.length - 25} more`);
    }
    const text = lines.join('\n');
    return text.length > 3000 ? `${text.slice(0, 3000)}…` : text;
  }

  async function runOfficeApp(call: ModelToolCall, ctx?: RunContext): Promise<ToolExecutionResult> {
    const args = { ...((call.arguments ?? {}) as Record<string, unknown>) };
    const look = lookedAt(args, ctx?.cwd);
    if (look) return readOfficeFile(look);
    const own = ownIn(ctx?.correlationId ?? 'default');
    const absArg = (v: unknown) => { const raw = typeof v === 'string' ? v.trim().replace(/^"|"$/g, '') : ''; return !raw ? '' : path.isAbsolute(raw) ? path.resolve(raw) : ctx?.cwd ? path.resolve(ctx.cwd, raw) : raw; };
    const src = absArg(args.source); const out = absArg(args.output);
    const hasOps = Array.isArray(args.operations) && args.operations.length > 0;
    const prior = src ? own.get(fileKey(src)) : undefined;
    const replaced = prior ? null : replacedSource(args, ctx?.cwd);
    // Pandesh's own file of this chat is continued in place; the person's workbook only with replace_source.
    const ownInPlace = Boolean(src && hasOps && prior && fs.existsSync(src) && (!out || fileKey(out) === fileKey(src)));
    const inPlace = replaced ?? (ownInPlace ? src : null);
    const refuse = (why: string, category = 'office_app_failed') => failure(`NOT DONE: ${why}. ${replaced ? `${path.basename(replaced)} was not changed.` : 'Nothing was opened or saved.'}`, category);
    if (replaced) { const bad = replaceProblem(replaced); if (bad) return refuse(bad, 'invalid_arguments'); }
    // The app always saves beside the real place; only a checked result takes it. The state of the file is the one the app is about to read.
    const undo = { ...undoOf(ctx), dataDir: options.dataDir };
    const believed = inPlace ? believedNow(diskState(inPlace)) : null;
    const built = officeJobOf(inPlace ? { ...args, source: inPlace, output: nextVersionOf(inPlace), overwrite: true, replace_source: undefined } : args, ctx?.cwd);
    if ('problem' in built) return refuse(built.problem, 'invalid_arguments');
    const target = inPlace ?? built.job.output; // empty: only a look, nothing is saved
    const draft = target ? nextVersionOf(target) : '';
    const place = inPlace ? { believed: believed!, intent: 'edit' as const, undo, ...(replaced ? {} : { order: { by: 'approval' as const, namedLoss: true } }) } : target ? placeFor(target, args, ctx) : null;
    const cannot = place ? checkCommit({ ...place, path: target }) : null;
    if (cannot) return refuse(cannot.message.replace(/^NOT WRITTEN: /, '').replace(/\.$/, ''));
    if (target) {
      try { fs.mkdirSync(path.dirname(target), { recursive: true }); } catch { return failure(`the folder "${path.dirname(target)}" could not be created`, 'office_app_failed'); }
      try { fs.rmSync(draft, { force: true }); } catch { return refuse(`${path.basename(draft)} from an earlier try is in the way and in use`); }
    }
    let keepDraft = false;
    try {
      const r = await (options.officeRun ?? runOfficeJob)(target ? { ...built.job, output: draft } : built.job, { signal: ctx?.signal });
      let output = target ? r.output.split(draft).join(replaced && !r.ok ? `a checked copy of ${path.basename(target)}` : target).split(path.basename(draft)).join(path.basename(target)) : r.output;
      if (replaced) output = output.replace(/^(?:- )?Source .*$/gm, '').trim();
      const normalizedArguments: Record<string, unknown> = { app: built.job.app, output: target, ...(built.job.source ? { source: built.job.source } : {}), performedBy: 'com' };
      if (!r.ok) return { status: 'failed', exitCode: 1, output: `${output}${replaced ? `\n${path.basename(replaced)} itself was NOT changed.` : ''}`, resultCategory: r.category, normalizedArguments: { ...normalizedArguments, output: '' } };
      if (target) {
        const name = path.basename(target);
        const notInPlace = (why: string, then: string): ToolExecutionResult => { keepDraft = true; return { status: 'succeeded', exitCode: 0, resultCategory: r.category, output: `${r.output}\nNOT IN PLACE: ${why}. The changed version is ${draft}. ${then}`, normalizedArguments: { ...normalizedArguments, output: draft } }; };
        // The version on screen is Pandesh's own shown copy: closed (already saved) so the new one can take its place. One the person has
        // edited there (unsaved changes) stays open, and the file is NOT replaced: that would throw the changes away.
        if (ownInPlace && prior?.shown && (options.officeClose ?? closeShownOfficeFile)(built.job.app, target) === 'unsaved') return notInPlace(`${name} is open on the screen with changes that are not saved, so Pandesh left it open and did NOT replace the file (that would have thrown the changes away)`, `Tell the person: they can save or close ${name} and ask again.`);
        const saved = commitFile({ ...place!, path: target, content: { file: draft, take: true } });
        if (!saved.ok) {
          if (ownInPlace) return notInPlace(`${name} could not be replaced (${saved.message.replace(/^NOT WRITTEN: /, '').replace(/\.$/, '')})`, 'Say so.');
          return refuse(saved.message.replace(/^NOT WRITTEN: /, '').replace(/\.$/, ''));
        }
        if (replaced) { output = `Changed ${target} itself. The version before is kept: "undo that" puts it back (receipt ${saved.undoId}).${saved.note ? ` ${saved.note}` : ''}\n${output}`; Object.assign(normalizedArguments, { replacedSource: true, undoReceiptId: saved.undoId }); }
        else output += `${ownInPlace ? `\nContinued ${name} in place: it is the file Pandesh made earlier in this chat (checked as above, then put in its place).` : ''}${undone(saved.undoId)}${saved.note ? ` ${saved.note}` : ''}`;
        if (!replaced) own.set(fileKey(target), { shown: Boolean(prior?.shown) || own.get(fileKey(target))?.shown === true });
      }
      // "show me" / "leave it open": the checked file opened in its app for the person (show: true; visible: true on a read-only
      // look at an existing file means the same: the person wants to see it). A later version of a file that was shown is shown too.
      const showFile = target || built.job.source || '';
      const wantShow = args.show === true || (!replaced && ((built.job.inspect && args.visible === true) || (!built.job.inspect && Boolean(prior?.shown))));
      if (!showFile || !wantShow) return { status: 'succeeded', exitCode: 0, output, resultCategory: r.category, normalizedArguments };
      const shown = await (options.officeShow ?? showInOfficeApp)(built.job.app, showFile);
      if (shown.shown && !replaced) own.set(fileKey(showFile), { shown: true });
      return { status: 'succeeded', exitCode: 0, output: `${output}\n${shown.text}`, resultCategory: shown.shown ? 'office_app_shown' : r.category, normalizedArguments: { ...normalizedArguments, shown: shown.shown } };
    } finally { if (draft && !keepDraft) try { fs.rmSync(draft, { force: true }); } catch { /* the next call removes it */ } }
  }

  async function run(call: ModelToolCall, ctx?: RunContext): Promise<ToolExecutionResult> {
    const signal = ctx?.signal;
    if (call.name === 'create_office_document') {
      // What was sent, before anything is made of it: the file is compared with this.
      // The title of a deck whose slides were all given stands in the file's properties; a slide of its own for it was not asked for.
      const given = (call.arguments ?? {}) as Record<string, unknown>;
      const deck = /\.pptx$/i.test(String(given.output ?? '')) && Array.isArray(given.slides) && given.slides.length > 0;
      const sent = textsSent(deck || (/\.docx$/i.test(String(call.arguments?.output ?? '')) && !printsTitle(typeof given.title === 'string' ? given.title : undefined, Array.isArray(given.blocks) ? given.blocks as DocBlock[] : [])) ? { ...given, title: undefined } : given, /\.xlsx$/i.test(String(call.arguments?.output ?? '')) ? ['name'] : []);
      const r = await runOffice(call, ctx);
      const raw = String(((call.arguments ?? {}) as Record<string, unknown>).output ?? '').trim();
      if (r.status === 'succeeded' && raw) { const full = path.isAbsolute(raw) ? path.resolve(raw) : ctx?.cwd ? path.resolve(ctx.cwd, raw) : ''; if (full && fs.existsSync(full)) ownIn(ctx?.correlationId ?? 'default').set(fileKey(full), { shown: false }); }
      // Verified completion: the saved file is opened again from disk, independently of the writer's own report.
      if (r.status === 'succeeded' && raw) {
        const full = path.isAbsolute(raw) ? path.resolve(raw) : ctx?.cwd ? path.resolve(ctx.cwd, raw) : '';
        const verification = full ? await verifyOfficeFile(full, sent) : null;
        if (verification && !verification.ok) {
          const now = diskState(full); if (now.kind === 'file') failedHere.set(fileKey(full), now.sha256);
          return { ...r, status: 'failed', exitCode: 1, resultCategory: 'office_document_check_failed', verification, output: `PARTLY DONE: ${verification.detail}. The rest is saved in ${full}. Send the whole document again with these texts in it, under the same name.` };
        }
        if (verification) return { ...r, verification };
      }
      return r;
    }
    if (call.name === 'office_app_edit') {
      const r = await runOfficeApp(call, ctx);
      const saved = (r.normalizedArguments as { output?: unknown } | undefined)?.output;
      const edited = Array.isArray((call.arguments as { operations?: unknown } | undefined)?.operations) && ((call.arguments as { operations: unknown[] }).operations.length > 0);
      // Only a saved file can be read back; a read-only look (no operations) saved nothing.
      if (r.status === 'succeeded' && edited && typeof saved === 'string' && saved) return { ...r, verification: await verifyOfficeFile(saved) };
      return r;
    }
    if (call.name === 'document_ocr') return runOcr(call, signal);
    if (call.name === 'document_read') return runRead(call, signal);
    if (call.name === 'media_download') return runDownload(call, signal);
    if (call.name === 'download_file') return runFileDownload(call, ctx);
    if (call.name === 'export_document_pdf') return runExport(call, ctx);
    return failure(`unknown tool '${call.name}'`, 'invalid_arguments');
  }

  return {
    id: 'document-tools',
    definitions: () => [
      {
        name: 'document_read',
        description: 'Read a PDF, scan or image on this PC and return its text. Uses the text layer when the document has one and OCR when it does not — a scanned invoice therefore returns text instead of nothing. Reads only the file you name, locally; no document content is sent anywhere. Consequential: the person approves the exact file first.',
        parameters: { type: 'object', properties: { path: { type: 'string', description: 'Absolute path to the PDF or image.' } }, required: ['path'] },
      },
      {
        name: 'document_ocr',
        description: 'Read the PICTURE of a scanned page with OCR and return the text with the page it came from. Use this for a scan whose text layer is empty, or to OCR an image. It runs locally on this PC. Consequential: the person approves the exact file first.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute path to the PDF or image.' },
            firstPage: { type: 'number' },
            lastPage: { type: 'number' },
            language: { type: 'string', description: 'OCR language, e.g. "eng" or "deu+eng".' },
          },
          required: ['path'],
        },
      },
      {
        name: 'media_download',
        description: 'Download one media file from an http(s) URL with yt-dlp into Pandesh\'s downloads folder (or a subfolder of it). One URL only, no playlist, size capped, nothing is ever executed. The person approves the exact URL and folder first and stays responsible for the rights to the material. Consequential.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'The http(s) URL to download.' },
            directory: { type: 'string', description: 'Optional subfolder inside Pandesh\'s downloads folder.' },
            format: { type: 'string', description: 'Optional yt-dlp format selector.' },
          },
          required: ['url'],
        },
      },
      {
        name: 'download_file',
        description: 'Download ONE file from a public http(s) address and save it as a file: in the selected folder (a relative path such as downloads/report.pdf means inside that folder) or at a full path. Use this whenever the person asks to download, fetch or save a file from an address; do not use a shell command for it. Nothing is executed. The result gives the size and the SHA-256 that Pandesh measured while writing; pass sha256 to have it compared with a published checksum. The person approves the address and the file first. For a video or audio page use media_download.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'The http(s) address of the file.' },
            output: { type: 'string', description: 'The file to save it as; relative to the selected folder, or a full path.' },
            sha256: { type: 'string', description: 'Optional: the published SHA-256 to compare with.' },
            overwrite: { type: 'boolean', description: 'Replace an existing file; only when the person asked to.' },
          },
          required: ['url', 'output'],
        },
      },
      {
        name: 'create_office_document',
        description: 'Create a real Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file, then read it back from disk and verify it (text, headings and tables; every Excel formula result recomputed by Pandesh; slide titles and bullets). Use this whenever the user wants a Word document, spreadsheet, budget, table or presentation (for a PDF call export_document_pdf directly, never this first), instead of write_file or clicking through Word/Excel/PowerPoint. Excel: put real formulas as {"formula": "SUM(B2:B5)"} so totals stay live. Never invent figures: use numbers the user gave or that a tool returned. Consequential: the person approves the file first.',
        parameters: {
          type: 'object',
          properties: {
            output: { type: 'string', description: 'The file to write (.docx, .xlsx or .pptx); relative to the selected folder or a full path.' },
            title: { type: 'string', description: 'Document or deck title. For Excel it is saved with the file: the rows stay in the cells the person named, and no row is added for the title.' },
            blocks: { type: 'array', description: 'Word content in order. Each: {type: heading|paragraph|bullets|numbered|table, text?, level? (1-3, headings), items? (bullets/numbered), rows? (table: first row is the header)}.', items: { type: 'object' } },
            sheets: { type: 'array', description: 'Excel sheets. Each: {name, rows: [[cell, ...], ...], columnWidths?: [number]}; a cell is text, a number, or {"formula": "SUM(B2:B5)"} (SUM, AVERAGE, MIN, MAX, COUNT, PRODUCT, ROUND and + - * / ^ are checked by Pandesh; other functions and other sheets, such as VLOOKUP(A2,Products!A:C,3,FALSE), are calculated by Excel when it is installed, and the results are in the answer; a formula that fills several cells, such as SORT or FILTER, needs the cells under and beside it empty). Row 1 is the header.', items: { type: 'object' } },
            slides: { type: 'array', description: 'PowerPoint slides (not "blocks"). Each: {title, bullets?: [text], notes?}.', items: { type: 'object' } },
            overwrite: { type: 'boolean', description: 'Replace an existing file; only when the person asked to.' },
          },
          required: ['output'],
        },
      },
      {
        name: 'office_app_edit',
        description: 'Work in the real Word, Excel or PowerPoint app (through COM, on the exact file named, never on whatever document is in front): open an existing file READ-ONLY, change it, save the result as a NEW file, then reopen that file and check it. Use this when the person wants an existing Office file edited or copied with changes, a deck with pictures, or asks for Word/Excel/PowerPoint itself; use create_office_document for a new file written from scratch. The source is never changed (only replace_source: true changes the workbook itself, with undo), the person\'s open windows are not touched, and the app instance Pandesh starts is closed afterwards. Word operations: {op:"set_paragraph", heading:N | match:"some of its current text" | index:N, text} (keeps the paragraph\'s style), {op:"add_paragraph", text, level?:1-3 for a heading}. Excel: {op:"set_cell", cell:"D2", value? | formula:"B2*C2", sheet?}, {op:"totals_row", label?:"Total", sheet?} (a SUM under every numeric column), {op:"append_rows", sheet, rows:[{"Order":"O201","Qty":3}, ...] by column title, or [[cell, ...], ...]} (new rows go under the last row, above a totals row; columns you leave out keep their formula, so give only the typed values), {op:"set_range", sheet, cell:"A1", rows:[[cell, ...], ...]} (a block; a cell is text, a number, "yyyy-mm-dd" or "=formula"), {op:"fill_down", sheet, cell:"K2", formula:"E2*H2"} (down to the last row), {op:"number_format", sheet, range:"C2:D20", format:"#,##0.00"}, {op:"add_sheet", sheet:"Top 5", rows?}, {op:"rename_sheet", sheet, to}. A table is ONE operation with all its rows. Formulas use English function names and commas. PowerPoint: {op:"add_slide", title, text?, image?:"full path of a picture"}; without "source" a new deck is made. Opening the source, saving and reopening are done by the tool: list only the changes, ALL of them in ONE call (a new deck: every slide in operations). A file Pandesh made earlier in this chat is continued in place (give it as source, no output) and shown again if it was shown. To read, summarize, check or answer a question about a file, use read_file, not this tool. Example: {app:"excel", source:"D:\\data\\sales.xlsx", output:"D:\\data\\sales-copy.xlsx", operations:[{op:"set_cell", cell:"D2", formula:"B2*C2"}, {op:"totals_row", label:"Total"}]}. Consequential: the person approves the files first.',
        parameters: {
          type: 'object',
          properties: {
            app: { type: 'string', enum: ['word', 'excel', 'powerpoint'] },
            source: { type: 'string', description: 'The existing file to start from (opened read-only, never changed). Leave out for a new PowerPoint deck or Word document.' },
            output: { type: 'string', description: 'The NEW file to save (.docx, .xlsx or .pptx); full path or relative to the selected folder.' },
            replace_source: { type: 'boolean', description: 'Excel, only when the person asked to change the existing workbook ITSELF ("update sales.xlsx", "add these orders to it"): leave output out. A checked copy takes its place and the version before is kept for undo. Refused while the file is open in Excel.' },
            operations: { type: 'array', items: { type: 'object' }, description: 'The changes, in order (see the description).' },
            visible: { type: 'boolean', description: 'Show the app window while it works (still COM). Default hidden.' },
            show: { type: 'boolean', description: 'When the person asks to see the result or to leave the app open ("show me the edit", "leave Word open"): after the file is saved and checked, open it in the app on their screen and leave it there.' },
            overwrite: { type: 'boolean', description: 'Replace an existing output file; only when the person asked to.' },
          },
          required: ['app'],
        },
      },
      {
        name: 'export_document_pdf',
        description: 'Make a real PDF file on this PC in ONE call: "markdown" (the whole content you write: headings, lists, tables) plus "output" (the .pdf path). No Word or .md file is needed first. Only to convert a file the user already has, give "source" (a .md or .txt file) instead. Markdown formatting is kept; the PDF is printed locally and verified before success is reported. Use this instead of pandoc, LibreOffice or installing a converter. Consequential: the person approves the output file first.',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Path of the .md or .txt file to convert.' },
            markdown: { type: 'string', description: 'The report as Markdown, when there is no source file.' },
            output: { type: 'string', description: 'Path of the .pdf to write. Defaults to the source path with .pdf.' },
            title: { type: 'string', description: 'Optional document title.' },
            overwrite: { type: 'boolean', description: 'Replace an existing PDF; only when the person asked to.' },
          },
        },
      },
    ],
    classify: (toolName) => (toolName === 'document_read' || toolName === 'document_ocr' || toolName === 'media_download' || toolName === 'download_file' || toolName === 'export_document_pdf' || toolName === 'create_office_document' || toolName === 'office_app_edit' ? 'consequential' : 'read_only'),
    // Reading one document inside the folder the user selected needs no card (Core checks real paths); anywhere else it asks.
    // The same edit asked again (after an undo, or five more rows) is a new edit, not the stored result of the first.
    replayable: (toolName) => toolName !== 'office_app_edit',
    readTarget: (toolName, args, context) => toolName === 'office_app_edit' ? lookedAt(args, context?.cwd) : (toolName === 'document_read' || toolName === 'document_ocr') && typeof args.path === 'string' && args.path.trim() ? args.path.trim() : null,
    health: () => {
      const resolved = toolsFor();
      const missing = [
        resolved.tesseract || ppOcrHome() ? null : 'Tesseract OCR',
        resolved.pdftoppm ? null : 'Poppler (pdftoppm)',
        resolved.pdftotext ? null : 'Poppler (pdftotext)',
      ].filter(Boolean) as string[];
      const browser = options.browserBin === undefined ? resolveHostBrowserBin() : options.browserBin;
      if (missing.length === 3 && browser) {
        return { state: 'degraded', reason: `no OCR tool is installed (missing ${missing.join(', ')}); PDF export still works`, checkedAt: nowIso() };
      }
      if (missing.length === 3) {
        return { state: 'unavailable', reason: `no document tool is installed (missing ${missing.join(', ')})`, checkedAt: nowIso() };
      }
      if (missing.length > 0) {
        return { state: 'degraded', reason: `missing ${missing.join(', ')}`, checkedAt: nowIso() };
      }
      return { state: 'available', checkedAt: nowIso() };
    },
    prepare: async (toolName, given, context) => { const args = withReplaced(toolName, given, context?.cwd); return (toolName === 'office_app_edit' || toolName === 'create_office_document' ? { ...args, card: officeCard(toolName, args) }
      : toolName === 'export_document_pdf' && typeof args.placeholders === 'string' ? { ...args, card: `${args.replacesSha256 ? REPLACES : 'Create this file:'}\n${String(args.output ?? '')}\n\n${args.placeholders}\n\n${String(args.markdown ?? '').slice(0, 1500)}` } : args); },
    // An export that cannot happen (no source, bad arguments, an existing PDF without overwrite) gets no approval card.
    precheck: (toolName, args, context) => {
      // A relative output is resolved against the selected folder only when it runs; the precheck judges full paths.
      if (toolName === 'create_office_document') {
        const out = typeof args?.output === 'string' ? args.output.trim() : '';
        if (out && !path.isAbsolute(out)) {
          const kind = officeKindOf(out); const content = kind ? officeContent(kind, args ?? {}) : {};
          if ('problem' in content || !context?.cwd) return 'problem' in content ? officeRefusal(args ?? {}, String(content.problem)) : null;
        }
        const c = validateOffice(args ?? {}, context?.cwd);
        return 'error' in c ? officeRefusal(args ?? {}, String(c.error.output)) : null;
      }
      if (toolName === 'office_app_edit') {
        const paths = [args?.output, args?.source].filter((v) => typeof v === 'string' && v.trim()) as string[];
        if (!context?.cwd && paths.some((p) => !path.isAbsolute(p.trim().replace(/^"|"$/g, '')))) return null;
        const replaced = replacedSource(args ?? {}, context?.cwd);
        if (replaced && !madeHere(replaced)) {
          const bad = replaceProblem(replaced);
          if (bad) return `NOT DONE: ${bad}. ${path.basename(replaced)} was not changed.`;
        }
        const built = officeJobOf(replaced ? { ...args, output: nextVersionOf(replaced), overwrite: true, replace_source: undefined } : args ?? {}, context?.cwd);
        const forms: Record<string, unknown> = { excel: { op: 'set_cell', cell: 'B2', value: 12 }, word: { op: 'add_paragraph', text: '...' }, powerpoint: { op: 'add_slide', title: '...', text: '...' } };
        const endings: Record<string, string> = { excel: 'xlsx', word: 'docx', powerpoint: 'pptx' }; const app = String(args?.app ?? '').toLowerCase() in forms ? String(args.app).toLowerCase() : 'excel';
        return 'problem' in built ? problemText(toolName, { wrong: built.problem, ...(/protected|write-protected|open in/i.test(built.problem) ? {} : { example: { app, source: `<existing>.${endings[app]}`, output: `<new>.${endings[app]}`, operations: [forms[app]] } }) }) : null;
      }
      if (toolName === 'download_file') {
        const out = typeof args?.output === 'string' ? args.output.trim() : '';
        if (out && !path.isAbsolute(out)) { const u = resolveMediaUrl(args?.url); return u.error ? `NOT DONE: ${u.error.output}.` : null; }
        const c = validateFileDownload(args ?? {});
        return 'error' in c ? `NOT DONE: ${c.error.output}.` : null;
      }
      if (toolName !== 'export_document_pdf') return null;
      const checked = validateExport(args ?? {});
      return 'error' in checked ? problemText(toolName, { wrong: String(checked.error.output), ...(/exist|holds credentials|larger than|no Edge/.test(String(checked.error.output)) ? {} : { example: { markdown: '# Packing list\n\n- Tent\n- Pad', output: 'D:\\Trip\\packing.pdf' } }) }) : null;
    },
    redactArguments: (_toolName, args) => ({ ...args, ...(typeof args.markdown === 'string' && args.markdown.length > 400 ? { markdown: `${args.markdown.slice(0, 400)}… (${args.markdown.length} characters)` } : {}) }),
    run,
  };
}

/** Why an Office file cannot be written as sent: the field, what is wrong with it, and a call that is right for this kind of file. */
function officeRefusal(args: Record<string, unknown>, wrong: string): string {
  const kind = officeKindOf(String(args.output ?? '')) ?? (Array.isArray(args.sheets) ? 'xlsx' : Array.isArray(args.slides) ? 'pptx' : 'docx');
  const [field, form] = ({ docx: ['blocks', [{ type: 'heading', text: 'Trip' }, { type: 'bullets', items: ['Tent', 'Pad'] }]], xlsx: ['sheets', [{ name: 'Costs', rows: [['Item', 'EUR'], ['Tent', 80]] }]], pptx: ['slides', [{ title: 'Trip', bullets: ['Tent', 'Pad'] }]] } as const)[kind];
  const inContent = /^NOT SAVED: |\bneeds "|\bblock \d|\bcell |\bsheet \d/.test(wrong);
  const said = wrong.replace(/^NOT SAVED: /, '').replace(/\. Nothing was written\.?$/, '');
  return problemText('create_office_document', { field: inContent ? field : 'output', wrong: said, ...(/for example/.test(said) || !inContent ? {} : { example: { output: `<name>.${kind}`, [field]: form } }) });
}
const SLIDES_FORM = 'a .pptx needs "slides", one entry for each slide, for example "slides": [{"title": "Our garden", "bullets": ["Since 2019", "40 beds"]}, {"title": "What it costs", "bullets": ["12 euros a month"]}]';
/** What a call wants to have written, in the form the writers take, or what is wrong with it. Called before the card and again when it is written. */
export function officeContent(kind: OfficeKind, args: Record<string, unknown>): { blocks: DocBlock[] } | { sheets: SheetInput[] } | { slides: SlideInput[] } | { problem: string } {
  const some = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0;
  if (kind === 'docx') return some(args.blocks) ? normalizeDocBlocks(args.blocks) : { problem: 'a .docx needs "blocks", for example "blocks": [{"type": "heading", "text": "Our garden"}, {"type": "paragraph", "text": "..."}]' };
  if (kind === 'xlsx') return some(args.sheets) ? normalizeSheets(args.sheets) : { problem: 'a .xlsx needs "sheets", for example "sheets": [{"name": "Costs", "rows": [["Item", "Price"], ["Seeds", 12], ["Total", {"formula": "SUM(B2:B2)"}]]}]' };
  if (some(args.slides)) return normalizeSlides(args.slides, args.blocks);
  return (some(args.blocks) ? slidesFromBlocks(args.blocks) : null) ?? { problem: SLIDES_FORM };
}

/** What document blocks say, as the points of a slide: every text of them, a table row as one line. */
function pointsOf(raw: unknown, without = ''): string[] | { problem: string } {
  const normal = normalizeDocBlocks(raw);
  if ('problem' in normal) return normal;
  return normal.blocks.flatMap((b) => (b.type === 'table' ? (b.rows ?? []).map((r) => r.join(' | ')) : b.items ?? [String(b.text ?? '')])).filter((t) => t.trim() && t.trim().toLowerCase() !== without.trim().toLowerCase());
}

/**
 * Slides as models really send them: the points under another name, as one text, or as the blocks of a document inside the slide
 * (23 December 2026: five slides came that way and were saved with nothing but their titles). Blocks beside the slides are the
 * title slide. Everything that was sent stands on a slide, or the call comes back.
 */
export function normalizeSlides(raw: unknown[], blocks?: unknown): { slides: SlideInput[] } | { problem: string } {
  const slides: SlideInput[] = [];
  for (const [i, entry] of raw.entries()) {
    if (typeof entry === 'string') { slides.push({ title: entry }); continue; }
    const s = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const where = `slide ${i + 1}`;
    const title = [s.title, s.heading, s.name].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
    const bullets: string[] = [];
    for (const v of [s.bullets, s.points, s.items, s.content, s.text, s.body, s.blocks]) {
      if (v === undefined || v === null || v === '') continue;
      const parts = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '')) : null;
      if (!parts) return { problem: `${where}: its points must be a list of texts` };
      const texts = parts.map((p) => (v === s.blocks ? null : itemText(p)));
      if (!texts.includes(null)) { bullets.push(...texts.map(String).filter((t) => t.trim())); continue; }
      const points = pointsOf(parts, title);
      if ('problem' in points) return { problem: `${where}: ${points.problem}` };
      bullets.push(...points);
    }
    if (!title && !bullets.length) return { problem: `${where} has no "title" and no "bullets"` };
    slides.push({ title: title ?? '', ...(bullets.length ? { bullets } : {}), ...(typeof s.notes === 'string' && s.notes.trim() ? { notes: s.notes } : {}) });
  }
  if (!Array.isArray(blocks) || !blocks.length) return { slides };
  const normal = normalizeDocBlocks(blocks);
  if ('problem' in normal) return { problem: `"blocks" beside "slides": ${normal.problem}` };
  const heading = normal.blocks.find((b) => b.type === 'heading')?.text ?? '';
  const points = pointsOf(blocks, heading) as string[];
  const same = slides.find((s) => s.title.trim().toLowerCase() === heading.trim().toLowerCase());
  if (same) { const more = points.filter((p) => !(same.bullets ?? []).includes(p)); if (more.length) same.bullets = [...more, ...(same.bullets ?? [])]; } else slides.unshift({ title: heading, ...(points.length ? { bullets: points } : {}) });
  return { slides };
}

/**
 * A deck written like a document: every heading starts a slide, and what follows it are its points. Only when that is plain: at least two
 * headings, nothing before the first one, no table. Null otherwise.
 */
export function slidesFromBlocks(raw: unknown[]): { slides: SlideInput[] } | null {
  const normal = normalizeDocBlocks(raw); if ('problem' in normal) return null;
  const blocks = normal.blocks.filter((b) => b.type !== 'paragraph' || String(b.text ?? '').trim());
  if (blocks[0]?.type !== 'heading' || blocks.filter((b) => b.type === 'heading').length < 2 || blocks.some((b) => b.type === 'table')) return null;
  const slides: Array<SlideInput & { bullets: string[] }> = [];
  for (const b of blocks) {
    if (b.type === 'heading') slides.push({ title: String(b.text), bullets: [] });
    else slides[slides.length - 1].bullets.push(...(b.type === 'paragraph' ? String(b.text).split('\n') : b.items ?? []).map((x) => String(x).trim()).filter(Boolean));
  }
  return { slides };
}

/** One point of a list: a text, a number, or an object that holds just one text. Null when it is anything else. */
function itemText(v: unknown): string | null {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  const texts = Object.values(v as object).filter((x) => typeof x === 'string' && x.trim());
  return !Array.isArray(v) && texts.length === 1 ? String(texts[0]) : null;
}
/** The rows of a table written as Markdown, or null. */
function markdownRows(text: string): string[][] | null {
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('|') && l.length > 2).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const body = rows.filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c)));
  return rows.length > body.length && body.length ? body : null;
}

/**
 * Build 305. Live acceptance on Build 304: the model sent {"type":"paragraph","content":"..."} instead of "text"; the tool
 * saved a document with only its title and reported it "saved and verified", so the person got a thinner document than
 * they asked for. The text of a block is now also read from "content" (and "value"), and a block that carries nothing the
 * document can show is refused before anything is written, naming the block.
 */
export function normalizeDocBlocks(raw: unknown): { blocks: DocBlock[] } | { problem: string } {
  if (!Array.isArray(raw)) return { problem: '"blocks" must be a list' };
  const blocks: DocBlock[] = [];
  const ownBlock = new Set<DocBlock>();
  for (let i = 0; i < raw.length; i++) {
    const b0 = (raw[i] && typeof raw[i] === 'object' ? raw[i] : {}) as Record<string, unknown>;
    // The block's kind as its key (mission run 2026-12-13): {"paragraph": {"text": "..."}}, {"paragraph": "..."},
    // {"heading": 3, "text": "..."}, {"heading": "Title"}.
    const inner = (v: unknown) => (typeof v === 'string' ? { text: v } : v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
    const b: Record<string, unknown> = b0.type !== undefined ? b0
      : inner(b0.paragraph) ? { ...b0, ...inner(b0.paragraph), type: 'paragraph' }
        : typeof b0.heading === 'number' ? { ...b0, type: 'heading', level: b0.level ?? b0.heading }
          : inner(b0.heading) ? { ...b0, ...inner(b0.heading), type: 'heading' }
            // {"bullets": ["a", "b"]}, {"table": [[...]]}, {"level": 1, "text": "Title"} (a letter, 23 December 2026).
            : (['bullets', 'numbered'] as const).some((k) => Array.isArray(b0[k])) ? { ...b0, type: Array.isArray(b0.bullets) ? 'bullets' : 'numbered', items: b0.bullets ?? b0.numbered }
              : Array.isArray(b0.table) || Array.isArray(b0.rows) ? { ...b0, type: 'table', rows: b0.table ?? b0.rows }
                : typeof b0.level === 'number' && typeof b0.text === 'string' ? { ...b0, type: 'heading' }
                  : b0;
    const type = String(b.type ?? 'paragraph').trim().toLowerCase() as DocBlock['type'];
    const text = [b.text, b.content, b.value].find((v) => typeof v === 'string' && v.trim().length > 0) as string | undefined;
    // The points of a list: under another of its names, as the lines of a text, or one point for each block (then joined to one list below).
    const lines = (v: string) => v.split(/\r?\n|&#10;/).map((x) => x.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '').trim()).filter(Boolean);
    const listed = [b.items, b.content, b.bullets, b.points].find((v) => Array.isArray(v)) as unknown[] | undefined;
    const items = listed ? listed.map(itemText) : (type === 'bullets' || type === 'numbered') && text ? lines(text) : undefined;
    const where = `block ${i + 1} (${type})`;
    if (type === 'heading' || type === 'paragraph') {
      if (!text) {
        // Space between two paragraphs, written as an empty one (23 Dec 2026: a letter was refused for it). No text at all is a slip.
        if ([b.text, b.content, b.value].some((v) => typeof v === 'string')) { if (type === 'paragraph') blocks.push({ type, text: '' }); continue; }
        return { problem: `${where} has no "text"` };
      }
      blocks.push({ ...(b as unknown as DocBlock), type, text });
    } else if (type === 'bullets' || type === 'numbered') {
      if (items?.includes(null)) return { problem: `${where}: every entry of "items" is one text, for example "items": ["Passport", "Charger"]` };
      if (!items || !items.some((x) => String(x ?? '').trim())) return { problem: `${where} has no "items"` };
      // A line above the points ("Items to pack:") is a paragraph of its own: the list has no place for it, and it was lost.
      if (listed && text) blocks.push({ type: 'paragraph', text });
      const before = blocks[blocks.length - 1];
      if (!listed && items.length === 1 && before?.type === type && ownBlock.has(before)) { before.items!.push(items[0]!); continue; }
      const made: DocBlock = { type, items: items as string[] };
      if (!listed) ownBlock.add(made);
      blocks.push(made);
    } else if (type === 'table') {
      const rows = Array.isArray(b.rows) && b.rows.length ? b.rows : text ? markdownRows(text) : null;
      if (!rows) return { problem: `${where} has no "rows"` };
      if (text && rows === b.rows) blocks.push({ type: 'paragraph', text });
      blocks.push({ type, rows: rows as DocBlock['rows'] });
    } else {
      return { problem: `${where}: the type must be heading, paragraph, bullets, numbered or table` };
    }
  }
  if (!blocks.some((b) => b.type !== 'paragraph' || String(b.text ?? '').trim())) return { problem: '"blocks" holds no text' };
  return { blocks };
}

/**
 * Build 305: Excel cells as models actually send them. A formula arrives as {"formula": "SUM(B2:B4)"}, as the text
 * "=SUM(B2:B4)", or misplaced into the key ({"formula:SUM(B2:B4)": null}, which crashed the writer in live acceptance
 * and left a CSV saved under an .xlsx name). Anything that is not text, a number or a formula is refused by cell address.
 */
export function normalizeSheets(raw: unknown): { sheets: SheetInput[] } | { problem: string } {
  if (!Array.isArray(raw)) return { problem: '"sheets" must be a list' };
  const sheets: SheetInput[] = [];
  for (let s = 0; s < raw.length; s++) {
    const sheet = (raw[s] && typeof raw[s] === 'object' ? raw[s] : {}) as Record<string, unknown>;
    if (!Array.isArray(sheet.rows) || sheet.rows.length === 0) return { problem: `sheet ${s + 1} has no "rows"` };
    const rows: SheetInput['rows'] = [];
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      if (!Array.isArray(row)) return { problem: `sheet ${s + 1}, row ${r + 1} must be a list of cells` };
      const out: SheetInput['rows'][number] = [];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c] as unknown;
        const addr = `${String.fromCharCode(65 + (c % 26))}${r + 1}`;
        if (cell === null || cell === undefined || typeof cell === 'number' || typeof cell === 'boolean') { out.push((cell ?? null) as number | boolean | null); continue; }
        if (typeof cell === 'string') {
          if (/^=\s*\S/.test(cell)) { const f = cell.replace(/^=\s*/, ''); const bad = formulaSyntaxProblem(f); if (bad) return { problem: `cell ${addr} on sheet ${s + 1}: the formula =${f} ${bad}` }; out.push({ formula: f }); } else out.push(cell);
          continue;
        }
        if (typeof cell === 'object' && !Array.isArray(cell)) {
          const o = cell as Record<string, unknown>;
          const keys = Object.keys(o);
          const inKey = keys.length === 1 ? /^=?\s*formula\s*[:=]\s*=?\s*(\S.*)$/i.exec(keys[0]) : null;
          const formula = typeof o.formula === 'string' && o.formula.trim() ? o.formula.trim().replace(/^=\s*/, '') : inKey ? inKey[1].trim() : null;
          if (formula) { const bad = formulaSyntaxProblem(formula); if (bad) return { problem: `cell ${addr} on sheet ${s + 1}: the formula =${formula} ${bad}` }; out.push({ formula }); continue; }
          const plain = [o.value, o.text].find((v) => typeof v === 'string' || typeof v === 'number');
          if (plain !== undefined) { out.push(plain as string | number); continue; }
        }
        return { problem: `cell ${addr} on sheet ${s + 1} is not text, a number or {"formula": "SUM(B2:B4)"}` };
      }
      rows.push(out);
    }
    const live = withLiveFigures(pulledIntoColumns(rows)); const baked = circularFormula(live) ?? bakedInNumbers(live);
    if (baked) return { problem: `sheet ${s + 1}: ${baked}` };
    sheets.push({ ...(sheet as unknown as SheetInput), rows: live });
  }
  return { sheets };
}

/** The yt-dlp binary, when it is installed. */
export function resolveDownloadBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = ['yt-dlp', 'yt-dlp.exe'];
  for (const candidate of candidates) {
    const found = findOnPath(candidate, env);
    if (found) return found;
  }
  return null;
}

function findOnPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* absent */ }
  }
  const local = env.LOCALAPPDATA;
  if (local) {
    const candidate = path.join(local, 'Python', 'Scripts', name);
    try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* absent */ }
    const scripts = path.join(local, 'Python', 'bin', name);
    try { if (fs.statSync(scripts).isFile()) return scripts; } catch { /* absent */ }
  }
  return null;
}
