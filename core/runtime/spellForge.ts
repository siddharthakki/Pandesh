/**
 * Spell Forge (directive Room #403 feature 4; scope agreed with ChatGPT in Room #434 b).
 *
 * A spell (core/shared/spellSpec.ts) is stored in versions. Each version is REHEARSED on disposable copies of example
 * folders: Core plans every move, shows the planned effects, runs them inside the copy and then checks the result
 * independently by reading the disk back (hashes, nothing unplanned changed). A negative example must make the plan halt
 * with nothing changed. Only a version whose exact spec passed a rehearsal can be ACTIVATED, and only by the owner (a
 * host-only route). A real run uses the active version, goes through normal authorization (cast_spell asks), plans
 * everything before touching anything (bad input stops the run with no change), and stores a receipt. Moves of a run can
 * be undone while the files are still as the run left them. No model call anywhere here: a warm run costs no inference.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractDocument } from '../attachments/documentExtraction';
import { MAX_SPELL_FILES, fillTemplate, formatValue, validateSpell, type SpellSpec } from '../shared/spellSpec';

export const MAX_SPELL_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT = 1_000_000;
const MAX_RUNS_KEPT = 20;

export interface PlannedOp { source: string; destination: string; bytes: number; sha256: string; fields: Record<string, string> }
export interface SpellPlan { ok: boolean; ops: PlannedOp[]; problems: string[]; summaryPath: string | null }
export interface CheckResult { name: string; ok: boolean; detail: string }
export interface RunReceipt { ok: boolean; checks: CheckResult[]; ops: PlannedOp[]; problems: string[] }
export interface Rehearsal { version: number; specHash: string; at: string; ok: boolean; preview: string[]; checks: CheckResult[]; negative: { halted: boolean; problems: string[]; unchanged: boolean } | null }
export interface SpellVersion { version: number; spec: SpellSpec; specHash: string; createdAt: string; source: string }
export interface SpellRun { runId: string; version: number; at: string; source: string; output: string; ok: boolean; checks: CheckResult[]; ops: Array<Pick<PlannedOp, 'source' | 'destination' | 'sha256'>>; action: 'move' | 'copy'; summary?: { path: string; sha256: string }; undone?: string; state?: 'applying' | 'done' }
export interface SpellRecord { id: string; title: string; versions: SpellVersion[]; active: number | null; rehearsals: Rehearsal[]; runs: SpellRun[] }

const sha = (buf: Buffer): string => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * Moves a file WITHOUT ever replacing one at the destination (ChatGPT review, Room #450: rename replaces a file that
 * appears after the check). A hard link fails if the destination exists; then the source name is removed. Across volumes
 * (no hard link) the file is copied exclusively, read back by hash, and only then is the source removed. On a conflict the
 * file at the destination is left untouched and an error with code EEXIST is thrown.
 */
export function moveNoOverwrite(from: string, to: string, expectedSha?: string): void {
  try { fs.linkSync(from, to); } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw err;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); // EEXIST here too if it appeared
    const want = expectedSha ?? sha(fs.readFileSync(from));
    if (sha(fs.readFileSync(to)) !== want) { fs.rmSync(to, { force: true }); throw new Error(`${path.basename(to)}: the copy did not read back intact`); }
  }
  fs.rmSync(from);
}
export const specHash = (spec: SpellSpec): string => crypto.createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 16);
const inside = (root: string, p: string): boolean => { const rel = path.relative(path.resolve(root), path.resolve(p)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

// ------------------------------------------------------------------ storage

export const spellsDir = (dataDir: string): string => path.join(dataDir, 'spells');
const recordPath = (dataDir: string, id: string): string => path.join(spellsDir(dataDir), `${id}.json`);

export function getSpell(dataDir: string, id: string): SpellRecord | null {
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(recordPath(dataDir, id), 'utf8')) as SpellRecord; } catch { return null; }
}
export function listSpells(dataDir: string): Array<Pick<SpellRecord, 'id' | 'title' | 'active'> & { latest: number; lastRehearsalOk: boolean | null }> {
  let names: string[] = [];
  try { names = fs.readdirSync(spellsDir(dataDir)).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => getSpell(dataDir, n.slice(0, -5))).filter((r): r is SpellRecord => Boolean(r)).map((r) => ({
    id: r.id, title: r.title, active: r.active, latest: r.versions.at(-1)?.version ?? 0, lastRehearsalOk: r.rehearsals.at(-1)?.ok ?? null,
  }));
}
function save(dataDir: string, r: SpellRecord): void {
  fs.mkdirSync(spellsDir(dataDir), { recursive: true });
  const tmp = `${recordPath(dataDir, r.id)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(r, null, 2));
  fs.renameSync(tmp, recordPath(dataDir, r.id));
}

/** Stores a new version (inactive). The same spec as the latest version is not stored twice. */
export function forgeSpell(dataDir: string, raw: unknown, source: string, now = new Date()): { ok: true; record: SpellRecord; version: SpellVersion; created: boolean } | { ok: false; errors: string[] } {
  const v = validateSpell(raw);
  if (!v.ok) return v;
  const spec = v.value;
  const rec: SpellRecord = getSpell(dataDir, spec.id) ?? { id: spec.id, title: spec.title, versions: [], active: null, rehearsals: [], runs: [] };
  const hash = specHash(spec);
  const latest = rec.versions.at(-1);
  if (latest && latest.specHash === hash) return { ok: true, record: rec, version: latest, created: false };
  const version: SpellVersion = { version: (latest?.version ?? 0) + 1, spec, specHash: hash, createdAt: now.toISOString(), source: source.slice(0, 200) };
  rec.versions.push(version);
  rec.title = spec.title;
  save(dataDir, rec);
  return { ok: true, record: rec, version, created: true };
}

// ------------------------------------------------------------------ plan

async function textOf(file: string, ext: string): Promise<string> {
  if (ext === '.pdf' || ext === '.docx') {
    const mime = ext === '.pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const r = await extractDocument(file, mime);
    return (r?.sections ?? []).map((s) => (s as { text?: string }).text ?? '').join('\n').slice(0, MAX_TEXT);
  }
  return fs.readFileSync(file, 'utf8').slice(0, MAX_TEXT);
}

/** Plans every file before anything is touched. Any problem means the whole plan halts (ok false) and nothing runs. */
export async function planSpell(spec: SpellSpec, sourceDir: string, outputDir: string): Promise<SpellPlan> {
  const problems: string[] = [];
  const ops: PlannedOp[] = [];
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(sourceDir, { withFileTypes: true }); } catch { return { ok: false, ops, problems: [`the source folder ${sourceDir} cannot be read`], summaryPath: null }; }
  const files = entries.filter((e) => e.isFile() && spec.match.extensions.includes(path.extname(e.name).toLowerCase())).map((e) => e.name).sort();
  if (files.length === 0) problems.push(`no ${spec.match.extensions.join('/')} files in ${sourceDir}`);
  if (files.length > MAX_SPELL_FILES) problems.push(`${files.length} files is over the limit of ${MAX_SPELL_FILES}`);
  const taken = new Set<string>();
  for (const name of files.slice(0, MAX_SPELL_FILES)) {
    const file = path.join(sourceDir, name);
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink()) { problems.push(`${name}: a link, not a plain file`); continue; }
    if (st.size > MAX_SPELL_FILE_BYTES) { problems.push(`${name}: larger than 10 MB`); continue; }
    const ext = path.extname(name).toLowerCase();
    let text = '';
    if (spec.fields.some((f) => f.from === 'content')) {
      try { text = await textOf(file, ext); } catch (err) { problems.push(`${name}: its text could not be read (${(err as Error).message})`); continue; }
    }
    const values: Record<string, string> = { name, stem: path.basename(name, path.extname(name)), ext };
    let missing = false;
    for (const f of spec.fields) {
      const subject = f.from === 'name' ? name : f.from === 'modified' ? new Date(st.mtimeMs).toISOString().slice(0, 10) : text;
      const m = new RegExp(f.pattern, 'm').exec(subject);
      const v = m?.[1] !== undefined ? formatValue(m[1], f.format) : '';
      if (!v && f.required) { problems.push(`${name}: ${f.key} not found`); missing = true; }
      values[f.key] = v;
    }
    if (missing) continue;
    const folder = fillTemplate(spec.destination, values).split('/').map((seg) => seg.trim()).filter(Boolean);
    if (folder.some((seg) => seg === '.' || seg === '..')) { problems.push(`${name}: its destination is not a plain folder`); continue; }
    const fileName = formatValue(fillTemplate(spec.rename ?? '{name}', values), 'text');
    if (!fileName) { problems.push(`${name}: the new file name is empty`); continue; }
    const destination = path.join(outputDir, ...folder, fileName);
    if (!inside(outputDir, destination)) { problems.push(`${name}: its destination leaves the output folder`); continue; }
    const key = destination.toLowerCase();
    if (taken.has(key) || fs.existsSync(destination)) { problems.push(`${name}: ${path.relative(outputDir, destination)} already exists or is planned twice`); continue; }
    taken.add(key);
    const bytes = fs.readFileSync(file);
    ops.push({ source: file, destination, bytes: bytes.length, sha256: sha(bytes), fields: Object.fromEntries(spec.fields.map((f) => [f.key, values[f.key]!])) });
  }
  let summaryPath: string | null = null;
  if (spec.summary) {
    summaryPath = path.join(outputDir, spec.summary.file);
    if (fs.existsSync(summaryPath)) problems.push(`${spec.summary.file} already exists in the output folder`);
  }
  return { ok: problems.length === 0, ops, problems, summaryPath };
}

export function previewLines(plan: SpellPlan, outputDir: string, action: 'move' | 'copy'): string[] {
  const lines = plan.ops.map((o) => `${action} ${path.basename(o.source)} -> ${path.relative(outputDir, o.destination).replace(/\\/g, '/')}`);
  if (plan.summaryPath) lines.push(`write ${path.basename(plan.summaryPath)}`);
  return lines;
}

// ------------------------------------------------------------------ run and independent check

type Snapshot = Map<string, string>;
function snapshot(roots: string[]): Snapshot {
  const out: Snapshot = new Map();
  const walk = (dir: string): void => {
    let list: fs.Dirent[] = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(path.resolve(p).toLowerCase(), sha(fs.readFileSync(p)));
    }
  };
  for (const r of [...new Set(roots.map((r) => path.resolve(r)))]) walk(r);
  return out;
}

function csvCell(v: string): string { return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }

function execute(spec: SpellSpec, plan: SpellPlan, outputDir: string): string[] {
  const errors: string[] = [];
  for (const op of plan.ops) {
    try {
      // Preconditions at the write boundary: the source is still the planned content and the destination is free.
      if (sha(fs.readFileSync(op.source)) !== op.sha256) { errors.push(`${path.basename(op.source)}: changed since it was planned; stopped`); break; }
      if (fs.existsSync(op.destination)) { errors.push(`${path.basename(op.destination)}: the destination appeared since it was planned; stopped`); break; }
      fs.mkdirSync(path.dirname(op.destination), { recursive: true });
      if (spec.action === 'copy') fs.copyFileSync(op.source, op.destination, fs.constants.COPYFILE_EXCL);
      else {
        moveNoOverwrite(op.source, op.destination, op.sha256);
      }
    } catch (err) { errors.push(`${path.basename(op.source)}: ${(err as Error).message}`); break; }
  }
  if (plan.summaryPath && spec.summary && errors.length === 0) {
    const cols = spec.summary.columns;
    const rows = plan.ops.map((o) => cols.map((c) => csvCell(c === 'destination' ? path.relative(outputDir, o.destination).replace(/\\/g, '/') : c === 'name' ? path.basename(o.source) : (o.fields[c] ?? ''))).join(','));
    fs.writeFileSync(plan.summaryPath, [cols.join(','), ...rows].join('\n') + '\n', { flag: 'wx' });
  }
  return errors;
}

/** Reads the disk back: every planned file arrived intact, sources were handled as planned, and nothing else changed. */
function verify(spec: SpellSpec, plan: SpellPlan, before: Snapshot, after: Snapshot, execErrors: string[]): CheckResult[] {
  const checks: CheckResult[] = [];
  checks.push({ name: 'ran_without_error', ok: execErrors.length === 0, detail: execErrors.join('; ') || 'every planned step ran' });
  const missing = plan.ops.filter((o) => after.get(path.resolve(o.destination).toLowerCase()) !== o.sha256);
  checks.push({ name: 'every_file_arrived_intact', ok: missing.length === 0, detail: missing.length ? `missing or different: ${missing.map((o) => path.basename(o.destination)).join(', ')}` : `${plan.ops.length} files read back with the same SHA-256` });
  const badSources = plan.ops.filter((o) => { const now = after.get(path.resolve(o.source).toLowerCase()); return spec.action === 'move' ? now !== undefined : now !== o.sha256; });
  checks.push({ name: 'sources_handled', ok: badSources.length === 0, detail: badSources.length ? `not as planned: ${badSources.map((o) => path.basename(o.source)).join(', ')}` : spec.action === 'move' ? 'every source moved away' : 'every source left unchanged' });
  const expected = new Set<string>();
  for (const o of plan.ops) { expected.add(path.resolve(o.destination).toLowerCase()); if (spec.action === 'move') expected.add(path.resolve(o.source).toLowerCase()); }
  if (plan.summaryPath) expected.add(path.resolve(plan.summaryPath).toLowerCase());
  const unplanned: string[] = [];
  for (const [p, h] of after) if (!expected.has(p) && before.get(p) !== h) unplanned.push(path.basename(p));
  for (const p of before.keys()) if (!expected.has(p) && !after.has(p)) unplanned.push(path.basename(p));
  checks.push({ name: 'nothing_unplanned_changed', ok: unplanned.length === 0, detail: unplanned.length ? `unplanned changes: ${unplanned.slice(0, 10).join(', ')}` : 'no other file was created, changed or removed' });
  if (plan.summaryPath) {
    let rows = -1;
    try { rows = fs.readFileSync(plan.summaryPath, 'utf8').trim().split('\n').length - 1; } catch { rows = -1; }
    checks.push({ name: 'summary_written', ok: rows === plan.ops.length, detail: rows < 0 ? 'the summary file is missing' : `${rows} rows for ${plan.ops.length} files` });
  }
  return checks;
}

/** Runs a spec; with `prePlanned`, executes exactly that (already recorded) plan instead of planning again. */
export async function runSpecIn(spec: SpellSpec, sourceDir: string, outputDir: string, prePlanned?: SpellPlan): Promise<RunReceipt & { plan: SpellPlan }> {
  const plan = prePlanned ?? await planSpell(spec, sourceDir, outputDir);
  if (!plan.ok) return { ok: false, checks: [{ name: 'plan', ok: false, detail: plan.problems.join('; ') }], ops: [], problems: plan.problems, plan };
  const before = snapshot([sourceDir, outputDir]);
  const errors = execute(spec, plan, outputDir);
  const checks = verify(spec, plan, before, snapshot([sourceDir, outputDir]), errors);
  return { ok: checks.every((c) => c.ok), checks, ops: plan.ops, problems: [], plan };
}

// ------------------------------------------------------------------ rehearsal, activation, real run, undo

function copyTree(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.isFile() && !e.isSymbolicLink()) fs.copyFileSync(path.join(from, e.name), path.join(to, e.name));
  }
}

/**
 * Rehearses ONE stored version on disposable copies (only plain files at the top of each example folder are copied; the
 * originals are never touched). Passes when the positive copy runs and checks clean, and the negative copy, if given,
 * halts at planning with nothing changed. The receipt is stored with the version; the copies are deleted.
 */
export async function rehearseSpell(dataDir: string, id: string, version: number, examples: { positive: string; negative?: string | null }, now = new Date()): Promise<{ ok: true; rehearsal: Rehearsal } | { ok: false; message: string }> {
  const rec = getSpell(dataDir, id);
  const v = rec?.versions.find((x) => x.version === version);
  if (!rec || !v) return { ok: false, message: `spell ${id} has no version ${version}` };
  for (const d of [examples.positive, examples.negative].filter(Boolean) as string[]) if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return { ok: false, message: `${d} is not a folder` };
  const scratch = path.join(spellsDir(dataDir), 'rehearsals', `${id}-v${version}-${now.getTime()}`);
  try {
    copyTree(examples.positive, path.join(scratch, 'positive', 'in'));
    const posIn = path.join(scratch, 'positive', 'in'); const posOut = path.join(scratch, 'positive', 'out');
    fs.mkdirSync(posOut, { recursive: true });
    const plan = await planSpell(v.spec, posIn, posOut);
    const preview = plan.ok ? previewLines(plan, posOut, v.spec.action) : plan.problems.map((p) => `HALT ${p}`);
    const run = await runSpecIn(v.spec, posIn, posOut);
    let negative: Rehearsal['negative'] = null;
    if (examples.negative) {
      const negIn = path.join(scratch, 'negative', 'in'); const negOut = path.join(scratch, 'negative', 'out');
      copyTree(examples.negative, negIn); fs.mkdirSync(negOut, { recursive: true });
      const before = snapshot([negIn, negOut]);
      const r = await runSpecIn(v.spec, negIn, negOut);
      const after = snapshot([negIn, negOut]);
      const unchanged = before.size === after.size && [...before].every(([p, h]) => after.get(p) === h);
      negative = { halted: !r.plan.ok, problems: r.plan.problems, unchanged };
    }
    const checks = [...run.checks];
    if (negative) checks.push({ name: 'bad_input_halts', ok: negative.halted && negative.unchanged, detail: negative.halted ? (negative.unchanged ? `halted with nothing changed: ${negative.problems.slice(0, 3).join('; ')}` : 'halted but files changed') : 'the bad example was NOT refused' });
    const rehearsal: Rehearsal = { version, specHash: v.specHash, at: now.toISOString(), ok: checks.every((c) => c.ok), preview, checks, negative };
    const fresh = getSpell(dataDir, id)!;
    fresh.rehearsals = [...fresh.rehearsals, rehearsal].slice(-30);
    save(dataDir, fresh);
    return { ok: true, rehearsal };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Owner only (host route). A version is activated only if its exact spec passed a rehearsal. Also how a version is rolled back. */
export function activateSpell(dataDir: string, id: string, version: number): { ok: boolean; message: string } {
  const rec = getSpell(dataDir, id);
  const v = rec?.versions.find((x) => x.version === version);
  if (!rec || !v) return { ok: false, message: `spell ${id} has no version ${version}` };
  const passed = rec.rehearsals.some((r) => r.version === version && r.specHash === v.specHash && r.ok);
  if (!passed) return { ok: false, message: `version ${version} has no passing rehearsal, so it stays inactive` };
  rec.active = version;
  save(dataDir, rec);
  return { ok: true, message: `${rec.title} version ${version} is active` };
}

export function deactivateSpell(dataDir: string, id: string): { ok: boolean; message: string } {
  const rec = getSpell(dataDir, id);
  if (!rec) return { ok: false, message: `no spell ${id}` };
  rec.active = null; save(dataDir, rec);
  return { ok: true, message: `${rec.title} is off` };
}

export async function previewSpell(dataDir: string, id: string, sourceDir: string, outputDir: string): Promise<{ ok: boolean; message: string; preview: string[]; problems: string[]; version: number | null }> {
  const rec = getSpell(dataDir, id);
  const v = rec?.versions.find((x) => x.version === rec.active);
  if (!rec || !v) return { ok: false, message: rec ? `${rec.title} has no active version` : `no spell ${id}`, preview: [], problems: [], version: null };
  const plan = await planSpell(v.spec, sourceDir, outputDir);
  return { ok: plan.ok, message: plan.ok ? `${plan.ops.length} files planned` : 'the plan halted; nothing would change', preview: plan.ok ? previewLines(plan, outputDir, v.spec.action) : [], problems: plan.problems, version: v.version };
}

/** A real run of the ACTIVE version. The caller has already obtained authorization (approval card or the owner's click). */
export async function castSpell(dataDir: string, id: string, sourceDir: string, outputDir: string, now = new Date()): Promise<{ ok: boolean; message: string; run: SpellRun | null; problems: string[] }> {
  const rec = getSpell(dataDir, id);
  const v = rec?.versions.find((x) => x.version === rec.active);
  if (!rec || !v) return { ok: false, message: rec ? `${rec.title} has no active version; the owner activates a rehearsed version first` : `no spell ${id}`, run: null, problems: [] };
  fs.mkdirSync(outputDir, { recursive: true });
  const planned = await planSpell(v.spec, sourceDir, outputDir);
  if (!planned.ok) return { ok: false, message: 'stopped before changing anything', run: null, problems: planned.problems };
  // A durable record of the planned moves BEFORE the first one (ChatGPT review, Room #442): a crash mid-run leaves a run
  // that undo can reverse file by file, instead of moves nobody recorded.
  const run: SpellRun = { runId: `run_${crypto.randomUUID().slice(0, 12)}`, version: v.version, at: now.toISOString(), source: sourceDir, output: outputDir, ok: false, checks: [], ops: planned.ops.map((o) => ({ source: o.source, destination: o.destination, sha256: o.sha256 })), action: v.spec.action, state: 'applying' };
  const pre = getSpell(dataDir, id)!;
  pre.runs = [...pre.runs, run].slice(-MAX_RUNS_KEPT);
  save(dataDir, pre);
  const r = await runSpecIn(v.spec, sourceDir, outputDir, planned);
  run.ok = r.ok; run.checks = r.checks; run.state = 'done';
  run.ops = r.ops.map((o) => ({ source: o.source, destination: o.destination, sha256: o.sha256 }));
  if (r.plan.summaryPath) { try { run.summary = { path: r.plan.summaryPath, sha256: sha(fs.readFileSync(r.plan.summaryPath)) }; } catch { /* the summary check already failed */ } }
  const fresh = getSpell(dataDir, id)!;
  fresh.runs = fresh.runs.map((x) => (x.runId === run.runId ? run : x));
  save(dataDir, fresh);
  return { ok: r.ok, message: r.ok ? `${r.ops.length} files organized and checked` : `ran, but a check failed: ${r.checks.filter((c) => !c.ok).map((c) => c.name).join(', ')}`, run, problems: [] };
}

/** Undoes a run's file operations that are still exactly as the run left them. Anything changed since is left and named. */
export function undoSpellRun(dataDir: string, id: string, runId: string, now = new Date()): { ok: boolean; message: string; restored: number; skipped: string[] } {
  const rec = getSpell(dataDir, id);
  const run = rec?.runs.find((r) => r.runId === runId);
  if (!rec || !run) return { ok: false, message: 'no such run', restored: 0, skipped: [] };
  if (run.undone) return { ok: false, message: 'that run was already undone', restored: 0, skipped: [] };
  let restored = 0; const skipped: string[] = [];
  for (const op of [...run.ops].reverse()) {
    let h = '';
    try { h = sha(fs.readFileSync(op.destination)); } catch { skipped.push(`${path.basename(op.destination)} is gone`); continue; }
    if (h !== op.sha256) { skipped.push(`${path.basename(op.destination)} changed since the run`); continue; }
    if (run.action === 'move') {
      if (fs.existsSync(op.source)) { skipped.push(`${path.basename(op.source)} exists again at the source`); continue; }
      fs.mkdirSync(path.dirname(op.source), { recursive: true });
      try { moveNoOverwrite(op.destination, op.source, op.sha256); } catch { skipped.push(`${path.basename(op.source)} appeared at the source meanwhile`); continue; }
    } else fs.rmSync(op.destination);
    restored += 1;
  }
  // The run's own summary file goes too, if nobody changed it since.
  if (run.summary) {
    let h = '';
    try { h = sha(fs.readFileSync(run.summary.path)); } catch { h = ''; }
    if (h === run.summary.sha256) fs.rmSync(run.summary.path);
    else if (h) skipped.push(`${path.basename(run.summary.path)} changed since the run`);
  }
  run.undone = now.toISOString();
  save(dataDir, rec);
  return { ok: skipped.length === 0, message: `${restored} file${restored === 1 ? '' : 's'} put back${skipped.length ? `; left: ${skipped.join('; ')}` : ''}`, restored, skipped };
}
