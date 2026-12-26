import { describe, expect, it } from 'vitest';
import { forSpeech, normalizeForSpeech, stripForSpeech } from '../renderer-v2/src/speechText';
import { speechChunks } from '../renderer-v2/src/speechChunks';

describe('Build 291 speech text: written words as they are said', () => {
  it('never reads links, code, markdown or emoji aloud', () => {
    const out = forSpeech('## Result\n**Done** ✅ See [the docs](https://example.com/a/b) or https://www.github.com/x/y?z=1 and run `npm test`.\n```ts\nconst a = 1;\n```');
    expect(out).not.toMatch(/https?:|\*\*|```|`|✅|#/);
    expect(out).toContain('the docs');
    expect(out).toContain('github.com');
    expect(out).toContain('npm test');
    expect(out).toContain('(code block)');
  });

  it('speaks money in the currency it is written in', () => {
    expect(normalizeForSpeech('€124.50')).toBe('124 euros 50 cents');
    expect(normalizeForSpeech('$1')).toBe('1 dollar');
    expect(normalizeForSpeech('£3.05')).toBe('3 pounds 5 pence');
    expect(normalizeForSpeech('₹1,200')).toBe('1200 rupees');
    expect(normalizeForSpeech('Rs. 500')).toBe('500 rupees');
    expect(normalizeForSpeech('$3.5 million')).toBe('3.5 million dollars');
    expect(normalizeForSpeech('₹5 lakh')).toBe('5 lakh rupees');
    expect(normalizeForSpeech('12.50 EUR')).toBe('12 euros 50 cents');
  });

  it('speaks dates, percentages, ranges, units and abbreviations', () => {
    expect(normalizeForSpeech('due 2027-01-15')).toBe('due 15 January 2027');
    expect(normalizeForSpeech('at 2026-12-06T14:30:00Z')).toBe('at 6 December 2026 at 14:30');
    expect(normalizeForSpeech('3.2%')).toBe('3.2 percent');
    expect(normalizeForSpeech('5-10 minutes')).toBe('5 to 10 minutes');
    expect(normalizeForSpeech('call +49 151-234-5678')).toBe('call +49 151-234-5678');
    expect(normalizeForSpeech('19.3 GB free')).toBe('19.3 gigabytes free');
    expect(normalizeForSpeech('e.g. Gmail, i.e. mail')).toBe('for example, Gmail, that is, mail');
    expect(normalizeForSpeech('Dr. Rao vs. Mr. Iyer')).toBe('Doctor Rao versus Mister Eyer');
    expect(normalizeForSpeech('15 Jan')).toBe('15 January');
    expect(normalizeForSpeech('1920x1080')).toBe('1920 by 1080');
  });

  it('respells only the names Kokoro was checked to get wrong', () => {
    expect(normalizeForSpeech('the Diwali puja at Ganesh Mandir, gulab jamun')).toBe('the Diwali pooja at Ganesh Mandir, goolaab jaamun');
    expect(normalizeForSpeech('Pandesh in Würzburg')).toBe('Pandesh in Wurtsburg');
  });

  it('keeps every fact: numbers stay the same numbers', () => {
    const text = 'Revenue €1,234,567.89 on 2026-12-06, up 8%.';
    const out = forSpeech(text);
    expect(out).toContain('1234567 euros 89 cents');
    expect(out).toContain('6 December 2026');
    expect(out).toContain('8 percent');
  });

  it('does not spell out codes, and keeps words, dates, prices and short numbers', () => {
    expect(forSpeech('Open ticket-8f3a91c2d4e5.pdf now.')).toBe('Open now.');
    expect(forSpeech('Offer anzeige/3607205610 is the best one.')).toBe('Offer is the best one.');
    expect(forSpeech('Task rtask_4c1e09ab77d2 is done.')).toBe('Task is done.');
    for (const keep of ['Order 778812', 'on 24/12/2026', 'model Qwen3.8 27B', 'at 14:30', 'call +49 151-234-5678', 'a well-known 24-hour shop', 'Build 370', 'report-2026.pdf']) expect(forSpeech(keep), keep).toBe(keep);
    expect(forSpeech('due 2027-01-15')).toBe('due 15 January 2027');
  });

  it('strips a Windows path to the file name', () => {
    expect(stripForSpeech('Saved to C:\\Users\\me\\Reports\\q4.xlsx.')).toBe('Saved to  q4.xlsx .');
    expect(forSpeech('Saved to C:\\Users\\me\\Reports\\q4.xlsx.')).toBe('Saved to q4.xlsx.');
  });
});

describe('Build 291 sentence cutting', () => {
  it('a decimal point or a version number does not end a sentence', () => {
    const chunks = speechChunks('Costs are up 3.2% this quarter. Kokoro v1.0 is installed.');
    expect(chunks.join(' | ')).not.toMatch(/3\.\s*\|/);
    expect(chunks.join(' ')).toContain('3.2 percent');
    expect(chunks.join(' ')).toContain('v1.0');
  });

  it('an abbreviation does not end a sentence', () => {
    const chunks = speechChunks('Use a short one, e.g. this. Then stop.');
    expect(chunks.join(' ')).toContain('for example, this.');
  });

  it('the first spoken piece stays short so audio starts quickly', () => {
    const chunks = speechChunks('Here is where things stand. The image service is running again, and your two pictures are finished. The video is still rendering.');
    expect(chunks[0]).toBe('Here is where things stand.');
  });
});
