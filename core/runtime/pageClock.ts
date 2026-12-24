/**
 * The clock of a page that is being checked, so that a long wait is over quickly and yet everything in between has happened.
 *
 * Match of 24 December 2026: Pandesh had drawn a silent film of 68 seconds and wanted to see every scene. "wait 61000" ended after 30 seconds
 * without a word, so it took the rain for the happy end, and the check for "THE END" failed on a film that had one. Five such looks took five
 * of its ten minutes. Now a wait of any length up to three minutes runs through the page frame by frame, as fast as the page can draw:
 * its timers, its animation frames and its CSS animations all move on by the same time, in small steps, so nothing is jumped over.
 *
 * Outside such a wait the page runs on the normal clock.
 */
import type { CdpSession } from './browserInspection';

/** Shorter waits just wait. */
export const FORWARD_FROM_MS = 2_500;
export const LONGEST_WAIT_MS = 180_000;
/** Longer than this no wait takes in real life. What was not reached is said. */
const REAL_LIMIT_MS = 30_000;

export const PAGE_CLOCK = `(() => {
  if (window.__pdForward) return;
  const real = { set: window.setTimeout.bind(window), clear: window.clearTimeout.bind(window), raf: window.requestAnimationFrame.bind(window), caf: window.cancelAnimationFrame.bind(window), now: performance.now.bind(performance), Date: window.Date };
  let ahead = 0, at = null, last = 1e9; // ahead: how far the page is before real time; at: the moment while running forward
  const timers = new Map(), frames = new Map();
  const now = () => (at === null ? real.now() + ahead : at);
  const run = (f, args) => { if (typeof f === 'function') f.apply(window, args); else (0, eval)(String(f)); };
  const fire = (id) => {
    const t = timers.get(id); if (!t) return;
    if (t.every === null) timers.delete(id); else if (at === null) { t.due = Math.max(t.due + t.every, now()); arm(id, t); } else t.due += t.every;
    run(t.f, t.args);
  };
  const arm = (id, t) => { t.native = real.set(() => fire(id), Math.max(0, t.due - now())); };
  const add = (f, ms, args, repeat) => { const wait = Math.max(0, Number(ms) || 0); const id = ++last; const t = { f, args, due: now() + wait, every: repeat ? Math.max(4, wait) : null, native: 0 }; timers.set(id, t); if (at === null) arm(id, t); return id; };
  const drop = (id) => { const t = timers.get(Number(id)); if (t) { real.clear(t.native); timers.delete(Number(id)); } };
  window.setTimeout = function setTimeout(f, ms, ...args) { return add(f, ms, args, false); };
  window.setInterval = function setInterval(f, ms, ...args) { return add(f, ms, args, true); };
  window.clearTimeout = function clearTimeout(id) { drop(id); };
  window.clearInterval = function clearInterval(id) { drop(id); };
  const armFrame = (id, f) => { f.native = real.raf((t) => { if (!frames.delete(id)) return; f.f(t + ahead); }); };
  window.requestAnimationFrame = function requestAnimationFrame(f) { if (typeof f !== 'function') return real.raf(f); const id = ++last; const x = { f, native: 0 }; frames.set(id, x); if (at === null) armFrame(id, x); return id; };
  window.cancelAnimationFrame = function cancelAnimationFrame(id) { const x = frames.get(id); if (x) { real.caf(x.native); frames.delete(id); } };
  performance.now = () => now();
  const wall = () => real.Date.now() + Math.round(at === null ? ahead : at - real.now());
  window.Date = new Proxy(real.Date, {
    construct: (D, args, asked) => (args.length ? Reflect.construct(D, args, asked === window.Date ? D : asked) : Reflect.construct(D, [wall()], asked === window.Date ? D : asked)),
    apply: (D) => new D(wall()).toString(),
    get: (D, k) => (k === 'now' ? wall : Reflect.get(D, k)),
  });
  const fail = (e) => { try { reportError(e); } catch (x) { console.error(e); } };
  const safely = (f) => { try { f(); } catch (e) { fail(e); } };
  /** Runs the page forward by ms. Resolves with the time that really passed for the page. */
  window.__pdForward = (ms, limit) => new Promise((done) => {
    const from = now(), to = from + ms, began = real.now(); at = from;
    for (const t of timers.values()) real.clear(t.native);
    for (const x of frames.values()) real.caf(x.native);
    let shown = real.now(), drawn = from, cost = 0;
    /** CSS and SVG animations run on the browser's own clock: they get what the page has gained on it. */
    const animations = () => {
      const r = real.now(), gained = (at - drawn) - (r - shown); shown = r; drawn = at; if (gained <= 0) return;
      try { for (const a of document.getAnimations()) if (a.playState === 'running' && a.currentTime !== null) a.currentTime = Number(a.currentTime) + gained * (a.playbackRate || 1); } catch (e) { /* none */ }
      try { for (const s of document.querySelectorAll('svg')) if (!s.ownerSVGElement && s.querySelector('animate,animateTransform,animateMotion,set')) s.setCurrentTime(s.getCurrentTime() + gained / 1000); } catch (e) { /* none */ }
    };
    const end = () => {
      animations(); const went = at - from; ahead = at - real.now(); at = null;
      for (const [id, t] of timers) arm(id, t);
      for (const [id, x] of frames) armFrame(id, x);
      real.raf(() => real.raf(() => done(Math.round(went))));
    };
    const port = new MessageChannel(); let rest = real.now();
    port.port1.onmessage = () => {
      const start = real.now(); if (at >= to || start - began > limit) { port.port1.close(); end(); return; }
      // A page that draws slowly gets longer steps, but none so long that a ball would fly through a wall, unless real time itself is faster.
      at = Math.min(to, at + (cost > 33 ? cost : cost > 8 ? 33 : 1000 / 60));
      let n = 0; for (;;) { let next = null; for (const [id, t] of timers) if (t.due <= at && (next === null || t.due < timers.get(next).due)) next = id; if (next === null || ++n > 2000) break; safely(() => fire(next)); }
      const batch = [...frames]; for (const [id] of batch) frames.delete(id); for (const [, x] of batch) safely(() => x.f(at));
      const end_ = real.now(); cost = cost * 0.7 + (end_ - start) * 0.3;
      if (end_ - rest > 120) { animations(); real.raf(() => { rest = real.now(); port.port2.postMessage(0); }); } else port.port2.postMessage(0);
    };
    port.port2.postMessage(0);
  });
})()`;

/** Every page loaded after this has the clock. */
export async function installPageClock(cdp: CdpSession, sessionId: string): Promise<void> {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_CLOCK }, sessionId);
}

/** Lets the page live on for `ms`. Returns how long it really did. */
export async function letPass(cdp: CdpSession, sessionId: string, ms: number, limit = REAL_LIMIT_MS): Promise<number> {
  const wanted = Math.min(Math.max(ms, 0), LONGEST_WAIT_MS);
  if (wanted >= FORWARD_FROM_MS) {
    const r = await cdp.send('Runtime.evaluate', { expression: `window.__pdForward ? window.__pdForward(${wanted}, ${limit}) : null`, awaitPromise: true, returnByValue: true }, sessionId).catch(() => null);
    const went = (r?.result as { value?: unknown } | undefined)?.value;
    if (typeof went === 'number') return went;
  }
  const waited = Math.min(wanted, REAL_LIMIT_MS);
  await new Promise((resolve) => setTimeout(resolve, waited));
  return waited;
}
