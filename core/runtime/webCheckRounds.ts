/**
 * What happens after Pandesh has run a page or game that was built this turn and something did not pass.
 *
 * Two different things can be wrong: the page, or the checks the model wrote for it. A working tic-tac-toe was handed to a bigger
 * model because its checks clicked on the text "0" of cells that are empty (2026-12-23). So when Pandesh's own look says the page
 * works, the checks are what is repaired, and if some still do not pass, one closed question decides whose fault it is.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { askLoadedModel, type AnswerCheckDeps } from './answerDelivered';
import { hardToReadIn } from './pageContrast';
import { extractToolResultText } from './replyReading';
import type { Call } from './turnFacts';
import { browserDidNotStart, checkWebArtifact, formatWebArtifactReport, pageFailed, parseWebChecks, unreadWebChecks, worksInOwnLook, type WebArtifactReport } from './webArtifactCheck';

/** A page that was run, or the reason why it could not be. */
export interface RunPage { file?: string; text: string; report: WebArtifactReport | null; checks: unknown; /** The model ran it itself, and it passed. */ passed?: boolean; /** Pandesh's own browser did not come up: nothing is known about the page. */ notRun?: true; /** Only the source is there, or what was built is older than it. */ unbuilt?: true }
export const passes = (p: RunPage): boolean => p.passed ?? p.report?.passed === true;
/** Something is there that the model can put right. */
export const needsWork = (p: RunPage): boolean => !passes(p) && !p.notRun;

const onlyChecksOpen = (p: RunPage): boolean => Boolean(p.report && !p.report.passed && worksInOwnLook(p.report));

/** What the model reads about pages that do not pass (turnEndGate.ts puts it in its message). */
export function pageFinding(pages: RunPage[]): string {
  const open = pages.filter(needsWork);
  const seen = `Pandesh opened and ran what you built:\n${open.map((p) => p.text).join('\n\n')}\n`;
  const again = 'call verify_web_artifact again with behaviour checks for EVERY feature the user asked for, using known answers';
  if (open.length && open.every(onlyChecksOpen)) {
    return `${seen}The page works: it opens without errors and reacts to input. What is open are your checks. Do not rewrite the page for them${open.some((p) => hardToReadIn(p.text)) ? '; change in it only the colours that are named as hard to read' : ''}. Look at each check that did not pass: does it point to something that is on the page (see the list), does it take all the steps, does it expect the words the page really shows? Correct it and ${again}. Change the page only where a correct check shows that it does the wrong thing.`;
  }
  return `${seen}The user asked for a working product. Fix what fails now (rewrite the file with write_file), then ${again}.`;
}

const WRITES = /^(?:write_file|edit_file|apply_patch)$|^propose_|file_change/;

/** A page whose script a browser cannot read as it is: a build makes the page out of it. */
const SOURCE_PAGE = /<script\b[^>]*\bsrc\s*=\s*["'][^"']+\.(?:jsx|tsx|ts|vue|svelte)(?:\?[^"']*)?["']/i;
const changedAt = (f: string): number => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
/**
 * What to open for a page. A website in React was opened as its bare index.html: an empty page without errors, and the person read
 * "PASSED" (test copy, 29 Dec 2026). `page` is what the build made of it; null when there is none, or an older one than the last change.
 */
export function pageToOpen(file: string, written: readonly string[]): { page: string | null; source: boolean } {
  let html = ''; try { html = fs.readFileSync(file, 'utf8'); } catch { return { page: file, source: false }; }
  if (!SOURCE_PAGE.test(html)) return { page: file, source: false };
  const dir = path.dirname(file); const outs = ['dist', 'build'].map((d) => path.join(dir, d));
  const last = Math.max(0, ...[file, ...written].filter((f) => /\.(?:html?|css|s[ac]ss|less|[cm]?[jt]sx?|vue|svelte|json|svg)$/i.test(f) && !outs.some((o) => !path.relative(o, f).startsWith('..')) && !path.relative(dir, f).startsWith('..')).map(changedAt));
  return { page: outs.map((o) => path.join(o, 'index.html')).find((f) => changedAt(f) >= last && changedAt(f) > 0) ?? null, source: true };
}

/** The source page a written part belongs to: the nearest index.html above it. A turn that changed only parts of a website changed the website. */
export function pagesOfParts(root: string, written: readonly string[]): string[] {
  const out = new Set<string>();
  for (const f of written) {
    if (!/\.(?:jsx|tsx|vue|svelte|css|s[ac]ss|[cm]?[jt]s)$/i.test(f) || /[\\/](?:node_modules|dist|build)[\\/]/.test(f) || path.relative(root, f).startsWith('..')) continue;
    for (let dir = path.dirname(f); !path.relative(root, dir).startsWith('..'); dir = path.dirname(dir)) {
      const page = path.join(dir, 'index.html');
      if (fs.existsSync(page)) { if (pageToOpen(page, []).source) out.add(page); break; }
      if (path.dirname(dir) === dir) break;
    }
  }
  return [...out];
}

/**
 * Runs the pages and games this turn wrote. A page is run again after every change and never twice for the same state, so what is said
 * about it is never about an older one. The model's own verify_web_artifact counts when it passed after the last write.
 */
export class PageLooks {
  private readonly ran = new Map<string, RunPage>();
  constructor(private readonly deps: { root: string; calls: Call[]; written: () => string[]; signal?: AbortSignal; record: (facts: Record<string, unknown>) => void; run?: typeof checkWebArtifact }) {}

  /** The pages Pandesh itself ran, as they are now. */
  ranByCore(): RunPage[] { return [...this.ran.values()]; }

  async look(): Promise<RunPage[]> {
    const { root, calls, signal } = this.deps;
    const out: RunPage[] = [];
    const written = this.deps.written(); const seen = new Set<string>();
    for (const asWritten of [...written, ...pagesOfParts(root, written)].filter((f) => /\.html?$/i.test(f) && fs.existsSync(f) && !path.relative(root, f).startsWith('..'))) {
      const open = pageToOpen(asWritten, written); const file = open.page ?? asWritten;
      if (seen.has(path.resolve(file).toLowerCase())) continue; seen.add(path.resolve(file).toLowerCase());
      const rel = path.relative(root, file).replace(/\\/g, '/');
      if (!open.page) {
        out.push({ file: rel, text: `NOT LOOKED AT: ${rel} is the source of a page, and ${['dist', 'build'].some((d) => fs.existsSync(path.join(path.dirname(file), d, 'index.html'))) ? 'what was built from it is older than your last change' : 'nothing was built from it yet'}. Build it with the project's own build command (run_checks), then it is opened.`, report: null, checks: null, unbuilt: true });
        this.deps.record({ file: rel, passed: false, unbuilt: true }); continue;
      }
      const done = calls.filter((t) => t.status === 'completed' || t.status === 'failed');
      const looks = done.map((t, i) => ({ t, i })).filter(({ t }) => { const p = (t.args as { path?: unknown } | undefined)?.path; return t.tool === 'verify_web_artifact' && typeof p === 'string' && path.resolve(root, p.trim()) === path.resolve(file); });
      let lastWrite = -1; done.forEach((t, i) => { if (t.status === 'completed' && WRITES.test(t.tool)) lastWrite = i; });
      const last = looks.at(-1);
      const mine = this.ran.get(file);
      if (last && last.i > lastWrite) {
        if (mine && (last.t.args as { initiatedBy?: string }).initiatedBy === 'core_build_check') { out.push(mine); continue; }
        if (last.t.status === 'completed' && !(last.t.result as { isError?: boolean } | undefined)?.isError && !/^OPENS WITHOUT ERRORS\b/.test(extractToolResultText(last.t.result))) {
          this.ran.delete(file);
          out.push({ file: rel, text: extractToolResultText(last.t.result), report: null, checks: null, passed: true });
          continue;
        }
      }
      if (signal?.aborted) { if (mine) out.push(mine); continue; }
      const checks = [...looks].reverse().map(({ t }) => (t.args as { checks?: unknown } | undefined)?.checks).find((c) => c !== undefined);
      let page: RunPage;
      try {
        const report = await (this.deps.run ?? checkWebArtifact)({ ...(open.source ? { workspaceRoot: path.dirname(file), relativePath: path.basename(file), built: true } : { workspaceRoot: root, relativePath: rel }), checks: parseWebChecks(checks), unreadChecks: unreadWebChecks(checks), signal });
        page = { file: rel, text: formatWebArtifactReport(report), report, checks };
      } catch (err) {
        const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
        page = browserDidNotStart(err) ? { file: rel, text: `NOT LOOKED AT: Pandesh's own browser did not start (${why}). This says nothing about ${rel}.`, report: null, checks, notRun: true }
          : { file: rel, text: `FAILED: ${rel} could not be run (${why})`, report: null, checks };
      }
      const wrong = !passes(page) && !page.notRun && (!page.report || pageFailed(page.report));
      calls.push({ tool: 'verify_web_artifact', args: { path: rel, checks, initiatedBy: 'core_build_check' }, result: { content: [{ type: 'text', text: page.text }], isError: wrong }, status: wrong ? 'failed' : 'completed' });
      this.deps.record({ file: rel, passed: passes(page) });
      this.ran.set(file, page);
      out.push(page);
    }
    return out;
  }
}

const JUDGE = 'You compare one automatic check with the page it was run on. Answer with exactly one word: PAGE or CHECK.';

/** Whether the page does not do what was asked for. Only a clear "PAGE" counts against a page that works in Pandesh's own look. */
export async function pageIsAtFault(deps: AnswerCheckDeps, request: string, page: RunPage): Promise<boolean> {
  if (page.notRun || page.unbuilt || (page.report && !pageFailed(page.report) && !page.report.checks.some((c) => !c.passed))) return false;
  if (!onlyChecksOpen(page)) return true;
  const failed = page.report!.checks.filter((c) => !c.passed && !tooSlowToWait(c));
  // No check that could be read, or only waits that Pandesh's own window was too slow for: nothing speaks against the page.
  if (!failed.length) return false;
  const answer = await askLoadedModel(deps, [
    { role: 'system', content: JUDGE },
    { role: 'user', content: `The user asked for:\n<<<\n${request.trim().slice(0, 1_500)}\n>>>\n\nThe page opens without errors and reacts to input. What is on it:\n${page.report!.elements.join('\n')}\n\nThe checks as they were written:\n${JSON.stringify(page.checks ?? []).slice(0, 4_000)}\n\nThese did not pass:\n${failed.map((c) => `- ${c.name}: ${c.detail}`).join('\n').slice(0, 3_000)}\n\nDo they show that the page does not do what the user asked for (PAGE)? Or do they ask the wrong thing: an element that this page has in another form, too few steps, other words than the page uses (CHECK)? Answer PAGE or CHECK.` },
  ]);
  return /\bPAGE\b/i.test(answer ?? '') && !/\bCHECK\b/i.test(answer ?? '');
}

/** "Only 19 of the 45 seconds went by for the page": the test window has no graphics card. A music box that works was called "not working yet" for it (27 Dec 2026). */
const tooSlowToWait = (c: { detail: string }): boolean => /\bseconds went by for the page\b/.test(c.detail);

/** Lines of the report that say nothing to the person. The model has them in the tool's result. */
const FOR_THE_MODEL = /^- (?:Screenshot: |No errors while |No buttons found|A page to read:|The page reacts to input|Keyboard input changes|The page animates )/;

/** The line under the answer. A page that works is not called broken because a check was. */
export function buildNote(page: RunPage, atFault: boolean): string {
  if (passes(page)) {
    // A page to read or to print: nothing was found and nothing could be tried, so there is nothing to tell (a printed plan carried six lines of it).
    const lines = page.text.split('\n').filter((l) => !FOR_THE_MODEL.test(l));
    if (/^- A page to read:/m.test(page.text) && lines.length <= 1) return '';
    return `**Checked by Pandesh (ran it):** ${lines.join('\n')}`;
  }
  if (page.unbuilt) return `**Not looked at by Pandesh:** ${page.file ?? 'the page'} has to be built before it can be opened, and there is no build of its last state. So nobody has seen yet whether it works.`;
  if (page.notRun) return `**Not looked at by Pandesh:** its own browser did not start, so ${page.file ?? 'the page'} is saved but was not tried. Please open it yourself.`;
  if (atFault || !page.report) return `**Checked by Pandesh (ran it) — not working yet:** ${page.text}`;
  const open = page.report.checks.filter((c) => !c.passed).map((c) => `"${c.name}"`); const slow = page.report.checks.some((c) => !c.passed && tooSlowToWait(c));
  const proved = page.report.checks.filter((c) => c.passed).map((c) => `"${c.name}"`);
  return `**Checked by Pandesh (ran it):** ${page.report.file} opens without errors${page.report.reaction === 'reacts' ? ' and reacts to input' : ''}.${page.report.deadControls.length ? ` Nothing visible happened on: ${page.report.deadControls.map((n) => `"${n}"`).join(', ')}.` : ''}${proved.length ? ` Checked and right: ${proved.join(', ')}.` : ''} Not checked: ${open.length ? `${open.join(', ')} (${slow ? 'my test window is too slow to wait that long' : 'the check did not fit the page'})` : 'whether every feature you asked for is there'}. Please try that yourself.`;
}
