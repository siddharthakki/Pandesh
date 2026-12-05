import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyMention, boardColumns, mentionMatches, mentionQuery, mergeMessages, taskActions, workerChip, workingLine, type RoomMessage, type RoomTask } from '../renderer-v2/src/roomModel';
import { WORK_TABS, placeOf, workTabOf } from '../renderer-v2/src/placesModel';

const msg = (seq: number): RoomMessage => ({ seq, id: `m${seq}`, author: { kind: 'owner', id: 'owner', label: 'You' }, body: `b${seq}`, replyTo: null, mentions: [], taskId: null, depth: 0, kind: 'message', createdAt: '' });
const task = (id: string, status: RoomTask['status']): RoomTask => ({ id, title: id, detail: '', status, statusDetail: null, assignee: null, interested: [], proposedBy: { id: 'owner', label: 'You' }, assignment: 0, bridgeTaskId: null, createdAt: '', updatedAt: '' });
const members = [
  { id: 'owner', label: 'You', role: 'Owner', mention: '@owner' }, { id: 'chatgpt', label: 'ChatGPT', role: 'Advisor', mention: '@chatgpt' },
  { id: 'claude', label: 'Claude Code', role: 'Lead engineer', mention: '@claude' }, { id: 'opencode', label: 'OpenCode', role: 'Developer', mention: '@opencode' },
];

describe('Build 273: Room screen model', () => {
  it('merges pages by seq, once each, oldest first, bounded', () => {
    const a = mergeMessages([], [msg(1), msg(2)]);
    expect(mergeMessages(a, [msg(2), msg(3)]).map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(mergeMessages(a, [])).toBe(a);
    expect(mergeMessages([], [msg(1), msg(2), msg(3)], 2).map((m) => m.seq)).toEqual([2, 3]);
  });

  it('completes @mentions at the caret and never offers the owner', () => {
    const q = mentionQuery('hey @cl', 7)!;
    expect(q).toEqual({ start: 4, query: 'cl' });
    expect(mentionMatches(members, q.query).map((m) => m.id)).toEqual(['claude']);
    expect(applyMention('hey @cl', q, members[2]!)).toEqual({ text: 'hey @claude ', caret: 12 });
    expect(mentionQuery('mail a@b', 8)).toBeNull();
    expect(mentionMatches(members, '').map((m) => m.id)).toEqual(['chatgpt', 'claude', 'opencode']);
  });

  it('lays the board out in Core order and offers only what the owner may do', () => {
    const cols = boardColumns({ columns: [{ id: 'open', label: 'Open' }, { id: 'done', label: 'Done' }], tasks: [task('a', 'open'), ...Array.from({ length: 7 }, (_, i) => task(`d${i}`, 'done'))] });
    expect(cols[0]!.tasks.map((t) => t.id)).toEqual(['a']);
    expect(cols[1]).toMatchObject({ more: 2 });
    expect(taskActions(task('x', 'open'))).toEqual(['assign']);
    expect(taskActions(task('x', 'verified'))).toEqual(['assign', 'accept']);
    expect(taskActions(task('x', 'in_progress'))).toEqual([]);
    expect(taskActions(task('x', 'done'))).toEqual([]);
  });

  it('Room is a Work tab', () => {
    expect(WORK_TABS.map((t) => t.id)).toContain('room');
    expect(placeOf({ view: 'room' })).toBe('work');
    expect(workTabOf({ view: 'room' })).toBe('room');
  });

  it('the ChatGPT connector offers the Room tools', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'panda-bridge', 'mcp-gateway', 'server.mjs'), 'utf8');
    for (const t of ['pandesh_room_read', 'pandesh_room_post', 'pandesh_room_propose_task', 'pandesh_room_assign', 'pandesh_room_interest']) expect(src).toContain(`name: '${t}'`);
    // Build 282: 0.1.10 announced the room.mention event (MCP Events) to ChatGPT.
    expect(src).toMatch(/version: '0\.1\.10'/);
  });
});

describe('Build 278: worker readiness and who is answering', () => {
  it('says plainly whether workers are ready, and who started Kandev', () => {
    expect(workerChip(undefined).label).toBe('Workers: not started yet');
    expect(workerChip({ state: 'starting', detail: null, startedBy: null, since: '', checkedAt: null })).toMatchObject({ tone: 'busy' });
    expect(workerChip({ state: 'ready', detail: null, startedBy: 'pandesh', since: '', checkedAt: null })).toMatchObject({ label: 'Workers ready', tone: 'ok', title: expect.stringMatching(/Pandesh started it/) });
    expect(workerChip({ state: 'ready', detail: null, startedBy: 'already_running', since: '', checkedAt: null }).title).toMatch(/already running when Pandesh started/);
    expect(workerChip({ state: 'unavailable', detail: 'launcher not found', startedBy: null, since: '', checkedAt: null })).toMatchObject({ tone: 'bad', title: 'launcher not found' });
  });
  it('a live line per answering agent, pointing at the card when it waits for the owner', () => {
    const timing = { phases: {}, current: 'start' as const, totalMs: 12_400, finished: false, line: '' };
    expect(workingLine({ agent: 'opencode', label: 'OpenCode', replyTo: 'm1', replyToSeq: 41, startedAt: '', phase: 'start', timing })).toBe('OpenCode is starting · 12 s');
    expect(workingLine({ agent: 'claude', label: 'Claude Code', replyTo: 'm1', replyToSeq: 41, startedAt: '', phase: 'waiting_for_you' })).toBe('Claude Code is waiting for your Allow (the card is under message #41)');
  });
});
