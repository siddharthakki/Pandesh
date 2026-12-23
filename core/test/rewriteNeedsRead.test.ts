/** A whole rewrite of a file that exists needs its present content to have been seen in this conversation; nothing is lost unseen. */
import { afterEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, sequence, type PiHarness, type ScriptStep } from './support/piHarness';

let h: PiHarness;
afterEach(async () => { await h?.close(); });

const REQUEST = 'Update notes.md so that it lists three points.';
const OLD = 'point one\nthe line of somebody else\n';
const NEW = 'point one\npoint two\npoint three\n';
const read: ScriptStep = { tool: { name: 'read_file', args: { filePath: 'notes.md' } } };
const rewrite = (content = NEW): ScriptStep => ({ tool: { name: 'write_file', args: { filePath: 'notes.md', content } } });
const file = () => path.join(h.workspace, 'notes.md');
const now = () => fs.readFileSync(file(), 'utf8');
const results = (t: { modelCalls: Array<{ messages: Array<{ role: string; content: unknown }> }> }) => t.modelCalls.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
const start = async (steps: ScriptStep[], text = OLD) => { h = await createPiHarness({ files: { 'notes.md': text }, script: sequence(steps, { text: 'notes.md has been handled.' }) }); };

describe('a whole rewrite of an existing file', () => {
  it('not read: nothing is written, the model gets the text, and then it may write', async () => {
    let between = '';
    await start([rewrite(), () => { between = now(); return rewrite() as never; }]);
    const t = await h.run(REQUEST);
    expect(between).toBe(OLD);
    expect(results(t)[0]).toMatch(/^NOT WRITTEN YET/);
    expect(results(t)[0]).toContain('the line of somebody else');
    expect(results(t)[0]).toMatch(/find and replace/);
    expect(now()).toBe(NEW);
  });

  it('read in full: it is written at once', async () => {
    await start([read, rewrite()]);
    const t = await h.run(REQUEST);
    expect(results(t).join()).not.toContain('NOT WRITTEN');
    expect(now()).toBe(NEW);
  });

  it('changed by somebody after it was read: the change is not lost unseen', async () => {
    let between = '';
    await start([read, () => { fs.appendFileSync(file(), 'added meanwhile\n'); return rewrite() as never; }, () => { between = now(); return { text: 'It changed.' }; }]);
    const t = await h.run(REQUEST);
    expect(between).toBe(`${OLD}added meanwhile\n`);
    expect(results(t)[1]).toContain('added meanwhile');
  });

  it('only a part of a long file was read: the rest is not replaced', async () => {
    const long = Array.from({ length: 3_000 }, (_, i) => `line ${i + 1} of the long notes`).join('\n');
    await start([read, rewrite(), rewrite()], long);
    const t = await h.run(REQUEST);
    expect(now()).toBe(long);
    expect(results(t)[1]).toMatch(/startLine=\d+/);
  });

  it('read in an earlier turn of the conversation and unchanged since: that counts', async () => {
    await start([read, { text: 'It has two lines.' }, rewrite()]);
    const first = h.start('What is in notes.md?');
    await first.running;
    const t = await h.run(REQUEST, { conversationId: first.conversationId });
    expect(results(t).join()).not.toContain('NOT WRITTEN');
    expect(now()).toBe(NEW);
  });

  it('files this turn made, and files it has just rewritten, are free', async () => {
    h = await createPiHarness({
      script: sequence([
        { tool: { name: 'write_file', args: { filePath: 'notes.md', content: OLD } } }, rewrite('a\n'), rewrite(NEW),
      ], { text: 'notes.md is written.' }),
    });
    const t = await h.run('Write notes.md with three points.');
    expect(results(t).join()).not.toContain('NOT WRITTEN');
    expect(now()).toBe(NEW);
  });

  it('a find and replace needs no read', async () => {
    await start([{ tool: { name: 'write_file', args: { filePath: 'notes.md', find: 'point one', replace: 'point 1' } } }]);
    await h.run(REQUEST);
    expect(now()).toBe(OLD.replace('point one', 'point 1'));
  });

  it('a file the person attached to this conversation was seen: its text stood in the prompt', async () => {
    await start([{ text: 'I see it.' }, rewrite()]);
    const first = h.start('Here are my notes.');
    await first.running;
    const at = new Date().toISOString();
    const message = h.db.get<{ id: string }>("SELECT id FROM conversation_messages WHERE conversationId = ? AND role = 'user'", [first.conversationId])!.id;
    const columns = h.db.all<{ name: string; notnull: number; dflt_value: unknown }>('PRAGMA table_info(attachments)');
    const row: Record<string, unknown> = {
      id: 'attm_1', conversationId: first.conversationId, originalName: 'notes.md', kind: 'text', declaredMimeType: 'text/markdown', detectedMimeType: 'text/markdown', byteSize: OLD.length,
      sha256: crypto.createHash('sha256').update(OLD).digest('hex'), status: 'ready', createdAt: at, updatedAt: at, readyAt: at, revision: 1, createdBy: 'user', storageRelativePath: 'x',
    };
    const used = columns.filter((c) => c.name in row || (c.notnull && c.dflt_value === null));
    h.db.run(`INSERT INTO attachments (${used.map((c) => c.name).join(',')}) VALUES (${used.map(() => '?').join(',')})`, used.map((c) => (row[c.name] ?? '') as string));
    h.db.run('INSERT INTO message_attachments (messageId, attachmentId, ordinal) VALUES (?, ?, 0)', [message, 'attm_1']);
    const t = await h.run(REQUEST, { conversationId: first.conversationId });
    expect(results(t).join()).not.toContain('NOT WRITTEN');
    expect(now()).toBe(NEW);
  });
});
