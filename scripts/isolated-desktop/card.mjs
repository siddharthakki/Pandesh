/**
 * The rules for the graphics card during a run with a real model: cool first, never go on above the limit, unload at the end.
 * Reads the temperature only (nvidia-smi); no setting of the card changes.
 */
import { spawnSync } from 'node:child_process';

/** A card that is cool enough starts at once; one that comes from heavy work rests a few minutes. pauseAt is the hard limit. */
export const CARD = { startAt: 52, startWaitMs: 5 * 60_000, pauseAt: 70, resumeAt: 64 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Degrees Celsius, or null when the card does not answer. */
export function temperature() {
  const r = spawnSync('nvidia-smi.exe', ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  const t = Number.parseFloat(r.stdout ?? '');
  return r.status === 0 && Number.isFinite(t) ? t : null;
}

/** Waits until the card is at startAt or the time is up, whichever comes first. Without a reading it waits the full time. */
export async function coolDown({ read = temperature, wait = sleep, now = Date.now, rules = CARD, log = () => {}, stopped = () => false } = {}) {
  const end = now() + rules.startWaitMs;
  let t = read();
  if (t === null || t > rules.startAt) log(`cooling to ${rules.startAt} C, ${rules.startWaitMs / 60_000} minutes at most; now ${t ?? 'unknown'} C`);
  while ((t === null || t > rules.startAt) && now() < end && !stopped()) { await wait(5000); t = read(); }
  log(`starting at ${t ?? 'unknown'} C`);
  return t;
}

/**
 * The gate each model call passes: closed from pauseAt until the card is back at resumeAt. A call that is already running is
 * not cut off, so the pause takes effect with the next one. No reading twice in a row closes it too: unknown is not cool.
 */
export function createGate({ read = temperature, wait = sleep, now = Date.now, rules = CARD, log = () => {} } = {}) {
  const stats = { pauses: 0, pausedMs: 0, highest: 0 };
  const look = async () => { let t = read(); if (t === null) { await wait(1000); t = read(); } if (t !== null) stats.highest = Math.max(stats.highest, t); return t; };
  return {
    stats,
    async pass(stopped = () => false) {
      let t = await look();
      if (t !== null && t < rules.pauseAt) return;
      const from = now();
      stats.pauses += 1;
      log(`paused at ${t ?? 'unknown'} C until ${rules.resumeAt} C`);
      while ((t === null || t > rules.resumeAt) && !stopped()) { await wait(3000); t = await look(); }
      stats.pausedMs += now() - from;
      log(`going on at ${t ?? 'unknown'} C`);
    },
  };
}

/** A big model on one of this PC's two model servers that is not the one of this run; null when there is none. */
export async function otherModelLoaded(model, get = (url) => fetch(url, { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).catch(() => null)) {
  const ollama = (await get('http://127.0.0.1:11434/api/ps'))?.models ?? []; const swap = (await get('http://127.0.0.1:18090/running'))?.running ?? [];
  const mine = ollama.find((m) => m.name === model || m.model === model);
  // One set of weights under two names (an alias with another context size) is swapped by Ollama itself.
  return swap.map((m) => m.model).find((m) => `llama-swap#${m}` !== model && m !== model) ?? (/^llama-swap#/.test(model) ? ollama.find((m) => m !== mine && m.size > 6e9)?.name : null) ?? null;
}

/** Takes the model off the card and says whether it is gone. Only the model this run used. */
export async function unload(model, base = 'http://127.0.0.1:11434') {
  // llama-swap keeps its one model and changes it by itself; the person's default stays ready.
  if (/^llama-swap#/.test(model)) return true;
  await fetch(`${base}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) }).then((r) => r.text()).catch(() => '');
  for (let i = 0; i < 20; i++) {
    const held = await fetch(`${base}/api/ps`).then((r) => r.json()).catch(() => null);
    if (held && !(held.models ?? []).some((m) => m.name === model || m.model === model)) return true;
    await sleep(1000);
  }
  return false;
}
