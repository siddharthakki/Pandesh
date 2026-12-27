/**
 * A practice account: trading with play money under real conditions. Every purchase and sale pays its cost, gains are taxed as a German bank
 * does it, a stop is remembered, and the same money simply held is always shown beside it. Nothing here reaches a broker: no order leaves this PC.
 *
 * The account is a list of what happened, never changed afterwards. Everything else (cash, positions, tax) is worked out from that list, so a
 * sum cannot drift away from the trades it stands for.
 */
import { MoneyInputError, SAVER_ALLOWANCE } from './germanMoney';

/** Taxed part of a gain. A share has its own pot for losses; crypto is a private sale and no capital income. */
export const PRACTICE_KINDS = { share: 1, equity_fund: 0.7, mixed_fund: 0.85, other: 1, crypto: 0 } as const;
export type PracticeKind = keyof typeof PRACTICE_KINDS;
const TAX = 0.26375;

export type PracticeEvent =
  | { type: 'open'; at: string; day: string; money: number; costPercent: number; fee: number; benchmark?: string; benchmarkPrice?: number }
  | { type: 'buy' | 'sell'; at: string; day: string; name: string; pieces: number; price: number; source: string; kind: PracticeKind; reason?: string; stop?: number; target?: number }
  | { type: 'price'; at: string; day: string; name: string; price: number; source: string };

interface Lot { pieces: number; paid: number; day: string }
export interface Position { name: string; kind: PracticeKind; pieces: number; paid: number; price: number; priceDay: string; since: string; stop?: number; target?: number }
export interface PracticeState {
  opened: Extract<PracticeEvent, { type: 'open' }>; cash: number; positions: Position[]; /** Closed sales: result after cost, before tax. */ sales: Array<{ day: string; name: string; result: number }>;
  tax: number; cryptoGain: number; /** Everything sold at the last known prices, cost and tax paid. */ worth: number; taxIfSold: number; benchmark: { name: string; from: number; now: number; day: string; worth: number } | null; lastDay: string;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const cents = (x: number): number => Math.round(Number((x * 100).toFixed(6))) / 100;

/**
 * Tax of all gains so far, year by year, as a bank reckons it: losses on shares only lower gains on shares, other losses lower everything, what is
 * left is carried forward, and the allowance is there anew each year. A loss later in the same year gives tax back.
 */
export function taxOf(gains: ReadonlyArray<{ day: string; kind: PracticeKind; gain: number }>): number {
  let shareLoss = 0, otherLoss = 0, tax = 0;
  for (const year of [...new Set(gains.map((g) => g.day.slice(0, 4)))].sort()) {
    const of = (share: boolean) => gains.filter((g) => g.day.startsWith(year) && g.kind !== 'crypto' && (g.kind === 'share') === share).reduce((n, g) => n + g.gain * PRACTICE_KINDS[g.kind], 0);
    const shares = of(true) - shareLoss; shareLoss = Math.max(0, -shares);
    const base = Math.max(0, shares) + of(false) - otherLoss; otherLoss = Math.max(0, -base);
    tax += cents(Math.max(0, base - SAVER_ALLOWANCE) * TAX);
  }
  return cents(tax);
}

export function replay(events: readonly PracticeEvent[]): PracticeState {
  const opened = events[0]; if (!opened || opened.type !== 'open') throw new MoneyInputError('there is no practice account yet: action "open" with the money to start with');
  const lots = new Map<string, { name: string; kind: PracticeKind; lots: Lot[]; price: number; priceDay: string; stop?: number; target?: number }>();
  const last = new Map<string, { price: number; day: string }>(); const gains: Array<{ day: string; kind: PracticeKind; gain: number }> = []; const sales: PracticeState['sales'] = [];
  let cash = opened.money; const c = opened.costPercent / 100; const key = (n: string) => n.trim().toLowerCase();
  if (opened.benchmark && opened.benchmarkPrice) last.set(key(opened.benchmark), { price: opened.benchmarkPrice, day: opened.day });
  for (const e of events.slice(1)) {
    if (e.type === 'open') continue;
    last.set(key(e.name), { price: e.price, day: e.day });
    if (e.type === 'price') continue;
    if (e.type === 'buy') {
      const paid = e.pieces * e.price * (1 + c) + opened.fee; cash -= paid;
      const p = lots.get(key(e.name)) ?? { name: e.name, kind: e.kind, lots: [], price: e.price, priceDay: e.day };
      p.lots.push({ pieces: e.pieces, paid, day: e.day }); if (e.stop !== undefined) p.stop = e.stop; if (e.target !== undefined) p.target = e.target; lots.set(key(e.name), p); continue;
    }
    const p = lots.get(key(e.name)); if (!p) continue;
    const got = e.pieces * e.price * (1 - c) - opened.fee; let left = e.pieces, cost = 0; // first in, first out: the law's order for shares and funds
    while (left > 1e-9 && p.lots.length) { const l = p.lots[0]; const take = Math.min(left, l.pieces); cost += l.paid * take / l.pieces; l.paid -= l.paid * take / l.pieces; l.pieces -= take; left -= take; if (l.pieces < 1e-9) p.lots.shift(); }
    cash += got; gains.push({ day: e.day, kind: p.kind, gain: got - cost }); sales.push({ day: e.day, name: p.name, result: cents(got - cost) }); if (!p.lots.length) lots.delete(key(e.name));
  }
  const tax = taxOf(gains); const lastDay = events[events.length - 1].day;
  const positions = [...lots.values()].map((p): Position => ({ name: p.name, kind: p.kind, pieces: p.lots.reduce((n, l) => n + l.pieces, 0), paid: p.lots.reduce((n, l) => n + l.paid, 0), price: last.get(key(p.name))!.price, priceDay: last.get(key(p.name))!.day, since: p.lots[0].day, stop: p.stop, target: p.target }));
  const sold = positions.map((p) => ({ day: lastDay, kind: p.kind, got: p.pieces * p.price * (1 - c) - opened.fee, paid: p.paid }));
  const taxIfSold = taxOf([...gains, ...sold.map((s) => ({ day: s.day, kind: s.kind, gain: s.got - s.paid }))]);
  const b = opened.benchmark ? last.get(key(opened.benchmark)) : undefined;
  let benchmark: PracticeState['benchmark'] = null;
  if (opened.benchmark && opened.benchmarkPrice && b) {
    const pieces = (opened.money - opened.fee) / (opened.benchmarkPrice * (1 + c)); const got = pieces * b.price * (1 - c) - opened.fee; // one purchase, held, a broad fund: 30 % of its gain is free
    benchmark = { name: opened.benchmark, from: opened.benchmarkPrice, now: b.price, day: b.day, worth: cents(got - taxOf([{ day: b.day, kind: 'equity_fund', gain: got - opened.money }])) };
  }
  return { opened, cash: cents(cash - tax), positions, sales, tax, cryptoGain: cents(gains.filter((g) => g.kind === 'crypto').reduce((n, g) => n + g.gain, 0)), taxIfSold, worth: cents(cash + sold.reduce((n, s) => n + s.got, 0) - taxIfSold), benchmark, lastDay };
}

/** Whether this event may be added. The refusal says what is there instead. */
export function checkEvent(events: readonly PracticeEvent[], next: PracticeEvent, options: { today: string; again?: boolean }): void {
  if (next.day > options.today) throw new MoneyInputError(`${next.day} is in the future; an order is booked on the day it happens`);
  if (next.type === 'open') { if (events.length) throw new MoneyInputError('there is a practice account already; "start_over" closes it and keeps its list as a file'); return; }
  const s = replay(events);
  if (next.day < s.lastDay) throw new MoneyInputError(`the last entry is of ${s.lastDay}; an earlier day cannot be added afterwards, or a trade could be written with knowledge of what came later`);
  if (next.type === 'price') return;
  if (!options.again && events.some((e) => (e.type === 'buy' || e.type === 'sell') && e.type === next.type && same(e.name, next.name) && e.pieces === next.pieces && e.price === next.price && Math.abs(Date.parse(next.at) - Date.parse(e.at)) < 10 * 60_000)) {
    throw new MoneyInputError('ALREADY BOOKED: the same order was written a moment ago and stands once. Only when the person wants it a second time: again = true');
  }
  const held = s.positions.find((p) => same(p.name, next.name));
  if (next.type === 'buy') {
    const cost = next.pieces * next.price * (1 + s.opened.costPercent / 100) + s.opened.fee;
    if (cost > s.cash + 0.005) throw new MoneyInputError(`this costs ${cost.toFixed(2)} with fees, and ${s.cash.toFixed(2)} is there`);
    if (held && held.kind !== next.kind) throw new MoneyInputError(`${held.name} is kept as ${held.kind} in this account`);
    if (next.stop !== undefined && next.stop >= next.price) throw new MoneyInputError('the stop must lie below the purchase price');
    if (next.target !== undefined && next.target <= next.price) throw new MoneyInputError('the target must lie above the purchase price');
    return;
  }
  if (!held) throw new MoneyInputError(`${next.name} is not in the account${s.positions.length ? `; there are ${s.positions.map((p) => p.name).join(', ')}` : ', which holds nothing'}`);
  if (next.pieces > held.pieces + 1e-9) throw new MoneyInputError(`only ${held.pieces} of ${held.name} are there; selling what one does not own is not part of the practice account`);
}
