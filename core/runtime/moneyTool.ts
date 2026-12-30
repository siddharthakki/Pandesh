/**
 * `money_calculator`: the sums of germanMoney.ts and the official yearly figures of germanFigures.ts as one tool. A local model knows last
 * year's allowance and does a tariff in its head; here it gets this year's, with the rule and the source, and the sum to the cent.
 * Read-only: it calculates. It buys nothing, files nothing and moves no money.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { figureTopics, findFigures, type OfficialFigure } from '../domain/germanFigures';
import { FIGURES_READ_ON } from '../domain/germanFiguresData';
import {
  deductionWorth, filingDeadline, FUND_FREE_PERCENT, fundAdvance, gainsTax, incomeTax, loan, MoneyInputError, netPay, objectionDeadline, savingsPlan, TAX_YEARS, tradeSize, workCosts, yearNote,
  type FundKind,
} from '../domain/germanMoney';
import { scanStatement } from '../domain/taxStatement';
import { paymentsOfStatement, recurringPayments, recurringText } from '../domain/recurringPayments';
import { readPrices, RULE_SETTINGS, STRATEGY_RULES, testStrategy, type StrategyInput, type StrategyRule } from '../domain/strategyTest';

export const MONEY_SUMS = ['figures', 'income_tax', 'net_pay', 'work_costs', 'deduction_worth', 'gains_tax', 'fund_advance', 'loan', 'savings_plan', 'trade_size', 'objection_deadline', 'filing_deadline', 'bank_statement', 'recurring_payments', 'strategy_test'] as const;
type Sum = (typeof MONEY_SUMS)[number];

/** The fields each sum needs, in the words of the refusal. */
const NEEDS: Record<Sum, string> = {
  figures: 'topic (optional: year)',
  income_tax: 'taxable_income (optional: year, couple, church_percent)',
  net_pay: 'gross (optional: year, children, church_percent, saxony, extra_health_percent, partner_taxable)',
  work_costs: 'what applies of km_one_way, office_days, home_days, other_work_costs, union_fees (optional: own_car, year, taxable_income to see what it brings)',
  deduction_worth: 'taxable_income, deduction (optional: year, couple, church_percent)',
  gains_tax: 'profit (optional: fund, couple, allowance_used, foreign_tax, church_percent)',
  fund_advance: 'value_start, value_end (optional: year, paid_out, months_held, fund)',
  loan: 'amount, interest_percent, years and repayment_percent or monthly',
  savings_plan: 'monthly, years (optional: amount as the start, return_percent, cost_percent, inflation_percent)',
  trade_size: 'account, risk_percent, entry, stop (optional: target, fee, spread_percent, max_part_percent)',
  objection_deadline: 'letter_date',
  filing_deadline: 'year (the tax year of the return)',
  bank_statement: 'file',
  recurring_payments: 'file (optional: month_table)',
  strategy_test: 'file, rule (optional: setting_a, setting_b, cost_percent for each purchase and sale, fee, amount, fund)',
};

const number = (description: string) => ({ type: 'number', description });
export const MONEY_PARAMETERS = {
  type: 'object',
  properties: {
    what: { type: 'string', enum: [...MONEY_SUMS], description: Object.entries(NEEDS).map(([k, v]) => `${k}: ${v}`).join('; ') },
    year: number(`Tax year. Known: ${TAX_YEARS.join(', ')}. Left out: the current year.`),
    topic: { type: 'string', description: 'figures: what the figure is about, e.g. "commuting", "child benefit", "notice period", "Minijob", "filing deadline".' },
    gross: number('Gross pay of the year in euros, before tax and contributions.'), children: number('Number of children, 0 when left out.'),
    saxony: { type: 'boolean', description: 'Works in Saxony.' }, extra_health_percent: number('Extra rate of the health fund, the average when left out.'),
    partner_taxable: number('Taxable income of the partner; with it both are taxed together.'),
    taxable_income: number('Taxable income of the year in euros (zu versteuerndes Einkommen), after deductions. NOT the gross pay.'),
    couple: { type: 'boolean', description: 'Married or registered partners taxed together; amounts are those of both.' },
    church_percent: number('8 in Bavaria and Baden-Württemberg, 9 in the other states, 0 without a church.'),
    km_one_way: number('Way to work in kilometres, ONE way. Never the round trip.'), office_days: number('Days at the workplace in the year.'), home_days: number('Days worked at home in the year.'),
    other_work_costs: number('Laptop, training and other costs for the job, the part used for work.'), union_fees: number('Union fees of the year.'),
    own_car: { type: 'boolean', description: 'Drives to work by car; then the yearly cap does not apply.' },
    deduction: number('The extra amount that lowers the taxable income. For work costs only the part above the flat amount for employees.'),
    profit: number('Profit, dividends or interest in euros, after losses that may be set against it.'),
    fund: { type: 'string', enum: Object.keys(FUND_FREE_PERCENT), description: 'equity_fund for a share ETF or fund, none for single shares and interest.' },
    allowance_used: number('Part of the saver\'s allowance already used this year, in euros.'),
    foreign_tax: number('Foreign tax that may be set against the German one, in euros.'),
    value_start: number('Value of the fund at the start of the year.'), value_end: number('Value at the end of the year.'),
    paid_out: number('Paid out by the fund in the year.'), months_held: number('1 to 12, the month of the purchase counts.'),
    amount: number('Loan amount, or what is there at the start of a savings plan.'),
    interest_percent: number('Yearly interest of the loan.'), repayment_percent: number('Repayment in the first year, percent of the loan.'),
    monthly: number('Monthly payment.'), years: number('Years.'),
    return_percent: number('Assumed yearly return. Left out: 2, 5 and 7 percent side by side.'), cost_percent: number('Yearly cost of the fund.'),
    inflation_percent: number('Assumed yearly inflation, 2 when left out.'),
    account: number('Value of the whole trading account.'), risk_percent: number('Part of the account that may be lost in this trade, e.g. 1.'),
    entry: number('Buy price.'), stop: number('Price at which it is sold with a loss.'), target: number('Price at which it is sold with a gain.'),
    fee: number('Fee per order in euros.'), spread_percent: number('Difference between buy and sell price, percent.'),
    max_part_percent: number('Largest part of the account in one position, 20 when left out.'),
    letter_date: { type: 'string', description: 'Date printed on the tax assessment (Steuerbescheid), YYYY-MM-DD.' },
    file: { type: 'string', description: 'bank_statement: full path of the CSV export of the bank. Lists payments that may be deductible. recurring_payments: the same file, lists what repeats and the total per month.' },
    rule: { type: 'string', enum: [...STRATEGY_RULES], description: `strategy_test: the trading rule, tested on the daily prices in the file against simply holding. ${STRATEGY_RULES.map((r) => `${r}: ${RULE_SETTINGS[r].says(...RULE_SETTINGS[r].defaults)}`).join('; ')}.` },
    setting_a: number('strategy_test: the first number of the rule (the days, or the RSI to buy at).'), setting_b: number('strategy_test: the second number of the rule, when it has two.'),
    month_table: { type: 'boolean', description: 'recurring_payments: also a table with the months as columns.' },
  },
  required: ['what'],
} as const;

const euro = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;

/** The calendar day a person means at that moment: their clock, not UTC (a deadline read at 00:30 local is that day, not the day before). */
const localDay = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

/** The statement as the model reads it: sums per group, then the payments, the largest first. */
export function statementAnswer(csv: string, name: string): MoneyAnswer {
  const s = scanStatement(csv); const shown = [...s.candidates].sort((a, b) => b.cents - a.cents).slice(0, 80);
  const rows = shown.map((c) => `- ${c.date} | ${c.who.slice(0, 50)} | ${c.what.slice(0, 80)} | ${euro(c.cents / 100)} | ${c.group}`);
  return {
    text: `${name}: ${s.payments} payments read${s.unread ? `, ${s.unread} lines without an amount left out` : ''}, ${s.candidates.length} may count in the tax return.\n${s.groups.map((g) => `- ${g.group}: ${g.count} payments, ${euro(g.cents / 100)} (${g.hint})`).join('\n')}${rows.length ? `\n\nPayments:\n${rows.join('\n')}${s.candidates.length > shown.length ? `\n(${s.candidates.length - shown.length} smaller ones not shown; the sums above hold them)` : ''}` : ''}\nThese are candidates by name, not deductions: private purchases are among them, and a payment with an unknown name is missing. Ask the person about each group.`,
    details: { payments: s.payments, candidates: s.candidates.length, groups: s.groups },
  };
}

/** What repeats in the statement, with the total per month. */
export function recurringAnswer(csv: string, name: string, monthTable = false, today = localDay(new Date())): MoneyAnswer {
  const s = scanStatement(csv); const notes = paymentsOfStatement(s.rows, name);
  const days = notes.map((n) => n.on).sort(); const last = days[days.length - 1] ?? today;
  // A statement ends on its last booking: what came until then is running, whatever the day it is read.
  const result = recurringPayments(notes, last < today ? last : today);
  return {
    text: recurringText(result, { source: name, coverage: `${notes.length} payments from ${days[0] ?? '-'} to ${last}${s.unread ? `, ${s.unread} lines without an amount left out` : ''}. Yearly payments are only sure when the file covers more than a year.`, monthTable, statement: true }),
    details: { items: result.items.length, totals: result.totals },
  };
}

/** What the test says, the verdict first. Every number a model could turn into a promise comes with what stands against it. */
export function strategyAnswer(csv: string, name: string, args: Record<string, unknown>): MoneyAnswer {
  const { prices, unread } = readPrices(csv); const n = (key: string) => (typeof args[key] === 'number' ? args[key] as number : undefined);
  if (!args.rule) throw new MoneyInputError(`rule is missing: ${STRATEGY_RULES.join(', ')}`);
  const r = testStrategy(prices, { rule: args.rule as StrategyRule, a: n('setting_a'), b: n('setting_b'), costPercent: n('cost_percent'), fee: n('fee'), capital: n('amount'), fund: args.fund as StrategyInput['fund'] });
  const start = n('amount') ?? 10_000; const pc = (x: number) => `${(x * 100).toFixed(1)} %`; const perYear = (end: number) => pc((end / start) ** (1 / r.years) - 1);
  const better = r.rule.end > r.hold.end, laterBetter = r.laterRule.end > r.laterHold.end; const calmer = r.rule.worstFall < r.hold.worstFall - 0.02;
  const doubts = [
    ...(r.rule.trades < 30 ? [`only ${r.rule.trades} trades: far too few to tell a good rule from luck`] : []),
    ...(r.years < 5 ? [`only ${r.years.toFixed(1)} years of prices`] : []),
    ...(better && r.luck > 0.05 ? [`${pc(r.luck)} of the copies with the same days moved to other dates did as well`] : []),
    ...(better && !laterBetter ? ['in the last part of the prices it was worse than holding'] : []),
    ...(better && r.beside.tried && r.beside.betterThanHolding < r.beside.tried / 2 ? [`of ${r.beside.tried} settings beside this one only ${r.beside.betterThanHolding} beat holding`] : []),
  ];
  return { text: [
    `Verdict: ${better ? (doubts.length ? 'better than holding in this file, but not proven' : 'better than holding in this file, also in its last part and with most settings beside it') : `NOT better than simply holding, after cost and tax${calmer ? '; its falls were smaller' : ''}`}.`,
    `Rule: ${r.says}. ${name}, ${r.rule.from} to ${r.rule.to} (${r.years.toFixed(1)} years), start ${euro(start)}.`,
    `- Rule: ${euro(r.rule.end)} after cost and tax (${perYear(r.rule.end)} a year; before tax ${euro(r.ruleUntaxed)}), largest fall ${pc(r.rule.worstFall)}, ${r.rule.trades} trades, ${r.rule.won} with a gain, in the market ${pc(r.rule.daysIn / r.rule.days)} of the days.`,
    `- Holding: ${euro(r.hold.end)} after cost and tax (${perYear(r.hold.end)} a year; before tax ${euro(r.holdUntaxed)}), largest fall ${pc(r.hold.worstFall)}.`,
    `- Last 30 % of the days (from ${r.laterRule.from}): rule ${euro(r.laterRule.end)}, holding ${euro(r.laterHold.end)}, each from ${euro(start)}.`,
    ...(r.beside.tried ? [`- Settings beside this one: ${r.beside.tried} tried, ${r.beside.betterThanHolding} beat holding; from ${euro(r.beside.worst)} to ${euro(r.beside.best)}.`] : []),
    `- Luck: ${pc(r.luck)} of the copies with the same days in the market on other dates did at least as well.`,
    ...(doubts.length ? [`Against it: ${doubts.join('; ')}.`] : []),
    `How: signal at the close, carried out at the next ${prices.some((p) => p.open !== null) ? 'opening' : 'close (the file has no opening prices)'}; ${n('cost_percent') ?? 0.1} % cost${n('fee') ? ` and ${euro(n('fee')!)}` : ''} for each purchase and sale; German tax 26.375 % with 1,000 EUR free a year, losses carried forward, holding taxed at the end. Not in it: interest on idle money, church tax, the yearly fund advance${csv.toLowerCase().includes('adj') ? '' : ', dividends (the file has no adjusted price)'}.${unread ? ` ${unread} lines without a price left out.` : ''}`,
    'Past prices promise nothing. Say the verdict first and leave none of the doubts out; no advice to buy or sell.',
  ].join('\n'), details: { ...r } };
}

export interface MoneyAnswer { text: string; details: Record<string, unknown> }

/** The answer as the model reads it: result first, then the rule it stands on, then what it leaves out. */
export function moneyAnswer(args: Record<string, unknown>, today: Date = new Date(), extra: readonly OfficialFigure[] = []): MoneyAnswer {
  const what = args.what as Sum;
  if (!MONEY_SUMS.includes(what)) throw new MoneyInputError(`what must be one of ${MONEY_SUMS.join(', ')}`);
  // A model writes "50000" as text now and then; a word is not a number and stays refused below.
  const n = (key: string): number | undefined => {
    const v = args[key]; if (v === undefined || v === null || v === '') return undefined;
    const value = typeof v === 'string' ? Number(v.trim()) : v;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new MoneyInputError(`${key} is not a number (write 1234.56)`);
    return value;
  };
  const must = (key: string): number => { const v = n(key); if (v === undefined) throw new MoneyInputError(`${key} is missing. ${what} needs: ${NEEDS[what]}. Ask the person for it, or say which value you assume`); return v; };
  const year = n('year') ?? today.getFullYear();
  const joint = args.couple === true; const church = n('church_percent');
  const fund = (args.fund ?? 'none') as FundKind;
  const who = joint ? 'a couple taxed together' : 'one person';

  switch (what) {
    case 'figures': {
      const topic = typeof args.topic === 'string' ? args.topic.trim() : '';
      if (!topic) throw new MoneyInputError(`topic is missing. There are figures on: ${figureTopics(extra).join(', ')}. Name what you need, e.g. "home office"`);
      const rows = findFigures(year, topic, extra);
      const line = (r: (typeof rows)[number]) => `- ${r.label}: ${r.value}. ${r.rule} [${r.law}; ${r.source}]${r.older ? ` FIGURE OF ${r.year}: none for ${year} is known here` : ''}${r.open ? ` NOT SETTLED: ${r.open}` : ''}`;
      return { text: rows.length ? `Official figures for ${year}, read on ${FIGURES_READ_ON}:\n${rows.map(line).join('\n')}` : `NOT KNOWN: no figure for "${topic}" in ${year}. Look it up on an official page; do not name one from memory.`, details: { year, topic, ids: rows.map((r) => r.id) } };
    }
    case 'income_tax': {
      const r = incomeTax({ taxable: must('taxable_income'), year, joint, churchPercent: church });
      return { text: `Income tax ${year} for ${who} on ${euro(must('taxable_income'))} of taxable income: ${euro(r.incomeTax)}. Solidarity surcharge ${euro(r.solidarity)}, church tax ${euro(r.churchTax)}. Together ${euro(r.total)}.\nThe next euro is taxed with ${r.marginalPercent} %, on average it is ${r.averagePercent} %.\nRule: section 32a EStG ${year}, sections 3 and 4 SolzG. Not in it: wage tax paid already, child allowance, income that only raises the rate (parental or unemployment benefit).${yearNote(year) ? `\n${yearNote(year)}` : ''}`, details: { ...r } };
    }
    case 'net_pay': {
      const partnerTaxable = n('partner_taxable');
      const r = netPay({ gross: must('gross'), year, children: n('children'), saxony: args.saxony === true, extraHealthPercent: n('extra_health_percent'), churchPercent: church, partnerTaxable });
      const both = partnerTaxable !== undefined ? ' of both partners' : '';
      return { text: `Of ${euro(must('gross'))} gross in ${year} about ${euro(r.net)} stay, ${euro(r.perMonth)} a month over twelve months.\nPension ${euro(r.pension)}, unemployment ${euro(r.unemployment)}, health ${euro(r.health)}, care ${euro(r.care)}; taxable income about ${euro(r.taxable)}, income tax${both} ${euro(r.tax.incomeTax)}, solidarity surcharge ${euro(r.tax.solidarity)}, church tax ${euro(r.tax.churchTax)}.\nThis is the year as the assessment sees it, for an employee in the public health insurance with ${n('children') ?? 0} children. The monthly payslip differs with extra payments and the tax class (single: I, single parent: II; III, IV and V are only for couples).${r.note ? `\n${r.note}` : ''}${yearNote(year) ? `\n${yearNote(year)}` : ''}`, details: { ...r } };
    }
    case 'work_costs': {
      if (['km_one_way', 'home_days', 'other_work_costs', 'union_fees'].every((k) => n(k) === undefined)) throw new MoneyInputError(`km_one_way is missing. work_costs needs: ${NEEDS.work_costs}`);
      const w = workCosts({ year, kmOneWay: n('km_one_way'), officeDays: n('office_days'), homeDays: n('home_days'), other: n('other_work_costs'), unionFees: n('union_fees'), ownCar: args.own_car === true });
      if (w.km && !n('office_days')) throw new MoneyInputError('office_days is missing: how many days a year does the person really go there?');
      const taxable = n('taxable_income'); const worth = taxable !== undefined && w.above > 0 ? deductionWorth({ taxable, deduction: w.above, year, joint, churchPercent: church }).saved : 0;
      const parts = [w.km ? `commuting ${w.km} km one way × ${n('office_days')} days = ${euro(w.commuting)}${w.capped ? ' (the yearly cap; it does not apply with one\'s own car)' : ''}` : '', w.homeOffice ? `home office ${euro(w.homeOffice)}` : '', w.other ? `other ${euro(w.other)}` : '', w.union && !w.unionCounted ? `union ${euro(w.union)}` : ''].filter(Boolean);
      return { text: `Work costs ${year}: ${parts.join(', ') || 'none besides the union fees'}. Together ${euro(w.sum)}.\nEvery employee gets ${euro(w.flat)} without proof, so only what is above it counts${w.union && w.unionCounted ? `, and the union fees of ${euro(w.union)} on top` : ''}: ${euro(w.above)} more than without a list.${w.above ? (taxable !== undefined ? ` That brings back ${euro(worth)}.` : ' What it brings back needs the taxable income.') : ' Listing them brings nothing extra; other deductions still can.'}\nRule: sections 9, 9a and 4 (5) no. 6c EStG. One way counts, not the round trip; no commuting on home office days.`, details: { ...w, saved: worth } };
    }
    case 'deduction_worth': {
      const r = deductionWorth({ taxable: must('taxable_income'), deduction: must('deduction'), year, joint, churchPercent: church });
      return { text: `A deduction of ${euro(must('deduction'))} brings back ${euro(r.saved)} in ${year} for ${who}: tax ${euro(r.before.total)} without it, ${euro(r.after.total)} with it.\nWork costs only count above the flat amount for employees; the tax office decides.`, details: { saved: r.saved, before: r.before.total, after: r.after.total } };
    }
    case 'gains_tax': {
      const r = gainsTax({ profit: must('profit'), fund, joint, allowanceUsedBefore: n('allowance_used'), foreignTaxCredit: n('foreign_tax'), churchPercent: church });
      return { text: `Tax on a profit of ${euro(must('profit'))}: ${euro(r.total)}; ${euro(r.net)} stay.\nTaxable part ${euro(r.taxablePart)}${FUND_FREE_PERCENT[fund] ? ` (${FUND_FREE_PERCENT[fund]} % of a ${fund.replace(/_/g, ' ')} is free)` : ''}, saver's allowance used ${euro(r.allowanceUsed)}, taxed ${euro(r.base)}: capital gains tax ${euro(r.capitalTax)}, solidarity surcharge ${euro(r.solidarity)}, church tax ${euro(r.churchTax)}.\nRule: sections 20 and 32d EStG, section 20 InvStG. Losses from shares may only be set against gains from shares. With a personal rate below 25 % the tax return can bring part back (Günstigerprüfung).`, details: { ...r } };
    }
    case 'fund_advance': {
      const r = fundAdvance({ year, valueStart: must('value_start'), valueEnd: must('value_end'), paidOut: n('paid_out'), monthsHeld: n('months_held'), fund });
      return { text: `Advance amount (Vorabpauschale) for ${year}: ${euro(r.advance)}, of it taxable ${euro(r.taxablePart)}. It counts as income in January ${r.countsIn}, not in ${year}; the bank takes the tax from the account then.\nBase rate ${r.baseRate} % × 70 % of the value at the start, never more than the real gain. Rule: section 18 InvStG.`, details: { ...r } };
    }
    case 'loan': {
      const years = must('years');
      const r = loan({ amount: must('amount'), interestPercent: must('interest_percent'), repaymentPercent: n('repayment_percent'), monthly: n('monthly'), years });
      return { text: `Loan of ${euro(must('amount'))} at ${must('interest_percent')} %: ${euro(r.monthly)} a month. After ${years} years: interest paid ${euro(r.interestPaid)}, repaid ${euro(r.repaid)}, still owed ${euro(r.left)}${r.paidOffAfterMonths ? ` (paid off after ${r.paidOffAfterMonths} months)` : ''}.${r.left ? '\nWhat is still owed needs a new loan at the interest of that day.' : ''}`, details: { ...r } };
    }
    case 'savings_plan': {
      const given = n('return_percent'); const years = must('years'); const monthly = must('monthly'); const start = n('amount') ?? 0;
      const rows = (given !== undefined ? [given] : [2, 5, 7]).map((p) => ({ returnPercent: p, ...savingsPlan({ start, monthly, years, returnPercent: p, costPercent: n('cost_percent'), inflationPercent: n('inflation_percent') }) }));
      return { text: `Paid in over ${years} years: ${euro(rows[0].paidIn)}.\n${rows.map((r) => `- at ${r.returnPercent} % a year: ${euro(r.end)}, worth ${euro(r.inTodaysMoney)} in today's money`).join('\n')}\nThe return is an assumption, not a forecast; a share portfolio can stand 50 % lower for years. Tax is not taken off.`, details: { rows } };
    }
    case 'objection_deadline': {
      const r = objectionDeadline(String(args.letter_date ?? '')); const left = Math.ceil((Date.parse(r.lastDay) - Date.parse(localDay(today))) / 86_400_000);
      return { text: `Letter of ${String(args.letter_date)}: it counts as received on ${r.arrives}, the last day to object is ${r.lastDay} (${left >= 0 ? `${left} days left` : `${-left} days ago: too late, unless there is a special reason (section 110 AO)`}).\nRule: sections 108, 122 and 355 AO. The notice in the letter itself decides; the objection must be THERE on that day.`, details: { ...r, daysLeft: left } };
    }
    case 'filing_deadline': {
      const year = must('year'); const d = filingDeadline(year); const now = localDay(today); const left = (day: string) => (day >= now ? `still open, ${Math.ceil((Date.parse(day) - Date.parse(now)) / 86_400_000)} days` : 'over');
      return { text: [
        `Income tax return for ${year}:`,
        `- Need not file (most employees in tax class I or IV with one job; the name for it is Antragsveranlagung, a voluntary return): until ${d.voluntary} (${left(d.voluntary)}). No fee for being late within that time.`,
        `- Must file (for example tax classes III and V, two jobs at once, more than 410 EUR of wage replacement such as Elterngeld or Kurzarbeitergeld, other income above 410 EUR, or the tax office asked): until ${d.alone} without help (${left(d.alone)}), until ${d.withAdviser} with a tax adviser or Lohnsteuerhilfeverein (${left(d.withAdviser)}). If over: file soon, a surcharge is possible.`,
        'Which one applies is not known here: say both and ask. A Lohnsteuerhilfeverein helps employees and pensioners; it may not help anyone with income from self-employment or a business (section 4 (3) StBerG).',
        'Law: section 46 (2) EStG, sections 149 and 169 AO, article 97 section 36 EGAO. Say nothing about late fees or exceptions beyond these lines.',
      ].join('\n'), details: { ...d } };
    }
    case 'strategy_test': throw new MoneyInputError(`file is missing. strategy_test needs: ${NEEDS.strategy_test}. The file is a CSV with daily prices (date and close), from a broker or a price site`);
    case 'bank_statement': case 'recurring_payments': throw new MoneyInputError(`file is missing. ${what} needs: file${what === 'recurring_payments' ? ' (the CSV export of the bank). Without one, gmail_recurring_payments reads the mails' : ''}`);
    case 'trade_size': {
      const r = tradeSize({ account: must('account'), riskPercent: must('risk_percent'), entry: must('entry'), stop: must('stop'), target: n('target'), feePerOrder: n('fee'), spreadPercent: n('spread_percent'), maxPartPercent: n('max_part_percent') });
      if (!r.pieces) return { text: 'Result: 0 pieces. With this account, risk, stop and cost not even one piece fits. Do not raise the risk to make it fit.', details: { ...r } };
      return { text: `${r.pieces} pieces for ${euro(r.value)} (${r.partPercent} % of the account). Loss at the stop with costs: ${euro(r.lossAtStop)}. Limited by ${r.limitedBy === 'risk' ? 'the risk' : 'the largest part of the account'}. It only earns above ${r.breakEven}.${r.gainAtTarget !== null ? ` Gain at the target after costs, before tax: ${euro(r.gainAtTarget)}, ${(r.gainAtTarget / r.lossAtStop).toFixed(2)} times the loss.` : ''}\nA price can jump over the stop, so the loss can be larger. This is a sum, not advice to buy; the order is the person's own.`, details: { ...r } };
    }
  }
}

/** A private collection of figures on this PC (<data folder>/finance/figures.json), read again only when the file changed. A broken one is left out. */
let kept: { file: string; stamp: number; rows: OfficialFigure[] } | null = null;
export function privateFigures(dataDir: string | undefined): OfficialFigure[] {
  if (!dataDir) return [];
  const file = path.join(dataDir, 'finance', 'figures.json');
  try {
    const stat = fs.statSync(file); if (stat.size > 5_000_000) return [];
    if (kept?.file === file && kept.stamp === stat.mtimeMs) return kept.rows;
    const text = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length < 4_000;
    const rows = (JSON.parse(fs.readFileSync(file, 'utf8')) as OfficialFigure[]).filter((r) => r && Number.isInteger(r.year) && [r.id, r.topic, r.label, r.value, r.rule, r.law, r.source].every(text));
    kept = { file, stamp: stat.mtimeMs, rows };
    return rows;
  } catch { return []; }
}

/** Opens a file of the person under the rules of the turn: the text, or why it was not read. */
export type OpenText = (file: string) => Promise<{ name: string; data: Buffer } | { refused: string }>;

export function moneyTool(dataDir?: string, open?: OpenText) {
  return {
    name: 'money_calculator',
    label: 'money_calculator',
    description: `German tax and money sums to the cent, and the official yearly figures with their source: income tax, gross to net, work costs (commuting, home office), what a deduction brings back, tax on gains, dividends and ETFs, the yearly fund advance (Vorabpauschale), loans, savings plans, the size of a trade, a trading rule tested on past prices against holding, the last day to object to a tax assessment, and which payments in a bank statement may be deductible. Use it for EVERY such number instead of your own knowledge, which is a year old: allowances and tariffs change each January. Also before you say what is taxed or free of tax, and after how many years. "figures" finds allowances, rates, limits, notice periods and deadlines by topic. Read-only; it files, buys and moves nothing.`,
    parameters: MONEY_PARAMETERS,
    execute: async (_id: string, args: any) => {
      try {
        if ((args?.what === 'bank_statement' || args?.what === 'recurring_payments' || args?.what === 'strategy_test') && args.file) {
          const got = open ? await open(String(args.file)) : { refused: 'files cannot be read in this turn' };
          if ('refused' in got) return { content: [{ type: 'text', text: got.refused }], isError: true };
          const utf8 = got.data.toString('utf8');
          const csv = utf8.includes('\uFFFD') ? got.data.toString('latin1') : utf8;
          const scan = args.what === 'strategy_test' ? strategyAnswer(csv, got.name, args) : args.what === 'bank_statement' ? statementAnswer(csv, got.name) : recurringAnswer(csv, got.name, args.month_table === true);
          return { content: [{ type: 'text', text: scan.text }], details: scan.details };
        }
        const answer = moneyAnswer((args ?? {}) as Record<string, unknown>, new Date(), privateFigures(dataDir));
        return { content: [{ type: 'text', text: answer.text }], details: answer.details };
      } catch (err: any) {
        return { content: [{ type: 'text', text: `NOT CALCULATED: ${err?.message ?? String(err)}.` }], isError: true };
      }
    },
  };
}
