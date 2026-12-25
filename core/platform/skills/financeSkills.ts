/**
 * Money and Germany: how to work through a tax return, an investment, a trading idea, a letter from an office and a household's money.
 * Method only. Not one yearly figure stands here: allowances change every January and a skill does not, so each text sends the model to
 * `money_calculator` for the figure with its source. Two subjects must be in the request before Core opens one by itself.
 */
import type { SkillManifest } from './skillRuntime';

export type SkillText = Pick<SkillManifest, 'id' | 'name' | 'description' | 'tags' | 'minTags' | 'taskClasses' | 'requires' | 'body'>;

export const FINANCE_SKILLS: readonly SkillText[] = [
  {
    id: 'german-tax-return', name: 'German tax return',
    description: 'Work through a German tax return for an employee: deductions, proof, what each brings back, deadlines.',
    tags: ['tax', 'taxes', 'return', 'deduct', 'deduction', 'deductible', 'refund', 'commute', 'commuting', 'office', 'laptop', 'receipts', 'elster', 'germany', 'german',
      'steuer', 'steuern', 'steuererklärung', 'absetzen', 'finanzamt', 'werbungskosten', 'pendlerpauschale', 'homeoffice', 'steuerbescheid', 'erstattung', 'belege'],
    minTags: 2, taskClasses: ['general'], requires: { capabilities: ['money_calculator'] },
    body: '1. Needed: tax year, alone or as a couple, taxable income (last Steuerbescheid) or gross pay, state, church, children, days at work and at home, distance one way. Use what is known; ask for the rest once.\n'
      + '2. money_calculator "figures" for that year FIRST. No allowance from memory.\n'
      + '3. Go through all of it: way to work, home office, laptop and tools, training, applications, union, moving for the job; then insurance, donations, childcare, craftsmen and household help (also in the service charges of the rent), illness.\n'
      + '4. Work costs count only above the flat amount for employees. If they stay below, say so.\n'
      + '5. What it brings: "deduction_worth", never deduction × top rate.\n'
      + '6. Answer as a table: item, amount, counted, rule, proof, open question. Mark every estimate.\n'
      + '7. Name the deadline and offer a reminder.\n'
      + 'Nothing is filed and no receipt invented. Self-employment, foreign income, inheritance or a house sale: say what a tax adviser or Lohnsteuerhilfeverein must check.',
  },
  {
    id: 'investing-in-germany', name: 'Investing in Germany',
    description: 'Think through an investment for a private person in Germany: goal, years, cost, risk in euros, tax, and the plain fund as the yardstick.',
    tags: ['invest', 'investing', 'investment', 'etf', 'stocks', 'shares', 'fund', 'funds', 'portfolio', 'dividend', 'dividends', 'savings', 'bonds', 'broker', 'retirement', 'germany',
      'aktien', 'aktie', 'depot', 'sparplan', 'anlegen', 'geldanlage', 'dividende', 'dividenden', 'fonds', 'freistellungsauftrag', 'altersvorsorge', 'vorabpauschale'],
    minTags: 2, taskClasses: ['general'], requires: { capabilities: ['money_calculator'] },
    body: '1. First: three to six months of costs in cash, and expensive debt gone. Then the goal and the years. Money needed within about five years does not belong in shares.\n'
      + '2. The yardstick is a cheap, broad fund that is simply held. Every other idea must beat it after cost and tax; say when it does not.\n'
      + '3. Prices, interest and news come from the web with date and source, never from memory.\n'
      + '4. Sums with money_calculator: savings_plan (several returns side by side), gains_tax, fund_advance, figures for the allowances.\n'
      + '5. Show the risk in the person\'s own euros: what a fall by half would mean.\n'
      + '6. Give two or three ways with cost, risk, tax and what would make each of them wrong. The person chooses.\n'
      + 'Never promise a return, never "buy this now", never place an order or move money. Separate what a source says from what you conclude.',
  },
  {
    id: 'trading-idea-check', name: 'Trading idea check',
    description: 'Check a trading idea or strategy before money is at risk: rules, test with costs, size, practice account, honest comparison with holding.',
    tags: ['trade', 'trades', 'trading', 'strategy', 'backtest', 'backtesting', 'broker', 'stocks', 'crypto', 'bitcoin', 'signal', 'signals', 'stoploss', 'daytrading', 'swing', 'etf',
      'handeln', 'handelsstrategie', 'aktien', 'krypto', 'papertrading'],
    minTags: 2, taskClasses: ['general'], requires: { capabilities: ['money_calculator'] },
    body: '1. The idea in one sentence: why should it earn, and who loses? No answer: stop here and say so.\n'
      + '2. Rules without judgement: what, when in, when out, stop, size.\n'
      + '3. Test on at least five years and 100 trades, with fees and twice the usual slippage, and on a part of the data the rules never saw. Next price only: no rule may use a price it could not know.\n'
      + '4. Compare with simply holding the same thing. Not better after cost and tax: say it plainly.\n'
      + '5. Try the settings around the chosen ones. If only one works, it is luck.\n'
      + '6. Size with trade_size, one percent at risk or less.\n'
      + '7. Then a practice account for three months: the reason written down before each trade, the result after it.\n'
      + '8. A loss limit counts only after it was made to fire once.\n'
      + 'Never place an order, never open a key file. Real orders are the person\'s own.',
  },
  {
    id: 'germany-guide', name: 'Living in Germany',
    description: 'Sort out a matter with a German office, landlord, insurance, employer or contract: official source, deadline, papers, letter.',
    tags: ['germany', 'german', 'landlord', 'rent', 'visa', 'residence', 'insurance', 'contract', 'cancel', 'authority', 'registration', 'citizenship', 'objection', 'letter', 'childcare',
      'anmeldung', 'bürgeramt', 'amt', 'behörde', 'kündigen', 'kündigung', 'vertrag', 'vermieter', 'miete', 'nebenkosten', 'nebenkostenabrechnung', 'versicherung', 'krankenkasse',
      'widerspruch', 'einspruch', 'bescheid', 'kindergeld', 'elterngeld', 'aufenthaltstitel', 'einbürgerung', 'rente'],
    minTags: 2, taskClasses: ['general'], requires: { capabilities: [] },
    body: '1. What is it about, which state or city, which date is on the letter?\n'
      + '2. Official source first, and read the page itself: gesetze-im-internet.de, verwaltung.bund.de, the office or city, elster.de; then verbraucherzentrale.de. Name page and date.\n'
      + '3. Deadline: the letter\'s own notice (Rechtsbehelfsbelehrung) decides. Give the last day as a date and offer a reminder a week before.\n'
      + '4. Then the steps: form, papers, cost, where, how long it takes.\n'
      + '5. Keep the German word next to each office term, so the person finds it on the form.\n'
      + '6. A letter: short, in German, with its meaning in the person\'s language. The person sends it.\n'
      + '7. Where the law leaves room, say so, and who helps: Mieterverein, Verbraucherzentrale, Lohnsteuerhilfeverein, a lawyer.\n'
      + 'No rule, fee or office hour from memory.',
  },
  {
    id: 'household-money-check', name: 'Household money check',
    description: 'Look at a household\'s money in order: income, fixed costs, debt, cushion, insurance, contracts, pension, then investing.',
    tags: ['budget', 'finances', 'financial', 'money', 'debt', 'expenses', 'income', 'salary', 'spending', 'household', 'insurance', 'pension', 'mortgage', 'savings',
      'haushalt', 'finanzen', 'ausgaben', 'gehalt', 'schulden', 'kredit', 'versicherungen', 'baufinanzierung', 'rente', 'sparen'],
    minTags: 2, taskClasses: ['general'], requires: { capabilities: ['money_calculator'] },
    body: 'Keep this order; a later step does not repair an earlier one.\n'
      + '1. What comes in and goes out in a month, from the person\'s own papers. Missing numbers: ask once, or show the sum with a marked gap.\n'
      + '2. Debt with high interest goes first: its interest is a sure gain.\n'
      + '3. A cushion of three to six months.\n'
      + '4. Insurance that guards against ruin: private liability, disability, health. The rest: is it needed?\n'
      + '5. Contracts: price, last day to cancel, offer a reminder.\n'
      + '6. Pension: what is promised, what is missing, in today\'s money.\n'
      + '7. Only then investing or a house. Sums with money_calculator (loan, savings_plan, figures).\n'
      + 'End with the three steps that bring most, each with its euros a year. All of it stays on this PC. Nothing is cancelled, signed or paid by Pandesh.',
  },
];
