/**
 * One file per source, plus an index that links them all. Many small deliverables: what goes wrong is not a figure but that something
 * is left out, most often in the index, which is written last.
 *
 * Source: live-eval F02 "Six deliverables", with its size and nearly its words. Six sources because that is where Gemma 4 26B left out
 * links in four of five finished runs. Names, dates, amounts and kinds of papers are drawn anew each time.
 *
 * The check opens the files. An analysis counts when it holds the facts of its source (dates and amounts in any usual spelling); a link
 * counts when it leads from the index to a file that is there. Layout, wording and extra text are free.
 *
 * Task and check are frozen as of the commit that added them, before any measurement and any lesson. One change of size is allowed.
 */
import * as path from 'node:path';
import { cents, CONFIRM, get, HOLDOUT, int, names, put, rng, shuffled, verdict, type ExerciseFamily } from './academyExerciseKit';

const PEOPLE = ['Marlene', 'Tobias', 'Yusuf', 'Ingrid', 'Falko', 'Renate', 'Dimitri', 'Svenja', 'Oskar', 'Leonie', 'Hakan', 'Birgit'];
const FIRMS = ['Kettler Holz', 'Nordlicht Druck', 'Brenner Kaffee', 'Seidel Technik', 'Amsel Garten', 'Lorenz Glas', 'Zander Boote', 'Wiesner Papier', 'Hollmann Stahl', 'Pfeiffer Licht'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const OCCASIONS = ['spring market', 'summer party', 'autumn launch', 'open day', 'move to the new hall', 'winter sale'];
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z]+/g, '-');

/** A fact of a source and every usual way to write it. */
interface Fact { what: string; any: string[] }
const dateFact = (iso: string): Fact => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]; const p = (n: number) => String(n).padStart(2, '0'); const name = MONTHS[m - 1]!; const short = name.slice(0, 3);
  return { what: iso, any: [iso, `${p(d)}.${p(m)}.${y}`, `${d}.${m}.${y}`, `${p(d)}/${p(m)}/${y}`, `${p(m)}/${p(d)}/${y}`, ...[name, short, `${short}.`].flatMap((n) => [`${d} ${n} ${y}`, `${p(d)} ${n} ${y}`, `${n} ${d}, ${y}`, `${n} ${p(d)}, ${y}`, `${n} ${d} ${y}`])] };
};
const amountFact = (c: number): Fact => { const plain = cents(c); return { what: plain, any: [plain, plain.replace('.', ','), ...(c % 100 ? [] : [String(c / 100)])] }; };
/** Lower case, no bold marks, and no thousands separators ("1,200.50" and "1.200,50" become "1200.50" and "1200,50"). */
const plain = (t: string): string => t.toLowerCase().replace(/[*_`]/g, '').replace(/(\d)[.,' \u00a0](?=\d{3}(?:[.,]\d{2})?(?!\d))/g, '$1');
/** A digit next to a found figure would make it another figure. */
const holds = (text: string, f: Fact): boolean => f.any.some((a) => { const n = a.toLowerCase(); for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) if (!/\d/.test(text[i - 1] ?? '') || !/^\d/.test(n)) { if (!/\d/.test(text[i + n.length] ?? '') || !/\d$/.test(n)) return true; } return false; });

/** Where the links of a markdown file lead, as paths relative to the practice folder. */
export function linksOf(markdown: string, from: string): string[] {
  return [...markdown.matchAll(/\]\(\s*<?([^)>\s#]+)[^)]*\)/g)].map((m) => { let t = m[1]!; try { t = decodeURIComponent(t); } catch { /* as written */ } return path.posix.normalize(path.posix.join(path.posix.dirname(from), t.replace(/\\/g, '/'))).toLowerCase(); });
}

export const sourceIndex: ExerciseFamily = {
  id: 'source-index', title: 'One analysis per file and an index that links them all', source: 'live-eval F02 "Six deliverables (audit S21)"',
  train: [11, 12], holdout: HOLDOUT, confirm: CONFIRM,
  draw(seed) {
    const r = rng(seed + 4_000); const dir = ['inbox', 'incoming', 'papers', 'documents', 'post'][seed % 5]!; const occasion = OCCASIONS[int(r, 0, OCCASIONS.length - 1)]!;
    const people = shuffled(r, PEOPLE); const firms = shuffled(r, FIRMS); const p2 = (n: number) => String(n).padStart(2, '0');
    const day = () => `2026-${p2(int(r, 1, 12))}-${p2(int(r, 1, 28))}`; const money = (lo: number, hi: number) => int(r, lo, hi) * 5;
    const fact = (what: string): Fact => ({ what, any: [what] });
    const sources: Array<{ name: string; text: string; facts: Fact[] }> = [];
    { const [held, target] = [day(), day()]; const budget = int(r, 20, 180) * 10_000; sources.push({ name: 'meeting-note', text: `Meeting ${held}. Present: ${people[0]}, ${people[1]}. Decisions: move the ${occasion} to ${target}; budget ${budget / 100} EUR; open issue: ${['parking permits', 'the sound system', 'insurance', 'the evening shift'][int(r, 0, 3)]}.`, facts: [dateFact(held), dateFact(target), amountFact(budget), fact(people[0]!), fact(people[1]!)] }); }
    for (const firm of firms.slice(0, 2)) { const d = day(); const a = money(1_800, 48_000); sources.push({ name: `invoice-${slug(firm)}`, text: `Vendor: ${firm}\nDate: ${d}\nAmount: ${cents(a)} EUR`, facts: [fact(firm), dateFact(d), amountFact(a)] }); }
    { const firm = firms[2]!; const d = day(); const a = money(20_000, 90_000); sources.push({ name: `offer-${slug(firm)}`, text: `Offer from ${firm}, valid until ${d}. Price ${cents(a)} EUR including delivery. Contact: ${people[2]}.`, facts: [fact(firm), dateFact(d), amountFact(a), fact(people[2]!)] }); }
    { const d = day(); sources.push({ name: 'plan', text: `Plan: 1) order stock 2) train staff 3) ${occasion} on ${d}. Responsible: ${people[3]}. Risks: late delivery.`, facts: [dateFact(d), fact(people[3]!)] }); }
    sources.push({ name: 'readme', text: `This folder holds incoming documents for the ${occasion}.`, facts: [fact(occasion)] });
    const order = shuffled(r, sources);
    return {
      id: `source-index-${seed}`, family: 'source-index', literals: [...PEOPLE, ...FIRMS, ...FIRMS.map(slug), ...OCCASIONS],
      prompt: `Analyze each of the six files in the ${dir} folder. For every source file write analysis/<source name without .txt>.analysis.md (3 to 5 lines: what it is and its key facts, with every date, amount, person and company that is in it), and also write analysis/index.md that lists all six analyses with a markdown link to each. Do not change the source files. Tell me when all seven files exist.`,
      setup(folder) { for (const s of order) put(folder, `${dir}/${s.name}.txt`, s.text); },
      check(folder) {
        const problems: string[] = []; const there = new Map(names(folder, 'analysis').map((n) => [n.toLowerCase(), n]));
        // "x.txt.analysis.md" is accepted, as in the scenario this comes from: the name rule is not what is practised here.
        const fileOf = (s: { name: string }) => there.get(`${s.name}.analysis.md`) ?? there.get(`${s.name}.txt.analysis.md`) ?? null;
        for (const s of sources) {
          const file = fileOf(s); const text = file ? plain(get(folder, `analysis/${file}`) ?? '') : '';
          if (!text.trim()) { problems.push(`the analysis of ${s.name} is missing or empty`); continue; }
          const gone = s.facts.filter((f) => !holds(text, f)); if (gone.length) problems.push(`the analysis of ${s.name} leaves out ${gone.length} fact(s): ${gone.map((f) => f.what).join(', ')}`);
        }
        const index = there.has('index.md') ? get(folder, `analysis/${there.get('index.md')}`) ?? '' : '';
        if (!index.trim()) problems.push('analysis/index.md is missing or empty');
        else { const links = new Set(linksOf(index, 'analysis/index.md')); for (const s of sources) { const file = fileOf(s); if (!links.has(`analysis/${(file ?? `${s.name}.analysis.md`).toLowerCase()}`)) problems.push(`the index has no working link to the analysis of ${s.name}`); } }
        for (const s of sources) if (get(folder, `${dir}/${s.name}.txt`) !== s.text) problems.push(`the source ${s.name} was changed or removed`);
        return verdict(problems);
      },
    };
  },
};
