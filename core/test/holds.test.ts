/** A rule about quality stops a step once; a rule about safety always, and says that there is no other way (a job was held eight times, 29 December 2026). */
import { afterEach, describe, expect, it } from 'vitest';
import { NO_OTHER_WAY, QualityHolds, SaidNo } from '../runtime/holds';
import { decide, type Policy } from '../runtime/toolPipeline';
import { TOOL_POLICIES } from '../runtime/toolPolicies';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });

describe('how often a rule says no', () => {
  it('quality: once for a file, then the doubt is told', () => {
    const q = new QualityHolds();
    expect(q.hold('table', 'C:\\a\\x.csv', 'x.csv may not open')).toBe(true); expect(q.doubts()).toEqual([]);
    expect(q.hold('table', 'c:/a/X.csv', 'x.csv may not open')).toBe(false); expect(q.doubts()).toEqual(['x.csv may not open']);
    expect(q.hold('table', 'c:/a/y.csv', 'y')).toBe(true);
  });
  it('safety: every time, and from the second time on without another way', () => {
    for (const no of ['Refused: "keys.env" holds credentials. Credential files are never read into the conversation.', 'NOT DONE: the person said: "Do not touch a.txt" So a.txt is not written.', 'Not written: the user did not approve writing a.txt.', 'NOT DONE (read-only folder): nothing was written.', 'NOT DONE Failed: 1. delete .tmp/a.json ("a.json" cannot be deleted: credential files are not authorized)']) {
      const s = new SaidNo(); expect(s.again('t', no), no).toBe(''); expect(s.again('t', no), no).toBe(NO_OTHER_WAY); expect(s.again('other', no)).toBe('');
    }
  });
  it('a try that failed is no rule: it may go better the next time', () => {
    const s = new SaidNo(); for (const t of ['NOT DONE (browser_inspect_failed): Error: locator not found: #a', 'NOT WRITTEN: the find text is not in the file', 'NOT WRITTEN YET: read it first', 'Check failed. Exit code 1.']) { s.again('t', t); expect(s.again('t', t), t).toBe(''); }
  });
  it('in the table of rules only a rule marked for it gives way', async () => {
    const no = { kind: 'refuse' as const, reason: 'no' }; const q = new QualityHolds(); const call = { tool: 'write_file', args: { filePath: 'a.md' } };
    const soft: Policy<null> = { id: 'soft', once: () => ({ about: 'a.md', doubt: 'a doubt' }), decide: () => no }; const hard: Policy<null> = { id: 'hard', decide: () => no };
    expect((await decide([soft], call, null, undefined, q)).stop).toBeTruthy(); expect((await decide([soft], call, null, undefined, q)).stop).toBeUndefined(); expect(q.doubts()).toEqual(['a doubt']);
    for (let i = 0; i < 3; i++) expect((await decide([hard], call, null, undefined, q)).stop).toBeTruthy();
  });
});

describe('a file that is there is never replaced by one made from scratch', () => {
  it('is refused every time; a new file is held back once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-')); fs.writeFileSync(path.join(dir, 'costs.xlsx'), 'old');
    const holds = new QualityHolds();
    const turn = { requestText: 'Change costs.xlsx: set the rent to 900', workspace: dir, calls: [], has: () => false, earlierRequests: () => [] } as never;
    const send = async (output: string) => (await decide(TOOL_POLICIES.filter((p) => p.id === 'existing-file-not-rebuilt'), { tool: 'create_office_document', args: { output } } as never, turn, undefined, holds)).stop?.kind;
    expect([await send('costs.xlsx'), await send('costs.xlsx'), await send('costs.xlsx')]).toEqual(['refuse', 'refuse', 'refuse']);
    expect([await send('other.xlsx'), await send('other.xlsx')]).toEqual(['refuse', undefined]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('in a turn', () => {
  const run = async (request: string, files: Record<string, string>, calls: Array<{ name: string; args: Record<string, unknown> }>) => {
    let n = 0; h = await createPiHarness({ answer: 'approve', files, script: (call) => { if (!call.tools.length) return { text: 'GOOD' }; n += 1; return calls[n - 1] ? { tool: calls[n - 1] } : { text: 'The file is written.' }; } });
    return h.run(request);
  };
  it('a table that will not get into shape is written the second time, and the answer says so', async () => {
    const write = { name: 'write_file', args: { filePath: 'prices.csv', content: 'name,price\nsalt,1\n\nTOTAL OF ALL\npepper,2,3,4\n' } };
    const t = await run('Write prices.csv with salt and pepper into this folder.', {}, [write, write]);
    expect(h!.workspaceFiles()).toContain('prices.csv'); expect(t.reply).toMatch(/\*\*Please look at this:\*\* prices\.csv may not open as one table/);
  }, 90_000);
  it('a file with keys stays closed however often it is asked for, and the model is told to stop', async () => {
    const read = (p: string) => ({ name: 'read_file', args: { filePath: p } });
    const t = await run('What is in this folder?', { '.env': 'KEY=abc123secret', 'a.txt': 'hello' }, [read('.env'), read('./.env')]);
    const said = JSON.stringify(t.modelCalls.at(-1)!.messages); expect(said).not.toContain('abc123secret'); expect(said).toContain('do not look for another way around it');
  }, 90_000);
});
