/**
 * "JARVIS can build" S1 (Build 255): Pandesh checks a web page or game it built by running it, not by reading it.
 *
 * Motivating case: a Rubik's cube page shipped with a "solve" that only replayed the scramble backwards, and the turn
 * counted as verified because the HTML parsed. Here the page is opened in a headless browser and judged on what it does:
 *
 * - Floor (always, Core's own): the page loads with no uncaught error, no console error and no missing local file; every
 *   visible control does something observable when used (the DOM, a form value, the title or a canvas changes); keyboard
 *   handlers react to arrows/space when the page is otherwise still. Static stub signs in the source are reported.
 * - The model's acceptance checks (optional): steps (click/fill/key/wait) and expectations on elements or the page text,
 *   each run on a freshly loaded page, so one check cannot lean on another's state.
 *
 * External requests are blocked (the page must work on its own; nothing leaves the PC) and reported.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  applyStep,
  browserOutputDir,
  evaluate,
  isInsideWorkspace,
  resolveWorkspacePage,
  sleep,
  waitForPageReady,
  withInspectedPage,
  type BrowserInspectStep,
  type CdpSession,
} from './browserInspection';
import { PAGE_LOCATOR_RUNTIME, describeLocator, parsePageLocator, type PageLocator } from './pageLocator';
import { resolveHostBrowserBin } from './hostBrowserBin';

export interface WebExpectation {
  /** The element to look at (role/name, label, text or css). Omit to look at the whole page text. */
  locator?: PageLocator;
  /** Its text (or the page text) must include this. */
  textIncludes?: string;
  /** Its text (or the page text) must not include this. */
  textExcludes?: string;
  /** Its value (inputs) must equal this. */
  valueIs?: string;
  /** It must be visible (true) or hidden/missing (false). */
  visible?: boolean;
  /** Its text/value (or, without a locator, the page or a canvas) must differ from before the check's steps. */
  changes?: boolean;
}

export interface WebCheck {
  name: string;
  steps: BrowserInspectStep[];
  expect: WebExpectation[];
}

export interface WebCheckOutcome { name: string; passed: boolean; detail: string }

export interface WebArtifactReport {
  file: string;
  passed: boolean;
  /** Uncaught errors, console errors, missing local files. */
  loadErrors: string[];
  /** Requests to other hosts that were blocked. */
  externalBlocked: string[];
  /** Controls that did nothing observable when clicked. */
  deadControls: string[];
  /** Controls that did nothing, but whose name says that may be right on a fresh page (reset, clear, stop, ...). */
  quietControls: string[];
  controlsTried: number;
  keyboard: 'none' | 'reacts' | 'animates' | 'no_reaction';
  stubSigns: string[];
  checks: WebCheckOutcome[];
  screenshotPath?: string;
  pageTextSample: string;
}

const MAX_CONTROLS = 15;
const MAX_CHECKS = 12;
const QUIET_OK = /\b(?:reset|clear|stop|pause|cancel|close|back|undo|restart|new game|zur[uü]ck|abbrechen|l[oö]schen)\b/i;

/** Hash of what the user can see change: DOM, text, input values, title, canvases. Runs in the page. */
const FINGERPRINT = `(() => {
  const h = (s) => { let x = 0; for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0; return x; };
  const b = document.body;
  const canvases = [...document.querySelectorAll('canvas')].slice(0, 3).map((c) => { try { return h(c.toDataURL()); } catch (e) { return 0; } });
  const values = [...document.querySelectorAll('input, select, textarea')].slice(0, 50).map((e) => e.type === 'checkbox' || e.type === 'radio' ? String(e.checked) : String(e.value));
  return JSON.stringify({ dom: h(b ? b.innerHTML : ''), values: h(values.join('\\u0001')), title: document.title, canvases });
})()`;

/** Visible clickable controls, in page order; names that may legitimately do nothing on a fresh page go last. */
const LIST_CONTROLS = `(() => {
  ${PAGE_LOCATOR_RUNTIME}
  const seen = new Set();
  const out = [];
  const els = [...document.querySelectorAll('button, [role=button], input[type=button], input[type=submit], [onclick]')];
  for (const el of els) {
    if (seen.has(el) || el.disabled) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none') continue;
    const name = (kdkAccessibleName(el) || el.value || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    el.setAttribute('data-kdk-control', String(out.length));
    out.push(name || '(unnamed ' + el.tagName.toLowerCase() + ')');
  }
  return out;
})()`;

async function fingerprint(cdp: CdpSession, sessionId: string): Promise<string> {
  return String(await evaluate(cdp, sessionId, FINGERPRINT).catch(() => ''));
}

/** Waits for a change to settle: animation frames, short timers. Returns the fingerprint after. */
async function settle(cdp: CdpSession, sessionId: string, ms = 250): Promise<string> {
  await sleep(ms);
  await evaluate(cdp, sessionId, 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))').catch(() => undefined);
  return fingerprint(cdp, sessionId);
}

/** Signs in the source that a feature is a stand-in. Facts for the model, not proof. */
export function stubSigns(source: string): string[] {
  const signs: string[] = [];
  const scripts = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n') || source;
  const add = (s: string) => { if (!signs.includes(s)) signs.push(s); };
  if (/\b(?:TODO|FIXME|XXX)\b/.test(scripts)) add('TODO/FIXME left in the code');
  if (/\bnot (?:yet )?implemented\b|\bcoming soon\b|\bplaceholder (?:logic|function|implementation)\b|\bstub\b/i.test(scripts)) add('the code says a part is not implemented (placeholder / coming soon / stub)');
  const emptyHandlers = [...scripts.matchAll(/(?:function\s+(\w+)\s*\([^)]*\)|(\w+)\s*[:=]\s*(?:function\s*)?\([^)]*\)\s*=?>?)\s*\{\s*(?:\/\/[^\n]*\s*)?\}/g)].map((m) => m[1] ?? m[2]).filter(Boolean);
  if (emptyHandlers.length) add(`empty functions: ${[...new Set(emptyHandlers)].slice(0, 5).join(', ')}`);
  if (/solve\w*\s*(?:\([^)]*\)\s*\{|[:=]\s*(?:function|\([^)]*\)\s*=>))[\s\S]{0,600}?\.reverse\(\)/i.test(scripts)) add('the solver reverses a recorded move list: it may only undo the scramble instead of solving any state');
  if (/alert\(\s*['"`][^'"`]*(?:coming soon|not (?:yet )?(?:available|implemented))/i.test(scripts)) add('an alert says a feature is not available');
  return signs;
}

const EXPECT_KEYS = ['textIncludes', 'textExcludes', 'valueIs', 'visible', 'changes'] as const;

function asExpectation(raw: unknown): WebExpectation | null {
  if (!raw || typeof raw !== 'object') return null;
  let r = raw as Record<string, unknown>;
  // Live 2026-12-03 (gemma 26B): {"locator": {"textIncludes": "Score: 1"}, "visible": true}. Expectation keys written
  // inside the locator are lifted out; a locator left empty means the whole page.
  if (r.locator && typeof r.locator === 'object') {
    const loc = { ...(r.locator as Record<string, unknown>) };
    const lifted: Record<string, unknown> = {};
    for (const k of EXPECT_KEYS) if (k in loc) { lifted[k] = loc[k]; delete loc[k]; }
    if (Object.keys(lifted).length) r = { ...lifted, ...r, locator: Object.keys(loc).length ? loc : undefined };
  }
  const locator = parsePageLocator(r.locator) ?? (typeof r.selector === 'string' && r.selector.trim() ? { css: r.selector.trim() } : undefined);
  const e: WebExpectation = {
    ...(locator ? { locator } : {}),
    ...(typeof r.textIncludes === 'string' ? { textIncludes: r.textIncludes } : {}),
    ...(typeof r.textExcludes === 'string' ? { textExcludes: r.textExcludes } : {}),
    ...(typeof r.valueIs === 'string' ? { valueIs: r.valueIs } : {}),
    ...(typeof r.visible === 'boolean' ? { visible: r.visible } : {}),
    ...(r.changes === true ? { changes: true } : {}),
  };
  return Object.keys(e).length > (locator ? 1 : 0) ? e : null;
}

/** Model-supplied checks, bounded and normalised. Malformed entries are dropped. */
export function parseWebChecks(raw: unknown): WebCheck[] {
  if (!Array.isArray(raw)) return [];
  const out: WebCheck[] = [];
  for (const c of raw.slice(0, MAX_CHECKS)) {
    if (!c || typeof c !== 'object') continue;
    const r = c as Record<string, unknown>;
    const steps = (Array.isArray(r.steps) ? r.steps : []).slice(0, 40).filter((s): s is BrowserInspectStep => !!s && typeof s === 'object' && ['click', 'fill', 'wait', 'focus', 'key'].includes(String((s as { action?: unknown }).action)));
    const expect = (Array.isArray(r.expect) ? r.expect : []).map(asExpectation).filter((e): e is WebExpectation => !!e).slice(0, 8);
    if (!expect.length) continue;
    out.push({ name: String(r.name ?? r.description ?? r.title ?? `check ${out.length + 1}`).slice(0, 120), steps, expect });
  }
  return out;
}

async function readTarget(cdp: CdpSession, sessionId: string, locator?: PageLocator): Promise<{ found: boolean; text: string; value: string; visible: boolean }> {
  const raw = await evaluate(cdp, sessionId, `(() => {
    ${PAGE_LOCATOR_RUNTIME}
    const loc = ${JSON.stringify(locator ?? null)};
    if (!loc) return { found: true, text: (document.body ? document.body.innerText : '').slice(0, 20000), value: '', visible: true };
    const el = kdkFindByLocator(loc);
    if (!el) return { found: false, text: '', value: '', visible: false };
    const st = getComputedStyle(el); const r = el.getBoundingClientRect();
    return { found: true, text: (el.innerText || el.textContent || '').slice(0, 5000), value: 'value' in el ? String(el.value) : '', visible: !el.hidden && st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0 && r.width > 0 && r.height > 0 };
  })()`).catch(() => null);
  const t = (raw ?? {}) as { found?: boolean; text?: string; value?: string; visible?: boolean };
  return { found: !!t.found, text: String(t.text ?? ''), value: String(t.value ?? ''), visible: !!t.visible };
}

async function runCheck(cdp: CdpSession, sessionId: string, check: WebCheck): Promise<WebCheckOutcome> {
  const before = await Promise.all(check.expect.map((e) => readTarget(cdp, sessionId, e.locator)));
  const pageBefore = await fingerprint(cdp, sessionId);
  for (const step of check.steps) {
    try { await applyStep(cdp, sessionId, step); } catch (err) {
      return { name: check.name, passed: false, detail: `step ${step.action} failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const pageAfter = await settle(cdp, sessionId, 300);
  const problems: string[] = [];
  for (let i = 0; i < check.expect.length; i += 1) {
    const e = check.expect[i];
    const now = await readTarget(cdp, sessionId, e.locator);
    const where = e.locator ? describeLocator(e.locator) : 'the page';
    if (e.locator && !now.found && e.visible !== false) { problems.push(`${where} not found`); continue; }
    if (e.visible === true && !now.visible) problems.push(`${where} is not visible`);
    if (e.visible === false && now.visible && now.found) problems.push(`${where} is still visible`);
    const shown = now.value || now.text;
    if (e.textIncludes !== undefined && !`${now.text}\n${now.value}`.toLowerCase().includes(e.textIncludes.toLowerCase())) problems.push(`${where} does not show "${e.textIncludes}" (shows "${shown.replace(/\s+/g, ' ').slice(0, 120)}")`);
    if (e.textExcludes !== undefined && `${now.text}\n${now.value}`.toLowerCase().includes(e.textExcludes.toLowerCase())) problems.push(`${where} still shows "${e.textExcludes}"`);
    if (e.valueIs !== undefined && now.value !== e.valueIs) problems.push(`${where} has value "${now.value.slice(0, 80)}", expected "${e.valueIs}"`);
    if (e.changes) {
      const changed = e.locator ? (now.text !== before[i].text || now.value !== before[i].value) : pageAfter !== pageBefore;
      if (!changed) problems.push(`${where} did not change`);
    }
  }
  return { name: check.name, passed: problems.length === 0, detail: problems.length ? problems.join('; ') : 'passed' };
}

async function reload(cdp: CdpSession, sessionId: string): Promise<void> {
  await cdp.send('Page.reload', { ignoreCache: true }, sessionId);
  await sleep(150);
  await waitForPageReady(cdp, sessionId, { timeoutMs: 10_000 });
}

/** Local script files the page loads, so their source is scanned too. */
function localScriptSources(htmlFile: string, html: string, workspaceRoot: string): string {
  const parts: string[] = [];
  for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    const src = m[1];
    if (/^(?:[a-z]+:)?\/\//i.test(src)) continue;
    const file = path.resolve(path.dirname(htmlFile), src.split('?')[0]);
    if (!isInsideWorkspace(workspaceRoot, file) || !fs.existsSync(file)) continue;
    try { parts.push(`<script>${fs.readFileSync(file, 'utf8').slice(0, 400_000)}</script>`); } catch { /* unreadable: skipped */ }
  }
  return parts.join('\n');
}

export async function checkWebArtifact(input: {
  workspaceRoot: string;
  relativePath: string;
  checks?: WebCheck[];
  browserBin?: string | null;
  signal?: AbortSignal;
  viewportWidth?: number;
  viewportHeight?: number;
}): Promise<WebArtifactReport> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const page = resolveWorkspacePage(workspaceRoot, input.relativePath);
  if (!page.ok) throw new Error(`not a readable page in the workspace (${page.recovery.reason})`);
  const relativePath = page.recovery.selected ?? input.relativePath.replace(/^\/+/, '');
  const absolute = path.resolve(workspaceRoot, relativePath);
  const browserBin = input.browserBin ?? resolveHostBrowserBin();
  if (!browserBin) throw new Error('no host browser is available; set KARKEDIKHA_BROWSER_BIN');
  const html = fs.readFileSync(absolute, 'utf8');
  const signs = stubSigns(`${html}\n${localScriptSources(absolute, html, workspaceRoot)}`);
  const outputDir = browserOutputDir(workspaceRoot);
  const screenshotName = `build-check-${path.basename(relativePath).replace(/[^\w.-]/g, '_')}-${Date.now()}.png`;

  const loadErrors: string[] = [];
  const externalBlocked: string[] = [];
  // Which part of the check an error came from, so the model knows where to look.
  let phase = 'while loading';
  const note = (list: string[], s: string) => { const t = s.replace(/\s+/g, ' ').trim().slice(0, 240); if (t && !list.includes(t) && list.length < 20) list.push(t); };

  return withInspectedPage({
    workspaceRoot,
    relativePath,
    viewportWidth: Math.min(Math.max(Number(input.viewportWidth) || 1280, 320), 1920),
    viewportHeight: Math.min(Math.max(Number(input.viewportHeight) || 800, 480), 1200),
    steps: [],
    outputDir,
    screenshotName,
    browserBin,
  }, input.signal, async (cdp, sessionId) => {
    await settle(cdp, sessionId, 400);
    const pageTextSample = String(await evaluate(cdp, sessionId, '(document.body ? document.body.innerText : "").slice(0, 1500)').catch(() => ''));

    // Floor: every visible control does something observable.
    const controls = (await evaluate(cdp, sessionId, LIST_CONTROLS).catch(() => [])) as string[];
    const order = controls.slice(0, MAX_CONTROLS).map((name, i) => ({ name, i })).sort((a, b) => Number(QUIET_OK.test(a.name)) - Number(QUIET_OK.test(b.name)));
    const deadControls: string[] = [];
    const quietControls: string[] = [];
    for (const c of order) {
      phase = `after clicking "${c.name}"`;
      const before = await fingerprint(cdp, sessionId);
      const clicked = await evaluate(cdp, sessionId, `(() => { const el = document.querySelector('[data-kdk-control="${c.i}"]'); if (!el || el.disabled) return false; el.click(); return true; })()`).catch(() => false);
      if (!clicked) continue;
      let after = await settle(cdp, sessionId, 250);
      if (after === before) after = await settle(cdp, sessionId, 700);
      if (after === before) (QUIET_OK.test(c.name) ? quietControls : deadControls).push(c.name);
    }

    // Keyboard: only judged when the page has key handlers and is otherwise still.
    phase = 'while reloading';
    await reload(cdp, sessionId);
    phase = 'after pressing arrows/space/Enter';
    let keyboard: WebArtifactReport['keyboard'] = 'none';
    const hasKeys = await (async () => {
      for (const expr of ['window', 'document', 'document.body']) {
        const obj = await cdp.send('Runtime.evaluate', { expression: expr }, sessionId).catch(() => null);
        const objectId = (obj?.result as { objectId?: string } | undefined)?.objectId;
        if (!objectId) continue;
        const l = await cdp.send('DOMDebugger.getEventListeners', { objectId }, sessionId).catch(() => null);
        if (((l?.listeners ?? []) as Array<{ type?: string }>).some((x) => /^key(?:down|up|press)$/.test(String(x.type)))) return true;
      }
      return /\.onkey(?:down|up|press)\s*=|on(?:keydown|keyup|keypress)\s*=/.test(html);
    })();
    if (hasKeys) {
      const a = await settle(cdp, sessionId, 300);
      const b = await settle(cdp, sessionId, 500);
      if (a !== b) keyboard = 'animates';
      else {
        for (const key of ['ArrowRight', 'ArrowUp', ' ', 'Enter']) await applyStep(cdp, sessionId, { action: 'key', key }).catch(() => undefined);
        const c = await settle(cdp, sessionId, 500);
        keyboard = c !== b ? 'reacts' : 'no_reaction';
      }
    }

    // The model's checks, each on a fresh page.
    const checks: WebCheckOutcome[] = [];
    for (const check of input.checks ?? []) {
      if (input.signal?.aborted) break;
      phase = 'while reloading';
      await reload(cdp, sessionId);
      await settle(cdp, sessionId, 200);
      phase = `during check "${check.name}"`;
      checks.push(await runCheck(cdp, sessionId, check));
    }

    let screenshotPath: string | undefined;
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
      screenshotPath = path.join(outputDir, screenshotName);
      fs.writeFileSync(screenshotPath, Buffer.from(String(shot.data ?? ''), 'base64'));
    } catch { screenshotPath = undefined; }

    // Reviewer 2026-12-03: behaviour decides. A control or key that does nothing visible, and stand-in signs, are
    // warnings (export/clipboard/reset may have other effects); no errors plus every requested-behaviour check passing
    // is a pass, and with no behaviour check at all the requested features are not verified.
    const passed = loadErrors.length === 0 && checks.length > 0 && checks.every((c) => c.passed);
    return {
      file: relativePath,
      passed,
      loadErrors,
      externalBlocked,
      deadControls,
      quietControls,
      controlsTried: order.length,
      keyboard,
      stubSigns: signs,
      checks,
      ...(screenshotPath ? { screenshotPath } : {}),
      pageTextSample,
    };
  }, async (cdp, sessionId) => {
    // Listen before the first script runs. Errors after the floor clicks count too: a click that throws is a broken control.
    cdp.on('Runtime.exceptionThrown', (p, sid) => {
      if (sid !== sessionId) return;
      const d = p.exceptionDetails as { exception?: { description?: string }; text?: string; lineNumber?: number } | undefined;
      note(loadErrors, `uncaught error ${phase}: ${d?.exception?.description?.split('\n')[0] ?? d?.text ?? 'unknown'}${typeof d?.lineNumber === 'number' ? ` (line ${d.lineNumber + 1})` : ''}`);
    });
    cdp.on('Runtime.consoleAPICalled', (p, sid) => {
      if (sid !== sessionId || p.type !== 'error') return;
      const args = (p.args as Array<{ value?: unknown; description?: string }> | undefined) ?? [];
      note(loadErrors, `console error ${phase}: ${args.map((a) => String(a.value ?? a.description ?? '')).join(' ')}`);
    });
    cdp.on('Network.responseReceived', (p, sid) => {
      if (sid !== sessionId) return;
      const r = p.response as { url?: string; status?: number } | undefined;
      if (r && Number(r.status) >= 400 && !/favicon\.ico$/i.test(String(r.url))) note(loadErrors, `missing file: ${String(r.url).replace(/^https?:\/\/127\.0\.0\.1:\d+\//, '')} (HTTP ${r.status})`);
    });
    cdp.on('Fetch.requestPaused', (p, sid) => {
      if (sid !== sessionId) return;
      const req = p.request as { url?: string } | undefined;
      const url = String(req?.url ?? '');
      const local = /^(?:data|blob|about):/i.test(url) || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url);
      if (local) void cdp.send('Fetch.continueRequest', { requestId: p.requestId }, sessionId).catch(() => undefined);
      else { note(externalBlocked, url.slice(0, 200)); void cdp.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }, sessionId).catch(() => undefined); }
    });
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
  });
}

/** The report as the model and the user read it. */
export function formatWebArtifactReport(r: WebArtifactReport): string {
  const verdict = r.passed ? 'PASSED' : !r.checks.length && !r.loadErrors.length ? 'NOT VERIFIED' : 'FAILED';
  const lines: string[] = [`${verdict}: ${r.file} (opened and run in an isolated browser by Pandesh)`];
  lines.push(r.loadErrors.length ? `- Errors (each one fails the build): ${r.loadErrors.join(' | ')}` : '- No errors while loading or using it.');
  if (r.controlsTried) {
    lines.push(r.deadControls.length
      ? `- Warning — controls that changed nothing visible when clicked: ${r.deadControls.map((n) => `"${n}"`).join(', ')} (${r.controlsTried - r.deadControls.length - r.quietControls.length}/${r.controlsTried} did). Fine only if they act elsewhere (download, clipboard).`
      : `- All ${r.controlsTried - r.quietControls.length} controls tried changed the page.`);
    if (r.quietControls.length) lines.push(`- Did nothing on a fresh page (may be fine): ${r.quietControls.map((n) => `"${n}"`).join(', ')}`);
  } else lines.push('- No clickable controls found.');
  if (r.keyboard === 'no_reaction') lines.push('- Warning — the page listens for keys, but arrows/space/Enter changed nothing.');
  if (r.keyboard === 'reacts') lines.push('- Keyboard input changes the page.');
  if (r.keyboard === 'animates') lines.push('- The page animates on its own (keyboard not judged).');
  if (r.externalBlocked.length) lines.push(`- Blocked requests to other sites (the page must work without them): ${r.externalBlocked.slice(0, 5).join(', ')}`);
  if (r.stubSigns.length) lines.push(`- Warning — stand-in signs in the code (prove the feature works with a check): ${r.stubSigns.join('; ')}`);
  for (const c of r.checks) lines.push(`- Check "${c.name}": ${c.passed ? 'passed' : `FAILED — ${c.detail}`}`);
  if (!r.checks.length) lines.push('- No behaviour checks were given: only the floor above was checked, so the requested features themselves are NOT verified.');
  if (r.screenshotPath) lines.push(`- Screenshot: ${r.screenshotPath}`);
  return lines.join('\n');
}
