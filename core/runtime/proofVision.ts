/**
 * Proof Vision (directive Room #405, feature 9), first slice: claim-to-evidence tracing for figures Pandesh states.
 *
 * The model states each figure as a claim with typed SOURCES (a line of a text file, or a cell of a CSV file, in the
 * selected folder) and, for a derived figure, a COMPUTATION over those sources (sum, average, difference ...). Core never
 * takes the model's word for a number: it reads every source itself, fingerprints the file (SHA-256), parses the value,
 * recomputes the figure and compares it with the claimed value. Each claim is stored as VERIFIED, MISMATCH or UNREADABLE,
 * with its exact locators, the values read and the computation, so the person can open the source and see the arithmetic.
 * Re-checking later re-reads only the fingerprints: a changed source marks exactly the claims that depend on it STALE, and
 * nothing is recomputed without being asked. No model call here; no private reasoning is stored, only facts and actions.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const MAX_CLAIMS = 40;
export const MAX_SOURCES_PER_CLAIM = 50;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export type SourceRef =
  | { kind: 'line'; file: string; line: number }
  | { kind: 'cell'; file: string; row: number; column: string };
export type Op = 'value' | 'sum' | 'avg' | 'min' | 'max' | 'count' | 'sub' | 'mul' | 'div';
/**
 * How close a stated figure must be to the recomputed one. Set by Core, never by the model (ChatGPT review, Room #442: a
 * model-supplied relative tolerance up to 100 % could call anything verified): half a cent, i.e. rounding to two decimals.
 */
export const PROOF_TOLERANCE = 0.005;
export interface ClaimInput { text: string; value: number; unit?: string; sources: SourceRef[]; op?: Op }
export interface ReadSource { ref: SourceRef; display: string; raw: string; number: number | null; sha256: string }
export type ClaimStatus = 'verified' | 'mismatch' | 'unreadable' | 'stale';
export interface ProvenClaim { id: string; text: string; claimed: number; unit: string; op: Op; computed: number | null; status: ClaimStatus; detail: string; sources: ReadSource[]; tolerance: number }
export interface ProofRecord { id: string; title: string; root: string; createdAt: string; checkedAt: string; claims: ProvenClaim[] }

const sha = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
const inside = (root: string, p: string): boolean => { const rel = path.relative(root, p); return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel); };

/** "1.234,50 €", "EUR 1,240.00", "(12)" -> number; null when the text holds no single number. */
export function parseNumber(raw: string): number | null {
  // "Unit 14, 9 square metres" are two numbers, not 14.9 (packaged app, 27 Dec 2026: a right fee was called a mismatch).
  const m = raw.match(/[-(]?\d+(?:[.,']\d+|[  ]\d{3}(?!\d))*/);
  if (!m) return null;
  const neg = m[0].startsWith('-') || m[0].startsWith('(');
  let t = m[0].replace(/[-()' ]/g, '');
  const hasComma = t.includes(','); const hasDot = t.includes('.');
  if (hasComma && hasDot) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (hasComma) t = /^\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t.replace(',', '.');
  else if (hasDot && /^\d{1,3}(\.\d{3}){2,}$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

const numbersIn = (raw: string): number[] => (raw.match(/[-(]?\d+(?:[.,']\d+|[  ]\d{3}(?!\d))*/g) ?? []).map(parseNumber).filter((n): n is number => n !== null);

function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',' || c === ';') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const NUMBERS = /[-(]?\d+(?:[.,']\d+|[  ]\d{3}(?!\d))*/g;
/** Files of the claims that are no plain text (a PDF, an office file, a picture): their lines on the disk are not what the person reads. */
export function documentsAmong(root: string, claims: readonly ClaimInput[]): string[] {
  const out = new Set<string>();
  for (const s of claims.flatMap((c) => c.sources)) { const file = path.resolve(root, s.file); if (!inside(path.resolve(root), file)) continue;
    try { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(1024); const n = fs.readSync(fd, b, 0, 1024, 0); fs.closeSync(fd); if (b.subarray(0, n).includes(0) || b.subarray(0, 5).toString('latin1') === '%PDF-') out.add(s.file); } catch { /* said by the check itself */ } }
  return [...out];
}

function readOne(root: string, ref: SourceRef, cache: Map<string, Buffer>, claimed?: number): ReadSource | string {
  const file = path.resolve(root, ref.file);
  if (!inside(root, file)) return `${ref.file} is outside the selected folder`;
  let buf = cache.get(file);
  if (!buf) {
    try { const st = fs.statSync(file); if (!st.isFile() || st.size > MAX_FILE_BYTES) return `${ref.file} is not a readable file of at most 5 MB`; buf = fs.readFileSync(file); } catch { return `${ref.file} does not exist`; }
    cache.set(file, buf);
  }
  const text = buf.toString('utf8');
  const rel = path.relative(root, file).replace(/\\/g, '/');
  if (ref.kind === 'line') {
    const lines = text.split(/\r?\n/);
    if (!Number.isInteger(ref.line) || ref.line < 1 || ref.line > lines.length) return `${rel} has no line ${ref.line}`;
    const raw = lines[ref.line - 1]!.trim();
    // A line of running text holds several numbers ("the first 75 euro of each case, within 7 days"): the one that is claimed counts when it stands there.
    const all = (raw.match(NUMBERS) ?? []).map((n) => parseNumber(n)); const number = parseNumber(raw.replace(/^.*?:\s*/, '')) ?? parseNumber(raw);
    return { ref, display: `${rel}, line ${ref.line}`, raw: raw.slice(0, 300), number: claimed !== undefined && all.includes(claimed) ? claimed : number, sha256: sha(buf) };
  }
  const rows = parseCsv(text);
  const header = rows[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  const col = header.indexOf(String(ref.column).trim().toLowerCase());
  if (col < 0) return `${rel} has no column "${ref.column}"`;
  if (!Number.isInteger(ref.row) || ref.row < 1 || ref.row >= rows.length) return `${rel} has no data row ${ref.row}`;
  const raw = (rows[ref.row]![col] ?? '').trim();
  return { ref, display: `${rel}, row ${ref.row}, column ${ref.column}`, raw: raw.slice(0, 300), number: parseNumber(raw), sha256: sha(buf) };
}

function compute(op: Op, nums: number[]): number | null {
  if (nums.length === 0) return op === 'count' ? 0 : null;
  switch (op) {
    case 'value': return nums.length === 1 ? nums[0]! : null;
    case 'sum': return nums.reduce((a, b) => a + b, 0);
    case 'avg': return nums.reduce((a, b) => a + b, 0) / nums.length;
    case 'min': return Math.min(...nums);
    case 'max': return Math.max(...nums);
    case 'count': return nums.length;
    case 'sub': return nums.length === 2 ? nums[0]! - nums[1]! : null;
    case 'mul': return nums.reduce((a, b) => a * b, 1);
    case 'div': return nums.length === 2 && nums[1] !== 0 ? nums[0]! / nums[1]! : null;
  }
}

export function validateClaims(raw: unknown): { ok: true; claims: ClaimInput[] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CLAIMS) return { ok: false, errors: [`claims must be a list of 1 to ${MAX_CLAIMS}`] };
  const out: ClaimInput[] = [];
  raw.forEach((c: any, i) => {
    const w = `claims[${i}]`;
    if (!c || typeof c !== 'object') { errors.push(`${w} must be an object`); return; }
    if (typeof c.text !== 'string' || !c.text.trim() || c.text.length > 300) errors.push(`${w}.text must be 1 to 300 characters`);
    if (typeof c.value !== 'number' || !Number.isFinite(c.value)) errors.push(`${w}.value must be the number the claim states`);
    const op = c.op ?? 'value';
    if (!['value', 'sum', 'avg', 'min', 'max', 'count', 'sub', 'mul', 'div'].includes(op)) errors.push(`${w}.op is not one of value, sum, avg, min, max, count, sub, mul, div`);
    if (!Array.isArray(c.sources) || c.sources.length === 0 || c.sources.length > MAX_SOURCES_PER_CLAIM) { errors.push(`${w}.sources must list 1 to ${MAX_SOURCES_PER_CLAIM} sources`); return; }
    const sources: SourceRef[] = [];
    for (const [j, s] of (c.sources as any[]).entries()) {
      if (s?.kind === 'line' && typeof s.file === 'string' && Number.isInteger(s.line)) sources.push({ kind: 'line', file: s.file, line: s.line });
      else if (s?.kind === 'cell' && typeof s.file === 'string' && Number.isInteger(s.row) && typeof s.column === 'string') sources.push({ kind: 'cell', file: s.file, row: s.row, column: s.column });
      else errors.push(`${w}.sources[${j}] must be {kind:"line",file,line} or {kind:"cell",file,row,column}`);
    }
    out.push({ text: String(c.text ?? '').trim(), value: Number(c.value), unit: typeof c.unit === 'string' ? c.unit.slice(0, 12) : '', sources, op });
  });
  return errors.length ? { ok: false, errors } : { ok: true, claims: out };
}

/** Reads every source, recomputes every claim and stores the proof. */
export function proveClaims(dataDir: string, root: string, title: string, inputs: ClaimInput[], now = new Date()): ProofRecord {
  const absRoot = path.resolve(root);
  const cache = new Map<string, Buffer>();
  const claims: ProvenClaim[] = inputs.map((c, i) => {
    const read: ReadSource[] = []; const problems: string[] = [];
    for (const ref of c.sources) { const r = readOne(absRoot, ref, cache, c.sources.length === 1 && (c.op ?? 'value') === 'value' ? c.value : undefined); if (typeof r === 'string') problems.push(r); else read.push(r); }
    const op = c.op ?? 'value';
    const base = { id: `c${i + 1}`, text: c.text, claimed: c.value, unit: c.unit ?? '', op, sources: read, tolerance: PROOF_TOLERANCE };
    if (problems.length) return { ...base, computed: null, status: 'unreadable' as const, detail: problems.join('; ') };
    const nums = read.map((r) => r.number);
    if (op !== 'count' && nums.some((n) => n === null)) return { ...base, computed: null, status: 'unreadable' as const, detail: `no number in ${read.filter((r) => r.number === null).map((r) => r.display).join(', ')}` };
    // A line of a contract holds several numbers: the figure stands in it when one of them is the one claimed.
    if (op === 'value' && read.length === 1 && read[0]!.ref.kind === 'line' && numbersIn(read[0]!.raw).some((n) => Math.abs(n - c.value) <= PROOF_TOLERANCE)) nums[0] = c.value;
    const computed = compute(op, nums as number[]);
    if (computed === null) return { ...base, computed: null, status: 'unreadable' as const, detail: `${op} cannot be computed from ${read.length} value(s)` };
    const ok = Math.abs(computed - c.value) <= PROOF_TOLERANCE;
    return { ...base, computed, status: ok ? 'verified' as const : 'mismatch' as const, detail: ok ? `${op} of ${read.length} source value(s) = ${round(computed)}` : `the sources give ${round(computed)}, not ${c.value}` };
  });
  const rec: ProofRecord = { id: `proof_${crypto.randomUUID().slice(0, 12)}`, title: title.slice(0, 120), root: absRoot, createdAt: now.toISOString(), checkedAt: now.toISOString(), claims };
  fs.mkdirSync(proofsDir(dataDir), { recursive: true });
  fs.writeFileSync(path.join(proofsDir(dataDir), `${rec.id}.json`), JSON.stringify(rec, null, 2));
  return rec;
}

const round = (n: number): number => Math.round(n * 1e6) / 1e6;
export const proofsDir = (dataDir: string): string => path.join(dataDir, 'proofs');

export function getProof(dataDir: string, id: string): ProofRecord | null {
  if (!/^proof_[a-z0-9-]{1,40}$/.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(proofsDir(dataDir), `${id}.json`), 'utf8')) as ProofRecord; } catch { return null; }
}
export function listProofs(dataDir: string): Array<{ id: string; title: string; createdAt: string; counts: Record<ClaimStatus, number> }> {
  let names: string[] = [];
  try { names = fs.readdirSync(proofsDir(dataDir)).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => getProof(dataDir, n.slice(0, -5))).filter((p): p is ProofRecord => Boolean(p)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map((p) => ({
    id: p.id, title: p.title, createdAt: p.createdAt,
    counts: p.claims.reduce((acc, c) => { acc[c.status] += 1; return acc; }, { verified: 0, mismatch: 0, unreadable: 0, stale: 0 } as Record<ClaimStatus, number>),
  }));
}

/**
 * Re-checks a proof's sources by fingerprint only: a claim whose source file changed (or vanished) becomes STALE with the
 * file named; untouched claims keep their status. Nothing is recomputed here (that is `proveClaims` again, when asked).
 */
export function recheckProof(dataDir: string, id: string, now = new Date()): ProofRecord | null {
  const p = getProof(dataDir, id);
  if (!p) return null;
  const hashes = new Map<string, string | null>();
  const hashOf = (rel: string): string | null => {
    const abs = path.resolve(p.root, rel);
    if (!hashes.has(abs)) { try { hashes.set(abs, sha(fs.readFileSync(abs))); } catch { hashes.set(abs, null); } }
    return hashes.get(abs)!;
  };
  for (const c of p.claims) {
    const changed = c.sources.filter((s) => hashOf(s.ref.file) !== s.sha256).map((s) => s.display.split(',')[0]!);
    if (changed.length) { c.status = 'stale'; c.detail = `changed since it was checked: ${[...new Set(changed)].join(', ')}`; }
  }
  p.checkedAt = now.toISOString();
  fs.writeFileSync(path.join(proofsDir(dataDir), `${p.id}.json`), JSON.stringify(p, null, 2));
  return p;
}
