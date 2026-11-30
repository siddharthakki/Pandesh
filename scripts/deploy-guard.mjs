// Deploy idle guard: prints one JSON line {"busy":bool,"reasons":[...]}. Exit code 0 = idle, 2 = busy or unknown.
// Build 237: ONE idle signal. The guard asks the running Core (GET /v1/core/update-readiness, the same answer the in-app
// updater and the installer use) instead of guessing from database rows. Core judges work by the one owner-liveness rule,
// so a "running" row nobody owns any more no longer blocks a deploy, and a long quiet job still does.
// Fails closed: no core.json / token, a Core that does not answer, or an unreadable answer all count as busy.
// Used by scripts/deploy-core-fast.ps1 (and any full deploy) before stopping production. Read-only: never writes anything.
import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.KARKEDIKHA_DESKTOP_DATA_DIR || path.join(process.env.LOCALAPPDATA ?? '', 'KarkeDikha', 'desktop');
let out;
try {
  const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8'));
  const token = fs.readFileSync(path.join(dataDir, 'core.token'), 'utf8').trim();
  if (!Number.isInteger(record.port) || !token) throw new Error('core.json or core.token is incomplete');
  const res = await fetch(`http://127.0.0.1:${record.port}/v1/core/update-readiness`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Client-Id': 'deploy-guard' },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Core answered HTTP ${res.status}`);
  const r = await res.json();
  if (typeof r.idle !== 'boolean' || !Array.isArray(r.reasons)) throw new Error('Core is too old to report readiness (no "idle")');
  out = { busy: !r.idle, reasons: r.idle ? [] : r.reasons.map(String) };
} catch (error) {
  out = { busy: true, reasons: [`guard could not read Core's readiness: ${(error && error.message) || error}`] };
}
console.log(JSON.stringify(out));
process.exit(out.busy ? 2 : 0);
