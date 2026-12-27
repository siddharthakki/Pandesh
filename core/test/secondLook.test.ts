import { describe, expect, it } from 'vitest';
import { coveredByRecord, recordLines, sentencesThatStand } from '../runtime/secondLook';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';

const done = (tool: string, args: object, text = 'ok') => ({ tool, status: 'completed', args, result: { content: [{ type: 'text', text }] } });
const calls = [done('search_content', { pattern: 'roof' }), done('write_file', { filePath: 'dach.md' }, 'Created dach.md'), { tool: 'move_file', status: 'failed', args: { from: 'a' }, result: { isError: true } }] as never;
/** An engine that answers with these words and keeps what it was asked. */
const model = (word: string | null, asked: string[] = []) => ({ baseUrl: 'http://127.0.0.1:9', model: 'm', fetchImpl: (async (u: string, o?: { body?: string }) => { if (String(u).endsWith('/api/ps')) return new Response(JSON.stringify({ models: word === null ? [] : [{ name: 'm', context_length: 4096 }] })); asked.push(String(o?.body)); return new Response(JSON.stringify({ message: { content: word } })); }) as never });

describe('a second look before a sentence is taken back', () => {
  it('gives back only on a clear word; silence and a muddle leave the rule', async () => {
    expect(await coveredByRecord(model('COVERED'), calls, 'x')).toBe(true); for (const w of ['EXTRA', 'COVERED or EXTRA', '', 'yes', null]) expect(await coveredByRecord(model(w), calls, 'x'), String(w)).toBe(false);
  });
  it('is not asked when nothing was done in the turn', async () => {
    const asked: string[] = []; const m = model('COVERED', asked);
    expect(await coveredByRecord(m, [] as never, 'I saved it.')).toBe(false); expect(await coveredByRecord(m, [done('read_file', { filePath: 'a' })] as never, 'I saved it.')).toBe(false); expect(await coveredByRecord(m, [{ tool: 'write_file', status: 'failed', args: {} }] as never, 'I saved it.')).toBe(false); expect(asked).toEqual([]);
  });
  it('the record says what was done, what only looked and what failed', () => {
    const [look, wrote, moved] = recordLines(calls); expect(look).toContain('only looked, nothing was changed'); expect(wrote).toContain('write_file (dach.md): done. Created dach.md'); expect(moved).toContain('nothing was done');
  });
  it('asks about each sentence once, and not about a reply with many of them', async () => {
    const seen: string[] = []; const look = async (s: string) => { seen.push(s); if (s === 'boom') throw new Error('x'); return s === 'a'; };
    expect([...await sentencesThatStand(look, ['a', 'a', 'b', 'boom'])]).toEqual(['a']); expect(seen).toEqual(['a', 'b', 'boom']); expect((await sentencesThatStand(look, ['1', '2', '3', '4', '5', '6', 'a'])).size).toBe(0);
  });
  it('never gives back a file that is not there, or a mail nobody sent', () => {
    for (const [said, options] of [['I have created report.pdf.', { fileExists: () => false }], ['I have sent the email to Anna.', {}]] as const) { const doubted: string[] = []; const r = withholdUnsupportedActionClaims(said, [], { ...options, doubted, stands: said.includes('email') ? undefined : new Set([said]) }); expect(r.withheld, said).toHaveLength(1); expect(doubted, said).toEqual([]); }
    const doubted: string[] = []; expect(withholdUnsupportedActionClaims('I have updated the file.', ['calculate'], { doubted }).withheld).toHaveLength(1); expect(doubted).toEqual(['I have updated the file.']); expect(withholdUnsupportedActionClaims('I have updated the file.', ['calculate'], { stands: new Set(doubted) }).withheld).toEqual([]);
  });
});
