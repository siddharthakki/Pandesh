/**
 * The host's end of the model relay. The sandbox has no network; its program writes each model call as one file into the
 * run's `out\relay` folder. This reads the file, asks lib.mjs whether the call is allowed, sends it to the model server on
 * 127.0.0.1 and writes the answer, piece by piece as it arrives, to the end of `in\relay\answers.ndjson`, which the sandbox can
 * only read. One file for all answers, there from the start: the sandbox remembers for 5 seconds that a file is missing, so a
 * file per answer cost 5 seconds per call (measured 2026-12-23).
 *
 * No port is opened, and no setting of the model server or the firewall changes.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RELAY_ID, RELAY_MAX_BODY, relayDecision } from './lib.mjs';

/** Starts the relay; `stop()` ends it and every call still running. `counts` says what passed and what was refused; `onRequest` sees each allowed call; `before` can hold a model call back (the card's gate). */
export function startRelay({ requests, answers, models = [], routes, pollMs = 10, log = () => {}, onRequest = () => {}, before = null }) {
  fs.mkdirSync(requests, { recursive: true });
  fs.mkdirSync(answers, { recursive: true });
  const out = fs.openSync(path.join(answers, 'answers.ndjson'), 'wx');
  let closed = false;
  const running = new Map();
  const seen = new Set();
  const counts = { passed: 0, refused: 0, cancelled: 0, failed: 0 };

  async function serve(id, file) {
    const put = (frame) => { if (!closed) fs.writeSync(out, `${JSON.stringify({ id, ...frame })}\n`); };
    const abort = new AbortController();
    running.set(id, abort);
    try {
      // A link placed by the sandbox could point anywhere on this PC: only a plain file is read.
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.size > RELAY_MAX_BODY * 2) throw Object.assign(new Error('not a plain request file'), { refused: true });
      const request = JSON.parse(fs.readFileSync(file, 'utf8'));
      const decision = relayDecision(request, { models, ...(routes ? { routes } : {}) });
      if (!decision.ok || request.id !== id) throw Object.assign(new Error(decision.reason ?? 'the id does not match its file'), { refused: true });
      onRequest(request);
      if (before && request.method === 'POST' && request.path !== '/api/show') await before(() => abort.signal.aborted);
      const started = Date.now();
      const res = await fetch(decision.url, { method: request.method, redirect: 'error', signal: abort.signal, ...(request.method === 'POST' ? { body: request.body, headers: { 'content-type': 'application/json' } } : {}) });
      put({ status: res.status, type: res.headers.get('content-type') ?? 'application/json' });
      // The sandbox sees only the models this run allows, so nothing in it picks another one.
      if (request.path === '/api/tags' && res.ok) {
        const list = await res.json();
        put({ data: Buffer.from(JSON.stringify({ models: (list.models ?? []).filter((m) => models.includes(m.name)) })).toString('base64') });
      } else if (res.body) for await (const chunk of res.body) put({ data: Buffer.from(chunk).toString('base64') });
      put({ end: true });
      counts.passed += 1;
      log(`passed ${request.method} ${request.path} ${res.status} ${Date.now() - started} ms`);
    } catch (e) {
      if (abort.signal.aborted) { counts.cancelled += 1; put({ error: 'cancelled', status: 499 }); log('cancelled one call'); }
      else if (e.refused) { counts.refused += 1; put({ error: `refused by the relay: ${e.message}`, status: 403 }); log(`refused: ${e.message}`); }
      else { counts.failed += 1; put({ error: `the model server did not answer: ${e.cause?.code ?? e.message}`, status: 502 }); log(`failed: ${e.cause?.code ?? e.message}`); }
    } finally {
      running.delete(id);
      try { fs.unlinkSync(file); } catch { /* it stays in the run folder */ }
    }
  }

  const timer = setInterval(() => {
    let names;
    try { names = fs.readdirSync(requests); } catch { return; }
    for (const name of names) {
      const [id, ext, more] = name.split('.');
      if (more !== undefined || !RELAY_ID.test(id)) continue; // "<id>.json.part" is still being written
      if (ext === 'cancel') running.get(id)?.abort();
      if (ext !== 'json' || seen.has(id)) continue;
      seen.add(id);
      void serve(id, path.join(requests, name)).catch((e) => { counts.failed += 1; log(`failed: ${e.message}`); });
    }
  }, pollMs);

  return {
    counts,
    stop() { clearInterval(timer); for (const a of running.values()) a.abort(); if (!closed) { closed = true; fs.closeSync(out); } },
  };
}
