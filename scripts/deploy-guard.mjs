// Deploy idle guard: prints one JSON line {"busy":bool,"reasons":[...]} read from the production core.db (read-only).
// Fails closed: any error reading the database counts as busy. Exit code 0 = idle, 2 = busy or unreadable.
// Used by scripts/deploy-core-fast.ps1 (and any full deploy) before stopping production. Never writes anything.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const MIN = 60_000;
const reasons = [];
try {
  const db = new DatabaseSync(path.join(process.env.LOCALAPPDATA, 'KarkeDikha', 'desktop', 'core.db'), { readOnly: true });
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const now = Date.now();
  const ago = (iso) => (iso ? (now - Date.parse(iso)) / MIN : Infinity);

  const lastUser = one("SELECT MAX(createdAt) AS t FROM conversation_messages WHERE role='user'").t;
  if (ago(lastUser) < 5) reasons.push(`user message ${ago(lastUser).toFixed(1)} min ago (< 5)`);

  // Any running attempt blocks, however long it has been quiet: a long model call or tool run does not touch the row.
  // Rows that have said "running" for over 12 h are crashed leftovers, not work.
  for (const a of all("SELECT id, updatedAt FROM attempts WHERE status = 'running'")) {
    if (ago(a.updatedAt) < 12 * 60) reasons.push(`attempt ${a.id} is running (quiet for ${ago(a.updatedAt).toFixed(1)} min)`);
  }
  for (const a of all("SELECT id, updatedAt FROM attempts WHERE status = 'created'")) {
    if (ago(a.updatedAt) < 10) reasons.push(`attempt ${a.id} was just created`);
  }
  for (const t of all("SELECT id, startedAt FROM tool_invocations WHERE status IN ('pending','running','started','in_progress')")) {
    if (ago(t.startedAt) < 12 * 60) reasons.push(`tool call ${t.id} in flight`);
  }
  for (const m of all("SELECT id, updatedAt FROM missions WHERE status NOT IN ('completed','completed_with_issues','cancelled','interrupted','failed')")) {
    if (ago(m.updatedAt) < 12 * 60) reasons.push(`mission ${m.id} is active`);
  }
  for (const b of all("SELECT id, updatedAt FROM background_tasks WHERE status IN ('running','queued','pending')")) {
    if (ago(b.updatedAt) < 12 * 60) reasons.push(`background task ${b.id} is ${'active'}`);
  }
  // A scheduled task about to fire (or that just fired) would be cut off by a restart.
  for (const s of all("SELECT id, nextRunAt FROM scheduled_tasks WHERE nextRunAt IS NOT NULL")) {
    const d = (Date.parse(s.nextRunAt) - now) / MIN;
    if (d > -2 && d < 5) reasons.push(`scheduled task ${s.id} runs in ${d.toFixed(1)} min`);
  }
  // Anything at all written to the event log in the last 2 minutes means Core is doing something.
  const lastEvent = one('SELECT MAX(createdAt) AS t FROM runtime_events').t;
  if (ago(lastEvent) < 2) reasons.push(`runtime event ${(ago(lastEvent) * 60).toFixed(0)} s ago`);
} catch (error) {
  reasons.push(`guard could not read the database: ${(error && error.message) || error}`);
}
console.log(JSON.stringify({ busy: reasons.length > 0, reasons }));
process.exit(reasons.length ? 2 : 0);
