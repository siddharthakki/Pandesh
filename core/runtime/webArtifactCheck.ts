/**
 * "JARVIS can build" S1 (Build 255): Pandesh checks a web page or game it built by running it, not by reading it.
 *
 * Motivating case: a Rubik's cube page shipped with a "solve" that only replayed the scramble backwards, and the turn
 * counted as verified because the HTML parsed. Here the page is opened in a headless browser and judged on what it does:
 *
 * - Floor (always, Core's own): the page loads with no uncaught error, no console error and no missing local file; every
 *   visible control does something observable when used (the DOM, a form value, the title or a canvas changes); keyboard
 *   handlers react to arrows/space when the page is otherwise still. Static stub signs in the source are reported.
 * - A page that listens for input and reacts to none fails, whatever its checks say (2026-12-23: a snake that never moved
 *   passed, because the model had only checked that "Score: 0" is on the page).
 * - The model's acceptance checks (optional): steps (click/fill/key/wait) and expectations on elements or the page text,
 *   each run on a freshly loaded page, so one check cannot lean on another's state.
 *
 * External requests are blocked (the page must work on its own; nothing leaves the PC) and reported.
 */
import * as fs from 'node:fs';
import { brokenValues, READ_VALUES, type BrokenValue } from './pageValues';
import { fitLine, READ_FIT } from './pageFit';
import { coverLines, coversIn, READ_COVER } from './pageCover';
import { openingLines, READ_OPENING } from './pageOpening';
import { bareLines, READ_BARE } from './pageBare';
import { READ_SCENE, SCENE_HOOK, sceneLine } from './pageScene';
import { hardToReadLine, READ_TEXTS, unreadableTexts, type TextOnPage, type UnreadableText } from './pageContrast';
import * as path from 'node:path';
import {
  applyStep,
  browserOutputDir,
  evaluate,
  isInsideWorkspace,
  pictureOfPage,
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
  /** Addresses of the program behind the page that it asked for; no such program runs where Pandesh looks. */
  asksServer?: string[];
  /** Controls that did nothing observable when clicked. */
  deadControls: string[];
  /** Controls that did nothing, but whose name says that may be right on a fresh page (reset, clear, stop, ...). */
  quietControls: string[];
  controlsTried: number;
  keyboard: 'none' | 'reacts' | 'animates' | 'no_reaction';
  stubSigns: string[];
  /** Whether the page answers input: 'none' when it listens for it and nothing tried changed anything. */
  reaction: 'reacts' | 'none' | 'static' | 'not_judged';
  /** Checks that were sent but could not be read as checks. */
  unreadChecks: number;
  /** What a check can point to on this page, as "locator: what it shows". */
  elements: string[];
  checks: WebCheckOutcome[];
  /** Texts with hardly more contrast than none (pageContrast.ts). Named, but no reason to call a working page broken. */
  unreadable?: UnreadableText[];
  /** NaN, undefined and the like where a value belongs (pageValues.ts). The page does not do what it is for. */
  brokenValues?: BrokenValue[];
  /** What does not fit in the window (pageFit.ts). Named, but no reason to call a working page broken. */
  misfits?: string[];
  /** Things of a 3D scene that can hardly be seen (pageScene.ts). */
  hidden?: string[];
  /** Drawn figures that lie behind a box of text when it opens (pageCover.ts). */
  behindBoxes?: string[];
  window?: { width: number; height: number };
  screenshotPath?: string;
  pageTextSample: string;
}

const MAX_CONTROLS = 15;
const MAX_CHECKS = 12;
const QUIET_OK = /\b(?:reset|clear|stop|pause|cancel|close|back|undo|restart|new game|zur[uü]ck|abbrechen|l[oö]schen)\b/i;

/**
 * Counts what a page does outside its own picture: a message box, copying, a download, printing, a sound, saving. Without it a
 * working "Copy" button looks dead. The boxes are answered here, because one that waits for a click would stop the whole check.
 */
const COUNT_EFFECTS = `(() => {
  window.__kdkEffects = 0;
  const count = (owner, name, answer) => {
    try {
      const real = owner[name];
      if (typeof real !== 'function') return;
      owner[name] = function () { window.__kdkEffects += 1; return answer ? answer(arguments) : real.apply(this, arguments); };
    } catch (e) { /* not there or not writable */ }
  };
  count(window, 'alert', () => undefined);
  count(window, 'confirm', () => true);
  count(window, 'prompt', (a) => (a.length > 1 ? String(a[1]) : ''));
  count(window, 'print', () => undefined);
  count(window, 'open', () => null);
  count(URL, 'createObjectURL');
  if (navigator.clipboard) { count(navigator.clipboard, 'writeText'); count(navigator.clipboard, 'write'); }
  count(Storage.prototype, 'setItem');
  count(HTMLMediaElement.prototype, 'play');
  if (window.AudioContext) count(AudioContext.prototype, 'createOscillator');
})()`;

/**
 * A 3D picture (WebGL) is thrown away once it is shown, so reading the canvas gave the same empty picture every time. A model railway whose
 * train ran was told "the page did not change, this fails the build", and the model built counters into the picture to please the check
 * (match of 2026-12-24). In the check the picture is kept.
 */
const KEEP_3D = `(() => {
  for (const type of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    if (!type) continue;
    const real = type.prototype.getContext;
    type.prototype.getContext = function (kind, how) { return real.call(this, kind, /webgl/i.test(String(kind)) ? Object.assign({}, how, { preserveDrawingBuffer: true }) : how); };
  }
})()`;

/** Runs before the page's own scripts: no box that waits for a click, and 3D pictures that can be read. */
export const PAGE_GUARD = `${COUNT_EFFECTS};${KEEP_3D}`;

/** Hash of what the user can see change: DOM, text, input values, title, canvases, and the effects above. Runs in the page. */
const FINGERPRINT = `(() => {
  const h = (s) => { let x = 0; for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) | 0; return x; };
  const b = document.body;
  const canvases = [...document.querySelectorAll('canvas')].slice(0, 3).map((c) => { try { return h(c.toDataURL()); } catch (e) { return 0; } });
  const values = [...document.querySelectorAll('input, select, textarea')].slice(0, 50).map((e) => e.type === 'checkbox' || e.type === 'radio' ? String(e.checked) : String(e.value));
  return JSON.stringify({ dom: h(b ? b.innerHTML : ''), values: h(values.join('\\u0001')), title: document.title, canvases, effects: window.__kdkEffects || 0 });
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

/**
 * The places that react to the mouse without being buttons (the cells of a board, a canvas), marked for clicking. The hand cursor is
 * how a page itself says "click here"; an element that only inherits it from its parent is not another place.
 */
const LIST_TARGETS = `(() => {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (out.length >= 12) break;
    if (el.closest('button, a[href]:not([href^="#"]), label, input, select, textarea, [data-kdk-control]')) continue;
    const hand = getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement).cursor !== 'pointer';
    if (!hand && el.tagName !== 'CANVAS' && el.tagName !== 'A') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    el.setAttribute('data-kdk-target', String(out.length));
    out.push(out.length);
  }
  return out;
})()`;

/** Something in every empty field, so that a "work it out" button has something to work with. */
const FILL_FIELDS = `(() => {
  for (const el of [...document.querySelectorAll('input, select, textarea')].slice(0, 30)) {
    if (el.disabled || el.readOnly || /^(?:button|submit|reset|hidden|file|image)$/.test(el.type)) continue;
    if (el.type === 'checkbox' || el.type === 'radio') { el.click(); continue; }
    if (el.tagName === 'SELECT') el.selectedIndex = Math.min(1, el.options.length - 1);
    else el.value = ({ number: '3', range: '3', date: '2026-01-15', time: '10:30', month: '2026-01', color: '#336699', email: 'a@example.com', url: 'https://example.com', tel: '12345' })[el.type] || 'Test';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
})()`;

/** Elements a check can point to, with a selector that finds exactly them and what they show. */
const LIST_ELEMENTS = `(() => {
  const out = [];
  const quoted = (value) => value.replace(/["\\\\]/g, '\\\\$&');
  for (const el of document.querySelectorAll('body *')) {
    if (out.length >= 25) break;
    if (/^(?:SCRIPT|STYLE)$/.test(el.tagName)) continue;
    const data = [...el.attributes].find((a) => a.name.startsWith('data-') && !a.name.startsWith('data-kdk') && a.value);
    const cls = [...el.classList][0];
    const css = el.id ? '#' + CSS.escape(el.id)
      : data ? (cls ? '.' + CSS.escape(cls) : el.tagName.toLowerCase()) + '[' + data.name + '="' + quoted(data.value) + '"]'
      : /^(?:BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) ? el.tagName.toLowerCase() + (el.name ? '[name="' + quoted(el.name) + '"]' : cls ? '.' + CSS.escape(cls) : '') : '';
    if (!css || document.querySelectorAll(css).length !== 1) continue;
    const shows = (el.tagName === 'CANVAS' ? 'canvas' : el.type === 'checkbox' || el.type === 'radio' ? (el.checked ? 'checked' : 'unchecked') : ('value' in el && el.value) || el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
    out.push(css + (shows ? ': "' + shows + '"' : ' (empty)'));
  }
  return out;
})()`;

/** Moving the mouse is left out: alone it is decoration, and dragging begins with a button going down. */
const INPUT_EVENT = /^(?:key(?:down|up|press)|click|dblclick|mouse(?:down|up)|pointer(?:down|up)|touch(?:start|end)|dragstart|drop|input|change|submit)$/;

/** Where a listener sits: something to use now, out of sight (a phone menu on a wide screen), or a link that leaves the page. */
const PLACE_OF = `function () {
  if (!(this instanceof Element) || this === document.documentElement || this === document.body) return 'page';
  if (this.matches('a[href]:not([href^="#"])')) return 'leaves';
  const r = this.getBoundingClientRect(); const st = getComputedStyle(this);
  return r.width > 1 && r.height > 1 && st.visibility !== 'hidden' ? 'seen' : 'hidden';
}`;

/** The kinds of input the page listens for, and whether some of it is on elements that cannot be seen now. */
async function inputListeners(cdp: CdpSession, sessionId: string): Promise<{ kinds: Set<string>; outOfSight: boolean }> {
  const kinds = new Set<string>();
  const nodes = new Map<number, Set<string>>();
  for (const [expression, depth] of [['window', 1], ['document', -1]] as const) {
    const obj = await cdp.send('Runtime.evaluate', { expression }, sessionId).catch(() => null);
    const objectId = (obj?.result as { objectId?: string } | undefined)?.objectId;
    if (!objectId) continue;
    const l = await cdp.send('DOMDebugger.getEventListeners', { objectId, depth }, sessionId).catch(() => null);
    for (const x of (l?.listeners ?? []) as Array<{ type?: string; backendNodeId?: number }>) {
      const kind = String(x.type);
      if (!INPUT_EVENT.test(kind)) continue;
      if (expression === 'window' || !x.backendNodeId) kinds.add(kind);
      else nodes.set(x.backendNodeId, (nodes.get(x.backendNodeId) ?? new Set()).add(kind));
    }
  }
  let outOfSight = false;
  for (const [backendNodeId, own] of [...nodes].slice(0, 60)) {
    const node = await cdp.send('DOM.resolveNode', { backendNodeId }, sessionId).catch(() => null);
    const objectId = (node?.object as { objectId?: string } | undefined)?.objectId;
    const where = objectId ? await cdp.send('Runtime.callFunctionOn', { objectId, functionDeclaration: PLACE_OF, returnByValue: true }, sessionId).catch(() => null) : null;
    const place = (where?.result as { value?: string } | undefined)?.value ?? 'page';
    if (place === 'hidden') outOfSight = true;
    else if (place !== 'leaves') for (const kind of own) kinds.add(kind);
  }
  return { kinds, outOfSight };
}

/**
 * A real mouse click in the middle of an element (some places listen for the button going down and not for "click"), and whether
 * anything came of it. For a link inside the page that is going there.
 */
async function clickAnswers(cdp: CdpSession, sessionId: string, selector: string): Promise<boolean> {
  const at = await evaluate(cdp, sessionId, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`).catch(() => null) as { x: number; y: number } | null;
  if (!at) return false;
  const look = async () => `${await fingerprint(cdp, sessionId)} ${String(await evaluate(cdp, sessionId, 'scrollX + " " + scrollY + location.hash').catch(() => ''))}`;
  const before = await look();
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }, sessionId);
  await settle(cdp, sessionId, 300);
  return await look() !== before;
}

/** Drags across the largest canvas and turns the wheel over it; true when the picture changed. */
async function dragAnswers(cdp: CdpSession, sessionId: string): Promise<boolean> {
  const at = await evaluate(cdp, sessionId, `(() => { const c = [...document.querySelectorAll('canvas')].map((e) => e.getBoundingClientRect()).sort((a, b) => b.width * b.height - a.width * a.height)[0]; return c && c.width > 50 && c.height > 50 ? { x: c.x + Math.min(c.width, innerWidth) / 2, y: c.y + Math.min(c.height, innerHeight) / 2 } : null; })()`) as { x: number; y: number } | null;
  if (!at) return false;
  const before = await fingerprint(cdp, sessionId);
  const mouse = (type: string, dx: number, buttons: number, more: Record<string, unknown> = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: at.x + dx, y: at.y + dx / 3, button: buttons || type === 'mouseReleased' ? 'left' : 'none', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, ...more }, sessionId);
  await mouse('mousePressed', 0, 1); for (const dx of [10, 25, 45]) await mouse('mouseMoved', dx, 1); await mouse('mouseReleased', 45, 0);
  if (await settle(cdp, sessionId, 300) !== before) return true;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: 240 }, sessionId);
  return await settle(cdp, sessionId, 300) !== before;
}

/** The fingerprint without the values of the fields: what the page showed in answer, not what was typed into it. */
const answerOf = (print: string): string => { try { return JSON.stringify({ ...(JSON.parse(print) as object), values: 0 }); } catch { return print; } };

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
    // Live 2026-12-23 (gemma 26B): {"action": "click", "locator": …, "expect": {…}}, one step and one expectation without the lists.
    // Dropping it told the model "no checks were given", five times.
    const given = Array.isArray(r.steps) ? r.steps : r.steps && typeof r.steps === 'object' ? [r.steps] : typeof r.action === 'string' ? [{ action: r.action, locator: r.locator, selector: r.selector, value: r.value, key: r.key, ms: r.ms }] : [];
    const steps = given.slice(0, 40).filter((s): s is BrowserInspectStep => !!s && typeof s === 'object' && ['click', 'fill', 'wait', 'focus', 'key', 'reload'].includes(String((s as { action?: unknown }).action)));
    const expect = (Array.isArray(r.expect) ? r.expect : [r.expect]).map(asExpectation).filter((e): e is WebExpectation => !!e).slice(0, 8);
    if (!expect.length) continue;
    out.push({ name: String(r.name ?? r.description ?? r.title ?? `check ${out.length + 1}`).slice(0, 120), steps, expect });
  }
  return out;
}

/** How many of the checks that were sent could not be read. */
export function unreadWebChecks(raw: unknown): number {
  return Array.isArray(raw) ? Math.min(raw.length, MAX_CHECKS) - parseWebChecks(raw).length : 0;
}

/** A tick box always has the value "on": "has value on, expected off" was said about a box that worked, for three minutes (27 Dec 2026). */
const VALUE_OF = "(el.type === 'checkbox' || el.type === 'radio') ? (el.checked ? 'checked' : 'unchecked') : 'value' in el ? String(el.value) : ''";
/** "on", "true" and "checked" mean the same for a tick box. */
export function sameValue(now: string, wanted: string): boolean {
  if (now === wanted) return true;
  const w = wanted.trim().toLowerCase();
  return now === 'checked' ? /^(?:on|true|yes|1|ticked)$/.test(w) : now === 'unchecked' ? /^(?:off|false|no|0|unticked|)$/.test(w) : false;
}

async function readTarget(cdp: CdpSession, sessionId: string, locator?: PageLocator): Promise<{ found: boolean; text: string; value: string; visible: boolean }> {
  const raw = await evaluate(cdp, sessionId, `(() => {
    ${PAGE_LOCATOR_RUNTIME}
    const loc = ${JSON.stringify(locator ?? null)};
    if (!loc) return { found: true, text: (document.body ? document.body.innerText : '').slice(0, 20000), value: '', visible: true };
    const el = kdkFindByLocator(loc);
    if (!el) return { found: false, text: '', value: '', visible: false };
    const st = getComputedStyle(el); const r = el.getBoundingClientRect();
    return { found: true, text: (el.innerText || el.textContent || '').slice(0, 5000), value: ${VALUE_OF}, visible: !el.hidden && st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0 && r.width > 0 && r.height > 0 };
  })()`).catch(() => null);
  const t = (raw ?? {}) as { found?: boolean; text?: string; value?: string; visible?: boolean };
  return { found: !!t.found, text: String(t.text ?? ''), value: String(t.value ?? ''), visible: !!t.visible };
}

async function runCheck(cdp: CdpSession, sessionId: string, check: WebCheck): Promise<WebCheckOutcome> {
  const before = await Promise.all(check.expect.map((e) => readTarget(cdp, sessionId, e.locator)));
  const pageBefore = await fingerprint(cdp, sessionId);
  for (const step of check.steps) {
    try { await applyStep(cdp, sessionId, step); } catch (err) {
      return { name: check.name, passed: false, detail: `step ${step.action} failed: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}` };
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
    if (e.valueIs !== undefined && !sameValue(now.value, e.valueIs)) problems.push(`${where} has value "${now.value.slice(0, 80)}", expected "${e.valueIs}"`);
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

/**
 * The page as somebody opens it for the first time. A reload alone keeps what the page stored: Pandesh had ticked the first box while trying the page
 * out, the page remembered it, and the check that ticks it "failed" on a page without a fault.
 */
async function fresh(cdp: CdpSession, sessionId: string): Promise<void> {
  const source = 'try { localStorage.clear(); sessionStorage.clear(); indexedDB.databases && indexedDB.databases().then((l) => l.forEach((d) => indexedDB.deleteDatabase(d.name))); } catch (e) { /* no storage here */ }';
  const added = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source }, sessionId).catch(() => null) as { identifier?: string } | null;
  try { await reload(cdp, sessionId); } finally { if (added?.identifier) await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: added.identifier }, sessionId).catch(() => undefined); }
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
  /** Checks that were sent but could not be read (unreadWebChecks); only reported. */
  unreadChecks?: number;
  browserBin?: string | null;
  signal?: AbortSignal;
  viewportWidth?: number;
  viewportHeight?: number;
  /** What a build made: the libraries are in its script, and their empty functions say nothing about the work. */
  built?: boolean;
}): Promise<WebArtifactReport> {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const page = resolveWorkspacePage(workspaceRoot, input.relativePath);
  if (!page.ok) throw new Error(`not a readable page in the workspace (${page.recovery.reason})`);
  const relativePath = page.recovery.selected ?? input.relativePath.replace(/^\/+/, '');
  const absolute = path.resolve(workspaceRoot, relativePath);
  const browserBin = input.browserBin ?? resolveHostBrowserBin();
  if (!browserBin) throw new Error('no host browser is available; set KARKEDIKHA_BROWSER_BIN');
  const html = fs.readFileSync(absolute, 'utf8');
  const signs = input.built ? [] : stubSigns(`${html}\n${localScriptSources(absolute, html, workspaceRoot)}`);
  const outputDir = browserOutputDir(workspaceRoot);
  const screenshotName = `build-check-${path.basename(relativePath).replace(/[^\w.-]/g, '_')}-${Date.now()}.png`;

  const loadErrors: string[] = [];
  const externalBlocked: string[] = []; const asksServer: string[] = [];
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
    // First of all, and it leaves the page at its top: the rest is measured where a visitor begins.
    const opening = openingLines(await evaluate(cdp, sessionId, READ_OPENING).catch(() => null));
    const pageTextSample = String(await evaluate(cdp, sessionId, '(document.body ? document.body.innerText : "").slice(0, 1500)').catch(() => ''));

    const elements = (await evaluate(cdp, sessionId, LIST_ELEMENTS).catch(() => [])) as string[];
    // Once as it opens and once after everything was tried: a game shows its end screen only then.
    const texts = async () => (await evaluate(cdp, sessionId, READ_TEXTS).catch(() => [])) as TextOnPage[];
    const textsSeen = await texts();
    const fit = async () => { const m = await evaluate(cdp, sessionId, READ_FIT).catch(() => []); return Array.isArray(m) ? m.map(String) : []; };
    const misfits = await fit();
    const hiddenThings = await evaluate(cdp, sessionId, READ_SCENE).then((m) => (Array.isArray(m) ? m.map(String) : [])).catch(() => [] as string[]);
    const behindBoxes = [...opening, ...bareLines(await evaluate(cdp, sessionId, READ_BARE).catch(() => null)), ...coverLines([{ when: '', covers: coversIn(await evaluate(cdp, sessionId, READ_COVER).catch(() => null)) }])];
    const values = async () => (await evaluate(cdp, sessionId, READ_VALUES).catch(() => [])) as BrokenValue[];
    const valuesSeen = await values();
    const listens = await inputListeners(cdp, sessionId);
    // A page that moves by itself changes anyway, so a change says nothing about its answer to input.
    const still = await fingerprint(cdp, sessionId) === await settle(cdp, sessionId, 500);
    let reacted = false;

    // Floor: every visible control does something observable.
    const controls = (await evaluate(cdp, sessionId, LIST_CONTROLS).catch(() => [])) as string[];
    const order = controls.slice(0, MAX_CONTROLS).map((name, i) => ({ name, i })).sort((a, b) => Number(QUIET_OK.test(a.name)) - Number(QUIET_OK.test(b.name)));
    /** Whether clicking the control changed anything; null when it is gone or switched off. */
    const clickControl = async (c: { name: string; i: number }): Promise<boolean | null> => {
      phase = `after clicking "${c.name}"`;
      const before = await fingerprint(cdp, sessionId);
      const clicked = await evaluate(cdp, sessionId, `(() => { const el = document.querySelector('[data-kdk-control="${c.i}"]'); if (!el || el.disabled) return false; if (el.click) el.click(); else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); return true; })()`).catch(() => false);
      if (!clicked) return null;
      let after = await settle(cdp, sessionId, 250);
      if (after === before) after = await settle(cdp, sessionId, 700);
      if (after !== before) reacted = true;
      return after !== before;
    };
    let idle: typeof order = [];
    for (const c of order) if (await clickControl(c) === false) idle.push(c);

    // Before Pandesh types filler into the fields: what is broken now is the page's own doing.
    valuesSeen.push(...await values());

    // The rest of what can be clicked, until something answers.
    phase = 'after clicking on the page';
    const targets = (await evaluate(cdp, sessionId, LIST_TARGETS).catch(() => [])) as number[];
    let answered = false;
    for (const i of targets) {
      if (!await clickAnswers(cdp, sessionId, `[data-kdk-target="${i}"]`).catch(() => false)) continue;
      answered = true;
      reacted = true;
      break;
    }
    // A 3D view is turned by dragging and zoomed with the wheel; a click does nothing there.
    if (!reacted && still && await dragAnswers(cdp, sessionId).catch(() => false)) { answered = true; reacted = true; }
    // Nothing answered yet: perhaps the fields have to be filled in first.
    if (!reacted && await evaluate(cdp, sessionId, "document.querySelectorAll('input, select, textarea').length > 0").catch(() => false)) {
      phase = 'after filling in the fields';
      const before = answerOf(await fingerprint(cdp, sessionId));
      await evaluate(cdp, sessionId, FILL_FIELDS).catch(() => undefined);
      answered = true;
      if (answerOf(await settle(cdp, sessionId, 400)) !== before) reacted = true;
    }
    // A "new game" button has nothing to do on a fresh page. Now that something was played or filled in, it gets a second try.
    if (answered || idle.length < order.length) {
      const again = idle;
      idle = [];
      for (const c of again) if (await clickControl(c) === false) idle.push(c);
    }
    const deadControls = idle.filter((c) => !QUIET_OK.test(c.name)).map((c) => c.name);
    const quietControls = idle.filter((c) => QUIET_OK.test(c.name)).map((c) => c.name);

    textsSeen.push(...await texts());
    misfits.push(...(await fit()).filter((m) => !misfits.includes(m)));

    // Keyboard: only judged when the page has key handlers and is otherwise still.
    phase = 'while reloading';
    await fresh(cdp, sessionId);
    phase = 'after pressing arrows/space/Enter';
    let keyboard: WebArtifactReport['keyboard'] = 'none';
    const hasKeys = [...listens.kinds].some((kind) => kind.startsWith('key')) || /\.onkey(?:down|up|press)\s*=|on(?:keydown|keyup|keypress)\s*=/.test(html);
    if (hasKeys) {
      const a = await settle(cdp, sessionId, 300);
      const b = await settle(cdp, sessionId, 500);
      if (a !== b) keyboard = 'animates';
      else {
        keyboard = 'no_reaction';
        for (const keys of [['ArrowRight', 'ArrowUp', ' ', 'Enter'], ['ArrowLeft', 'ArrowDown', 'w', 'd', 's', 'a', '1', 'Escape']]) {
          for (const key of keys) await applyStep(cdp, sessionId, { action: 'key', key }).catch(() => undefined);
          if (await settle(cdp, sessionId, 500) !== b) { keyboard = 'reacts'; reacted = true; break; }
        }
      }
    }

    // The model's checks, each on a fresh page.
    const checks: WebCheckOutcome[] = [];
    for (const check of input.checks ?? []) {
      if (input.signal?.aborted) break;
      phase = 'while reloading';
      await fresh(cdp, sessionId);
      await settle(cdp, sessionId, 200);
      phase = `during check "${check.name}"`;
      let outcome = await runCheck(cdp, sessionId, check);
      // "The button makes it evening", "the button switches back to day": written as steps that follow each other. On a fresh page the second
      // can only fail, and a working page was mended for four rounds (sushi bar, 25 December 2026). So it is tried after those before it, too.
      const before = (input.checks ?? []).slice(0, checks.length).filter((c) => c.steps?.some((s) => (s as { action?: string }).action !== 'wait'));
      if (!outcome.passed && before.length) {
        await fresh(cdp, sessionId); await settle(cdp, sessionId, 200);
        for (const c of before) await runCheck(cdp, sessionId, c);
        const again = await runCheck(cdp, sessionId, check); if (again.passed) outcome = again;
      }
      checks.push(outcome);
      valuesSeen.push(...await values());
    }

    let screenshotPath: string | undefined;
    try {
      const shot = await pictureOfPage(cdp, sessionId, Math.min(Math.max(Number(input.viewportWidth) || 1280, 320), 1920), Math.min(Math.max(Number(input.viewportHeight) || 800, 480), 1200));
      screenshotPath = path.join(outputDir, screenshotName);
      fs.writeFileSync(screenshotPath, shot);
    } catch { screenshotPath = undefined; }

    const reaction = reactionOf({ kinds: listens.kinds.size || (hasKeys ? 1 : 0), outOfSight: listens.outOfSight, controls: order.length, still: still && keyboard !== 'animates', reacted });
    const passed = passesBuildCheck({ loadErrors, reaction, checks, deadControls, quietControls, stubSigns: signs, unreadChecks: input.unreadChecks ?? 0, brokenValues: brokenValues(valuesSeen) });
    return {
      file: relativePath,
      passed,
      loadErrors,
      externalBlocked, ...(asksServer.length ? { asksServer } : {}),
      deadControls,
      quietControls,
      controlsTried: order.length,
      keyboard,
      stubSigns: signs,
      reaction,
      unreadChecks: input.unreadChecks ?? 0,
      elements,
      checks,
      unreadable: unreadableTexts(textsSeen),
      misfits: misfits.slice(0, 8),
      ...(hiddenThings.length ? { hidden: hiddenThings } : {}),
      ...(behindBoxes.length ? { behindBoxes } : {}),
      window: { width: Math.min(Math.max(Number(input.viewportWidth) || 1280, 320), 1920), height: Math.min(Math.max(Number(input.viewportHeight) || 800, 480), 1200) },
      brokenValues: brokenValues(valuesSeen),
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
      // A question to the program behind the page ("/api/session"): that program does not run here, and its answer is no file that is missing.
      if (r && Number(r.status) >= 400 && /^(?:Fetch|XHR|EventSource)$/.test(String(p.type)) && !/\.\w{1,8}(?:[?#]|$)/.test(String(r.url))) { note(asksServer, String(r.url).replace(/^https?:\/\/127\.0\.0\.1:\d+/, '').split('?')[0]); return; }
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
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_GUARD }, sessionId);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: SCENE_HOOK }, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
  });
}

/** What the look at the running page says about its answer to input. */
export function reactionOf(seen: { /** How many kinds of input it listens for. */ kinds: number; outOfSight: boolean; controls: number; still: boolean; reacted: boolean }): WebArtifactReport['reaction'] {
  if (!seen.kinds) return 'static';
  if (!seen.still) return 'not_judged';
  if (seen.reacted) return 'reacts';
  // React and the like listen for everything on every page; without a control to try, that says nothing about this one. And what is
  // out of sight (a phone menu on a wide screen) could not be tried.
  return seen.outOfSight || (seen.kinds > 12 && !seen.controls) ? 'not_judged' : 'none';
}

/**
 * Reviewer 2026-12-03: behaviour decides. A control or key that does nothing visible, and stand-in signs, are warnings
 * (export/clipboard/reset may have other effects); no errors plus every requested-behaviour check passing is a pass, and with no
 * behaviour check at all the requested features are not verified. Since 2026-12-23 one thing in Pandesh's own look decides too:
 * a page that listens for input and answers to none.
 */
export function passesBuildCheck(r: Pick<WebArtifactReport, 'loadErrors' | 'reaction' | 'checks'> & Partial<WebArtifactReport>): boolean {
  if (r.brokenValues?.length) return false;
  if (nothingToOperate(r)) return true;
  return r.loadErrors.length === 0 && r.reaction !== 'none' && r.checks.length > 0 && r.checks.every((c) => c.passed);
}

/**
 * A page to read: it listens for nothing, has no dead button, and opened without an error. There is no behaviour to check. Until
 * 2026-12-23 a changed phone number on such a page went back to the model for checks and was then called "not working yet".
 */
function nothingToOperate(r: Pick<WebArtifactReport, 'loadErrors' | 'reaction' | 'checks'> & Partial<WebArtifactReport>): boolean {
  return !r.brokenValues?.length && !r.loadErrors.length && r.reaction === 'static' && !r.checks.length && r.deadControls?.length === 0 && r.quietControls?.length === 0 && r.stubSigns?.length === 0 && !r.unreadChecks;
}

/** Pandesh's own look found nothing wrong: no error, it answers input, no dead control, no stand-in. Says nothing about features. */
export function worksInOwnLook(r: WebArtifactReport): boolean {
  return !r.loadErrors.length && r.reaction === 'reacts' && !r.brokenValues?.length && !r.deadControls.length && !r.stubSigns.length;
}

/** Whether something is shown to be wrong with the page. That a feature was not tried is no failure (match 8: finished work was called "NOT DONE"). */
export function pageFailed(r: WebArtifactReport): boolean {
  return !r.passed && !(!r.loadErrors.length && !r.brokenValues?.length && r.reaction !== 'none' && (!r.checks.length || worksInOwnLook(r)));
}

/** Why Pandesh could not look at a page, when that says nothing about the page: its own browser did not come up. */
export function browserDidNotStart(err: unknown): boolean {
  return /debug port did not become ready|no host browser is available|\bspawn\b|ECONNREFUSED|EADDRINUSE/i.test(err instanceof Error ? err.message : String(err));
}

/** The report as the model and the user read it. */
export function formatWebArtifactReport(r: WebArtifactReport): string {
  const verdict = r.passed ? 'PASSED' : pageFailed(r) ? 'FAILED' : 'OPENS WITHOUT ERRORS';
  const lines: string[] = [`${verdict}: ${r.file} (opened and run in an isolated browser by Pandesh)`];
  lines.push(r.loadErrors.length ? `- Errors (each one fails the build): ${r.loadErrors.join(' | ')}` : '- No errors while loading or using it.');
  if (r.brokenValues?.length) lines.push(`- Shows a value that could not be worked out (this fails the build): ${r.brokenValues.map((v) => `${v.selector} shows "${v.text}"`).join('; ')}`);
  if (r.unreadable?.length) lines.push(hardToReadLine(r.unreadable));
  if (r.misfits?.length) lines.push(fitLine(r.misfits, r.window?.width ?? 1280, r.window?.height ?? 800));
  if (r.hidden?.length) lines.push(sceneLine(r.hidden));
  if (r.behindBoxes?.length) lines.push(...r.behindBoxes.map((b) => `- Measured: ${b}.`));
  if (r.controlsTried) {
    lines.push(r.deadControls.length
      ? `- Warning — controls that changed nothing visible when clicked: ${r.deadControls.map((n) => `"${n}"`).join(', ')} (${r.controlsTried - r.deadControls.length - r.quietControls.length}/${r.controlsTried} did). Fine only if they act elsewhere (download, clipboard).`
      : `- All ${r.controlsTried - r.quietControls.length} controls tried changed the page.`);
    if (r.quietControls.length) lines.push(`- Did nothing on a fresh page (may be fine): ${r.quietControls.map((n) => `"${n}"`).join(', ')}`);
  } else lines.push('- No buttons found.');
  if (r.reaction === 'none') lines.push('- The page listens for input, but nothing Pandesh tried (clicks, dragging, typing, arrow keys, WASD, space, Enter) changed anything. This fails the build: it does not react.');
  else if (r.reaction === 'reacts') lines.push('- The page reacts to input.');
  if (r.keyboard === 'no_reaction' && r.reaction !== 'none') lines.push('- Warning — the page listens for keys, but arrows/space/Enter changed nothing.');
  if (r.keyboard === 'reacts') lines.push('- Keyboard input changes the page.');
  if (r.keyboard === 'animates') lines.push('- The page animates on its own (keyboard not judged). When you say it is done, Pandesh looks at it at many moments from start to end and tells you what is not right: no need to look scene by scene.');
  if (r.asksServer?.length) lines.push(`- It asks the program behind it (${r.asksServer.slice(0, 4).join(', ')}), and that program does not run here: what depends on its answers was not tried. Start it (run_checks) and look at its address to try that.`);
  if (r.externalBlocked.length) lines.push(`- Blocked requests to other sites (the page must work without them): ${r.externalBlocked.slice(0, 5).join(', ')}`);
  if (r.stubSigns.length) lines.push(`- Warning — stand-in signs in the code (prove the feature works with a check): ${r.stubSigns.join('; ')}`);
  for (const c of r.checks) lines.push(`- Check "${c.name}": ${c.passed ? 'passed' : `FAILED — ${c.detail}`}`);
  if (r.unreadChecks) lines.push(`- ${r.unreadChecks} check(s) could not be read. A check is {name, steps: [{action, locator}], expect: [{locator, textIncludes}]}.`);
  if (!r.passed && r.elements.length && (r.unreadChecks || r.checks.some((c) => !c.passed))) lines.push(`- What a check can point to on this page (css): ${r.elements.join(' | ')}`);
  if (nothingToOperate(r)) lines.push('- A page to read: there is nothing on it to operate, so no behaviour was checked.');
  else if (!r.checks.length && !r.unreadChecks) lines.push('- No behaviour checks were given, so whether every requested feature works was not tried.');
  if (r.screenshotPath) lines.push(`- Screenshot: ${r.screenshotPath}`);
  return lines.join('\n');
}
