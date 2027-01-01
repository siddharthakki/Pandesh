/**
 * A Chrome, spoken to directly. It writes its address into the folder of its profile (DevToolsActivePort), so the folder says whose browser it is:
 * the one only Pandesh uses, or the person's own (personChrome.ts), which asks them first and where Pandesh keeps to the tabs it opened.
 *
 * The computer-use driver proves anew at every call which browser it talks to, and starts a PowerShell for each proof: 2 for a
 * reading, 3 for the list of tabs, 6 for a click or for typing. In the test desktop (2026-12-23) one took 2.3 s and a form 160 s.
 *
 * It takes the calls and gives the answers of the driver's browser tools, so nothing above it knows the difference.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { browserProcessId, connectCdp, waitForPageReady, type CdpSession } from './browserInspection';

export interface BrowserReply { text: string; structured: Record<string, unknown>; isError: boolean }
type Ax = { nodeId: string; ignored?: boolean; role?: { value?: unknown }; name?: { value?: unknown }; value?: { value?: unknown }; properties?: Array<{ name: string; value?: { value?: unknown } }>; childIds?: string[]; parentId?: string; backendDOMNodeId?: number };
/** Where an element is: the tab, the frame's own session, the node. */
interface Place { tab: string; session: string; node: number }
export interface SeenElement { ref: string; role: string; name: string; value: string; href?: string; actions?: string[]; states?: Record<string, unknown> }

const FIELD = /^(?:textbox|searchbox|spinbutton|combobox)$/;
const PRESSED = /^(?:button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|treeitem|slider|listbox|popupbutton)$/;
/** One field for the person, although the browser lists day, month and year each for itself. */
const DATED = /^(?:date|datetime|inputtime|time)$/;
const SHOWN = /^(?:heading|image|img|cell|gridcell|columnheader|rowheader|alert|status|dialog|alertdialog|progressbar)$/;
const flat = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

/**
 * The elements of one accessibility tree in the order of the page. What stands in a field, and a text that only repeats the name of
 * the button, link or heading around it, is not listed a second time.
 */
export function seenIn(nodes: readonly Ax[], refOf: (node: number) => string): SeenElement[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n])); const out: SeenElement[] = [];
  const words = (n: Ax): string => (n.role?.value === 'StaticText' ? flat(n.name?.value) : (n.childIds ?? []).map((c) => (byId.has(c) ? words(byId.get(c)!) : '')).filter(Boolean).join(' '));
  const walk = (n: Ax, owner: SeenElement | null, depth: number): void => {
    if (depth > 400) return;
    const kind = flat(n.role?.value).toLowerCase(); const dated = DATED.test(kind); const role = dated ? 'textbox' : kind; const name = flat(n.name?.value); let mine = owner;
    if (role === 'inlinetextbox') return;
    if (!n.ignored && n.backendDOMNodeId !== undefined) {
      const add = (e: Omit<SeenElement, 'ref'>) => { const seen = { ref: refOf(n.backendDOMNodeId!), ...e }; out.push(seen); return seen; };
      if (role === 'statictext') { if (name && !(owner && (FIELD.test(owner.role) || owner.name === name))) add({ role, name, value: '' }); return; }
      if (FIELD.test(role) || PRESSED.test(role) || (SHOWN.test(role) && name)) {
        const has = Object.fromEntries((n.properties ?? []).map((p) => [p.name, p.value?.value]));
        const states = Object.fromEntries(['checked', 'pressed', 'selected', 'expanded', 'disabled', 'invalid', 'required', 'readonly'].filter((k) => has[k] !== undefined && has[k] !== false && has[k] !== 'false').map((k) => [k, has[k]]));
        const on = states.checked ?? states.pressed ?? states.selected;
        const value = flat(n.value?.value) || (dated ? '' : FIELD.test(role) ? words(n) : on ? 'on' : states.disabled ? 'disabled' : '');
        mine = add({ role, name, value, ...(typeof has.url === 'string' && role === 'link' ? { href: has.url } : {}), ...(FIELD.test(role) || PRESSED.test(role) ? { actions: FIELD.test(role) ? ['click', 'type'] : ['click'] } : {}), ...(Object.keys(states).length ? { states } : {}) });
      }
    }
    if (dated) return;
    for (const c of n.childIds ?? []) { const child = byId.get(c); if (child) walk(child, mine, depth + 1); }
  };
  for (const n of nodes) if (!n.parentId || !byId.has(n.parentId)) walk(n, null, 0);
  return out;
}

const ok = (text: string, structured: Record<string, unknown> = {}): BrowserReply => ({ text, structured: { status: 'ok', ...structured }, isError: false });
const no = (text: string): BrowserReply => ({ text, structured: { status: 'refused' }, isError: true });
const GONE = 'browser_ref_stale: the element is no longer on the page';

/** In the page: choose, fill or select what a field holds, so that the typed text replaces it. Answers whether that already did it. */
const FILL = `function (text, replace) {
  const fire = () => { this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true })); };
  const low = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  if (this instanceof HTMLSelectElement) {
    const all = [...this.options]; const hit = all.filter((o) => low(o.label) === low(text) || low(o.value) === low(text)); const one = hit.length ? hit : all.filter((o) => low(o.label).includes(low(text)));
    if (one.length !== 1) return 'the choices are: ' + all.slice(0, 40).map((o) => o.label).join(', ');
    this.value = one[0].value; fire(); return true;
  }
  if (this instanceof HTMLInputElement && /^(?:date|time|month|week|datetime-local|color|range)$/.test(this.type)) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(this, text); fire();
    return this.value === text || (this.type === 'range' && this.value !== '') || 'this ' + this.type + ' field did not take it; it wants the form ' + ({ date: '2027-02-14', time: '18:30', month: '2027-02', week: '2027-W07', 'datetime-local': '2027-02-14T18:30', color: '#336699' }[this.type] || 'of a number');
  }
  if (this.readOnly || this.disabled) return 'the field cannot be changed';
  this.focus();
  if (replace) { if (this.select) this.select(); else { const r = document.createRange(); r.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } }
  else if (this.setSelectionRange && /^(?:text|search|url|tel|password|textarea)$/.test(this.type)) this.setSelectionRange(this.value.length, this.value.length);
  return false;
}`;
/** In the page: what lies over this point of the element; '' when a click there reaches it. */
const COVERED = `function (x, y) {
  const hit = (this.getRootNode().elementFromPoint ? this.getRootNode() : document).elementFromPoint(x, y);
  if (!hit || hit === this || this.contains(hit) || hit.contains(this) || (hit.closest && hit.closest('label') && hit.closest('label').control === this)) return '';
  return (hit.innerText || hit.getAttribute('aria-label') || hit.tagName).replace(/\\s+/g, ' ').trim().slice(0, 100) || hit.tagName;
}`;

/**
 * In the page: whether pressing this sends a form that somebody filled in. A search (one field, or marked as one) only leads to a page.
 * The words on a button do not say it: "Book table" sent a booking without a card (2026-12-23).
 */
const SENDS = `function () {
  const b = this.closest ? this.closest('button,input') : this.parentElement && this.parentElement.closest('button,input');
  if (!b || !b.form || !/^(?:submit|image)$/.test(b.type)) return false;
  const method = (b.getAttribute('formmethod') || b.form.getAttribute('method') || 'get').toLowerCase();
  const fields = [...b.form.elements].filter((e) => /^(?:text|email|tel|url|number|password|search|date|time|month|week|datetime-local|textarea|file)$/.test(e.type));
  if (method === 'dialog' || (method === 'get' && (fields.length < 2 || b.form.getAttribute('role') === 'search' || fields.some((e) => e.type === 'search')))) return false;
  return fields.some((e) => e.value);
}`;
export const SENDS_FORM = 'this button sends the form that was filled in';

export class OwnChrome {
  private cdp: CdpSession | null = null;
  /** An address that did not answer: a Chrome that is gone. */
  private dead = '';
  private readonly tabs = new Map<string, Promise<string>>();
  /** Frames of other sites have a session of their own, below the page's. */
  private readonly frames = new Map<string, { parent: string; frame: string }>();
  private refs = new Map<string, Place>();
  private snapshots = 0;
  private said: string[] = [];

  /** The person's Chrome: the question it asks them, still open. There is never a second one beside it. */
  private asked: { where: string; waited?: true; done: Promise<'ready' | 'refused' | 'closed'> } | null = null;
  private refusedAt = { where: '', at: 0 };

  constructor(private readonly profile: () => string, private readonly noAnswer: (what: string, ms: number) => Error, private readonly persons = false) {}

  private address(): { where: string; url: string } | null {
    let where: string;
    try { where = fs.readFileSync(path.join(this.profile(), 'DevToolsActivePort'), 'utf8').trim(); } catch { return null; }
    const [port, route] = where.split(/\r?\n/).map((l) => l.trim());
    return /^\d{1,5}$/.test(port) && /^\/devtools\/browser\/[\w-]+$/.test(route ?? '') ? { where, url: `ws://127.0.0.1:${port}${route}` } : null;
  }
  /** The person's Chrome: asks to be let in, at most once at a time, and waits this long for their answer. "asking" = the question is still on the screen. */
  async connect(waitMs: number, signal?: AbortSignal): Promise<'ready' | 'asking' | 'refused' | 'closed'> {
    if (this.cdp) return 'ready';
    const at = this.address(); if (!at) return 'closed';
    if (this.refusedAt.where === at.where && Date.now() - this.refusedAt.at < 3_600_000) return 'refused';
    if (this.asked?.where !== at.where) {
      const mine: NonNullable<OwnChrome['asked']> = { where: at.where, done: connectCdp(at.url).then((cdp) => { this.use(cdp, at.where); return 'ready' as const; }, (e: unknown) => {
        if ((e as { code?: string })?.code === 'ECONNREFUSED') return 'closed' as const;
        this.refusedAt = { where: at.where, at: Date.now() }; return 'refused' as const;
      }) };
      this.asked = mine; void mine.done.then(() => { if (this.asked === mine) this.asked = null; });
    }
    // A question that nobody answered is waited for once; a job of ten pages would stand still ten times.
    const question = this.asked; let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'asking'>((r) => { timer = setTimeout(() => { question.waited = true; r('asking'); }, question.waited ? Math.min(waitMs, 300) : waitMs); signal?.addEventListener('abort', () => r('asking'), { once: true }); });
    try { return await Promise.race([question.done, late]); } finally { clearTimeout(timer); }
  }

  private async browser(): Promise<CdpSession | null> {
    if (this.cdp || this.persons) return this.cdp;
    const at = this.address(); if (!at || at.where === this.dead) return null;
    const cdp = await Promise.race([connectCdp(at.url), new Promise<null>((r) => setTimeout(() => r(null), 3000))]).catch(() => null);
    if (!cdp) { this.dead = at.where; return null; }
    return this.use(cdp, at.where);
  }
  private use(cdp: CdpSession, where: string): CdpSession {
    cdp.onClose(() => { this.cdp = null; this.dead = where; this.tabs.clear(); this.frames.clear(); this.refs.clear(); });
    cdp.on('Target.attachedToTarget', (p, parent) => {
      const info = p.targetInfo as { type?: string; targetId?: string }; const session = String(p.sessionId ?? '');
      if (parent && info?.type === 'iframe') { this.frames.set(session, { parent, frame: String(info.targetId) }); void this.watch(cdp, session); }
    });
    cdp.on('Target.detachedFromTarget', (p) => { const s = String(p.sessionId ?? ''); this.frames.delete(s); for (const [tab, held] of this.tabs) void held.then((x) => { if (x === s) this.tabs.delete(tab); }).catch(() => undefined); });
    // Another page: its elements are new ones. The browser may keep the old page in memory, where a click on it still "works".
    cdp.on('Page.frameNavigated', (p, session) => { if (!(p.frame as { parentId?: string })?.parentId || this.frames.has(String(session))) this.refs = new Map([...this.refs].filter(([, at]) => at.session !== session)); });
    // A page that shows a message waits for the answer and nothing else goes on. "OK" is the only answer to a plain message; a
    // question is the person's, so it is answered with Cancel and told.
    cdp.on('Page.javascriptDialogOpening', (p, session) => {
      const plain = p.type === 'alert' || p.type === 'beforeunload';
      this.said.push(`the page showed the message "${flat(p.message).slice(0, 300)}"${plain ? '' : '; Pandesh answered Cancel, because that is the user\'s answer to give'}`);
      cdp.send('Page.handleJavaScriptDialog', { accept: plain }, session).catch(() => undefined);
    });
    return (this.cdp = cdp);
  }
  private async watch(cdp: CdpSession, session: string): Promise<void> {
    await Promise.all([cdp.send('Page.enable', {}, session), cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session)].map((x) => x.catch(() => undefined)));
  }
  private async ask(method: string, params: Record<string, unknown>, session?: string, ms = 10_000): Promise<Record<string, unknown>> {
    const cdp = await this.browser(); if (!cdp) throw new Error('the connection to Chrome is gone; open the page again with operate_browser_open');
    let timer: NodeJS.Timeout | undefined;
    try { return await Promise.race([cdp.send(method, params, session), new Promise<never>((_, r) => { timer = setTimeout(() => r(this.noAnswer(method, ms)), ms); })]); } finally { clearTimeout(timer); }
  }
  /** A new tab behind the one in front, so nothing the person types lands in it. */
  async openTab(url: string): Promise<{ tab_id: string; url: string; title: string }> {
    const tab = String((await this.ask('Target.createTarget', { url, background: true })).targetId);
    const s = await this.session(tab);
    await waitForPageReady(this.cdp!, s, { timeoutMs: 10_000 });
    const now = (await this.state(tab)).structured;
    return { tab_id: tab, url: String(now.url || url), title: String(now.title ?? '') };
  }
  async closeTab(tab: string): Promise<void> { await this.ask('Target.closeTarget', { targetId: tab }).catch(() => undefined); }

  /** The main process of Pandesh's Chrome; undefined when it is not running. */
  async pid(): Promise<number | undefined> { const cdp = await this.browser(); return cdp ? browserProcessId(cdp) : undefined; }

  private session(tab: string): Promise<string> {
    let held = this.tabs.get(tab);
    if (!held) {
      held = (async () => {
        const s = String((await this.ask('Target.attachToTarget', { targetId: tab, flatten: true })).sessionId);
        await this.watch(this.cdp!, s);
        // The page behaves as the one in front also when the person's window lies over it.
        await this.ask('Emulation.setFocusEmulationEnabled', { enabled: true }, s).catch(() => undefined);
        return s;
      })();
      this.tabs.set(tab, held); held.catch(() => this.tabs.delete(tab));
    }
    return held;
  }
  private async on(place: Place, fn: string, ...args: unknown[]): Promise<unknown> {
    const object = (await this.ask('DOM.resolveNode', { backendNodeId: place.node }, place.session)).object as { objectId?: string };
    const r = await this.ask('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, userGesture: true }, place.session);
    if (r.exceptionDetails) throw new Error(`the page refused it: ${flat((r.exceptionDetails as { exception?: { description?: string } }).exception?.description).slice(0, 200)}`);
    return (r.result as { value?: unknown })?.value;
  }

  async call(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs = 60_000): Promise<BrowserReply> {
    if (signal?.aborted) throw new Error('cancelled');
    const stop = new Promise<never>((_, r) => signal?.addEventListener('abort', () => r(new Error('cancelled')), { once: true }));
    return Promise.race([this.answer(name, args, timeoutMs), stop]);
  }
  private async answer(name: string, args: Record<string, unknown>, timeoutMs: number): Promise<BrowserReply> {
    try {
      if (name === 'get_browser_state' && !args.tab_id) return await this.listTabs();
      const tab = String(args.tab_id ?? '');
      if (name === 'get_browser_state') return args.snapshot_format ? await this.read(tab) : await this.state(tab);
      if (name === 'browser_navigate') return await this.navigate(tab, String(args.url));
      const place = this.refs.get(String(args.ref ?? '')); if (!place || place.tab !== tab) return no(GONE);
      this.said = [];
      const r = name === 'browser_click' ? (args.routine === true && await this.on(place, SENDS) === true ? no(`${SENDS_FORM}. Nothing was clicked`) : await this.click(place)) : name === 'browser_type' ? await this.type(place, String(args.text ?? ''), args.replace === true)
        : name === 'browser_set_input_files' ? (await this.ask('DOM.setFileInputFiles', { files: args.files as string[], backendNodeId: place.node }, place.session), ok('the file is chosen'))
          : name === 'browser_download' ? await this.download(place, String(args.destination_root), timeoutMs) : no(`unknown browser call ${name}`);
      return this.said.length ? { ...r, structured: { ...r.structured, dialog: this.said.join('; ') } } : r;
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      if (/no node|could not find node|not belong to the document|cannot find context|session with given id/i.test(text)) return no(GONE);
      if (e instanceof Error && e.constructor !== Error) throw e; // no answer in time: what happened is not known
      return no(text.slice(0, 300));
    }
  }

  private async listTabs(): Promise<BrowserReply> {
    if (!(await this.browser())) return no('Pandesh\'s Chrome does not answer');
    const list = (await this.ask('Target.getTargets', {})).targetInfos as Array<{ targetId: string; type: string; url: string; title: string; openerId?: string }>;
    return ok('', { target_id: 'own', tabs: list.filter((t) => t.type === 'page' && !/^(?:devtools|chrome-extension|edge-extension):/.test(t.url)).map((t) => ({ tab_id: t.targetId, url: t.url, title: t.title, ...(t.openerId ? { opener_id: t.openerId } : {}) })) });
  }
  private async state(tab: string): Promise<BrowserReply> {
    const t = (await this.ask('Target.getTargetInfo', { targetId: tab })).targetInfo as { url: string; title: string };
    return ok('', { url: t.url, title: t.title });
  }

  private async read(tab: string): Promise<BrowserReply> {
    const main = await this.session(tab); const page = `p${++this.snapshots}`; let n = 0;
    await waitForPageReady(this.cdp!, main, { timeoutMs: 1500, allowBlank: true });
    // The refs of the last few readings stay good as long as their elements are on the page.
    const oldest = this.snapshots - 12; this.refs = new Map([...this.refs].filter(([r]) => Number(/^p(\d+)/.exec(r)![1]) > oldest));
    const below = (s: string): string[] => [s, ...[...this.frames].filter(([, f]) => f.parent === s).flatMap(([k]) => below(k))];
    const elements: SeenElement[] = [];
    for (const session of below(main)) {
      const refOf = (node: number) => { const ref = `${page}:${n++}`; this.refs.set(ref, { tab, session, node }); return ref; };
      const tree = (await this.ask('Page.getFrameTree', {}, session).catch(() => ({}) as Record<string, unknown>)).frameTree as { childFrames?: unknown[] } | undefined;
      const inner = (t: { childFrames?: unknown[] } | undefined): string[] => ((t?.childFrames ?? []) as Array<{ frame: { id: string }; childFrames?: unknown[] }>).flatMap((c) => [c.frame.id, ...inner(c)]);
      for (const frameId of [undefined, ...inner(tree)]) {
        const ax = await this.ask('Accessibility.getFullAXTree', frameId ? { frameId } : {}, session, 20_000).catch((e) => { if (!frameId && session === main) throw e; return { nodes: [] }; });
        elements.push(...seenIn(ax.nodes as Ax[], refOf));
      }
    }
    // A file field looks like a button with a value; only the element itself says what it is.
    for (const e of elements) if (e.role === 'button' && e.value) {
      const place = this.refs.get(e.ref)!; const node = (await this.ask('DOM.describeNode', { backendNodeId: place.node }, place.session).catch(() => ({}) as Record<string, unknown>)).node as { nodeName?: string; attributes?: string[] } | undefined;
      if (node?.nodeName === 'INPUT' && node.attributes?.some((a, i, all) => i % 2 === 0 && a === 'type' && /^file$/i.test(all[i + 1]))) e.actions = ['click', 'upload'];
    }
    const now = (await this.state(tab)).structured;
    return ok(`semantic snapshot ${page} of ${now.url}: ${elements.length} elements`, { url: now.url, title: now.title, elements });
  }

  /** Where the frames around this session put it in the window. */
  private async offset(session: string): Promise<{ x: number; y: number }> {
    const f = this.frames.get(session); if (!f) return { x: 0, y: 0 };
    const owner = await this.ask('DOM.getFrameOwner', { frameId: f.frame }, f.parent);
    const box = (await this.ask('DOM.getBoxModel', { backendNodeId: owner.backendNodeId }, f.parent)).model as { content: number[] };
    const up = await this.offset(f.parent);
    return { x: up.x + box.content[0], y: up.y + box.content[1] };
  }
  private async click(place: Place): Promise<BrowserReply> {
    const main = await this.session(place.tab);
    await this.ask('DOM.scrollIntoViewIfNeeded', { backendNodeId: place.node }, place.session).catch((e) => { if (/no node/i.test(String(e))) throw e; });
    const quads = ((await this.ask('DOM.getContentQuads', { backendNodeId: place.node }, place.session).catch((e) => { if (/no node/i.test(String(e))) throw e; return {} as Record<string, unknown>; })).quads ?? []) as number[][];
    const q = quads.find((c) => Math.abs((c[2] - c[0]) * (c[5] - c[1])) > 1);
    const visible = (await this.ask('Runtime.evaluate', { expression: 'document.visibilityState', returnByValue: true }, main)).result as { value?: string };
    // Without a place on the screen there is nothing for the mouse; the element is pressed itself.
    if (!q || visible.value !== 'visible') { await this.on(place, 'function () { this.click(); }'); return ok('pressed the element itself'); }
    const at = { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
    const over = await this.on(place, COVERED, at.x, at.y).catch(() => '');
    if (over) return no(`something lies over it on the page: "${String(over)}". Nothing was clicked; close that first`);
    const off = await this.offset(place.session); const point = { x: at.x + off.x, y: at.y + off.y };
    await this.ask('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, main);
    await this.ask('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point }, main);
    await this.ask('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point }, main);
    return ok('clicked');
  }
  private async type(place: Place, text: string, replace: boolean): Promise<BrowserReply> {
    const main = await this.session(place.tab);
    await this.ask('DOM.scrollIntoViewIfNeeded', { backendNodeId: place.node }, place.session).catch((e) => { if (/no node/i.test(String(e))) throw e; });
    const did = await this.on(place, FILL, text, replace);
    if (typeof did === 'string') return no(`${did}. Nothing was typed`);
    if (!did) {
      if (text) await this.ask('Input.insertText', { text }, main);
      else if (replace) for (const type of ['keyDown', 'keyUp']) await this.ask('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 }, main);
    }
    const holds = flat(await this.on(place, 'function () { return this.value === undefined ? this.innerText : this.value; }'));
    if (text.trim() && !holds) return no('the field is still empty after typing');
    return ok('typed');
  }
  private async navigate(tab: string, url: string): Promise<BrowserReply> {
    const s = await this.session(tab); const r = await this.ask('Page.navigate', { url }, s, 30_000);
    if (r.errorText) return no(`the page did not open: ${String(r.errorText)}`);
    await waitForPageReady(this.cdp!, s, { timeoutMs: 10_000 });
    return ok('opened', (await this.state(tab)).structured);
  }
  private async download(place: Place, folder: string, timeoutMs: number): Promise<BrowserReply> {
    const cdp = (await this.browser())!; let id = ''; let state = ''; let saved = '';
    // In the person's Chrome a download of theirs may begin at the same moment: only one from Pandesh's tab counts, and it goes where Chrome puts all of theirs.
    cdp.on('Browser.downloadWillBegin', (p) => { if (!this.persons || p.frameId === place.tab) id ||= String(p.guid); });
    cdp.on('Browser.downloadProgress', (p) => { if (id && p.guid === id) { state = String(p.state); saved = String(p.filePath ?? '') || saved; } });
    await this.ask('Browser.setDownloadBehavior', this.persons ? { behavior: 'default', eventsEnabled: true } : { behavior: 'allowAndName', downloadPath: folder, eventsEnabled: true });
    try {
      const clicked = await this.click(place); if (clicked.isError) return clicked;
      const until = Date.now() + timeoutMs - 1000;
      while (Date.now() < until && state !== 'completed' && state !== 'canceled') { if (!id && Date.now() > until - timeoutMs + 16_000) return no('no download began within 15 seconds'); await new Promise((r) => setTimeout(r, 100)); }
      if (this.persons && state === 'completed') { if (!saved || !fs.existsSync(saved)) return no('Chrome saved the file in the user\'s download folder but did not say under which name'); fs.copyFileSync(saved, path.join(folder, id)); }
      return state === 'completed' ? ok('downloaded', { status: 'completed', download_id: id }) : no(`the download did not finish (${state || 'no answer'})`);
    } finally { await this.ask('Browser.setDownloadBehavior', { behavior: 'default' }).catch(() => undefined); }
  }
}
