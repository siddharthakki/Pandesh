import { describe, expect, it } from 'vitest';
import { percentNote, percentRepairPrompt, percentsBetter, wrongPercents } from '../runtime/percentCheck';
import { paybackNote, wrongPaybacks } from '../runtime/paybackCheck';
import { figuresFromMemory, lookedAround, supposedIn } from '../runtime/supposed';

describe('a percentage is worked out from the figures beside it', () => {
  const dryer = 'An older dryer uses ~3.4 kWh per full load; a modern heat pump one ~1.75 kWh [S1.3]. That\'s roughly a 75% cut. A new one costs 600 EUR.';
  it('finds the two of the everyday trial', () => {
    const [w] = wrongPercents(dryer); expect(w.said).toBe('75%'); expect(w.pairs).toHaveLength(1); expect(Math.round(w.pairs[0].percent)).toBe(49);
    expect(percentNote([w])).toBe('**Checked by Pandesh — percentage:** from 3.4 to 1.75 is 49% less, not 75%.');
    expect(wrongPercents('February took **655 kWh**: 245 kWh more than January and ~60% more than the April to August baseline of ~215–240 kWh.')).toHaveLength(1);
    expect(wrongPercents('Der alte braucht 400 kWh, der neue 100 kWh. Das sind rund 50 % weniger.')[0].pairs[0].percent).toBe(75);
  });
  it('is silent when it fits, roughly where it says so', () => {
    for (const ok of ['It uses 3.4 kWh, the new one 1.75 kWh. That is about 50% less.', 'The price rose from 118.00 EUR to 164.00 EUR, 39% more.', 'It dropped by 20%, from 50 km to 40 km.', 'Von 1.200 € auf 900 €: 25 % weniger.', 'Rent went up 10% from €1,000 to €1,100.']) expect(wrongPercents(ok), ok).toEqual([]);
  });
  it('is silent where the percentage is about something else', () => {
    for (const ok of ['Savings interest is taxed (roughly 25 % plus solidarity tax on amounts above the allowance of €1,000, or €2,000 for couples).', '15% tip on €86.40 is €12.96, €99.36 in all.', 'The loan is 12,000 EUR at 5.4% a year.', 'It is 30% cheaper.', '| 10 EUR | 20 EUR | 30% more |', 'Your 2.5 % savings become 1.9 EUR or 2.1 EUR.']) expect(wrongPercents(ok), ok).toEqual([]);
    expect(wrongPercents(dryer, 'the seller says 75%')).toEqual([]);
  });
  it('a rewrite counts only when it is right and lost nothing', () => {
    const wrong = wrongPercents(dryer); const good = dryer.replace('75%', '49%'); expect(percentRepairPrompt(dryer, wrong)).toContain('from 3.4 to 1.75 (kwh) is 49% less');
    expect(percentsBetter(dryer, good, wrong, wrongPercents(good))).toBe(true);
    for (const bad of [dryer, good.replace('600', '700'), good.replace(' A new one costs 600 EUR.', ''), dryer.replace('75%', '40%')]) expect(percentsBetter(dryer, bad, wrong, wrongPercents(bad)), bad).toBe(false);
  });
  it('a very long text takes no time', () => { const from = Date.now(); for (const s of ['1 '.repeat(40_000), '5% '.repeat(30_000), 'x'.repeat(200_000), 'cut '.repeat(40_000)]) wrongPercents(s); expect(Date.now() - from).toBeLessThan(3_000); });
});

describe('the time until something has paid for itself', () => {
  const led = 'The LED saves about **55.8 kWh/year ≈ €20.83/year**.\nIf the LED costs, say, €2 more, it pays for itself in about **12 days** of that usage.';
  it('is the price divided by the saving', () => {
    const [w] = wrongPaybacks(led); expect(w.right).toBe('35 days'); expect(paybackNote([w])).toBe('**Checked by Pandesh — payback:** 2 at a saving of 20.83 a year is 35 days, not 12 days.');
    expect(wrongPaybacks(led.replace('12 days', '5 weeks'))).toEqual([]); expect(wrongPaybacks('It saves 80 €/year, so a 500 € fridge pays for itself in ~6 years.')).toEqual([]);
    expect(wrongPaybacks('Er spart 90 € im Jahr. Bei 600 € Aufpreis rechnet sich das nach 3–5 Jahren.')[0].right).toBe('6.7 years');
  });
  it('is silent without both figures', () => {
    for (const a of ['A heat pump pays for itself in 10 years.', 'It costs 500 €, and pays for itself in 6 years.', 'It saves 80 € a year.', 'You pay back 266 € a month for 4 years.']) expect(wrongPaybacks(a), a).toEqual([]);
  });
});

describe('a reason is looked for before one is supposed', () => {
  const reply = 'The price was the same all year.\nLikely culprits for the spike: a cold month, or guests.';
  it('knows a supposition from a finding, a question and a view that was asked for', () => {
    expect(supposedIn('why was feb so bad', reply)).toMatch(/^Likely culprits/); expect(supposedIn('warum war februar so teuer?', 'Wahrscheinlich war es kalt.')).toMatch(/Wahrscheinlich/);
    expect(supposedIn('why was feb so bad', 'Your notes say that the heater ran all month.')).toBeNull(); expect(supposedIn('why was feb so bad', 'It was the heater. Could it be on again?')).toBeNull();
    expect(supposedIn('how much was feb', reply)).toBeNull(); expect(supposedIn('how much was feb', 'I assume you mean 2026: 229.25 EUR.')).toMatch(/assume/);
    expect(supposedIn('any ideas why feb was so bad', reply)).toBeNull();
  });
  it('"it does not say why" is a reason to look around', () => {
    for (const a of ["The file doesn't give a cause.", 'Your note only records that it happened, not why.', 'In der Datei steht dazu nichts.', 'Es ist kein Grund vermerkt.']) expect(supposedIn('warum / why was the internet down in march?', a), a).not.toBeNull();
    expect(supposedIn('why was the internet down in march?', 'Your letter from the provider says that a digger cut the cable.')).toBeNull();
  });
  it('prices and consumption out of memory are looked up', () => {
    const a = 'About 90% of the power heats the pan, 65% with ceramic. At 0.35 EUR/kWh that is 74 EUR a year.'; const q = 'is an induction hob really cheaper to run than a ceramic one';
    expect(figuresFromMemory(q, a, [{ tool: 'calculate' }])).toBe(true); expect(figuresFromMemory(q, a, [{ tool: 'web_research' }])).toBe(false);
    expect(figuresFromMemory('why does induction not work with copper pans', a, [])).toBe(false); expect(figuresFromMemory(q, 'Yes, it is.', [])).toBe(false);
    expect(figuresFromMemory('how much does that cost per day, all in?', 'That is 120 EUR a day: 60 EUR hotel, 40 EUR food, 20 EUR trains.', [], 'Hotel 60 EUR a night, food 40 EUR.')).toBe(false);
    expect(figuresFromMemory('is 12 months at 20 EUR cheaper than 200 EUR at once', 'It is 240 EUR against 200 EUR, 40 EUR more.', [])).toBe(false);
  });
  it('one file read again is no look around', () => {
    const read = (filePath: string) => ({ tool: 'read_file', args: { filePath } });
    expect([lookedAround([]), lookedAround([read('a.csv'), { tool: 'calculate' }]), lookedAround([read('a.csv'), read('notes.txt')]), lookedAround([{ tool: 'search_content' }])]).toEqual([false, false, true, true]);
  });
});
