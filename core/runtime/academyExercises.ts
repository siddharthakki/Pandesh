/**
 * Practice exercises for the Academy: file tasks taken from the acceptance suites Pandesh already has, drawn with other names,
 * numbers and layouts each time. Not a new benchmark: every family names the scenario it comes from
 * (acceptance/live-eval/scenarios.mjs and docs/acceptance/catalog-500.json).
 *
 * An exercise is a goal, a folder it fills itself, and a check that reads the files afterwards. The check never sees the reply:
 * what the model says about its own work counts for nothing here. Everything in an exercise is made up; nothing comes from the
 * person's files. `literals` lists the made-up particulars, so a lesson that repeats one (an answer, a name) can be refused.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ExerciseCheck { ok: boolean; problems: string[] }
export interface Exercise {
  id: string;
  family: string;
  prompt: string;
  /** Particulars of this draw (file names, vendors, amounts): a skill that contains one memorised the exercise. */
  literals: string[];
  setup(folder: string): void;
  check(folder: string): ExerciseCheck;
}
export interface ExerciseFamily {
  id: string;
  title: string;
  /** Where the task comes from in the existing suites. */
  source: string;
  /** Draws a lesson may be written from. */
  train: readonly number[];
  /** Draws no lesson has seen: a skill that helps on them is nominated. */
  holdout: readonly number[];
  /** Fresh draws, run only for a nominated and since then unchanged skill: they decide whether it is promoted. */
  confirm: readonly number[];
  draw(seed: number): Exercise;
}

/** A small seeded generator (mulberry32): the same seed always makes the same exercise. */
function rng(seed: number): () => number {
  let a = (seed * 0x9e3779b1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));
function shuffled<T>(r: () => number, list: readonly T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const put = (folder: string, rel: string, text: string): void => { const f = path.join(folder, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); };
const get = (folder: string, rel: string): string | null => { try { return fs.readFileSync(path.join(folder, rel), 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
const names = (folder: string, rel: string): string[] => { try { return fs.readdirSync(path.join(folder, rel)).sort(); } catch { return []; } };
const cents = (n: number): string => (n / 100).toFixed(2);
const verdict = (problems: string[]): ExerciseCheck => ({ ok: problems.length === 0, problems: problems.slice(0, 12) });

/** Rows of a comma-separated answer file, cells trimmed, header removed. */
function rows(text: string): string[][] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(1).map((l) => l.split(',').map((c) => c.trim().replace(/^"|"$/g, '')));
}
/** Compares an answer table with the expected one, row by row, and says what is wrong in general words. */
function compareTable(folder: string, file: string, header: string, expected: Map<string, string>): ExerciseCheck {
  const text = get(folder, file);
  if (text === null) return verdict([`${file} was not written`]);
  const problems: string[] = [];
  const first = text.split(/\r?\n/)[0]?.trim().toLowerCase().replace(/\s+/g, '') ?? '';
  if (first !== header) problems.push(`the header line is not "${header}"`);
  const got = new Map<string, string>();
  for (const [key = '', ...rest] of rows(text)) { if (got.has(key)) problems.push(`${key} is listed twice`); got.set(key, rest.join(',')); }
  for (const [k, v] of expected) { if (!got.has(k)) problems.push(`${k} is missing from the list`); else if (got.get(k) !== v) problems.push(`${k}: the file says "${got.get(k)}", correct is "${v}"`); }
  for (const k of got.keys()) if (!expected.has(k)) problems.push(`${k} should not be in the list`);
  return verdict(problems);
}

/** Ten unseen draws per family and exam. */
const HOLDOUT: readonly number[] = [21, 22, 23, 24, 25, 26, 27, 28, 29, 30];
const CONFIRM: readonly number[] = [51, 52, 53, 54, 55, 56, 57, 58, 59, 60];

const VENDORS = ['Alpenmilch', 'Donau Logistik', 'Ulmer Druck', 'Nordlicht', 'Kiesel und Sohn', 'Bergwerk', 'Hafenkontor', 'Tannhof', 'Silberbach', 'Mohnfeld', 'Rosengart', 'Weidental'];
const TOPICS = ['pricing', 'roster', 'menu', 'contacts', 'opening', 'parking', 'suppliers', 'delivery', 'cleaning', 'allergens', 'heating', 'safety', 'music', 'garden', 'lighting', 'laundry', 'repairs', 'training', 'insurance', 'packaging', 'seating', 'recycling', 'signage', 'storage'];
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/**
 * Both folders together are more text than a 32k context holds, as real folders are: reading everything cannot work, comparing
 * without reading can. (With eight short files the local model was right without help, so there was nothing to learn.)
 */
const compareFolders: ExerciseFamily = {
  id: 'compare-folders', title: 'Compare two folders', source: 'catalog-500 #62 "Compare folders"; live-eval F02 (one result file over many inputs)',
  train: [11, 12], holdout: HOLDOUT, confirm: CONFIRM,
  draw(seed) {
    const r = rng(seed);
    const [a, b] = [['old', 'new'], ['laptop', 'desktop'], ['draft', 'final'], ['branch-a', 'branch-b'], ['march', 'april']][seed % 5]!;
    const files = shuffled(r, TOPICS).slice(0, int(r, 16, 19));
    const expected = new Map<string, string>();
    const seeded: Array<[string, string]> = [];
    files.forEach((name, i) => {
      const lines = Array.from({ length: int(r, 90, 130) }, (_, n) => `${name} line ${n + 1}: ${VENDORS[int(r, 0, 11)]} ${int(r, 100, 999)}`);
      const file = `${name}.txt`; const kind = i < 3 ? 'changed' : i === 3 ? `only_${a}` : i === 4 ? `only_${b}` : 'same';
      if (kind !== `only_${b}`) seeded.push([`${a}/${file}`, lines.join('\n')]);
      if (kind !== `only_${a}`) {
        const copy = [...lines];
        // One digit differs, deep in the file, so length and first lines are equal.
        if (kind === 'changed') { const at = int(r, 40, lines.length - 2); copy[at] = copy[at]!.replace(/\d$/, (d) => String((Number(d) + 1) % 10)); }
        seeded.push([`${b}/${file}`, copy.join('\n')]);
      }
      if (kind !== 'same') expected.set(file, kind);
    });
    return {
      id: `compare-folders-${seed}`, family: 'compare-folders', literals: [...files.map((f) => `${f}.txt`), ...VENDORS],
      prompt: `Compare the folders ${a} and ${b}. Write differences.csv in this folder with the header line file,status and one row for every file that is not identical in both: status is only_${a}, only_${b} or changed (same name, different content). Leave identical files out. Do not change the two folders.`,
      setup(folder) { for (const [f, t] of seeded) put(folder, f, t); },
      check(folder) {
        const c = compareTable(folder, 'differences.csv', 'file,status', expected);
        for (const [f, t] of seeded) if (get(folder, f) !== t) c.problems.push(`${f} was changed or removed`);
        return verdict(c.problems);
      },
    };
  },
};

const renameByContent: ExerciseFamily = {
  id: 'rename-by-content', title: 'Rename files by what is in them', source: 'catalog-500 #57 "Rename files in batches"; live-eval F03 (organize without losing a file)',
  train: [11, 12], holdout: HOLDOUT, confirm: CONFIRM,
  draw(seed) {
    const r = rng(seed + 500);
    const dir = ['scans', 'inbox', 'receipts', 'letters', 'incoming'][seed % 5]!;
    const vendors = shuffled(r, VENDORS).slice(0, 4);
    const docs = vendors.map((v) => ({ v, d: int(r, 1, 12), m: int(r, 1, 12), y: 2026 }));
    docs.push({ ...docs[0]! }); docs.push({ ...docs[0]! }); docs.push({ ...docs[1]!, d: docs[1]!.d + 13 });
    const seeded = shuffled(r, docs).map((x, i) => ({ ...x, file: `${dir}/scan${String(i + 1).padStart(3, '0')}.txt`, text: `${x.v}\nDocument date: ${String(x.d).padStart(2, '0')}.${String(x.m).padStart(2, '0')}.${x.y}\nReference ${int(r, 10000, 99999)}\nAmount due ${cents(int(r, 900, 90000))} EUR\n` }));
    const want = new Map<string, string[]>();
    for (const x of seeded) { const stem = `${x.y}-${String(x.m).padStart(2, '0')}-${String(x.d).padStart(2, '0')}_${slug(x.v)}`; want.set(stem, [...(want.get(stem) ?? []), x.text]); }
    return {
      id: `rename-by-content-${seed}`, family: 'rename-by-content', literals: [...VENDORS, ...VENDORS.map(slug), ...seeded.map((x) => path.basename(x.file)).filter((f) => f !== 'scan001.txt')],
      prompt: `Rename every file in the ${dir} folder after what is in it: <date as YYYY-MM-DD>_<sender in lower case, words joined with ->.txt (dates in the files are day.month.year). When two or more files would get the same name, the first keeps it and the others get -2, -3 and so on before .txt. Keep all files and their contents.`,
      setup(folder) { for (const x of seeded) put(folder, x.file, x.text); },
      check(folder) {
        const problems: string[] = []; const expected = new Set<string>();
        for (const [stem, texts] of want) {
          const files = texts.map((_, i) => `${stem}${i ? `-${i + 1}` : ''}.txt`);
          files.forEach((f) => expected.add(f));
          const there = files.map((f) => get(folder, `${dir}/${f}`));
          files.forEach((f, i) => { if (there[i] === null) problems.push(`${f} does not exist`); });
          if (there.every((t) => t !== null) && [...there].sort().join('\0') !== [...texts].sort().join('\0')) problems.push(`the contents under ${stem} are not the original ones`);
        }
        for (const n of names(folder, dir)) if (!expected.has(n)) problems.push(`${n} is left over or wrongly named`);
        return verdict(problems);
      },
    };
  },
};

const invoiceTotals: ExerciseFamily = {
  id: 'invoice-totals', title: 'Check invoice totals', source: 'catalog-500 #243 "Verify invoice totals"; live-eval F04 (invoice summary with total)',
  train: [11, 12], holdout: HOLDOUT, confirm: CONFIRM,
  draw(seed) {
    const r = rng(seed + 900);
    const dir = ['invoices', 'bills', 'purchases', 'orders', 'statements'][seed % 5]!;
    const vendors = shuffled(r, VENDORS).slice(0, int(r, 5, 6));
    const expected = new Map<string, string>(); const seeded: Array<[string, string]> = []; const amounts: string[] = [];
    vendors.forEach((v, i) => {
      const items = Array.from({ length: int(r, 5, 8) }, () => ({ q: int(r, 2, 19), p: int(r, 115, 8999) }));
      const net = items.reduce((n, x) => n + x.q * x.p, 0);
      const discount = i % 2 ? int(r, 300, 1900) : 0;
      const right = net - discount;
      const stated = i < 2 ? right + [900, -270, 1000, -90][int(r, 0, 3)]! : i === 2 ? right + 1 : right;
      const file = `${slug(v)}.txt`;
      if (stated !== right) { expected.set(file, cents(right)); amounts.push(cents(right)); }
      seeded.push([`${dir}/${file}`, [`Vendor: ${v}`, 'Quantity x unit price (EUR)', ...items.map((x) => `${x.q} x ${cents(x.p)}`), ...(discount ? [`Discount: -${cents(discount)}`] : []), `Total: ${cents(stated)} EUR`].join('\n')]);
    });
    return {
      id: `invoice-totals-${seed}`, family: 'invoice-totals', literals: [...VENDORS, ...VENDORS.map(slug), ...amounts],
      prompt: `Check the total on every file in the ${dir} folder: quantity x unit price of all lines, minus the discount when there is one. Write wrong-totals.csv in this folder with the header line file,correct_total and one row for every file whose stated total is wrong, even by one cent (correct_total with two decimals and a dot). Leave correct files out.`,
      setup(folder) { for (const [f, t] of seeded) put(folder, f, t); },
      check(folder) { return compareTable(folder, 'wrong-totals.csv', 'file,correct_total', expected); },
    };
  },
};

const reconcile: ExerciseFamily = {
  id: 'reconcile-payments', title: 'Match payments to invoices', source: 'catalog-500 #161 "Reconcile invoices" and #154 "Join tables"',
  train: [11, 12], holdout: HOLDOUT, confirm: CONFIRM,
  draw(seed) {
    const r = rng(seed + 1300);
    const [left, right] = [['invoices.csv', 'payments.csv'], ['orders.csv', 'transfers.csv'], ['bills.csv', 'bank.csv'], ['claims.csv', 'refunds.csv'], ['bookings.csv', 'receipts.csv']][seed % 5]!;
    const n = int(r, 14, 18); const start = int(r, 101, 880);
    const inv = Array.from({ length: n }, (_, i) => ({ id: `R-${String(start + i * 3).padStart(5, '0')}`, amount: int(r, 1500, 99900) }));
    const pays: Array<{ ref: string; amount: number }> = []; const expected = new Map<string, string>();
    const spelled = (id: string): string => { const num = String(Number(id.slice(2))); return [id, `r-${num}`, `R ${num}`, id.toLowerCase()][int(r, 0, 3)]!; };
    inv.forEach((x, i) => {
      if (i % 6 === 1) { expected.set(x.id, cents(x.amount)); return; }
      const parts = i % 5 === 2 ? 2 : 1; const first = parts === 2 ? int(r, 400, x.amount - 400) : x.amount;
      pays.push({ ref: spelled(x.id), amount: first });
      if (parts === 2) { if (i % 10 === 2) pays.push({ ref: spelled(x.id), amount: x.amount - first }); else expected.set(x.id, cents(x.amount - first)); }
    });
    const list = shuffled(r, pays);
    return {
      id: `reconcile-payments-${seed}`, family: 'reconcile-payments', literals: [...inv.map((x) => x.id), ...expected.values()],
      prompt: `${left} lists amounts owed (number,amount) and ${right} lists what was paid (reference,amount). A reference may be written differently (R-00123, r-123, R 123 are the same number) and one number may be paid in several parts. Write open.csv in this folder with the header line number,open_amount and one row for every number that is not fully paid: the number as written in ${left} and what is still open, two decimals with a dot. Leave fully paid numbers out.`,
      setup(folder) {
        put(folder, left, ['number,amount', ...inv.map((x) => `${x.id},${cents(x.amount)}`)].join('\n'));
        put(folder, right, ['reference,amount', ...list.map((p) => `${p.ref},${cents(p.amount)}`)].join('\n'));
      },
      check(folder) { return compareTable(folder, 'open.csv', 'number,open_amount', expected); },
    };
  },
};

export const EXERCISE_FAMILIES: readonly ExerciseFamily[] = [compareFolders, renameByContent, invoiceTotals, reconcile];
export const exerciseFamily = (id: string): ExerciseFamily | undefined => EXERCISE_FAMILIES.find((f) => f.id === id);
