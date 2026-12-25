/**
 * `money_calculator`: the sums of germanMoney.ts and the official yearly figures of germanFigures.ts as one tool. A local model knows last
 * year's allowance and does a tariff in its head; here it gets this year's, with the rule and the source, and the sum to the cent.
 * Read-only: it calculates. It buys nothing, files nothing and moves no money.
 */
import { figuresOf } from '../domain/germanFigures';
import {
  deductionWorth, FUND_FREE_PERCENT, fundAdvance, gainsTax, incomeTax, loan, MoneyInputError, savingsPlan, TAX_YEARS, tradeSize,
  type FundKind,
} from '../domain/germanMoney';

export const MONEY_SUMS = ['figures', 'income_tax', 'deduction_worth', 'gains_tax', 'fund_advance', 'loan', 'savings_plan', 'trade_size'] as const;
type Sum = (typeof MONEY_SUMS)[number];

/** The fields each sum needs, in the words of the refusal. */
const NEEDS: Record<Sum, string> = {
  figures: 'year (optional: topic)',
  income_tax: 'taxable_income (optional: year, couple, church_percent)',
  deduction_worth: 'taxable_income, deduction (optional: year, couple, church_percent)',
  gains_tax: 'profit (optional: fund, couple, allowance_used, foreign_tax, church_percent)',
  fund_advance: 'value_start, value_end (optional: year, paid_out, months_held, fund)',
  loan: 'amount, interest_percent, years and repayment_percent or monthly',
  savings_plan: 'monthly, years (optional: amount as the start, return_percent, cost_percent, inflation_percent)',
  trade_size: 'account, risk_percent, entry, stop (optional: target, fee, spread_percent, max_part_percent)',
};

const number = (description: string) => ({ type: 'number', description });
export const MONEY_PARAMETERS = {
  type: 'object',
  properties: {
    what: { type: 'string', enum: [...MONEY_SUMS], description: Object.entries(NEEDS).map(([k, v]) => `${k}: ${v}`).join('; ') },
    year: number(`Tax year. Known: ${TAX_YEARS.join(', ')}. Left out: the current year.`),
    topic: { type: 'string', description: 'figures: a word to pick from the list, e.g. "commuting", "pension", "health".' },
    taxable_income: number('Taxable income of the year in euros (zu versteuerndes Einkommen), after deductions. NOT the gross pay.'),
    couple: { type: 'boolean', description: 'Married or registered partners taxed together; amounts are those of both.' },
    church_percent: number('8 in Bavaria and Baden-Württemberg, 9 in the other states, 0 without a church.'),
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
  },
  required: ['what'],
} as const;

const euro = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EUR`;

export interface MoneyAnswer { text: string; details: Record<string, unknown> }

/** The answer as the model reads it: result first, then the rule it stands on, then what it leaves out. */
export function moneyAnswer(args: Record<string, unknown>, today: Date = new Date()): MoneyAnswer {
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
      const rows = figuresOf(year, typeof args.topic === 'string' ? args.topic : undefined);
      return { text: rows.length ? `Official figures ${year}:\n${rows.map((r) => `- ${r.label}: ${r.value} (${r.rule}; ${r.source})`).join('\n')}` : `NOT KNOWN: no figure for "${String(args.topic)}" in ${year}. Look it up on an official page; do not name one from memory.`, details: { year, count: rows.length } };
    }
    case 'income_tax': {
      const r = incomeTax({ taxable: must('taxable_income'), year, joint, churchPercent: church });
      return { text: `Income tax ${year} for ${who} on ${euro(must('taxable_income'))} of taxable income: ${euro(r.incomeTax)}. Solidarity surcharge ${euro(r.solidarity)}, church tax ${euro(r.churchTax)}. Together ${euro(r.total)}.\nThe next euro is taxed with ${r.marginalPercent} %, on average it is ${r.averagePercent} %.\nRule: section 32a EStG ${year}, sections 3 and 4 SolzG. Not in it: wage tax paid already, child allowance, income that only raises the rate (parental or unemployment benefit).`, details: { ...r } };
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
    case 'trade_size': {
      const r = tradeSize({ account: must('account'), riskPercent: must('risk_percent'), entry: must('entry'), stop: must('stop'), target: n('target'), feePerOrder: n('fee'), spreadPercent: n('spread_percent'), maxPartPercent: n('max_part_percent') });
      if (!r.pieces) return { text: 'Result: 0 pieces. With this account, risk, stop and cost not even one piece fits. Do not raise the risk to make it fit.', details: { ...r } };
      return { text: `${r.pieces} pieces for ${euro(r.value)} (${r.partPercent} % of the account). Loss at the stop with costs: ${euro(r.lossAtStop)}. Limited by ${r.limitedBy === 'risk' ? 'the risk' : 'the largest part of the account'}. It only earns above ${r.breakEven}.${r.gainAtTarget !== null ? ` Gain at the target after costs, before tax: ${euro(r.gainAtTarget)}, ${(r.gainAtTarget / r.lossAtStop).toFixed(2)} times the loss.` : ''}\nA price can jump over the stop, so the loss can be larger. This is a sum, not advice to buy; the order is the person's own.`, details: { ...r } };
    }
  }
}

export function moneyTool() {
  return {
    name: 'money_calculator',
    label: 'money_calculator',
    description: `German tax and money sums to the cent, and the official yearly figures with their source: income tax, what a deduction brings back, tax on gains, dividends and ETFs, the yearly fund advance (Vorabpauschale), loans, savings plans, and the size of a trade. Use it for EVERY such number instead of your own knowledge, which is a year old: allowances and tariffs change each January. "figures" lists the allowances of a year. Read-only; it files, buys and moves nothing.`,
    parameters: MONEY_PARAMETERS,
    execute: async (_id: string, args: any) => {
      try {
        const answer = moneyAnswer((args ?? {}) as Record<string, unknown>);
        return { content: [{ type: 'text', text: answer.text }], details: answer.details };
      } catch (err: any) {
        return { content: [{ type: 'text', text: `NOT CALCULATED: ${err?.message ?? String(err)}.` }], isError: true };
      }
    },
  };
}
