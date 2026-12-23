/** An edit of every exact place, an edit that is there already, and hints that name only what this engine has. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, sequence, type PiHarness, type ScriptStep } from './support/piHarness';
import { reconcileFileWrite } from '../runtime/replayGuard';

let h: PiHarness;
afterEach(async () => { await h?.close(); });

const PRICES = 'soup 5 EUR\r\nbread 5 EUR\r\nTotal: 10 Euro\r\n';
async function edit(args: Record<string, unknown>, text = PRICES) {
  const step: ScriptStep = { tool: { name: 'write_file', args: { filePath: 'prices.txt', ...args } } };
  h = await createPiHarness({ files: { 'prices.txt': text }, script: sequence([step], { text: 'Handled.' }) });
  const t = await h.run('Change the currency in prices.txt.');
  const cards = h.db.all<{ s: string }>('SELECT COALESCE(summary, \'\') AS s FROM approvals').map((r) => r.s).join('\n');
  const events = h.db.all<{ m: string }>('SELECT metadata AS m FROM runtime_events').map((r) => r.m).join('\n');
  return { result: String(t.modelCalls[1].messages.filter((m) => m.role === 'tool').at(-1)?.content), text: fs.readFileSync(path.join(h.workspace, 'prices.txt'), 'utf8'), cards: `${cards}\n${events}`, tools: t.modelCalls[0].toolDefs };
}

describe('write_file with replaceAll', () => {
  it('changes every exact place, and the card and the result say how many', async () => {
    const r = await edit({ find: 'EUR', replace: '€', replaceAll: true });
    expect(r.text).toBe('soup 5 €\r\nbread 5 €\r\nTotal: 10 Euro\r\n');
    expect(r.result).toMatch(/2 places/);
    expect(r.cards).toMatch(/2 places/);
    expect(JSON.stringify(r.tools)).toContain('replaceAll');
  });

  it('only exact places: text that is quoted differently is not changed everywhere', async () => {
    const r = await edit({ find: '"a"', replace: '"b"', replaceAll: true }, '„a“ and „a“\n');
    expect(r.text).toBe('„a“ and „a“\n');
    expect(r.result).toMatch(/^NOT WRITTEN/);
  });

  it('without it two places are still refused, and the hint names replaceAll and no tool that is not there', async () => {
    const r = await edit({ find: 'EUR', replace: '€' });
    expect(r.text).toBe(PRICES);
    expect(r.result).toMatch(/occurs 2 times/);
    expect(r.result).toContain('replaceAll');
    expect(r.result).not.toContain('propose_file_change');
  });

  it('a resumed turn knows that such a change is still to do', async () => {
    h = await createPiHarness({ files: { 'prices.txt': PRICES } });
    expect(reconcileFileWrite({ filePath: 'prices.txt', find: 'EUR', replace: '€', replaceAll: true }, h.workspace)).toBe('differs');
  });
});

describe('an edit whose old text is gone', () => {
  it('says that it seems to be made already when the new text is there', async () => {
    const r = await edit({ find: 'Total: 10 EUR in all', replace: 'bread 5 EUR\nTotal: 10 Euro' });
    expect(r.result).toMatch(/seems to be made already/);
    expect(r.text).toBe(PRICES);
  });

  it('not for a short new text, and not when the new text is only a part of the old one', async () => {
    expect((await edit({ find: 'cake', replace: 'soup' })).result).not.toMatch(/already/);
    await h.close();
    expect((await edit({ find: 'bread 5 EUR\nTotal: 10 Euro!!', replace: 'bread 5 EUR\nTotal: 10 Euro' })).result).not.toMatch(/already/);
  });
});
