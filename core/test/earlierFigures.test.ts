import * as fs from 'node:fs'; import * as path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createPiHarness } from './support/piHarness';

let h: Awaited<ReturnType<typeof createPiHarness>> | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

it('what was computed a message before is no unverified value when it is saved; what nobody computed still is', async () => {
  let turn = 0;
  h = await createPiHarness({ files: { 'costs.csv': 'item,eur\ntent,40.25\nlamp,12.15' }, script: (c) => {
    const last = c.messages.at(-1) as { role?: string };
    if (turn === 1) return last.role === 'user' ? { tool: { name: 'calculate', args: { expression: '40.25 + 12.15' } } } : { text: 'Together 52.40.' };
    const content = turn === 2 ? '# Sum\n\nTogether 52.40 for tent and lamp.\n' : '# Sum\n\nTogether 77.35 for tent and lamp.\n';
    return last.role === 'user' ? { tool: { name: 'write_file', args: { filePath: turn === 2 ? 'sum.md' : 'other.md', content } } } : { text: 'It is saved.' };
  } } as never);
  h.answer = 'approve';
  turn = 1; await h.run('How much are tent and lamp together?');
  const conversationId = h.db.get<{ id: string }>('SELECT id FROM conversations ORDER BY createdAt DESC LIMIT 1')!.id;
  turn = 2; const right = await h.run('Save that as sum.md', { conversationId });
  expect(fs.existsSync(path.join(h.workspace, 'sum.md'))).toBe(true);
  expect(right.reply).not.toMatch(/unverified/);
  turn = 3; const wrong = await h.run('Save it once more as other.md', { conversationId });
  expect(wrong.reply).toMatch(/77\.35/); expect(wrong.reply).toMatch(/unverified/);
}, 60_000);
