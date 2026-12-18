/**
 * Time Machine (directive Room #404 feature 6), Phase 3 slice: decisions with their evidence, kept locally.
 *
 * A decision records what was chosen, the alternatives, the constraints and assumptions, and its EVIDENCE: files in the
 * selected folder (fingerprinted by SHA-256 when recorded), proofs (core/runtime/proofVision.ts), multiverse previews and
 * task ids. Recall answers "why did we choose X?" from these records only and says how each source stands NOW: unchanged
 * (the historical fact still matches), changed since (re-evaluate; nothing is recomputed without being asked), or gone.
 * The owner can correct a decision (a new revision; the old text is kept in its history), exclude it from recall, or
 * delete it; deletion removes the record and is verified by reading the store back. Only what Pandesh or the owner
 * recorded is kept: no screenshots, keystrokes or ambient capture.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface EvidenceRef { kind: 'file' | 'proof' | 'universe' | 'task' | 'receipt'; ref: string; sha256?: string | null; note?: string }
export interface Decision {
  id: string; title: string; chose: string; alternatives: string[]; constraints: string[]; assumptions: string[];
  evidence: EvidenceRef[]; root: string | null; createdAt: string; updatedAt: string; excluded: boolean;
  history: Array<{ at: string; chose: string; constraints: string[]; why: string }>;
}
const MAX_DECISIONS = 2000;
const fileOf = (dataDir: string) => path.join(dataDir, 'decisions.json');
const sha = (p: string): string | null => { try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch { return null; } };
export function listDecisions(dataDir: string): Decision[] { try { const j = JSON.parse(fs.readFileSync(fileOf(dataDir), 'utf8')); return Array.isArray(j.decisions) ? j.decisions : []; } catch { return []; } }
function saveAll(dataDir: string, all: Decision[]) { fs.mkdirSync(dataDir, { recursive: true }); const tmp = `${fileOf(dataDir)}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ decisions: all }, null, 2)); fs.renameSync(tmp, fileOf(dataDir)); }
const strs = (v: unknown, max = 10) => (Array.isArray(v) ? v : []).map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, max);

export function recordDecision(dataDir: string, input: { title?: unknown; chose?: unknown; alternatives?: unknown; constraints?: unknown; assumptions?: unknown; evidence?: unknown }, root: string | null, now = new Date()): { ok: true; decision: Decision } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : '';
  const chose = typeof input.chose === 'string' ? input.chose.trim().slice(0, 300) : '';
  if (!title) errors.push('title is required'); if (!chose) errors.push('chose (what was decided) is required');
  const evidence: EvidenceRef[] = [];
  for (const e of (Array.isArray(input.evidence) ? input.evidence : []).slice(0, 20) as any[]) {
    if (e?.kind === 'file' && typeof e.ref === 'string') {
      if (!root) { errors.push('file evidence needs a selected folder'); continue; }
      const abs = path.resolve(root, e.ref); const rel = path.relative(root, abs);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { errors.push(`${e.ref} is outside the selected folder`); continue; }
      const h = sha(abs); if (!h) { errors.push(`${e.ref} does not exist`); continue; }
      evidence.push({ kind: 'file', ref: rel.replace(/\\/g, '/'), sha256: h, ...(e.note ? { note: String(e.note).slice(0, 200) } : {}) });
    } else if ((e?.kind === 'proof' && /^proof_[a-z0-9-]{1,40}$/.test(e.ref)) || (e?.kind === 'universe' && /^mv_[a-z0-9-]{1,40}$/.test(e.ref)) || (e?.kind === 'task' && /^[A-Za-z0-9_:.-]{1,80}$/.test(e.ref)) || (e?.kind === 'receipt' && /^att_[A-Za-z0-9-]{1,60}$/.test(e.ref))) {
      evidence.push({ kind: e.kind, ref: e.ref, ...(e.note ? { note: String(e.note).slice(0, 200) } : {}) });
    } else errors.push('evidence items are {kind:"file",ref:"path in the folder"} | {kind:"proof"|"universe"|"task"|"receipt",ref:id}');
  }
  if (errors.length) return { ok: false, errors };
  const all = listDecisions(dataDir);
  if (all.length >= MAX_DECISIONS) return { ok: false, errors: [`at most ${MAX_DECISIONS} decisions are kept`] };
  const d: Decision = { id: `dec_${crypto.randomUUID().slice(0, 12)}`, title, chose, alternatives: strs(input.alternatives), constraints: strs(input.constraints), assumptions: strs(input.assumptions), evidence, root, createdAt: now.toISOString(), updatedAt: now.toISOString(), excluded: false, history: [] };
  saveAll(dataDir, [...all, d]);
  return { ok: true, decision: d };
}

export interface RecalledDecision { decision: Decision; score: number; evidenceNow: Array<EvidenceRef & { now: string }>; needsReview: boolean }

/** A proof's figures now, as last checked (a re-check is the owner's or the model's explicit step, never done here). */
function proofNow(dataDir: string, id: string): string {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dataDir, 'proofs', `${id}.json`), 'utf8')) as { checkedAt: string; claims: Array<{ status: string }> };
    const n = (s: string) => p.claims.filter((c) => c.status === s).length;
    return `${n('verified')} verified, ${n('stale')} stale, ${n('mismatch') + n('unreadable')} not confirmed (checked ${p.checkedAt.slice(0, 16).replace('T', ' ')})`;
  } catch { return 'gone'; }
}

/** A Multiverse preview's state now, read from its record (P3 scratch run: recall did not know it was committed and rolled back). */
function universeNow(dataDir: string, id: string): string {
  try {
    const u = JSON.parse(fs.readFileSync(path.join(dataDir, 'multiverse', `${id}.json`), 'utf8')) as { committed?: { branch: string; at: string; rolledBack?: string; state?: string; rollback?: { state: string; uncertain: string[] } } | null };
    if (u.committed?.rolledBack && u.committed.rollback?.state === 'partial') return `"${u.committed.branch}" committed and only PARTLY rolled back (left: ${u.committed.rollback.uncertain.join('; ')})`;
    if (!u.committed) return 'previewed only, nothing committed';
    if (u.committed.state === 'applying' && !u.committed.rolledBack) return `"${u.committed.branch}" was interrupted while applying: roll it back to recover`;
    return u.committed.rolledBack ? `"${u.committed.branch}" committed ${u.committed.at.slice(0, 16).replace('T', ' ')} and rolled back ${u.committed.rolledBack.slice(0, 16).replace('T', ' ')}` : `"${u.committed.branch}" committed ${u.committed.at.slice(0, 16).replace('T', ' ')} and still applied`;
  } catch { return 'gone'; }
}
const words = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9äöüß]+/i).filter((w) => w.length > 2));
/** Recall by words (title, choice, alternatives, constraints); every file source is re-checked by fingerprint, read-only. */
export function recallDecisions(dataDir: string, query: string, limit = 5): RecalledDecision[] {
  const q = words(query);
  return listDecisions(dataDir).filter((d) => !d.excluded).map((d) => {
    const hay = words([d.title, d.chose, ...d.alternatives, ...d.constraints, ...d.assumptions].join(' '));
    let score = 0; for (const w of q) if (hay.has(w)) score += 1;
    return { d, score };
  }).filter((x) => x.score > 0 || q.size === 0).sort((a, b) => b.score - a.score || (a.d.updatedAt < b.d.updatedAt ? 1 : -1)).slice(0, limit).map(({ d, score }) => {
    const evidenceNow = d.evidence.map((e) => {
      if (e.kind === 'universe') return { ...e, now: universeNow(dataDir, e.ref) };
      if (e.kind === 'proof') return { ...e, now: proofNow(dataDir, e.ref) };
      if (e.kind !== 'file' || !d.root) return { ...e, now: 'not checked' };
      const h = sha(path.resolve(d.root, e.ref));
      return { ...e, now: h === null ? 'gone' : h === e.sha256 ? 'unchanged' : 'changed' };
    });
    return { decision: d, score, evidenceNow, needsReview: evidenceNow.some((e) => e.now === 'changed' || e.now === 'gone') };
  });
}

/** A correction: the decision gets the new choice/constraints; the previous ones stay in its history with the reason. */
export function correctDecision(dataDir: string, id: string, input: { chose?: unknown; constraints?: unknown; why?: unknown }, now = new Date()): Decision | null {
  const all = listDecisions(dataDir); const d = all.find((x) => x.id === id);
  if (!d) return null;
  d.history.push({ at: d.updatedAt, chose: d.chose, constraints: d.constraints, why: String(input.why ?? 'corrected').slice(0, 200) });
  if (typeof input.chose === 'string' && input.chose.trim()) d.chose = input.chose.trim().slice(0, 300);
  if (Array.isArray(input.constraints)) d.constraints = strs(input.constraints);
  d.updatedAt = now.toISOString();
  saveAll(dataDir, all);
  return d;
}
export function setExcluded(dataDir: string, id: string, excluded: boolean): boolean {
  const all = listDecisions(dataDir); const d = all.find((x) => x.id === id);
  if (!d) return false; d.excluded = excluded; saveAll(dataDir, all); return true;
}
/** Deletes a decision and proves it: the store is read back and must not contain the id anywhere. */
export function deleteDecision(dataDir: string, id: string): { deleted: boolean; verified: boolean } {
  const all = listDecisions(dataDir);
  if (!all.some((d) => d.id === id)) return { deleted: false, verified: true };
  saveAll(dataDir, all.filter((d) => d.id !== id));
  let raw = ''; try { raw = fs.readFileSync(fileOf(dataDir), 'utf8'); } catch { raw = ''; }
  return { deleted: true, verified: !raw.includes(id) };
}
