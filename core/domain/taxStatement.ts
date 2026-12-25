/**
 * Bank statement -> payments that may count in a German tax return. It names candidates and what to check for each; it decides nothing.
 *
 * Column names, matching and keyword list follow steuer-skill by neubauerwilli (https://github.com/neubauerwilli/steuer-skill, MIT License,
 * skills/steuer-konto), rewritten for Core, with the Austrian entries left out and the hints in English.
 */

interface Rule { words: readonly string[]; group: string; hint: string }
const RULES: readonly Rule[] = [
  { group: 'Tax help', words: ['steuerberat', 'lohnsteuerhilfe', 'steuerhilfe', 'wiso', 'smartsteuer', 'taxfix', 'steuergo'], hint: 'only the part for the income from work counts' },
  { group: 'Work tools', words: ['mediamarkt', 'media markt', 'saturn', 'notebooksbilliger', 'cyberport', 'apple store', 'apple.com/de', 'dell', 'lenovo', 'conrad'], hint: 'which part is used for work?' },
  { group: 'Work tools', words: ['microsoft', 'adobe', 'office 365', 'dropbox', 'openai', 'chatgpt', 'anthropic', 'claude.ai', 'notion', 'canva', 'jetbrains', 'github'], hint: 'software: the part used for work' },
  { group: 'Work tools', words: ['ikea', 'büromöbel', 'bueromoebel', 'schreibtisch', 'bürostuhl', 'buerostuhl'], hint: 'only furniture for working at home' },
  { group: 'Phone and internet', words: ['telekom', 'vodafone', 'o2', 'telefonica', '1&1', 'congstar'], hint: 'the part used for work; there is a flat share' },
  { group: 'Training', words: ['udemy', 'coursera', 'volkshochschule', 'vhs', 'ihk', 'akademie', 'seminar', 'fortbildung', 'weiterbildung', 'schulung', 'sprachkurs', 'kursgebühr', 'kursgebuehr', 'pruefungsgebuehr', 'prüfungsgebühr'], hint: 'course, material and the way there' },
  { group: 'Books', words: ['thalia', 'hugendubel', 'fachbuch', 'springer', 'beck-shop'], hint: 'only books for the job' },
  { group: 'Union and professional bodies', words: ['gewerkschaft', 'verdi', 'ver.di', 'ig metall', 'berufsverband', 'kammerbeitrag'], hint: 'counts in full' },
  { group: 'Travel', words: ['deutsche bahn', 'db vertrieb', 'deutschlandticket', 'mvg', 'bvg', 'hvv', 'flixbus'], hint: 'way to work or a business trip? compare with the amount per kilometre' },
  { group: 'Craftsmen', words: ['handwerker', 'elektro', 'sanitär', 'sanitaer', 'installateur', 'malerbetrieb', 'schornsteinfeger', 'dachdecker', 'fliesen', 'tischler', 'schreinerei', 'heizung', 'reparatur'], hint: 'only labour on the invoice, never paid in cash' },
  { group: 'Household help', words: ['reinigung', 'putzhilfe', 'haushaltshilfe', 'gartenpflege', 'winterdienst', 'hausmeister', 'minijob-zentrale', 'helpling', 'betreut.de'], hint: 'invoice and bank transfer needed' },
  { group: 'Service charges of the home', words: ['nebenkosten', 'betriebskosten', 'hausverwaltung', 'wohnungseigentuemer', 'wohnungseigentümer'], hint: 'the yearly statement often lists caretaker, cleaning and repairs that count' },
  { group: 'Donations', words: ['spende', 'unicef', 'caritas', 'diakonie', 'rotes kreuz', 'drk', 'aerzte ohne grenzen', 'ärzte ohne grenzen', 'wwf', 'greenpeace', 'sos-kinderdorf', 'brot fuer die welt', 'brot für die welt'], hint: 'receipt, or the statement for a small one; the receiver must be recognised' },
  { group: 'Insurance and pension', words: ['haftpflicht', 'berufsunfähigkeit', 'berufsunfaehigkeit', 'unfallversicherung', 'rechtsschutz', 'riester', 'rürup', 'ruerup'], hint: 'depends on the kind; often the limit is used up by health insurance' },
  { group: 'Childcare', words: ['kita', 'kindergarten', 'krippe', 'hort', 'tagesmutter', 'tagesvater', 'nachmittagsbetreuung', 'ferienbetreuung', 'babysitter'], hint: 'without food; paid by bank transfer' },
  { group: 'Health', words: ['apotheke', 'zahnarzt', 'kieferorthop', 'optiker', 'fielmann', 'physiotherap', 'brille', 'hörgerät', 'hoergeraet'], hint: 'only above the share everyone pays alone' },
  { group: 'Moving house', words: ['umzug', 'spedition'], hint: 'for the job, or else as household help' },
];

const COLUMNS = {
  date: ['datum', 'buchungstag', 'buchungsdatum', 'valuta', 'wertstellung', 'date', 'buchungstag/valuta'],
  who: ['empfaenger', 'empfänger', 'zahlungsempfänger', 'zahlungsempfaenger', 'zahlungsempfänger*in', 'name zahlungsbeteiligter', 'beguenstigter/zahlungspflichtiger', 'begünstigter/zahlungspflichtiger', 'auftraggeber/empfänger', 'partnername', 'name', 'payee', 'gegenkonto name'],
  what: ['verwendungszweck', 'buchungstext', 'beschreibung', 'zweck', 'text', 'description', 'umsatztext'],
  amount: ['betrag', 'betrag (eur)', 'betrag (€)', 'umsatz', 'amount', 'betrag in eur', 'soll/haben'],
} as const;

export interface Candidate { date: string; who: string; what: string; cents: number; group: string; hint: string }
export interface StatementRow { date: string; who: string; what: string; cents: number }
export interface StatementScan { payments: number; rows: StatementRow[]; candidates: Candidate[]; groups: Array<{ group: string; count: number; cents: number; hint: string }>; unread: number }

/** One line of a CSV file; quotes may hold the separator. */
function cells(line: string, separator: string): string[] {
  const out: string[] = []; let cell = ''; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) { if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === separator) { out.push(cell); cell = ''; }
    else cell += c;
  }
  out.push(cell);
  return out.map((v) => v.trim());
}

/** "-1.234,56 €" and "-1234.56" -> cents; null when it is no amount. */
export function toCents(text: string): number | null {
  let t = text.replace(/EUR|€|\s/g, '').replace(/^\((.+)\)$/, '-$1'); if (!t) return null;
  t = /,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  return /^[+-]?\d+(?:\.\d+)?$/.test(t) ? Math.round(Number(t) * 100) : null;
}

/** Short words only as a whole word ("o2", "hort"), longer ones also inside a compound. */
const holds = (word: string, text: string) => word.length > 4 ? text.includes(word)
  : new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(text);

export class StatementError extends Error {}

export function scanStatement(csv: string): StatementScan {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  const count = (c: string) => lines.slice(0, 30).reduce((n, l) => n + l.split(c).length - 1, 0);
  const separator = [';', '\t', ','].reduce((best, c) => (count(c) > count(best) ? c : best), ';');
  const find = (head: string[], names: readonly string[]) => head.findIndex((h) => names.includes(h.toLowerCase().trim()));
  // Banks put a few lines about the account above the table: the table begins where a date and an amount are named.
  let start = -1; let at = { date: -1, who: -1, what: -1, amount: -1 };
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const head = cells(lines[i], separator);
    const found = { date: find(head, COLUMNS.date), who: find(head, COLUMNS.who), what: find(head, COLUMNS.what), amount: find(head, COLUMNS.amount) };
    if (found.date >= 0 && found.amount >= 0 && (found.who >= 0 || found.what >= 0)) { start = i; at = found; break; }
  }
  if (start < 0) throw new StatementError('no table with a date, an amount and a receiver was found; it must be the CSV export of the bank');
  const candidates: Candidate[] = []; const rows: StatementRow[] = []; let payments = 0; let unread = 0;
  for (const line of lines.slice(start + 1)) {
    const row = cells(line, separator); const get = (i: number) => (i >= 0 ? row[i] ?? '' : '');
    const value = toCents(get(at.amount));
    if (value === null) { unread++; continue; }
    if (value >= 0) continue;
    payments++; rows.push({ date: get(at.date), who: get(at.who), what: get(at.what), cents: -value });
    const text = `${get(at.who)} ${get(at.what)}`.toLowerCase();
    const rule = RULES.find((r) => r.words.some((w) => holds(w, text)));
    if (rule) candidates.push({ date: get(at.date), who: get(at.who), what: get(at.what), cents: -value, group: rule.group, hint: rule.hint });
  }
  const groups = new Map<string, { group: string; count: number; cents: number; hint: string }>();
  for (const c of candidates) { const g = groups.get(c.group) ?? { group: c.group, count: 0, cents: 0, hint: c.hint }; g.count++; g.cents += c.cents; groups.set(c.group, g); }
  return { payments, rows, candidates, groups: [...groups.values()].sort((a, b) => b.cents - a.cents), unread };
}
