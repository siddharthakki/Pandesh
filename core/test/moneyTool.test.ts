import { describe, expect, it } from 'vitest';
import { FIGURES } from '../domain/germanFigures';
import { FINANCE_SKILLS } from '../platform/skills/financeSkills';
import { selectSkillsForTurn } from '../platform/skills/skillSelection';
import { plainlyAsksFor } from '../platform/skills/skillMatch';
import { groupsForText } from '../runtime/chatToolSelection';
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
      income_tax: { taxable_income: 50_000 }, deduction_worth: { taxable_income: 50_000, deduction: 1_000 }, gains_tax: { profit: 2_000, fund: 'equity_fund' },
      fund_advance: { value_start: 10_000, value_end: 11_000, fund: 'equity_fund' }, loan: { amount: 300_000, interest_percent: 3.6, repayment_percent: 2, years: 10 },
      savings_plan: { monthly: 200, years: 20 }, trade_size: { account: 10_000, risk_percent: 1, entry: 50, stop: 45, target: 65, fee: 1 },
    };
    for (const what of MONEY_SUMS.filter((w) => w !== 'figures')) {
      expect(say({ what, ...good[what] }), what).toMatch(/\d/);
      expect(() => say({ what }), what).toThrow(/is missing\. \w+ needs: /);
    }
    // Every field a sum names in its needs is one the model can send.
    for (const m of MONEY_PARAMETERS.properties.what.description.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)) if (!(MONEY_SUMS as readonly string[]).includes(m[1])) expect(Object.keys(MONEY_PARAMETERS.properties), m[1]).toContain(m[1]);
  });
  it('a savings plan without a return shows three, never one as a promise', () => {
    expect(say({ what: 'savings_plan', monthly: 200, years: 20 }).match(/% a year/g)).toHaveLength(3);
  });
  it('an unknown year and an unknown word end in a refusal the model can read', async () => {
    const r = await moneyTool().execute('x', { what: 'income_tax', taxable_income: 50_000, year: 2031 });
    expect(r).toMatchObject({ isError: true }); expect((r.content[0] as { text: string }).text).toMatch(/^NOT CALCULATED: .*2031/);
    expect((await moneyTool().execute('x', { what: 'nonsense' }))).toMatchObject({ isError: true });
    expect(say({ what: 'figures', topic: 'unicorns' })).toMatch(/^NOT KNOWN/);
  });
  it('the official figures: this year and the next are there, each with rule and official page', () => {
    for (const year of [2026, 2027]) {
      expect(FIGURES[year]?.length, String(year)).toBeGreaterThan(8);
      for (const f of FIGURES[year]) { expect(f.rule, f.label).toMatch(/\d|§|section/i); expect(f.source, f.label).toMatch(/^https:\/\//); }
    }
    expect(say({ what: 'figures', topic: 'commuting' })).toMatch(/0\.38/);
    expect(say({ what: 'figures', year: 2025, topic: 'commuting' })).not.toMatch(/^Official/);
  });
});

describe('when it is offered and which method is opened', () => {
  it.each([
    'How much tax do I pay on 60000 taxable income?', 'Is this ETF worth it?', 'Kann ich meinen Laptop von der Steuer absetzen?', 'Wie viel Lohnsteuer zahle ich?',
    'What would a mortgage of 300000 cost a month?', 'Build me a trading strategy for Apple', 'Lohnt sich ein Sparplan mit 200 Euro?', 'What stays of my gross salary?',
  ])('offered: %s', (q) => expect(groupsForText(q).has('finance')).toBe(true));
  it.each([
    'Share the file with me', 'Return the list sorted', 'Stop the server', 'What is the weather in Berlin?', 'Can you call a taxi?', 'Remind me to buy bread', 'Trade the two columns in the table',
    'There is a tradebot folder somewhere either in c projects or nas projects', 'Steuere den Roboter nach links',
  ])('not offered: %s', (q) => expect(groupsForText(q).has('finance')).toBe(false));
  it.each([
    ['Can I deduct my laptop and home office from my taxes in Germany?', 'german-tax-return'],
    ['Welche Belege brauche ich für die Steuererklärung?', 'german-tax-return'],
    ['Should I invest my savings in an ETF?', 'investing-in-germany'],
    ['Check this trading strategy for bitcoin before I use it', 'trading-idea-check'],
    ['Mein Vermieter erhöht die Miete, darf er das?', 'germany-guide'],
    ['Look at our budget and expenses and tell me where the money goes', 'household-money-check'],
  ])('%s opens %s', async (q, id) => {
    const turn = await selectSkillsForTurn(undefined, q, { tools: new Set(['money_calculator', 'read_skill']) });
    expect(turn?.ids).toContain(id);
  });
  it('everyday requests open none of them', () => {
    for (const q of ['Write a letter to my friend', 'Cancel the timer', 'What is 17 times 23?', 'Fix the failing test', 'Make a page with a snow scene', 'Remind me to cancel glovo premium in 10 days', 'Summarize this contract file']) {
      for (const s of FINANCE_SKILLS) expect(plainlyAsksFor({ ...s, intents: [], excludes: [] } as never, q), `${s.id}: ${q}`).toBe(false);
    }
  });
  it('the texts carry no yearly figure, and two of them fit in one turn uncut', () => {
    for (const s of FINANCE_SKILLS) { expect(s.body.match(/\d[\d.,]*\s*(?:€|EUR|euros?)\b/i), s.id).toBeNull(); expect(s.body.length, s.id).toBeLessThan(1_490); }
  });
});
