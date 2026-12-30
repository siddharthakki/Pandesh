/**
 * Core-owned governed browser inspection capability.
 *
 * Inspects a workspace HTML page through a host-managed browser already on
 * disk. Never installs packages, never accepts an arbitrary URL, and writes
 * screenshots only under a folder of Pandesh's own (browserOutputDir).
 */
import type { ModelToolDefinition, ModelToolCall } from './modelBackend';
import type { ToolExecutionContext, ToolExecutionResult } from './toolRunner';
import type { CapabilityHealth, GovernedCapabilityAdapter } from './governedCapability';
import { resolveHostBrowserBin } from './hostBrowserBin';
import {
  BROWSER_OUTPUT_DIR,
  runWorkspacePageInspection,
  type BrowserInspectStep,
  type BrowserInspectionRunner,
} from './browserInspection';
import { parsePageLocator } from './pageLocator';
import { browserDidNotStart, checkWebArtifact, formatWebArtifactReport, pageFailed, parseWebChecks, unreadWebChecks } from './webArtifactCheck';
import { BrowserSessionError, BrowserSessionManager, browserLocator, type BrowserPageState } from './browserSession';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { rowsWithin, showText, type TextView } from './pageText';
import { untrustedBlock, withoutMarks } from './untrustedBlock';
import { registerArtifact } from '../domain/artifacts';
import { BROWSER_SCREENSHOT_SOURCE, type ToolActivity } from '../shared/toolActivity';

const MAX_OUTPUT_CHARS = 8_000;
const MAX_STEPS = 12;

function bound(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…[cut: these are the first ${MAX_OUTPUT_CHARS} of ${text.length} characters]` : text;
}

function asSteps(raw: unknown): BrowserInspectStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_STEPS).map((item) => {
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const action = record.action === 'fill' || record.action === 'wait' || record.action === 'focus' || record.action === 'key'
      ? record.action
      : 'click';
    return {
      action,
      selector: typeof record.selector === 'string' ? record.selector : undefined,
      locator: parsePageLocator(record.locator),
      value: typeof record.value === 'string' ? record.value : undefined,
      key: typeof record.key === 'string' ? record.key : undefined,
      ms: typeof record.ms === 'number' ? record.ms : undefined,
    };
  });
}

export interface BrowserCapabilityOptions {
  runner?: BrowserInspectionRunner;
  browserBin?: string | null;
  env?: NodeJS.ProcessEnv;
  sessions?: BrowserSessionManager;
  /** With both set, each session action keeps one screenshot as a Core artifact for the workspace view. */
  db?: CoreDatabase;
  previewDir?: string;
  /** Durable directory used to record launched browser PIDs so a restarted Core can reap orphaned browsers. */
  dataDir?: string;
  /** Test seam for verify_web_artifact. */
  webCheck?: typeof checkWebArtifact;
}

/** Open-web session tools. Only opening a new site needs the user's approval. */
const SESSION_TOOLS = new Set(['browser_open_site', 'browser_goto', 'browser_read', 'browser_click', 'browser_scroll', 'browser_back', 'browser_fill', 'browser_submit', 'browser_decline_cookies', 'browser_stop']);
/** Each of these asks the user every time: a new site, sending a form, or answering a site's cookie consent. */
const APPROVAL_TOOLS = new Set(['inspect_page', 'browser_open_site', 'browser_submit', 'browser_decline_cookies']);

/** Browser screenshots kept on disk; the workspace history never shows more than this. */
export const MAX_KEPT_SCREENSHOTS = 400;

/**
 * Keeps the newest screenshots and deletes the rest. A step whose picture was
 * pruned still shows its address, title and text; only the picture is gone.
 */
export function pruneScreenshots(dir: string, keep = MAX_KEPT_SCREENSHOTS): void {
  try {
    const shots = fs.readdirSync(dir)
      .filter((name) => /^page-\d+-[a-z0-9]+\.(jpg|png)$/.test(name))
      .sort();
    for (const name of shots.slice(0, Math.max(0, shots.length - keep))) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    // Cleanup is best effort; browsing never fails because of it.
  }
}

function asFieldValues(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
}

/** The page after a form was sent shows every value that was put in: the receipt. Without values, or with one missing, nothing is claimed. */
function shownAfterSending(values: string[], pageText: string): Pick<ToolExecutionResult, 'verification'> {
  const flat = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim(); const page = flat(pageText); const sent = values.map(flat).filter(Boolean);
  return sent.length && sent.every((v) => page.includes(v)) ? { verification: { ok: true, checks: [{ name: 'the page after sending shows what was sent', ok: true }], left: ['web'] } } : {};
}

/**
 * The model-facing view of a page. Page text is framed as untrusted data so
 * that instructions written on a website are never mistaken for the user's.
 * The text is shown in parts that fit `roomChars`; the block around it is always closed, and what is left out is counted.
 */
export function formatPageState(state: BrowserPageState, view: TextView & { roomChars?: number } = {}): string {
  const room = Math.max(2_000, view.roomChars ?? MAX_OUTPUT_CHARS);
  const lines = [
    `Page: ${withoutMarks(state.title).slice(0, 200) || '(untitled)'}`,
    `URL: ${state.url}`,
    `Actions used: ${state.actionsUsed}/${state.actionsUsed + state.actionsRemaining}`,
  ];
  if (state.blocked.length) lines.push(`Blocked by the browser guard: ${state.blocked.join('; ').slice(0, 600)}`);
  if (state.adsSkipped) lines.push(`Sponsored results left out: ${state.adsSkipped} (ads are never listed as results).`);
  if (state.consentWall) {
    lines.push(`A cookie consent wall covers this page; its decline button is "${state.consentWall}". Call browser_decline_cookies now, before anything else on this page: it shows the user an approval card, so do not ask in chat. Never accept cookies.`);
  }
  const screen = state.screen;
  const text = screen ? screen.text : state.text;
  // A part further down is about its text: of the links only those that stand in it are named, and the controls were listed with the page.
  const furtherIn = !screen && Boolean(Number(view.from) > 0 || view.find);
  const free = room - lines.join('\n').length - 900; // the marks, and the lines that say what is shown
  const controls = furtherIn ? [] : state.controls.map((c) => `- ${c.kind} "${withoutMarks(c.label)}"${c.name ? ` (name=${c.name})` : ''}${c.value ? ` = "${withoutMarks(c.value)}"` : ''}`);
  const controlRows = rowsWithin(controls, free * 0.25, 40);
  const linkRow = (l: BrowserPageState['links'][number]) => `[${l.index}] ${withoutMarks(l.text)} -> ${l.href.length > 160 ? `${l.href.slice(0, 160)}…` : l.href}`;
  const linksHere = (shown: string) => { const flat = shown.replace(/\s+/g, ' '); return state.links.filter((l) => flat.includes(l.text)); };
  const size = (rows: string[]) => rows.reduce((n, r) => n + r.length + 1, 0);
  const allLinks = size((screen ? linksHere(text) : state.links).map(linkRow).slice(0, 60));
  // The links take a third at most, or what the text leaves over.
  const linkRoom = Math.min(allLinks + 80, Math.max(free * 0.3, free - size(controlRows) - text.length));
  const part = showText(text, screen ? {} : view, Math.floor(free - size(controlRows) - (furtherIn ? free * 0.2 : linkRoom)), screen ? 'this screen' : 'the page', (v) => `browser_read ${JSON.stringify(v)}`);
  if (screen) {
    const screens = Math.max(1, Math.ceil(screen.height / Math.max(1, screen.bottom - screen.top)));
    const atEnd = screen.bottom >= screen.height - 2;
    const now = atEnd ? screens : Math.min(screens, Math.round(screen.top / Math.max(1, screen.bottom - screen.top)) + 1);
    lines.push(`On screen now: screen ${now} of ${screens}${atEnd ? ', the bottom of the page' : screen.top <= 2 ? ', the top of the page' : ''}.${screen.moved ? '' : ' The page did not move: it goes no further this way.'}`);
  }
  lines.push(part.head);
  if (part.shown) lines.push(untrustedBlock(part.shown));
  if (part.next && !screen) lines.push(part.next);
  if (screen) lines.push(`The whole page has ${state.textTotal ?? state.text.length} characters of text. The next screen: browser_scroll; to look for something in all of it: browser_read {"find":"<words>"}.`);
  else if (state.textTotal) lines.push(`The page is longer still: ${state.textTotal} characters, of which Pandesh reads the first ${state.text.length}.`);
  const links = furtherIn || screen ? linksHere(part.shown) : state.links;
  if (links.length) lines.push('Links (use browser_click with linkIndex):', ...rowsWithin(links.map(linkRow), furtherIn ? free * 0.2 : linkRoom, 60));
  if (controlRows.length) {
    lines.push('Controls (fill with browser_fill {"locator":{"label":"<label>"}}, press a button with browser_click {"locator":{"text":"<label>"}}):', ...controlRows);
  }
  return lines.join('\n');
}

export function createBrowserCapabilityAdapter(options: BrowserCapabilityOptions = {}): GovernedCapabilityAdapter {
  const env = options.env ?? process.env;
  const resolveBin = () => (options.browserBin === undefined ? resolveHostBrowserBin(env) : options.browserBin);
  const sessions = options.sessions ?? new BrowserSessionManager({ browserBin: resolveBin, dataDir: options.dataDir });
  const urlParam = { url: { type: 'string', description: 'Absolute public http(s) URL.' } };
  const definitions: ModelToolDefinition[] = [
    {
      name: 'inspect_page',
      description:
        `Host-managed browser inspection of a real page. Pass either a repository-relative path such as index.html, or a live URL on this machine (http://127.0.0.1:<port>/... or http://localhost:<port>/...) to open an app that is already running. Optional viewportWidth/viewportHeight (use ~1280 desktop and ~390 mobile) and steps (click/fill/wait/focus/key). Screenshots are written under ${BROWSER_OUTPUT_DIR}. It is a private check of how a page looks and behaves (web development): it keeps no tabs and saves no downloads. When the user asks for work in Chrome or their browser (tabs, forms to submit, files to download or upload), use operate_browser_open instead, also for pages on this PC. Do not install browsers or npm packages, and do not search for browser executables.`,
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative HTML path, e.g. index.html.' },
          url: { type: 'string', description: 'Live page URL on this machine (loopback only). Use this for an app that is already running.' },
          viewportWidth: { type: 'number', description: 'Viewport width in CSS pixels.' },
          viewportHeight: { type: 'number', description: 'Viewport height in CSS pixels.' },
          steps: {
            type: 'array',
            description: 'Optional interactions before the snapshot (click, fill, wait).',
            items: {
              type: 'object',
              properties: {
                action: { type: 'string', description: 'click, fill, or wait.' },
                selector: { type: 'string', description: 'CSS selector for a baseline or story-required element.' },
                locator: {
                  type: 'object',
                  description: 'Semantic locator: role/name, label, visible text, or css.',
                },
                value: { type: 'string' },
                ms: { type: 'number', description: 'How long to wait, in milliseconds, 30000 at most.' },
              },
            },
          },
        },
        required: ['path'],
      },
    },
    {
      name: 'verify_web_artifact',
      description:
        'Run a web page or game you built (a workspace .html file) in an isolated browser and check that it WORKS: it reports errors while loading and using it, controls that do nothing, keyboard handling, stand-in code, and runs your behaviour checks, each on a fresh page. Call it after every write of the page, before telling the user it works. Write checks for EVERY feature the user asked for, with known answers: a calculator — press 12+3= and expect 15; a game — press keys and expect the score/position/state to change, and that losing/winning shows; a solver — make a state by hand (not only via Scramble) and expect Solve to reach the solved state. For a game with random parts, make the first round predictable (e.g. the first food a fixed number of cells ahead of the snake) so a check can reach it with known key presses. For a picture, an animation or a 3D scene one check with "changes": true is enough; never put counters, state or other technical text on the page only so that a check can read it. A wait may be long (ms up to 180000): Pandesh runs the page forward quickly, so nothing is missed. How a film or an animation looks at its different moments need not be checked scene by scene: Pandesh looks at all of it by itself when you are done. If it FAILS, fix the file and call this again (up to 3 rounds); never call a failing page done. If only a check does not pass and the page works, look at the check first: it may point to something that is not there or expect the wrong text. No internet: the page must work on its own. No card.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path of the page, e.g. snake.html.' },
          checks: {
            type: 'array',
            description: 'Behaviour checks. Each: {name, steps: [{action: click|fill|key|wait|focus|reload (opens the page anew, what it stored stays), locator?: {role,name}|{label}|{text}|{css}, selector?, value?, key? (ArrowUp/ArrowDown/ArrowLeft/ArrowRight/Enter/Space/Escape/a letter), ms?}], expect: [{locator?, textIncludes?, textExcludes?, valueIs? (a tick box: checked or unchecked), visible?, changes?: true}]}. Each check begins as on the first visit, with nothing stored. An expectation without locator looks at the whole page (changes: true = the page or its canvas changed).',
            items: { type: 'object' },
          },
        },
        required: ['path'],
      },
    },
    {
      name: 'browser_open_site',
      description: 'Open a public website in a real browser session for this conversation. Reading a public site needs no card (Pandesh asks by itself when one is needed); afterwards use browser_goto/browser_click for pages on that site. Returns the page text, numbered links and controls. Use for research and navigation; to send a form use browser_fill then browser_submit. If the page is already open in this conversation, do not open it again (that asks the user again and clears typed values): use browser_read to look at it.',
      parameters: { type: 'object', properties: urlParam, required: ['url'] },
    },
    {
      name: 'browser_goto',
      description: 'Navigate the open browser session to another URL on an already-approved site. To search a site, open its results URL directly (e.g. https://www.google.com/search?q=best+local+llm, https://duckduckgo.com/html/?q=...); no form needs to be filled.',
      parameters: { type: 'object', properties: urlParam, required: ['url'] },
    },
    {
      name: 'browser_read',
      description: 'Read the current page of the open browser session (text, links, controls). A long page comes in parts: "from" reads on where the last part ended, "find" brings the places where a text stands, with their surroundings, from anywhere on the page. Does not use an action.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'number', description: 'Character of the page text to read on from, as the last result named it.' },
          find: { type: 'string', description: 'A word or phrase to look for in the whole page.' },
        },
      },
    },
    {
      name: 'browser_click',
      description: 'Click in the open browser session: a numbered link (linkIndex from the last page read) or an element by locator ({role,name}, {label}, {text} or {css}). The search button of a search box (a GET form) just loads the results page. Returns the resulting page.',
      parameters: {
        type: 'object',
        properties: {
          linkIndex: { type: 'number', description: 'Link number from the page listing.' },
          locator: { type: 'object', description: 'Semantic locator: role/name, label, visible text, or css.' },
        },
      },
    },
    {
      name: 'browser_scroll',
      description: 'Scroll the current page one screen down (default) or up and return what is on screen then.',
      parameters: { type: 'object', properties: { direction: { type: 'string', description: 'down or up' } } },
    },
    {
      name: 'browser_back',
      description: 'Go back one page in the open browser session.',
      parameters: { type: 'object', properties: {} },
    },
    {
      name: 'browser_fill',
      description: 'Type a value into one form field on the current page of an approved site. Nothing is sent to the website until browser_submit is approved.',
      parameters: {
        type: 'object',
        properties: {
          locator: { type: 'object', description: 'The field: {label} preferred, or {role,name}, {css}.' },
          value: { type: 'string', description: 'Text to type.' },
        },
        required: ['locator', 'value'],
      },
    },
    {
      name: 'browser_submit',
      description: 'Ask the user to approve sending the filled form, then click its submit button. Call it directly on the page you filled (the values typed there stay in place between messages). fields must list exactly the values typed with browser_fill, keyed by the same label/name used in their locators; any difference refuses the submission. Returns the page after submitting.',
      parameters: {
        type: 'object',
        properties: {
          locator: { type: 'object', description: 'The submit button, e.g. {role:"button", name:"Submit order"}.' },
          fields: { type: 'object', description: 'Every filled field and its value, shown to the user for approval.' },
        },
        required: ['locator', 'fields'],
      },
    },
    {
      name: 'browser_decline_cookies',
      description: 'When a page says a cookie consent wall covers it, ask the user to approve declining non-essential cookies, then press the site\'s reject / only-necessary button. It never accepts cookies. Returns the page after declining.',
      parameters: { type: 'object', properties: {} },
    },
    {
      name: 'browser_stop',
      description: 'Close the browser session for this conversation.',
      parameters: { type: 'object', properties: {} },
    },
  ];

  /**
   * What the user's workspace shows for a page: its address, title, a short
   * excerpt and — when Core can keep it — a screenshot of the same managed
   * session. A screenshot failure never fails the browsing action.
   */
  const pageActivity = async (key: string, state: BrowserPageState, ctx: ToolExecutionContext): Promise<ToolActivity> => {
    const activity: ToolActivity = {
      kind: 'browser',
      title: state.title || state.url,
      url: state.url,
      excerpt: state.text.slice(0, 600),
    };
    if (!options.db || !options.previewDir || !/^https?:/.test(state.url)) return activity;
    try {
      const shot = await sessions.screenshot(key);
      if (!shot?.length) return activity;
      fs.mkdirSync(options.previewDir, { recursive: true });
      const file = path.join(options.previewDir, `page-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`);
      fs.writeFileSync(file, shot);
      pruneScreenshots(options.previewDir);
      const artifact = registerArtifact(options.db, {
        attemptId: ctx.attemptId ?? null,
        kind: 'image',
        title: (state.title || new URL(state.url).hostname).slice(0, 200),
        mimeType: 'image/jpeg',
        absolutePath: file,
        source: BROWSER_SCREENSHOT_SOURCE,
        metadata: { url: state.url },
        actor: 'core:browser',
      });
      activity.artifactIds = [artifact.id];
    } catch {
      // The page state is still true without a picture of it.
    }
    return activity;
  };

  /** The inspected page (often the person's own site on this machine) with the picture the inspector took. */
  const inspectionActivity = (result: { title: string; url: string; screenshotPath: string }, fallbackTitle: string, ctx: ToolExecutionContext): ToolActivity => {
    const activity: ToolActivity = { kind: 'browser', title: result.title || fallbackTitle, ...(/^https?:/.test(result.url) ? { url: result.url } : {}) };
    if (!options.db || !options.previewDir) return activity;
    try {
      const source = path.isAbsolute(result.screenshotPath) ? result.screenshotPath : path.join(ctx.cwd, result.screenshotPath);
      if (!fs.existsSync(source)) return activity;
      fs.mkdirSync(options.previewDir, { recursive: true });
      const file = path.join(options.previewDir, `page-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${path.extname(source) || '.png'}`);
      fs.copyFileSync(source, file);
      pruneScreenshots(options.previewDir);
      const artifact = registerArtifact(options.db, {
        attemptId: ctx.attemptId ?? null,
        kind: 'image',
        title: (result.title || fallbackTitle).slice(0, 200),
        mimeType: /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png',
        absolutePath: file,
        source: BROWSER_SCREENSHOT_SOURCE,
        metadata: { url: result.url },
        actor: 'core:browser',
      });
      activity.artifactIds = [artifact.id];
    } catch {
      // The inspection result stands without its picture.
    }
    return activity;
  };

  const runSession = async (call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> => {
    const key = ctx.correlationId ?? 'default';
    const args = call.arguments;
    const normalizedArguments = { ...args };
    try {
      let state: BrowserPageState;
      const locator = browserLocator(args.locator ?? args.label ?? args.field);
      switch (call.name) {
        case 'browser_open_site': state = await sessions.openSite(key, String(args.url ?? ''), ctx.signal); break;
        case 'browser_goto': state = await sessions.goto(key, String(args.url ?? ''), ctx.signal); break;
        case 'browser_click': state = await sessions.click(key, {
          ...(typeof args.linkIndex === 'number' ? { linkIndex: args.linkIndex } : {}),
          ...(locator ? { locator } : {}),
        }, ctx.signal); break;
        case 'browser_scroll': state = await sessions.scroll(key, args.direction === 'up' ? 'up' : 'down', ctx.signal); break;
        case 'browser_back': state = await sessions.back(key, ctx.signal); break;
        case 'browser_read': state = await sessions.read(key, ctx.signal); break;
        case 'browser_decline_cookies': state = await sessions.declineCookies(key, ctx.signal); break;
        case 'browser_fill':
        case 'browser_submit': {
          if (!locator) {
            return { status: 'failed', exitCode: 1, output: `${call.name} needs a locator`, resultCategory: 'browser_invalid_arguments', normalizedArguments };
          }
          state = call.name === 'browser_fill'
            ? await sessions.fill(key, locator, String(args.value ?? ''), ctx.signal)
            : await sessions.submit(key, locator, asFieldValues(args.fields), ctx.signal);
          break;
        }
        default: {
          const stopped = await sessions.stop(key);
          return {
            status: 'succeeded',
            exitCode: 0,
            output: stopped ? 'Browser session closed.' : 'No browser session was open.',
            resultCategory: 'browser_session_stopped',
            normalizedArguments,
          };
        }
      }
      return {
        status: 'succeeded',
        exitCode: 0,
        output: formatPageState(state, { ...(call.name === 'browser_read' ? { from: args.from, find: args.find } : {}), roomChars: ctx.resultRoomChars }),
        resultCategory: 'browser_page_state',
        normalizedArguments: { ...normalizedArguments, pageUrl: state.url },
        activity: await pageActivity(key, state, ctx),
        ...(call.name === 'browser_submit' ? shownAfterSending(Object.values(asFieldValues(args.fields)), state.text) : {}),
      };
    } catch (err) {
      // A failed action still shows the page as it really is, so the person
      // sees what the browser was looking at when it went wrong.
      const where = err instanceof BrowserSessionError && err.category === 'browser_cancelled' ? null : await sessions.peek(key).catch(() => null);
      const activity = where && /^https?:/.test(where.url)
        ? await pageActivity(key, { url: where.url, title: where.title, text: '', links: [], controls: [], actionsUsed: 0, actionsRemaining: 0, blocked: [] }, ctx)
        : undefined;
      return {
        status: 'failed',
        exitCode: 1,
        output: bound(err instanceof Error ? err.message : String(err)),
        resultCategory: err instanceof BrowserSessionError ? err.category : 'browser_action_failed',
        normalizedArguments,
        ...(activity ? { activity } : {}),
      };
    }
  };

  return {
    id: 'browser',
    definitions: () => definitions,
    // Opening a new site, submitting a form, and the legacy inspector need
    // approval; moving and typing within an approved site do not.
    classify: (toolName) => (APPROVAL_TOOLS.has(toolName) ? 'consequential' : 'read_only'),
    // The submit approval shows — and binds — what the browser really holds:
    // the values typed into this page and the form's destination, not the
    // model's description of them.
    prepare: async (toolName, args, context) => {
      if (toolName === 'browser_decline_cookies' && context?.correlationId) {
        // The card names the page and the exact button that will be pressed.
        const where = await sessions.peek(context.correlationId).catch(() => null);
        const button = await sessions.consentWall(context.correlationId).catch(() => null);
        return { ...args, ...(where ? { page: where.url } : {}), ...(button ? { button } : {}) };
      }
      if (toolName !== 'browser_submit' || !context?.correlationId) return args;
      // Choices the model named but did not click are set first, so the card shows (and binds) them instead of dropping them.
      await sessions.applyChoices(context.correlationId, asFieldValues(args.fields)).catch(() => []);
      const form = await sessions.pendingForm(context.correlationId).catch(() => null);
      if (!form) return args;
      return { ...args, fields: form.fields, destination: form.destination, page: form.page };
    },
    health: () => {
      const browserBin = options.browserBin === undefined ? resolveHostBrowserBin(env) : options.browserBin;
      if (!browserBin) {
        return {
          state: 'unavailable',
          reason: 'no host browser binary; set KARKEDIKHA_BROWSER_BIN',
          checkedAt: new Date().toISOString(),
        };
      }
      return { state: 'available', checkedAt: new Date().toISOString() };
    },
    // A page is changed and then run again with the same words. The stored answer was "PASSED" for the page as it was before
    // (found 2026-12-23), so each call opens the page anew.
    replayable: (toolName) => toolName !== 'verify_web_artifact',
    run: async (call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> => {
      if (SESSION_TOOLS.has(call.name)) return runSession(call, ctx);
      if (call.name === 'verify_web_artifact') {
        const target = String(call.arguments.path ?? '').trim();
        const checks = parseWebChecks(call.arguments.checks);
        const normalized = { path: target, checks: checks.map((c) => c.name) };
        if (!target) return { status: 'failed', exitCode: null, output: 'verify_web_artifact needs the page path', resultCategory: 'browser_invalid_arguments', normalizedArguments: normalized };
        try {
          const report = await (options.webCheck ?? checkWebArtifact)({ workspaceRoot: ctx.cwd, relativePath: target, checks, unreadChecks: unreadWebChecks(call.arguments.checks), browserBin: resolveBin(), signal: ctx.signal });
          // A failing page is a failed step, so the turn cannot read it as done. A page that opens and works is none, though a feature was not tried.
          const failed = pageFailed(report);
          return {
            status: failed ? 'failed' : 'succeeded',
            exitCode: failed ? 1 : 0,
            output: bound(formatWebArtifactReport(report)),
            resultCategory: report.passed ? 'web_artifact_verified' : failed ? 'web_artifact_failed' : 'web_artifact_opens',
            normalizedArguments: { ...normalized, passed: report.passed, ...(report.screenshotPath ? { screenshotPath: report.screenshotPath } : {}) },
          };
        } catch (err) {
          return { status: 'failed', exitCode: 1, output: bound(`${browserDidNotStart(err) ? 'NOT LOOKED AT: Pandesh\'s own browser did not start. This says nothing about the page' : 'Could not run the page'}: ${err instanceof Error ? err.message : String(err)}`), resultCategory: 'browser_inspect_failed', normalizedArguments: normalized };
        }
      }
      const relativePath = String(call.arguments.path ?? '').trim();
      const liveUrl = String(call.arguments.url ?? '').trim();
      const normalizedArguments = {
        path: relativePath,
        url: liveUrl,
        viewportWidth: call.arguments.viewportWidth ?? 1280,
        viewportHeight: call.arguments.viewportHeight ?? 800,
        stepCount: Array.isArray(call.arguments.steps) ? call.arguments.steps.length : 0,
      };
      if (!relativePath && !liveUrl) {
        return {
          status: 'failed',
          exitCode: null,
          output: 'inspect_page requires a workspace-relative path or a live URL',
          resultCategory: 'browser_invalid_arguments',
          normalizedArguments,
        };
      }
      try {
        const result = await runWorkspacePageInspection({
          workspaceRoot: ctx.cwd,
          relativePath,
          ...(liveUrl ? { url: liveUrl } : {}),
          viewportWidth: Number(call.arguments.viewportWidth),
          viewportHeight: Number(call.arguments.viewportHeight),
          steps: asSteps(call.arguments.steps),
          runner: options.runner,
          browserBin: options.browserBin === undefined ? resolveHostBrowserBin(env) : options.browserBin,
          signal: ctx.signal,
        });
        return {
          status: 'succeeded',
          exitCode: 0,
          output: bound(JSON.stringify({
            title: result.title,
            url: result.url,
            viewport: result.viewport,
            screenshotPath: result.screenshotPath,
            ...(result.measured?.length ? { measured: result.measured.map((m) => `If you are making or changing this page: ${m}.`) } : {}),
            snapshot: result.snapshot,
          })),
          resultCategory: 'browser_inspect_succeeded',
          normalizedArguments: { ...normalizedArguments, screenshotPath: result.screenshotPath },
          activity: inspectionActivity(result, relativePath || liveUrl, ctx),
        };
      } catch (err) {
        return {
          status: 'failed',
          exitCode: 1,
          output: bound(err instanceof Error ? err.message : String(err)),
          resultCategory: 'browser_inspect_failed',
          normalizedArguments,
        };
      }
    },
  };
}
