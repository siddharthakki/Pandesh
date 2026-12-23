/**
 * The sandbox's end of the model relay: a small server on 127.0.0.1 inside the sandbox that looks like the model server to
 * Pandesh. Each call becomes a file for the host (relay-host.mjs); the answer is passed on as it grows.
 */
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startGuestRelay({ requests, answers, target = 'ollama', port = 0, pollMs = 10, firstByteMs = 15 * 60_000 }) {
  fs.mkdirSync(requests, { recursive: true });
  const waiting = new Map(); // id -> what to do with the next piece of its answer
  let closed = false;

  // One reader for all answers: the host adds each piece, marked with its call, to the end of one file.
  void (async () => {
    const file = path.join(answers, 'answers.ndjson');
    let at = 0; let rest = Buffer.alloc(0);
    while (!closed) {
      const got = readFrom(file, at);
      if (!got.length) { await sleep(pollMs); continue; }
      at += got.length;
      rest = rest.length ? Buffer.concat([rest, got]) : got;
      let from = 0;
      for (let nl = rest.indexOf(10); nl >= 0; nl = rest.indexOf(10, from)) {
        const frame = JSON.parse(rest.subarray(from, nl).toString('utf8'));
        from = nl + 1;
        waiting.get(frame.id)?.(frame);
      }
      rest = rest.subarray(from);
    }
  })();

  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => pass(req, Buffer.concat(parts).toString('utf8'), res));
  });

  function pass(req, body, res) {
    const id = randomBytes(12).toString('hex');
    const file = path.join(requests, `${id}.json`);
    const late = setTimeout(() => { waiting.delete(id); if (!res.headersSent) res.writeHead(504); res.end('the host did not answer'); }, firstByteMs);
    waiting.set(id, (frame) => {
      clearTimeout(late);
      if (frame.error) { if (!res.headersSent) res.writeHead(frame.status ?? 502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: frame.error })); } else {
        if (frame.status) { res.writeHead(frame.status, { 'content-type': frame.type }); res.flushHeaders(); }
        if (frame.data) res.write(Buffer.from(frame.data, 'base64'));
        if (frame.end) res.end();
      }
      if (frame.error || frame.end) waiting.delete(id);
    });
    // The caller hung up (Stop): the host is told, so the model stops too.
    res.on('close', () => { clearTimeout(late); if (res.writableEnded) return; waiting.delete(id); try { fs.writeFileSync(path.join(requests, `${id}.cancel`), ''); } catch { /* the run is ending */ } });
    // Written under another name first, so the host never reads half a request.
    fs.writeFileSync(`${file}.part`, JSON.stringify({ id, target, method: req.method, path: String(req.url).split('?')[0], body }));
    fs.renameSync(`${file}.part`, file);
  }

  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { closed = true; return new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }); } };
}

/** Everything in the file after `at`. Opened anew each time: a mapped folder may keep an old size. */
function readFrom(file, at) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return Buffer.alloc(0); }
  try {
    const parts = [];
    for (let pos = at; ;) {
      const buf = Buffer.alloc(256 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n === 0) return Buffer.concat(parts);
      parts.push(buf.subarray(0, n)); pos += n;
    }
  } finally { fs.closeSync(fd); }
}
