/**
 * `practice_account`: play money under real conditions (practiceAccount.ts holds the rules). The list of entries is one file in the data folder,
 * one line per entry, only ever added to. Nothing leaves this PC and no broker is asked.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MoneyInputError } from '../domain/germanMoney';
import { checkEvent, PRACTICE_KINDS, replay, type PracticeEvent, type PracticeKind, type PracticeState } from '../domain/practiceAccount';

export const PRACTICE_ACTIONS = ['open', 'buy', 'sell', 'price', 'show', 'start_over'] as const;
/** "Bought 10 Siemens" is true here and claims nothing outside this PC: outwardClaims reads it like a program that was told to buy. */
export const PRACTICE_ORDERS = 'practice-account buy sell book';
const FILE = 'practice-account.jsonl';
const euro = (v: number): string => `${v < 0 ? '-' : ''}${Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+\.)/g, ',')} EUR`;
const pieces = (v: number): string => String(Math.round(v * 10_000) / 10_000);
const percent = (now: number, then: number): string => `${now >= then ? '+' : ''}${((now / then - 1) * 100).toFixed(1)} %`;

export function readEntries(dataDir: string): PracticeEvent[] {
  let text = ''; try { text = fs.readFileSync(path.join(dataDir, 'finance', FILE), 'utf8'); } catch (err: any) { if (err?.code === 'ENOENT') return []; throw err; }
  const lines = text.split('\n').filter((l) => l.trim());
  // Only the last line can be torn (the PC went off while it was written): that entry never happened. A damaged line before it is no small matter.
  return lines.flatMap((l, i) => { try { return [JSON.parse(l) as PracticeEvent]; } catch { if (i === lines.length - 1) return []; throw new MoneyInputError(`line ${i + 1} of ${FILE} is damaged; nothing is worked out from it`); } });
}

function write(dataDir: string, event: PracticeEvent, before: readonly PracticeEvent[]): void {
  const dir = path.join(dataDir, 'finance'); fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, FILE);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text && !text.endsWith('\n')) fs.writeFileSync(file, before.map((e) => `${JSON.stringify(e)}\n`).join('')); // the torn line goes
  fs.appendFileSync(file, `${JSON.stringify(event)}\n`);
}

export function showText(s: PracticeState, today: string): string {
  const days = Math.round((Date.parse(today) - Date.parse(s.opened.day)) / 86_400_000); const won = s.sales.filter((x) => x.result > 0).length; const old = s.positions.filter((p) => p.priceDay < today);
  return [
    `Practice account, play money, since ${s.opened.day} (${days} days). Start ${euro(s.opened.money)}; worth ${euro(s.worth)} if everything were sold at the last known prices, after cost and tax (${percent(s.worth, s.opened.money)}).`,
    `Cash: ${euro(s.cash)}.`,
    ...s.positions.map((p) => `- ${p.name}: ${pieces(p.pieces)} pieces, paid ${euro(p.paid)}, at ${p.price} (${p.priceDay}) ${euro(p.pieces * p.price)}, ${percent(p.pieces * p.price, p.paid)}.${p.stop !== undefined ? ` Stop ${p.stop}${p.price <= p.stop ? ': REACHED, the rule says sell' : `, sold there it would be ${euro(p.pieces * p.stop * (1 - s.opened.costPercent / 100) - s.opened.fee - p.paid)}`}.` : ' No stop set.'}${p.target !== undefined ? ` Target ${p.target}${p.price >= p.target ? ': REACHED' : ''}.` : ''}`),
    ...(s.positions.length ? [] : ['It holds nothing at the moment.']),
    `Sales so far: ${s.sales.length}${s.sales.length ? `, ${won} with a gain, together ${euro(s.sales.reduce((n, x) => n + x.result, 0))} before tax. Last: ${s.sales.slice(-5).map((x) => `${x.day} ${x.name} ${euro(x.result)}`).join('; ')}` : ''}. Tax paid on them: ${euro(s.tax)}.`,
    ...(s.benchmark && days < 1 ? [`Compared with ${s.benchmark.name} from tomorrow on: today both only show the cost of an order.`] : s.benchmark ? [`The same money in ${s.benchmark.name}, bought once and held: ${euro(s.benchmark.worth)} after cost and tax (price ${s.benchmark.from} then, ${s.benchmark.now} on ${s.benchmark.day}${s.benchmark.day < today ? '; not today\'s' : ''}). The account is ${s.worth >= s.benchmark.worth ? 'ahead' : 'BEHIND'} by ${euro(Math.abs(s.worth - s.benchmark.worth))}.`] : ['Nothing to compare with: no benchmark was named at the start.']),
    ...(old.length ? [`OLD PRICES: ${old.map((p) => `${p.name} of ${p.priceDay}`).join(', ')}. Say so, or look up today's and enter them with action "price".`] : []),
    ...(s.positions.some((p) => p.kind !== 'crypto') ? ['Tax: gains on shares and funds are taxed however long they are held (section 20 EStG); no year makes them free, that is so for crypto and gold only. The first 1,000 EUR of gains a year are free (Sparerpauschbetrag) and already counted here.'] : []),
    ...(s.cryptoGain ? [`Crypto result ${euro(s.cryptoGain)} is not taxed here: under one year it is taxed at the personal rate.`] : []),
    ...(s.sales.length < 30 ? [`${s.sales.length ? `${s.sales.length} sale${s.sales.length > 1 ? 's' : ''}` : 'No sale yet'}: under about 30 it is luck as much as skill.`] : []),
  ].join('\n');
}

export function practiceAccount(dataDir: string, args: Record<string, unknown>, now: Date = new Date()): { text: string; details: Record<string, unknown> } {
  const n = (key: string): number | undefined => { const v = args[key]; if (v === undefined || v === null || v === '') return undefined; const x = typeof v === 'string' ? Number(v.trim()) : v; if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) throw new MoneyInputError(`${key} is not a number (write 1234.56)`); return x; };
  const above = (key: string): number => { const v = n(key); if (!v) throw new MoneyInputError(`${key} is missing`); return v; };
  const words = (key: string): string | undefined => (typeof args[key] === 'string' && (args[key] as string).trim() ? (args[key] as string).trim().slice(0, 300) : undefined);
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; const at = now.toISOString();
  const day = words('day') ?? today; if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new MoneyInputError('day must be YYYY-MM-DD');
  const events = readEntries(dataDir); const done = (e: PracticeEvent, first: string) => { checkEvent(events, e, { today, again: args.again === true }); write(dataDir, e, events); const s = replay([...events, e]); return { text: `${first}\n${showText(s, today)}`, details: { booked: e.type, day: e.day, worth: s.worth, cash: s.cash } }; };
  const source = (): string => { const v = words('price_from'); if (!v) throw new MoneyInputError('price_from is missing: where the price comes from (the person said it, the page with its time, the file). Never a price from memory'); return v; };
  switch (args.action) {
    case 'open': {
      if (events.length) throw new MoneyInputError(`there is an account already, go on with it (buy, sell, price, show); "start_over" only when the person asks. It stands like this:\n${showText(replay(events), today)}`);
      const benchmark = words('benchmark'), benchmarkPrice = n('benchmark_price'); if (benchmark && !benchmarkPrice) throw new MoneyInputError('benchmark_price is missing: today\'s price of what the account is compared with');
      const costPercent = n('cost_percent') ?? 0.1, fee = n('fee') ?? 1, money = above('money'); if (costPercent > 5 || fee * 20 > money) throw new MoneyInputError('cost_percent must be from 0 to 5, and fee must be small against the money');
      return done({ type: 'open', at, day, money, costPercent, fee, ...(benchmark ? { benchmark, benchmarkPrice } : {}) }, `OPENED with ${euro(money)} of play money; each order costs ${costPercent} % and ${euro(fee)}.`);
    }
    case 'buy': {
      const name = words('name'); if (!name) throw new MoneyInputError('name is missing: what is bought'); const price = above('price'); const kind = (words('kind') ?? 'share') as PracticeKind; if (!(kind in PRACTICE_KINDS)) throw new MoneyInputError(`kind must be one of ${Object.keys(PRACTICE_KINDS).join(', ')}`);
      const reason = words('reason'); if (!reason) throw new MoneyInputError('reason is missing: why this purchase, in one sentence. It is written down before the trade, or nothing can be learned from it. Ask the person');
      const from = source(); let count = n('pieces'); if (!count && n('amount') && events.length) { const o = replay(events).opened; count = Math.floor((n('amount')! - o.fee) / (price * (1 + o.costPercent / 100)) * 10_000) / 10_000; }
      if (!count || count <= 0) throw new MoneyInputError('pieces (or amount in euros) is missing');
      const e: PracticeEvent = { type: 'buy', at, day, name, pieces: count, price, source: from, kind, reason, ...(n('stop') ? { stop: n('stop') } : {}), ...(n('target') ? { target: n('target') } : {}) };
      return done(e, `BOUGHT in the practice account: ${pieces(count)} ${name} at ${price}. No real order was placed.`);
    }
    case 'sell': {
      const name = words('name'); if (!name) throw new MoneyInputError('name is missing: what is sold'); const price = above('price'); const from = source(); const s = replay(events); const held = s.positions.find((p) => p.name.toLowerCase() === name.toLowerCase());
      const count = args.all === true ? held?.pieces : n('pieces'); if (!count) { if (!held) throw new MoneyInputError(`${name} is not in the account`); throw new MoneyInputError(`pieces is missing (${pieces(held.pieces)} are there), or all = true`); }
      const answer = done({ type: 'sell', at, day, name: held?.name ?? name, pieces: count, price, source: from, kind: held?.kind ?? 'share', ...(words('reason') ? { reason: words('reason') } : {}) }, '');
      const last = replay(readEntries(dataDir)).sales.slice(-1)[0]; const why = [...events].reverse().find((e) => e.type === 'buy' && e.name.toLowerCase() === name.toLowerCase());
      return { ...answer, text: `SOLD in the practice account: ${pieces(count)} ${last.name} at ${price}, result ${euro(last.result)} before tax. No real order was placed.${why && 'reason' in why && why.reason ? ` The reason for buying was: "${why.reason}". Say whether it held.` : ''}${answer.text}` };
    }
    case 'price': {
      const name = words('name'); if (!name) throw new MoneyInputError('name is missing'); const from = source(); return done({ type: 'price', at, day, name, price: above('price'), source: from }, 'PRICE entered.');
    }
    case 'start_over': {
      if (!events.length) throw new MoneyInputError('there is no practice account to close'); const s = replay(events); const kept = `practice-account-until-${at.slice(0, 19).replace(/[-:]/g, '')}.jsonl`; fs.renameSync(path.join(dataDir, 'finance', FILE), path.join(dataDir, 'finance', kept));
      return { text: `CLOSED. It ended at ${euro(s.worth)} from ${euro(s.opened.money)}. Its list is kept as ${kept}. A new one begins with action "open".`, details: { closed: kept, worth: s.worth } };
    }
    case 'show': return { text: showText(replay(events), today), details: { shown: true } };
    default: throw new MoneyInputError(`action must be one of ${PRACTICE_ACTIONS.join(', ')}`);
  }
}

const number = (description: string) => ({ type: 'number', description });
const text = (description: string) => ({ type: 'string', description });

export function practiceAccountTool(dataDir: string) {
  return {
    name: 'practice_account',
    label: 'practice_account',
    description: 'The practice (paper trading) account with play money. There is one, and it stays over all conversations: buy, sell, enter prices, show how it stands; open it only when there is none yet. When the person trades and names no real broker order, it is this account that is meant. Reckons order costs, German tax, stops, and what the same money simply held would be worth. It never places a real order. Prices must come from the person, a page looked up now or a file, never from memory.',
    parameters: {
      type: 'object', required: ['action'],
      properties: {
        action: { type: 'string', enum: [...PRACTICE_ACTIONS], description: 'open (money) | buy (name, price, price_from, reason, pieces or amount) | sell (name, price, price_from, pieces or all) | price (name, price, price_from) | show | start_over (only when the person asks).' },
        money: number('Play money to start with, in euros.'), benchmark: text('What the account is compared with, e.g. a world ETF.'), benchmark_price: number('Its price at the start.'),
        cost_percent: number('Cost of an order in percent of its value, 0.1 when left out.'), fee: number('Fixed fee per order in euros, 1 when left out.'),
        name: text('Name of the share or fund, the same each time.'), kind: { type: 'string', enum: Object.keys(PRACTICE_KINDS), description: 'For the tax. share when left out.' },
        pieces: number('Number of pieces.'), amount: number('Or: euros to spend, order cost included.'), all: { type: 'boolean', description: 'Sell all pieces.' }, price: number('Price of one piece in euros.'), price_from: text('Where the price comes from, with its time.'),
        reason: text('Why, in the words of the person.'), stop: number('Price at which it is sold with a loss.'), target: number('Price at which it is sold with a gain.'), day: text('YYYY-MM-DD, today when left out.'), again: { type: 'boolean', description: 'The person wants the same order a second time.' },
      },
    },
    execute: async (_id: string, args: any) => {
      try { const r = practiceAccount(dataDir, (args ?? {}) as Record<string, unknown>); return { content: [{ type: 'text', text: r.text }], details: r.details }; }
      catch (err: any) { return { content: [{ type: 'text', text: `NOT DONE, nothing was booked: ${err?.message ?? String(err)}.` }], isError: true }; }
    },
  };
}
