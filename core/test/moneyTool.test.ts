import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { filingDeadline } from '../domain/germanMoney';
import { findFigures } from '../domain/germanFigures';
import { GERMAN_FIGURES } from '../domain/germanFiguresData';
import { FINANCE_SKILLS } from '../platform/skills/financeSkills';
import { RESEARCH_SKILLS } from '../platform/skills/researchSkills';
import { selectSkillsForTurn } from '../platform/skills/skillSelection';
import { plainlyAsksFor } from '../platform/skills/skillMatch';
import { groupsForText, selectChatTools } from '../runtime/chatToolSelection';
import { MONEY_PARAMETERS, MONEY_SUMS, moneyAnswer, moneyTool } from '../runtime/moneyTool';

const DAY = new Date('2026-12-25T12:00:00Z');
const say = (args: Record<string, unknown>) => moneyAnswer(args, DAY).text;

describe('money_calculator', () => {
  it('takes the year of today, names it, and says what the sum leaves out', () => {
    expect(say({ what: 'income_tax', taxable_income: 50_000 })).toMatch(/Income tax 2026 for one person on 50,000\.00 EUR.*: 10,548\.00 EUR\.[\s\S]*section 32a EStG 2026[\s\S]*Not in it: wage tax/);
    expect(say({ what: 'income_tax', taxable_income: '100000', couple: true })).toMatch(/a couple taxed together.*21,096\.00 EUR/);
  });
  it('every sum answers with its needed fields, and says what is missing without them', () => {
    const good: Record<string, Record<string, unknown>> = {
      figures: { topic: 'home office' }, objection_deadline: { letter_date: '2026-12-01' }, filing_deadline: { year: 2023 },
      income_tax: { taxable_income: 50_000 }, net_pay: { gross: 60_000 }, work_costs: { km_one_way: 23, office_days: 110, home_days: 90, taxable_income: 55_000 }, deduction_worth: { taxable_income: 50_000, deduction: 1_000 }, gains_tax: { profit: 2_000, fund: 'equity_fund' },
      fund_advance: { value_start: 10_000, value_end: 11_000, fund: 'equity_fund' }, loan: { amount: 300_000, interest_percent: 3.6, repayment_percent: 2, years: 10 },
      savings_plan: { monthly: 200, years: 20 }, trade_size: { account: 10_000, risk_percent: 1, entry: 50, stop: 45, target: 65, fee: 1 },
    };
    for (const what of MONEY_SUMS.filter((w) => !['bank_statement', 'recurring_payments', 'strategy_test'].includes(w))) {
      expect(say({ what, ...good[what] }), what).toMatch(/\d/);
      expect(() => say({ what }), what).toThrow(what === 'figures' ? /topic is missing/ : what === 'objection_deadline' ? /letter_date must be/ : /is missing\. \w+ needs: /);
    }
    // Every field a sum names in its needs is one the model can send.
    for (const m of MONEY_PARAMETERS.properties.what.description.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)) if (!(MONEY_SUMS as readonly string[]).includes(m[1])) expect(Object.keys(MONEY_PARAMETERS.properties), m[1]).toContain(m[1]);
  });
  it('a deadline read shortly after midnight counts the day on the person\'s clock, not the UTC one', () => {
    // Local times on purpose: the clock of the PC decides, whatever its zone is.
    const letter = moneyAnswer({ what: 'objection_deadline', letter_date: '2026-10-27' }, new Date(2026, 11, 2, 0, 30));
    expect(letter.text).toMatch(/the last day to object is 2026-12-02 \(0 days left\)/);
    expect(moneyAnswer({ what: 'filing_deadline', year: 2022 }, new Date(2027, 0, 1, 0, 30)).text).toMatch(/until 2026-12-31 \(over\)/);
  });
  it('an empty partner_taxable is no partner at all', () => {
    expect(say({ what: 'net_pay', gross: 60_000, partner_taxable: '' })).not.toMatch(/of both partners/);
  });
  it('a savings plan without a return shows three, never one as a promise', () => {
    expect(say({ what: 'savings_plan', monthly: 200, years: 20 }).match(/% a year/g)).toHaveLength(3);
  });
  it('an unknown year and an unknown word end in a refusal the model can read', async () => {
    const r = await moneyTool().execute('x', { what: 'income_tax', taxable_income: 50_000, year: 2031 });
    expect(r).toMatchObject({ isError: true }); expect((r.content[0] as { text: string }).text).toMatch(/^NOT CALCULATED: .*2031/);
    expect((await moneyTool().execute('x', { what: 'nonsense' }))).toMatchObject({ isError: true });
  });
  it('every figure has its law and an official address, and no row is there twice', () => {
    expect(GERMAN_FIGURES.length).toBeGreaterThan(200);
    for (const f of GERMAN_FIGURES) { expect(f.law, f.id).toBeTruthy(); expect(f.source, f.id).toMatch(/^https:\/\//); expect(f.value, f.id).not.toMatch(/undefined|null|open/); }
    expect(new Set(GERMAN_FIGURES.map((f) => `${f.id} ${f.year}`)).size).toBe(GERMAN_FIGURES.length);
  });
  it.each([
    ['commuting', 2027, /0\.38 EUR per full km/], ['home office', 2027, /6 EUR per day, at most 1260/], ['Pendlerpauschale', 2026, /0\.38/], ['child benefit', 2027, /259 EUR/],
    ['notice period tenant', 2026, /3 months/], ['Minijob limit', 2027, /633 EUR/], ['minimum wage', 2027, /14\.6 EUR/], ['filing deadline', 2026, /2027-08-02/], ['saver allowance', 2026, /1000/],
    ['objection to a tax assessment', 2026, /1 month/], ['craftsmen', 2027, /at most 1200/], ['withdrawal online shop', 2026, /14 days/],
    ['Gold Steuer Haltefrist', 2026, /gold.*1 year/i], ['tax on gold coins', 2027, /gold.*1 year/i], ['Haltefrist Aktien', 2026, /none: taxed however long/], ['holding period shares', 2026, /none: taxed however long/],
  ])('finds %s for %i', (topic, year, want) => { const text = say({ what: 'figures', topic, year }); expect(text.split('\n').slice(0, 4).join('\n')).toMatch(want as RegExp); expect(text.length).toBeLessThan(6_000); });
  it('a figure of the year before is shown as that, and a word without a figure names none', () => {
    const older = findFigures(2027, 'church tax rate').find((f) => f.year === 2026);
    expect(older?.older).toBe(true); expect(say({ what: 'figures', topic: 'church tax rate', year: 2027 })).toMatch(/FIGURE OF 2026/);
    expect(say({ what: 'figures', topic: 'unicorns' })).toMatch(/^NOT KNOWN/);
  });
  it('a private collection on this PC adds figures; a broken file adds none', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'money-')); fs.mkdirSync(path.join(dir, 'finance')); const file = path.join(dir, 'finance', 'figures.json');
    const ask = async () => ((await moneyTool(dir).execute('x', { what: 'figures', topic: 'dog walking', year: 2024 })).content[0] as { text: string }).text;
    fs.writeFileSync(file, '{ broken'); expect(await ask()).toMatch(/NOT KNOWN/);
    fs.writeFileSync(file, JSON.stringify([{ id: 'dog', year: 2024, topic: 'x', label: 'Dog walking', value: '7 EUR', rule: 'r', law: '§ 1', source: 'https://example.org' }, { id: 'half' }]));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5_000)); expect(await ask()).toMatch(/Dog walking: 7 EUR/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('when it is offered and which method is opened', () => {
  it.each([
    'How much tax do I pay on 60000 taxable income?', 'Is this ETF worth it?', 'Kann ich meinen Laptop von der Steuer absetzen?', 'Wie viel Lohnsteuer zahle ich?',
    'What would a mortgage of 300000 cost a month?', 'Build me a trading strategy for Apple', 'Lohnt sich ein Sparplan mit 200 Euro?', 'What stays of my gross salary?',
    'Buy my fund when the 50-day average is above the 200-day average, does that beat just holding it?', 'Is buy and hold better than this trading rule?', 'Lohnt sich die Handelsstrategie mit der 200-Tage-Linie?',
  ])('offered: %s', (q) => expect(groupsForText(q).has('finance')).toBe(true));
  it.each([
    'Share the file with me', 'Return the list sorted', 'Stop the server', 'What is the weather in Berlin?', 'Can you call a taxi?', 'Remind me to buy bread', 'Trade the two columns in the table',
    'There is a tradebot folder somewhere either in c projects or nas projects', 'Steuere den Roboter nach links',
    'How long am I holding the pose in this picture?', 'What are the rules of this game?', 'Is trading cards with friends fun?',
  ])('not offered: %s', (q) => expect(groupsForText(q).has('finance')).toBe(false));
  it.each([
    ['Can I deduct my laptop and home office from my taxes in Germany?', 'german-tax-return'],
    ['Welche Belege brauche ich für die Steuererklärung?', 'german-tax-return'],
    ['Mein Steuerbescheid ist da, das Finanzamt hat etwas gestrichen', 'tax-assessment-check'],
    ['And check github for such trading bots, financial agents etc that seem fit', 'find-open-source'],
    ['Search for open source libraries on github that read bank statements', 'find-open-source'],
    ['There is a tradebot folder somewhere either in c projects or nas projects', 'look-into-project'],
    ['Look into this project and tell me what is wrong', 'look-into-project'],
    ['Should I invest my savings in an ETF?', 'investing-in-germany'],
    ['Check this trading strategy for bitcoin before I use it', 'trading-idea-check'],
    ['Mein Vermieter erhöht die Miete, darf er das?', 'germany-guide'],
    ['Look at our budget and expenses and tell me where the money goes', 'household-money-check'],
  ])('%s opens %s', async (q, id) => {
    const turn = await selectSkillsForTurn(undefined, q, { tools: new Set(['money_calculator', 'read_skill']) });
    expect(turn?.ids).toContain(id);
  });
  it('a bank export in the open folder brings the tool; other work on files does not', () => {
    const on = (requestText: string) => selectChatTools(['read_file', 'write_file', 'money_calculator', 'request_tools'], { requestText, folderOpen: true }).offered.has('money_calculator');
    expect(on('konto.csv is my bank export. Which payments could count for my German tax return and what do I need to check?')).toBe(true);
    expect(on('sort names.csv by the second column and make sorted.csv')).toBe(false);
  });
  it('everyday requests open none of them', () => {
    for (const q of ['Write a letter to my friend', 'Cancel the timer', 'What is 17 times 23?', 'Fix the failing test', 'Make a page with a snow scene', 'Remind me to cancel glovo premium in 10 days', 'Summarize this contract file', 'Create a new project called garden', 'Open the downloads folder', 'Commit and push to git', 'List my projects']) {
      for (const s of [...FINANCE_SKILLS, ...RESEARCH_SKILLS]) expect(plainlyAsksFor({ intents: [], excludes: [], ...s } as never, q), `${s.id}: ${q}`).toBe(false);
    }
  });
  it('the texts carry no yearly figure, and two of them fit in one turn uncut', () => {
    for (const s of [...FINANCE_SKILLS, ...RESEARCH_SKILLS]) { expect(s.body.match(/\d[\d.,]*\s*(?:€|EUR|euros?)\b/i), s.id).toBeNull(); expect(s.body.length, s.id).toBeLessThan(1_490); }
  });
});

describe('until when a tax return can be handed in', () => {
  it.each([[2022, '2026-12-31', '2023-10-02', '2024-07-31'], [2023, '2027-12-31', '2024-09-02', '2025-06-02'], [2024, '2029-01-02', '2025-07-31', '2026-04-30'], [2025, '2029-12-31', '2026-07-31', '2027-03-01'], [2026, '2030-12-31', '2027-08-02', '2028-02-29']])('%i', (year, voluntary, alone, withAdviser) => {
    expect(filingDeadline(year)).toEqual({ voluntary, alone, withAdviser });
  });
  it('says both cases and who may help', () => {
    const t = moneyAnswer({ what: 'filing_deadline', year: 2023 }, new Date('2026-12-26T10:00:00Z')).text;
    expect(t).toMatch(/until 2027-12-31 \(still open/); expect(t).toMatch(/2024-09-02 without help \(over\)/); expect(t).toMatch(/may not help anyone with income from self-employment/);
  });
});
