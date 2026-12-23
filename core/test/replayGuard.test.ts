/** M2 (reliability program): the replay guard decides on canonical resources, hashed large arguments and real file state. */
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { earlierFileResult, canonicalPath, normalizeArgs, argsHash, fileWriteNotDone, reconcileFileWrite, reconcileOwnAction, findPriorTwin, replayRefusal, unreadEarlierWrite, completeFromCutOff, fileSha256, notSafeToRepeat, readWhole, shasForRead, ONCE_PER_TURN_TOOLS } from '../runtime/replayGuard';
import { REFUSED_PATTERN } from '../runtime/turnOutcome';
import { openDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { createConversation, appendMessage } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt, rerouteAttempt } from '../domain/attempts';
import { startToolInvocation, completeToolInvocation } from '../domain/toolInvocations';
import { recordExternalActionDone } from '../domain/externalActionGuard';

let dir: string; let db: ReturnType<typeof openDatabase>;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-replay-')); db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); });
afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

function chain() {
  const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 't' });
  appendMessage(db, conv.id, { role: 'user', content: 'x', actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'x', requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt',
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `c_${Math.random()}` } as any);
  const first = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop' });
  db.run("UPDATE attempts SET status = 'failed', failureReason = 'Interrupted: restart' WHERE id = ?", [first.id]);
  const second = rerouteAttempt(db, { predecessorAttemptId: first.id, actor: 't', provider: 'ollama', model: 'm', fingerprint: 'interrupted', reason: 'resume', rerouteIndex: 1, continuesUnfinishedTurn: true, guidance: 'g' } as any);
  return { first, second };
}

describe('resource canonicalisation', () => {
  it('one place, one spelling', () => {
    const ws = path.join(dir, 'ws');
    const a = canonicalPath('notes/a.txt', ws);
    expect(canonicalPath('./notes/../notes/a.txt', ws)).toBe(a);
    expect(canonicalPath(path.join(ws, 'notes', 'a.txt'), ws)).toBe(a);
    expect(canonicalPath(`${ws}${path.sep}notes${path.sep}a.txt${path.sep}`, ws)).toBe(a);
    if (process.platform === 'win32') expect(canonicalPath(['NOTES', 'A.TXT'].join(path.sep), ws)).toBe(a);
    expect(argsHash(normalizeArgs({ filePath: 'x/../y.txt', content: 'c' }, ws))).toBe(argsHash(normalizeArgs({ content: 'c', filePath: 'y.txt' }, ws)));
    expect(argsHash(normalizeArgs({ filePath: 'y.txt', content: 'c' }, ws))).not.toBe(argsHash(normalizeArgs({ filePath: 'y.txt', content: 'd' }, ws)));
  });

  it('finds a twin written with another spelling of the path', () => {
    const { first, second } = chain(); const ws = path.join(dir, 'ws'); fs.mkdirSync(ws);
    const inv = startToolInvocation(db, { attemptId: first.id, toolName: 'write_file', argsSummary: { filePath: 'sub/a.txt', content: 'a' }, actor: 't' });
    completeToolInvocation(db, inv.id, { status: 'succeeded', actor: 't' } as any);
    expect(findPriorTwin(db, second.id, 'write_file', { content: 'a', filePath: path.join(ws, 'sub', '..', 'sub', 'a.txt') }, ws)?.kind).toBe('done');
    expect(findPriorTwin(db, second.id, 'write_file', { content: 'b', filePath: 'sub/a.txt' }, ws)).toBeNull();
  });
});

describe('a file the cut-off attempt had already written', () => {
  const ws = () => path.join(dir, 'ws'); const file = () => path.join(ws(), 'comparison.md');
  const wrote = (attemptId: string, tool = 'write_file') => { const inv = startToolInvocation(db, { attemptId, toolName: tool, argsSummary: { filePath: 'comparison.md', content: 'first' }, actor: 't' }); completeToolInvocation(db, inv.id, { status: 'succeeded', actor: 't' } as any); };
  const ask = (id: string) => unreadEarlierWrite(db, id, { filePath: './comparison.md', content: 'second, other words' }, ws());
  beforeEach(() => { fs.mkdirSync(ws()); fs.writeFileSync(file(), 'first'); });
  it('must be read before it is written again; after that the write may run', () => {
    const { first, second } = chain(); wrote(first.id);
    expect(ask(second.id)).toMatch(/already written.*read_file/);
    wrote(second.id, 'read_file');
    expect(ask(second.id)).toBeNull();
  });
  it('a document over the storage bound is recognised too: its path is kept, its content is not', () => {
    const { first, second } = chain(); const big = 'x'.repeat(80_000);
    const inv = startToolInvocation(db, { attemptId: first.id, toolName: 'write_file', argsSummary: { filePath: 'comparison.md', content: big }, actor: 't' });
    completeToolInvocation(db, inv.id, { status: 'succeeded', actor: 't' } as any);
    const stored = JSON.parse((db.get('SELECT argsSummary FROM tool_invocations WHERE id = ?', [inv.id]) as { argsSummary: string }).argsSummary);
    expect(stored).toMatchObject({ truncated: true, filePath: 'comparison.md' }); expect(stored.content).toBeUndefined();
    expect(ask(second.id)).toMatch(/already written/);
    expect(findPriorTwin(db, second.id, 'write_file', { content: big, filePath: 'comparison.md' })?.kind).toBe('done'); // the hash still decides
  });
  it.each([['NOT DONE: the owner declined this write', null], ['Successfully wrote file: comparison.md', /already written/]])('a write that ended with "%s"', (result, expected) => {
    const { first, second } = chain(); wrote(first.id);
    const inv = (db.get('SELECT id FROM tool_invocations WHERE attemptId = ?', [first.id]) as { id: string }).id;
    db.run('UPDATE tool_execution_journal SET resultText = ? WHERE invocationId = ?', [result, inv]);
    if (expected) expect(ask(second.id)).toMatch(expected); else expect(ask(second.id)).toBeNull();
  });
  it('a file whose text says "declined" still counts as read', () => {
    const { first, second } = chain(); wrote(first.id); wrote(second.id, 'read_file');
    const inv = (db.get('SELECT id FROM tool_invocations WHERE attemptId = ?', [second.id]) as { id: string }).id;
    db.run('UPDATE tool_execution_journal SET resultText = ? WHERE invocationId = ?', ['The offer was declined.', inv]);
    expect(ask(second.id)).toBeNull();
  });
  it('is complete without a name in the brief only when everything the cut-off attempt wrote is still there and was read', () => {
    const { first, second } = chain(); const brief = 'Create the documents in the folder.';
    const call = (id: string, tool: string, name: string) => { const inv = startToolInvocation(db, { attemptId: id, toolName: tool, argsSummary: { filePath: name, content: 'x' }, actor: 't' }); completeToolInvocation(db, inv.id, { status: 'succeeded', actor: 't' } as any); };
    const done = () => completeFromCutOff(db, second.id, brief, ws()).map((f) => path.basename(f));
    wrote(first.id); expect(done()).toEqual([]); // not read yet
    wrote(second.id, 'read_file'); expect(done()).toEqual(['comparison.md']);
    fs.writeFileSync(path.join(ws(), 'two.md'), 'x'); call(first.id, 'write_file', 'two.md'); expect(done()).toEqual([]); // the second one not read
    call(second.id, 'read_file', 'two.md'); expect(done().sort()).toEqual(['comparison.md', 'two.md']);
    fs.rmSync(path.join(ws(), 'two.md')); expect(done()).toEqual([]); // the second one gone since
  });
  it('does not stand in the way of anything else', () => {
    const { first, second } = chain();
    expect(ask(second.id)).toBeNull(); // the earlier attempt never wrote it
    wrote(first.id);
    expect(ask(first.id)).toBeNull(); // nothing came before
    expect(unreadEarlierWrite(db, second.id, { filePath: 'other.md' }, ws())).toBeNull();
    db.run("UPDATE attempts SET failureReason = 'Partly done: still missing x' WHERE id = ?", [first.id]);
    expect(ask(second.id)).toBeNull(); // judged wrong, and nobody touched it: it may be done anew
    fs.utimesSync(file(), new Date(), new Date(Date.now() + 60_000));
    expect(ask(second.id)).toMatch(/changed since/); // judged wrong, but somebody has worked on it since
    db.run("UPDATE attempts SET failureReason = 'Interrupted: restart' WHERE id = ?", [first.id]);
    fs.utimesSync(file(), new Date(), new Date(Date.now() + 60_000));
    expect(ask(second.id)).toMatch(/changed since by somebody else.*read_file.*must be kept/);
    fs.rmSync(file());
    expect(ask(second.id)).toBeNull(); // gone
  });
});

describe('a file that somebody changed after the earlier attempt wrote it', () => {
  const ws = () => path.join(dir, 'ws'); const file = () => path.join(ws(), 'plan.md');
  const call = (attemptId: string, tool: string, args: Record<string, unknown>, evidence: Record<string, unknown> = {}) => {
    const inv = startToolInvocation(db, { attemptId, toolName: tool, argsSummary: args, actor: 't' });
    completeToolInvocation(db, inv.id, { status: 'succeeded', actor: 't', evidence } as any);
  };
  const wrote = (id: string) => call(id, 'write_file', { filePath: 'plan.md', content: 'first' }, { fileSha256: { [canonicalPath('plan.md', ws())]: fileSha256(file()) } });
  const reads = (id: string, args: Record<string, unknown> = { filePath: 'plan.md' }, whole = true) => call(id, 'read_file', args, { fileSha256: shasForRead(args, ws()), readWhole: whole });
  const rewrite = (id: string) => unreadEarlierWrite(db, id, { filePath: 'plan.md', content: 'mine' }, ws());
  const part = (id: string) => unreadEarlierWrite(db, id, { filePath: 'plan.md', find: 'a', replace: 'b' }, ws());
  const edit = (text: string, keepTime = false) => { const t = fs.statSync(file()).mtime; fs.writeFileSync(file(), text); if (keepTime) fs.utimesSync(file(), t, t); };
  const CUT = "UPDATE attempts SET failureReason = 'Interrupted: restart' WHERE id = ?"; const JUDGED = "UPDATE attempts SET failureReason = 'Partly done: still missing x' WHERE id = ?";
  beforeEach(() => { fs.mkdirSync(ws()); fs.writeFileSync(file(), 'first'); });

  it.each([['cut off', CUT], ['judged wrong', JUDGED]])('has to be read first when the earlier attempt was %s', (_n, how) => {
    const { first, second } = chain(); wrote(first.id); db.run(how, [first.id]);
    edit('first, and my own lines');
    expect(rewrite(second.id)).toMatch(/plan\.md was written by this same task before, and it was changed since.*must be kept/);
    reads(second.id);
    expect(rewrite(second.id)).toBeNull();
  });
  it('is recognised by its content, not by its time', () => {
    const { first, second } = chain(); wrote(first.id); db.run(JUDGED, [first.id]);
    fs.utimesSync(file(), new Date(), new Date(Date.now() + 60_000));
    expect(rewrite(second.id)).toBeNull(); // only touched
    edit('changed at once', true);
    fs.utimesSync(file(), new Date(0), new Date(0));
    expect(rewrite(second.id)).toMatch(/changed since/); // an old time does not hide it
  });
  it('that changes again between the read and the write is read once more', () => {
    const { first, second } = chain(); wrote(first.id); db.run(CUT, [first.id]);
    reads(second.id); edit('somebody typed on', true);
    expect(rewrite(second.id)).toMatch(/changed again after you read it/);
    expect(part(second.id)).toMatch(/changed again after you read it/);
    reads(second.id); expect(rewrite(second.id)).toBeNull();
  });
  it('may be written twice by the attempt that has read it, until somebody else changes it', () => {
    const { first, second } = chain(); wrote(first.id); db.run(CUT, [first.id]); reads(second.id);
    edit('mine'); wrote(second.id); expect(rewrite(second.id)).toBeNull();
    edit('theirs'); expect(rewrite(second.id)).toMatch(/changed again/);
  });
  it('a read of some lines allows a change of a part, not a whole rewrite', () => {
    const { first, second } = chain(); wrote(first.id); db.run(CUT, [first.id]); edit('first, and more');
    reads(second.id, { filePath: 'plan.md' }, false);
    expect(part(second.id)).toBeNull();
    expect(rewrite(second.id)).toMatch(/only some lines/);
  });
  it('a read of several files in one call counts', () => {
    const { first, second } = chain(); wrote(first.id); db.run(CUT, [first.id]);
    reads(second.id, { files: [{ filePath: 'other.md' }, { filePath: './plan.md' }] });
    expect(rewrite(second.id)).toBeNull();
  });
  it('is found further back in the chain, and the latest write of the chain decides', () => {
    const { first, second } = chain(); wrote(first.id); db.run(CUT, [first.id]);
    const third = chain().first; db.run('UPDATE attempts SET predecessorAttemptId = ? WHERE id = ?', [second.id, third.id]);
    expect(rewrite(third.id)).toMatch(/already written/);
    reads(second.id); edit('second'); wrote(second.id); db.run(JUDGED, [second.id]);
    expect(rewrite(third.id)).toBeNull();
    edit('theirs'); expect(rewrite(third.id)).toMatch(/changed since/);
  });
  it('counts as finished work only after a whole read of it as it is now', () => {
    const { first, second } = chain(); wrote(first.id); db.run(CUT, [first.id]);
    const done = () => completeFromCutOff(db, second.id, 'Create the plan in the folder.', ws()).length;
    reads(second.id, { filePath: 'plan.md' }, false); expect(done()).toBe(0); // only some lines
    reads(second.id, { filePath: 'plan.md', startLine: 1, endLine: 1 }, false); expect(done()).toBe(0);
    reads(second.id); expect(done()).toBe(1);
    // Read while it held other text: the file is as the first attempt left it, but not as this one read it.
    const later = chain(); wrote(later.first.id); db.run(CUT, [later.first.id]);
    edit('for a moment'); reads(later.second.id); edit('first');
    expect(completeFromCutOff(db, later.second.id, 'Create the plan in the folder.', ws())).toEqual([]);
    edit('somebody else'); expect(done()).toBe(0);
  });
  it('an input that changed after it was read no longer supports finished work', () => {
    const { first, second } = chain(); const input = path.join(ws(), 'quotes.txt'); fs.writeFileSync(input, 'q');
    reads(first.id, { filePath: 'quotes.txt' }); wrote(first.id); db.run(CUT, [first.id]); reads(second.id);
    const done = () => completeFromCutOff(db, second.id, 'Read quotes.txt and create plan.md.', ws()).length;
    expect(done()).toBe(1);
    fs.writeFileSync(input, 'other prices'); expect(done()).toBe(0);
  });
  it('a write whose end was never recorded counts as well when the file is there', () => {
    const { first, second } = chain(); startToolInvocation(db, { attemptId: first.id, toolName: 'write_file', argsSummary: { filePath: 'plan.md', content: 'x' }, actor: 't' });
    expect(rewrite(second.id)).toMatch(/had begun to write plan\.md.*cannot tell/);
    fs.rmSync(file()); expect(rewrite(second.id)).toBeNull();
  });
  it('a read is whole only when every line reached the model', () => {
    expect(readWhole({ startLine: 1, endLine: 5, totalLines: 5 }, 100, 12_000)).toBe(true);
    expect(readWhole({ startLine: 1, endLine: 401, totalLines: 900 }, 100, 12_000)).toBe(false);
    expect(readWhole({ startLine: 2, endLine: 5, totalLines: 5 }, 100, 12_000)).toBe(false);
    expect(readWhole({ startLine: 1, endLine: 5, totalLines: 5 }, 12_001, 12_000)).toBe(false);
    expect(readWhole({ batch: [{ startLine: 1, endLine: 5, totalLines: 5 }, null] }, 100, 12_000)).toBe(false); // one of them failed
    expect(readWhole(undefined, 0, 12_000)).toBe(false);
  });
});

describe('what a second run could do twice', () => {
  const ran = (id: string, tool: string, args: Record<string, unknown> = {}, status: string = 'succeeded', text = 'ok') => {
    const inv = startToolInvocation(db, { attemptId: id, toolName: tool, argsSummary: args, actor: 't' });
    if (status !== 'pending') completeToolInvocation(db, inv.id, { status, actor: 't', result: { text } } as any);
  };
  it.each([
    ['a file write', 'write_file', { filePath: 'a.md' }, 'succeeded', 'ok'], ['a file write without an end', 'write_file', { filePath: 'a.md' }, 'pending', ''],
    ['a reminder without an end', 'create_reminder', { title: 'x' }, 'pending', ''], ['a read', 'read_file', { filePath: 'a.md' }, 'succeeded', 'ok'],
    ['a plan update', 'update_plan', {}, 'succeeded', 'ok'], ['a command that only reads', 'run_checks', { command: 'git status' }, 'succeeded', 'ok'],
    ['a delete that was refused', 'move_file', {}, 'succeeded', 'NOT DONE: the owner declined this'], ['a move that failed clearly', 'move_file', {}, 'failed', 'Error: File not found'],
  ])('safe: %s', (_n, tool, args, status, text) => { const { first } = chain(); ran(first.id, tool, args, status, text); expect(notSafeToRepeat(db, first.id)).toEqual([]); });
  it.each([
    ['a command', 'run_command', { command: 'npm install left-pad' }, 'succeeded', 'ok'], ['a command that failed half way', 'run_checks', { command: 'npm run migrate' }, 'failed', 'exit 1'],
    ['a command without an end', 'run_command', { command: 'del x' }, 'pending', ''], ['a send', 'gmail_send_draft', { draftId: 'd' }, 'succeeded', 'sent'],
    ['a mail draft: it is never put on record', 'gmail_create_draft', { to: ['a@example.com'], subject: 'x' }, 'succeeded', 'ok'], ['a send that timed out', 'gmail_send_draft', { draftId: 'd' }, 'failed', 'Request timed out'], ['a move', 'move_file', { from: 'a', to: 'b' }, 'succeeded', 'ok'],
    ['an event without an end', 'calendar_create_event', { title: 'x' }, 'pending', ''], ['an event that is on no record', 'calendar_create_event', { title: 'x' }, 'succeeded', 'ok'],
    ['delegated work', 'delegate_to_agent', { agent: 'coding' }, 'succeeded', 'ok'], ['a click that failed without saying how far it came', 'operate_act', {}, 'failed', 'the window did not look as expected'],
    ['a tool nobody has listed', 'search_and_replace_everywhere', {}, 'succeeded', 'ok'],
    ...['desktop_act', 'browser_click', 'browser_fill', 'operate_act', 'operate_browser_act', 'operate_draw', 'printer_print_document', 'pc_install_utility', 'google_tasks_complete', 'github_comment_on_issue', 'disconnect_network_drive',
      'hermes_invoke_skill', 'mission_start', 'media_produce_video', 'build_scene', 'ollama_unload_model', 'whatsapp_send_message', 'office_app_edit'].map((t) => ['named in the review: ' + t, t, {}, 'succeeded', 'ok'] as [string, string, Record<string, unknown>, string, string]),
  ])('not safe: %s', (_n, tool, args, status, text) => { const { first } = chain(); ran(first.id, 'write_file', { filePath: 'a.md' }); ran(first.id, tool, args, status, text); expect(notSafeToRepeat(db, first.id)).toEqual([tool]); });
  it('an event that finished and is on record is safe', () => {
    const { first, second } = chain(); const args = { title: 'Dentist', start: '2027-01-05T09:00' };
    // As in production: the record belongs to the helper attempt the connector call ran under, not to the step's own.
    ran(first.id, 'calendar_create_event', args); recordExternalActionDone(db, { attemptId: chain().first.id, connectorId: 'google_calendar', toolName: 'calendar_create_event', arguments: args });
    expect(notSafeToRepeat(db, first.id)).toEqual([]);
    expect(findPriorTwin(db, second.id, 'calendar_create_event', { title: 'dentist', start: '2027-01-05T09:00' })?.kind).toBe('done'); // which is why
    ran(first.id, 'calendar_create_event', { title: 'Hairdresser', start: '2027-01-06T09:00' }); // a second one that is on no record
    expect(notSafeToRepeat(db, first.id)).toEqual(['calendar_create_event']);
  });
});

describe('large arguments', () => {
  it('a twin whose arguments exceeded the storage bound is still matched (by hash), and a different one is not', () => {
    const { first, second } = chain();
    const big = 'x'.repeat(80_000);
    startToolInvocation(db, { attemptId: first.id, toolName: 'write_file', argsSummary: { filePath: 'big.txt', content: big }, actor: 't' });
    expect(JSON.parse((db.get('SELECT argsSummary FROM tool_invocations WHERE attemptId = ?', [first.id]) as { argsSummary: string }).argsSummary).argsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(findPriorTwin(db, second.id, 'write_file', { content: big, filePath: 'big.txt' })?.kind).toBe('unknown');
    expect(findPriorTwin(db, second.id, 'write_file', { content: big + 'y', filePath: 'big.txt' })).toBeNull();
  });
});

describe('reconciling a file write against the disk', () => {
  it('in place, differs, unverifiable', () => {
    const ws = path.join(dir, 'ws'); fs.mkdirSync(ws);
    expect(reconcileFileWrite({ filePath: 'a.txt', content: 'a' }, ws)).toBe('missing');
    fs.writeFileSync(path.join(ws, 'a.txt'), 'a\r\n');
    expect(reconcileFileWrite({ filePath: 'a.txt', content: 'a\n' }, ws)).toBe('in_place');
    // The file exists with other content (for example edited by the person after an interrupted write): never "not done".
    expect(reconcileFileWrite({ filePath: 'a.txt', content: 'b' }, ws)).toBe('other_content');
    expect(fileWriteNotDone('other_content')).toBe(false);
    expect(fileWriteNotDone('unverifiable')).toBe(false);
    expect(fileWriteNotDone('in_place')).toBe(false);
    expect(fileWriteNotDone('missing')).toBe(true);
    expect(fileWriteNotDone('differs')).toBe(true);
    expect(reconcileFileWrite({ filePath: 'a.txt', content: 'a\n' }, null)).toBe('unverifiable');
    expect(reconcileFileWrite({ filePath: 'a.txt' }, ws)).toBe('unverifiable');
  });

  it('Build 326: an anchored change is done when the new text replaced the old, to do when the old text is there once', () => {
    const ws = path.join(dir, 'ws2'); fs.mkdirSync(ws);
    fs.writeFileSync(path.join(ws, 'c.py'), 'x = 1\r\ny = 2\r\n');
    const edit = { filePath: 'c.py', find: 'y = 2', replace: 'y = 3' };
    expect(reconcileFileWrite(edit, ws)).toBe('differs');
    fs.writeFileSync(path.join(ws, 'c.py'), 'x = 1\r\ny = 3\r\n');
    expect(reconcileFileWrite(edit, ws)).toBe('in_place');
    fs.writeFileSync(path.join(ws, 'c.py'), 'x = 1\r\n');
    expect(reconcileFileWrite(edit, ws)).toBe('unverifiable'); // neither: someone else changed it
    fs.writeFileSync(path.join(ws, 'c.py'), 'y = 2\r\ny = 3\r\n');
    expect(reconcileFileWrite(edit, ws)).toBe('unverifiable'); // both: cannot tell
  });
});

describe('"already done" about a file is a statement about the disk (2026-12-23)', () => {
  const at = (name: string) => path.join(dir, name);
  const put = (name: string, text: string) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), text); };
  const call = (attemptId: string, toolName: string, args: Record<string, unknown>, evidence: unknown = {}) => {
    const inv = startToolInvocation(db, { attemptId, toolName, argsSummary: args, actor: 't' }); completeToolInvocation(db, inv.id, { status: 'succeeded', actor: 't', evidence } as any);
  };
  /** The first attempt made this call; what does the second one hear when it makes it again? */
  const again = (c: ReturnType<typeof chain>, toolName: string, args: Record<string, unknown>) => {
    const twin = findPriorTwin(db, c.second.id, toolName, args, dir); expect(twin?.kind).toBe('done');
    return earlierFileResult(db, c.second.id, toolName, args, twin!, dir);
  };

  it('a write: only while the file holds what it wrote; an edit whose traces are not clear stays done', () => {
    const c = chain(); const args = { filePath: 'a.txt', content: 'right' }; put('a.txt', 'right'); call(c.first.id, 'write_file', args, { fileSha256: { [canonicalPath('a.txt', dir)]: fileSha256(at('a.txt')) } });
    expect(again(c, 'write_file', args)).toBe('done');
    put('a.txt', 'broken'); expect(again(c, 'write_file', args)).toBeNull();
    // ... and somebody's change is still read before it is written over.
    expect(unreadEarlierWrite(db, c.second.id, args, dir)).toMatch(/changed since by somebody else/);
    const edit = { filePath: 'b.txt', find: 'one', replace: 'one two' }; put('b.txt', 'one two, and more'); call(c.first.id, 'write_file', edit);
    expect(again(c, 'write_file', edit)).toBe('done'); // it would be added a second time
    put('b.txt', 'one, and more'); expect(again(c, 'write_file', edit)).toBeNull(); // somebody took it out
  });

  it('a move: only while the file is at its new place and gone from the old one', () => {
    const c = chain(); const args = { from: 'in/a.txt', to: 'old/' }; put('old/a.txt', 'x'); fs.mkdirSync(at('in')); call(c.first.id, 'move_file', args);
    expect(again(c, 'move_file', args)).toBe('done');
    fs.renameSync(at('old/a.txt'), at('in/a.txt')); expect(again(c, 'move_file', args)).toBeNull();
    const rename = { from: 'in/a.txt', to: 'b.txt' }; fs.renameSync(at('in/a.txt'), at('in/b.txt')); call(c.first.id, 'move_file', rename); expect(again(c, 'move_file', rename)).toBe('done');
  });

  it('a copy: only while the copy is there and the same', () => {
    const c = chain(); const args = { from: 'a.txt', to: 'backup/a.txt' }; put('a.txt', 'x'); put('backup/a.txt', 'x'); call(c.first.id, 'copy_file', args);
    expect(again(c, 'copy_file', args)).toBe('done');
    put('a.txt', 'newer'); expect(again(c, 'copy_file', args)).toBeNull();
    fs.rmSync(at('backup/a.txt')); expect(again(c, 'copy_file', args)).toBeNull();
  });

  it('a document: done while it is as it was made, made again when it is gone, and read first when somebody changed it', () => {
    const c = chain(); const args = { output: 'costs.xlsx', sheets: [] }; put('costs.xlsx', 'made'); call(c.first.id, 'create_office_document', args);
    expect(again(c, 'create_office_document', args)).toBe('done');
    put('costs.xlsx', 'theirs'); fs.utimesSync(at('costs.xlsx'), new Date(), new Date(Date.now() + 60_000));
    expect(again(c, 'create_office_document', args)).toMatchObject({ refusal: expect.stringMatching(/costs\.xlsx was made by this same task before, and it was changed since\. Call read_file/) });
    call(c.second.id, 'read_file', { filePath: 'costs.xlsx' }, { fileSha256: { [canonicalPath('costs.xlsx', dir)]: fileSha256(at('costs.xlsx')) } }); expect(again(c, 'create_office_document', args)).toBeNull();
    fs.rmSync(at('costs.xlsx')); expect(again(c, 'create_office_document', args)).toBeNull();
    const inPlace = { app: 'excel', source: 'costs.xlsx', replace_source: true, operations: [{ op: 'append_rows' }] }; call(c.first.id, 'office_app_edit', inPlace); expect(again(c, 'office_app_edit', inPlace)).toBe('done'); // rows would be added twice
  });

  it('what goes out is never repeated, whatever the disk looks like', () => {
    const c = chain();
    for (const [tool, args] of [['gmail_send_draft', { draftId: 'd1' }], ['calendar_create_event', { title: 'Visit', start: '2027-01-04T10:00' }], ['browser_submit', { url: 'https://example.org/form' }], ['send_to_phone', { text: 'x', output: 'gone.txt' }]] as Array<[string, Record<string, unknown>]>) { call(c.first.id, tool, args); expect(`${tool}: ${again(c, tool, args)}`).toBe(`${tool}: done`); }
  });
});

describe('semantic twins: the same action in other words (M2)', () => {
  const done = (tool: string, args: Record<string, unknown>, first: { id: string }, status: 'succeeded' | 'pending' = 'succeeded', result = 'ok') => {
    const inv = startToolInvocation(db, { attemptId: first.id, toolName: tool, argsSummary: args, actor: 't' });
    if (status === 'succeeded') completeToolInvocation(db, inv.id, { status: 'succeeded', actor: 't' } as any);
    return inv;
  };

  it('a reworded reminder at the same time is the same reminder; another time or subject is not', () => {
    const { first, second } = chain();
    done('create_reminder', { title: 'Call Dr. Keller about the invoice', date: '2026-11-14', time: '09:00' }, first);
    expect(findPriorTwin(db, second.id, 'create_reminder', { title: 'Call Dr Keller about invoice', dueAt: new Date('2026-11-14T09:02').toISOString() })?.semantic).toBe(true);
    expect(findPriorTwin(db, second.id, 'create_reminder', { title: 'Call Dr. Keller about the invoice', date: '2026-11-14', time: '09:00' })?.kind).toBe('done'); // exact
    expect(findPriorTwin(db, second.id, 'create_reminder', { title: 'Call Dr. Keller about the invoice', date: '2026-11-14', time: '15:00' })).toBeNull();
    expect(findPriorTwin(db, second.id, 'create_reminder', { title: 'Buy milk', date: '2026-11-14', time: '09:00' })).toBeNull();
  });

  it('a calendar event with the same title and start, a draft to the same people with the same subject', () => {
    const { first, second } = chain();
    done('calendar_create_event', { title: 'Team sync', start: '2026-11-16T10:00', end: '2026-11-16T10:30' }, first);
    expect(findPriorTwin(db, second.id, 'calendar_create_event', { title: 'team sync', start: '2026-11-16T10:00:00', end: '2026-11-16T11:00' })?.semantic).toBe(true);
    expect(findPriorTwin(db, second.id, 'calendar_create_event', { title: 'Team sync', start: '2026-11-17T10:00' })).toBeNull();
    done('gmail_create_draft', { to: ['b@example.com', 'a@example.com'], subject: 'Invoice 42', bodyText: 'Hello' }, first);
    expect(findPriorTwin(db, second.id, 'gmail_create_draft', { to: ['A@example.com', 'b@example.com'], subject: 'RE: invoice 42', bodyText: 'Hi there, different body' })?.semantic).toBe(true);
    expect(findPriorTwin(db, second.id, 'gmail_create_draft', { to: ['a@example.com'], subject: 'Invoice 42', bodyText: 'Hello' })).toBeNull();
  });

  it('a call that was started but never finished (unknown) is also matched by meaning', () => {
    const { first, second } = chain();
    done('create_note', { title: 'Parking permits', body: 'Ask the city office about the parking permits before Friday.' }, first, 'pending');
    expect(findPriorTwin(db, second.id, 'create_note', { title: 'parking permits', body: 'Ask the city office about parking permits before Friday' })).toMatchObject({ kind: 'unknown', semantic: true });
    expect(findPriorTwin(db, second.id, 'create_note', { title: 'Other', body: 'Something entirely different' })).toBeNull();
  });

  // Build 236 (F7): a call whose owner stopped mid-way is `outcome_unknown`. It may have run: a resume or retry must never
  // repeat it blindly (a second email sent), exactly like a call that was started and never finished.
  it('an outcome_unknown send is a possibly-executed twin: never replayed blindly', () => {
    const { first, second } = chain();
    const inv = done('gmail_send_draft', { draftId: 'draft-42' }, first, 'pending');
    db.run("UPDATE tool_invocations SET status = 'outcome_unknown', endedAt = ? WHERE id = ?", [new Date().toISOString(), inv.id]);
    expect(findPriorTwin(db, second.id, 'gmail_send_draft', { draftId: 'draft-42' })).toMatchObject({ kind: 'unknown', invocationId: inv.id });
    expect(reconcileOwnAction(db, 'gmail_send_draft', { draftId: 'draft-42' }, new Date(0).toISOString()).state).toBe('unverifiable');
  });

  it('Core reconciles its own stores for an unknown outcome and fails closed for email and calendar', () => {
    const since = new Date(Date.now() - 1000).toISOString();
    expect(reconcileOwnAction(db, 'create_reminder', { title: 'Call Keller', date: '2026-11-14', time: '09:00' }, since).state).toBe('not_happened');
    db.run("INSERT INTO everyday_reminders (id, title, body, dueAt, timezone, status, createdAt, updatedAt) VALUES ('r1', 'Call Keller', '', ?, 'UTC', 'scheduled', ?, ?)", [new Date('2026-11-14T09:00').toISOString(), new Date().toISOString(), new Date().toISOString()]);
    expect(reconcileOwnAction(db, 'create_reminder', { title: 'call keller', date: '2026-11-14', time: '09:00' }, since)).toMatchObject({ state: 'happened', id: 'r1' });
    expect(reconcileOwnAction(db, 'calendar_create_event', { title: 'x', start: '2026-11-14T09:00' }, since).state).toBe('unverifiable');
    expect(reconcileOwnAction(db, 'gmail_send_draft', { draftId: 'd1' }, since).state).toBe('unverifiable');
  });
});

// Build 326: inside ONE turn an identical record-creating call that already succeeded is a twin of the next one.
describe('same-turn twins (Build 326)', () => {
  const run = (tool: string, args: Record<string, unknown>, attemptId: string, status: 'succeeded' | 'pending' | 'failed' = 'succeeded') => {
    const inv = startToolInvocation(db, { attemptId, toolName: tool, argsSummary: args, actor: 't' });
    if (status !== 'pending') completeToolInvocation(db, inv.id, { status, actor: 't' } as any);
    return inv;
  };

  it('finds an identical call that already succeeded in the current attempt, only when asked to', () => {
    const { first } = chain();
    run('create_reminder', { title: 'Call Keller', date: '2026-11-14', time: '09:00' }, first.id);
    expect(findPriorTwin(db, first.id, 'create_reminder', { title: 'Call Keller', date: '2026-11-14', time: '09:00' })).toBeNull();
    const twin = findPriorTwin(db, first.id, 'create_reminder', { time: '09:00', date: '2026-11-14', title: 'Call Keller' }, null, true);
    expect(twin).toMatchObject({ kind: 'done', sameTurn: true });
    expect(replayRefusal(twin!, 'create_reminder')).toMatch(/^Already done in this turn/);
    expect(replayRefusal(twin!, 'create_reminder')).not.toMatch(REFUSED_PATTERN);
  });

  it('does not block a different call, a call that failed, or one that is still running', () => {
    const { first } = chain();
    run('create_note', { title: 'A', body: 'first note about the parking permits' }, first.id);
    run('create_note', { title: 'B', body: 'second note about something else entirely' }, first.id, 'failed');
    run('create_note', { title: 'C', body: 'third note that is still running right now' }, first.id, 'pending');
    expect(ONCE_PER_TURN_TOOLS.has('create_note')).toBe(true);
    expect(findPriorTwin(db, first.id, 'create_note', { title: 'D', body: 'a different note about the garden hose' }, null, true)).toBeNull();
    expect(findPriorTwin(db, first.id, 'create_note', { title: 'B', body: 'second note about something else entirely' }, null, true)).toBeNull();
    expect(findPriorTwin(db, first.id, 'create_note', { title: 'C', body: 'third note that is still running right now' }, null, true)).toBeNull();
  });

  it('tools whose identical repeat can be intended are not in the once-per-turn set', () => {
    for (const tool of ['open_app', 'operate_open_app', 'operate_act', 'operate_draw', 'operate_browser_act', 'desktop_act', 'run_checks', 'run_command', 'write_file', 'move_file', 'windows_volume', 'play_media', 'gmail_send_draft', 'update_note']) {
      expect(ONCE_PER_TURN_TOOLS.has(tool), tool).toBe(false);
    }
  });
});
