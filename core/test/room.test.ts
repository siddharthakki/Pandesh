import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { getBridgeTask, listBridgeTasks, recordBridgeStatus, submitBridgeTask, type BridgeTaskResult } from '../domain/pandaBridge';
import { pendingApproval, listPendingApprovals } from '../domain/bridgeApprovals';
import type { BridgeRuntime } from '../runtime/kandev/pandaBridge';
import { KandevClient } from '../runtime/kandev/kandevClient';
import {
  CHATGPT, OWNER, ROOM_MAX_DEPTH, ROOM_MAX_DEPTH_OWNER_PRESENT, ROOM_OWNER_PRESENT_MS, ROOM_REPLIES_PER_HOUR, ROOM_REPLIES_PER_HOUR_OWNER_PRESENT, roomLimits, beginAssignment, claimReply, getRoomTask, listMessages, parseMentions, postMessage, proposeTask,
  roomState, setPaused, acceptTask, openReplies,
} from '../domain/room';
import { assignRoomTask, roomPairing, resetRoomSyncThrottle, syncRoom, triggerMentions, ROOM_PAIRING_ID } from '../runtime/room/roomRuntime';
import { startApiServer, type RunningApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';
import { createPairingCode, redeemPairingCode } from '../domain/pandaBridge';

// The agent listing Kandev would report on a PC with Claude Code and OpenCode installed (no worker is started in these tests:
// Claude Code always stops at the owner's approval card, and the reply tests drive the bridge task's recorded state directly).
const kandev = {
  healthy: async () => true, reprobeAgent: async () => null, agentBinaryInstalled: () => true,
  tool: async (name: string) => (name === 'list_agents_kandev' ? { agents: [
    { id: 'a1', name: 'claude-acp', capability_status: 'ok', profiles: [{ id: 'p', model: 'sonnet', auto_approve: false }] },
    { id: 'a2', name: 'opencode-acp', capability_status: 'ok', profiles: [{ id: 'p2', model: 'qwen', auto_approve: false }] },
  ] } : {}),
} as unknown as KandevClient;

let dir: string; let db: CoreDatabase; let rt: BridgeRuntime;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'room-'));
  fs.mkdirSync(path.join(dir, 'data'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  rt = { db, kandev, dataDir: path.join(dir, 'data'), executor: undefined };
  resetRoomSyncThrottle();
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const count = (table: string) => Number(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n);
const snapshot = () => ['room_messages', 'room_tasks', 'room_task_events', 'room_replies', 'bridge_tasks', 'bridge_task_checkpoints']
  .map(t => { try { return `${t}=${count(t)}`; } catch { return `${t}=-`; } }).join(' ');
const result = (evidence: string, extra: Partial<BridgeTaskResult> = {}): BridgeTaskResult =>
  ({ verification: 'worker-only', evidence, changedFiles: [], commit: null, pendingApprovals: [], activity: [], timeline: [], ...extra });

describe('Room messages', () => {
  it('posts once per request id, finds mentions, and pages by a monotonic cursor', () => {
    const a = postMessage(db, OWNER, { body: 'Hi @claude and @OpenCode, also @nobody and email@x.com', clientRequestId: 'req-000001' });
    expect(a.duplicate).toBe(false);
    expect(a.message.mentions).toEqual(['claude', 'opencode']);
    expect(postMessage(db, OWNER, { body: 'changed text', clientRequestId: 'req-000001' })).toMatchObject({ duplicate: true, message: { id: a.message.id, body: a.message.body } });
    const b = postMessage(db, CHATGPT, { body: 'Agreed.', clientRequestId: 'req-000002', replyTo: a.message.id });
    expect(b.message).toMatchObject({ depth: 1, replyTo: a.message.id, author: { id: 'chatgpt', kind: 'advisor' } });
    const first = listMessages(db);
    expect(first.messages.map(m => m.body)).toEqual([a.message.body, 'Agreed.']);
    expect(listMessages(db, { after: first.cursor })).toEqual({ messages: [], cursor: first.cursor });
    expect(parseMentions('@claude-code @gpt @you')).toEqual(['claude', 'chatgpt', 'owner']);
  });

  it('refuses empty or oversized messages and a missing request id', () => {
    expect(() => postMessage(db, OWNER, { body: '  ', clientRequestId: 'req-000003' })).toThrow(/empty/);
    expect(() => postMessage(db, OWNER, { body: 'x'.repeat(9000), clientRequestId: 'req-000004' })).toThrow(/longer/);
    expect(() => postMessage(db, OWNER, { body: 'hi', clientRequestId: '' })).toThrow(/clientRequestId/);
  });
});

describe('Pause and the loop guard', () => {
  it('Pause persists, is told once, and stops mentions without starting anything', async () => {
    expect(setPaused(db, true).changed).toBe(true);
    expect(setPaused(db, true).changed).toBe(false);
    const { message } = postMessage(db, OWNER, { body: '@opencode look at this', clientRequestId: 'req-000010' });
    await triggerMentions(rt, message);
    const before = snapshot();
    for (let i = 0; i < 50; i++) await triggerMentions(rt, message);
    expect(snapshot()).toBe(before);
    expect(listBridgeTasks(db)).toHaveLength(0);
    expect(listMessages(db).messages.filter(m => /paused/.test(m.body))).toHaveLength(2); // "Room paused" + "@opencode was not started"
    // A new database handle (a restart) still sees the room paused.
    const again = openCoreDatabase(path.join(dir, 'core.db')).db;
    expect(roomState(again).paused).toBe(true);
    again.close();
  });

  it(`with the owner away, a mention at depth ${ROOM_MAX_DEPTH} starts nothing and the owner is asked`, async () => {
    // The owner last posted 11 minutes ago: away.
    postMessage(db, OWNER, { body: 'earlier', clientRequestId: 'req-old-01' }, new Date(Date.now() - (ROOM_OWNER_PRESENT_MS + 60_000)));
    const { message } = postMessage(db, CHATGPT, { body: '@opencode again', clientRequestId: 'req-000011', depth: ROOM_MAX_DEPTH });
    await triggerMentions(rt, message);
    expect(listBridgeTasks(db)).toHaveLength(0);
    expect(listMessages(db).messages.at(-1)!.body).toMatch(/stopped the chain\. Reply to continue \(while you are here they may go up to 8\)/);
  });

  it(`Build 278: while the owner is here the chain goes on past ${ROOM_MAX_DEPTH}, and still stops at ${ROOM_MAX_DEPTH_OWNER_PRESENT}`, async () => {
    postMessage(db, OWNER, { body: 'I am here, please do not stop the chain', clientRequestId: 'req-here-01' });
    expect(roomLimits(db)).toEqual({ ownerPresent: true, maxDepth: ROOM_MAX_DEPTH_OWNER_PRESENT, perHour: ROOM_REPLIES_PER_HOUR_OWNER_PRESENT });
    const deeper = postMessage(db, CHATGPT, { body: '@opencode keep going', clientRequestId: 'req-here-02', depth: ROOM_MAX_DEPTH }).message;
    await triggerMentions(rt, deeper);
    expect(listBridgeTasks(db)).toHaveLength(1); // started: the owner is present
    const limit = postMessage(db, CHATGPT, { body: '@opencode and again', clientRequestId: 'req-here-03', depth: ROOM_MAX_DEPTH_OWNER_PRESENT }).message;
    await triggerMentions(rt, limit);
    expect(listBridgeTasks(db)).toHaveLength(1);
    expect(listMessages(db).messages.at(-1)!.body).toMatch(/8 times \(the limit while you are here\)/);
    // Ten minutes later the owner counts as away again (stored rows; a restart changes nothing).
    expect(roomLimits(db, new Date(Date.now() + ROOM_OWNER_PRESENT_MS + 1_000))).toMatchObject({ ownerPresent: false, maxDepth: ROOM_MAX_DEPTH });
  });

  it(`at most ${ROOM_REPLIES_PER_HOUR} replies an hour, counted from stored rows`, async () => {
    for (let i = 0; i < ROOM_REPLIES_PER_HOUR; i++) {
      const m = postMessage(db, CHATGPT, { body: `filler ${i}`, clientRequestId: `req-fill-${i}` }).message;
      claimReply(db, m.id, 'opencode', 1, 'answered', null);
    }
    const { message } = postMessage(db, CHATGPT, { body: '@opencode one more', clientRequestId: 'req-000012' });
    await triggerMentions(rt, message);
    expect(listBridgeTasks(db)).toHaveLength(0);
    expect(listMessages(db).messages.at(-1)!.body).toMatch(/replies were started in the last hour/);
  });
});

describe('Tasks', () => {
  it('ChatGPT can propose and ask for Claude Code; the owner gets the approval card, and a retry never makes a second task or card', async () => {
    const { task } = proposeTask(db, CHATGPT, { title: 'Explain the wake worker thread settings', clientRequestId: 'req-task-01' });
    expect(proposeTask(db, CHATGPT, { title: 'other', clientRequestId: 'req-task-01' }).duplicate).toBe(true);
    const assigned = await assignRoomTask(rt, task.id, 'claude', CHATGPT);
    expect(assigned).toMatchObject({ status: 'assigned', assignee: 'claude', statusDetail: expect.stringMatching(/^waiting for your approval/) });
    const bridge = getBridgeTask(db, assigned.bridgeTaskId!);
    expect(bridge.pairingId).toBe(ROOM_PAIRING_ID);
    expect(pendingApproval(db, bridge.id)).toMatchObject({ executor: 'claude', requestedBy: 'room:chatgpt' });
    for (let i = 0; i < 5; i++) await assignRoomTask(rt, task.id, 'claude', CHATGPT);
    expect(listBridgeTasks(db)).toHaveLength(1);
    expect(listPendingApprovals(db)).toHaveLength(1);
  });

  it('a crash between creating the bridge task and linking it finds the same task on retry', async () => {
    const { task } = proposeTask(db, OWNER, { title: 'Say hello', clientRequestId: 'req-task-02' });
    const t = beginAssignment(db, task.id, 'claude');
    submitBridgeTask(db, roomPairing(db), { clientRequestId: `room-task-${t.id}-${t.assignment}`, instruction: 'x', intent: 'answer', sourceRef: { kind: 'chatgpt' } });
    // ...Core stopped here, before linkBridgeTask.
    await assignRoomTask(rt, task.id, 'claude', OWNER);
    expect(listBridgeTasks(db)).toHaveLength(1);
    expect(getRoomTask(db, task.id).bridgeTaskId).toBe(listBridgeTasks(db)[0]!.id);
  });

  it('Pause stops ChatGPT assigning, not the owner; only the owner accepts', async () => {
    const { task } = proposeTask(db, CHATGPT, { title: 'Say hello', clientRequestId: 'req-task-03' });
    setPaused(db, true);
    await expect(assignRoomTask(rt, task.id, 'claude', CHATGPT)).rejects.toThrow(/paused/);
    await assignRoomTask(rt, task.id, 'claude', OWNER);
    expect(() => acceptTask(db, task.id)).toThrow(/only a verified task/);
  });

  it('mirrors the worker state, tells each change once, and 300 syncs with nothing new write nothing', async () => {
    const { task } = proposeTask(db, OWNER, { title: 'Say hello', clientRequestId: 'req-task-04' });
    const t = await assignRoomTask(rt, task.id, 'claude', OWNER);
    const id = t.bridgeTaskId!;
    const step = async (status: Parameters<typeof recordBridgeStatus>[2], detail: string | null, res?: BridgeTaskResult) => {
      recordBridgeStatus(db, id, status, detail, res); resetRoomSyncThrottle(); await syncRoom(rt);
    };
    await step('running', 'started');
    expect(getRoomTask(db, task.id).status).toBe('in_progress');
    await step('needs_attention', 'the worker stopped');
    expect(getRoomTask(db, task.id).status).toBe('blocked');
    await step('running', 'started again');
    expect(getRoomTask(db, task.id).status).toBe('in_progress');
    await step('completed', 'done', result('Hello!', { verification: 'independent' }));
    expect(getRoomTask(db, task.id).status).toBe('verified');
    const told = listMessages(db).messages.filter(m => m.kind === 'status' && m.taskId === task.id).map(m => m.body.replace(/^"Say hello" \(Claude Code\): /, ''));
    expect(told.filter(b => /^In progress/.test(b))).toHaveLength(2);
    expect(told.filter(b => /^Blocked/.test(b))).toHaveLength(1);
    const before = snapshot();
    for (let i = 0; i < 300; i++) { resetRoomSyncThrottle(); await syncRoom(rt); }
    expect(snapshot()).toBe(before);
    expect(acceptTask(db, task.id).status).toBe('done');
    expect(acceptTask(db, task.id).status).toBe('done');
    expect(listMessages(db).messages.filter(m => /accepted/.test(m.body))).toHaveLength(1);
  });

  it('Build 276: a finished task posts the worker\'s own findings once, as that worker, never KKD\'s check line', async () => {
    const { task } = proposeTask(db, OWNER, { title: 'Inspect the Room loop guard', clientRequestId: 'req-task-276' });
    const t = await assignRoomTask(rt, task.id, 'claude', OWNER);
    const evidence = '[kkd-dev:inspected] level=worker-only; read-only checked by KKD: no file changed.\n--- worker report (its own words; test results are as the worker reported them) ---\nI read core/domain/room.ts.\n\n* ROOM_MAX_DEPTH: 3\n* ROOM_REPLIES_PER_HOUR: 10\n--- commands the worker ran (1) ---\ngit status';
    recordBridgeStatus(db, t.bridgeTaskId!, 'completed', 'done', result(evidence));
    for (let i = 0; i < 100; i++) { resetRoomSyncThrottle(); await syncRoom(rt); }
    const posted = listMessages(db, { after: 0, limit: 500 }).messages.filter(m => m.taskId === task.id && m.author.id === 'claude');
    expect(posted).toHaveLength(1);
    expect(posted[0].body).toBe('Result for "Inspect the Room loop guard":\nI read core/domain/room.ts.\n\n* ROOM_MAX_DEPTH: 3\n* ROOM_REPLIES_PER_HOUR: 10'); // every line, not only the first
    expect(posted[0].body).not.toMatch(/kkd-dev|git status/);
  });
});

describe('Agent replies', () => {
  it('a finished answer is posted as that agent, its own @mention reaches the next agent (card for Claude Code), and interest is recorded', async () => {
    const { task } = proposeTask(db, OWNER, { title: 'Review the room schema', clientRequestId: 'req-task-05' });
    const { message } = postMessage(db, OWNER, { body: '@opencode what do you think?', clientRequestId: 'req-000020' });
    // Start the reply as triggerMentions would, without launching a real worker: record the reply row and its bridge task.
    const { reply } = claimReply(db, message.id, 'opencode', 1, 'running', null);
    const bridge = submitBridgeTask(db, roomPairing(db), { clientRequestId: `room-reply-${reply.id}`, instruction: 'q', intent: 'answer', sourceRef: { kind: 'chatgpt' } }).task;
    db.run('UPDATE room_replies SET bridgeTaskId = ? WHERE id = ?', [bridge.id, reply.id]);
    recordBridgeStatus(db, bridge.id, 'completed', 'done', result(`Looks fine. @claude please double-check the indexes.\nI'd like to take: ${task.id}`));
    await syncRoom(rt, { force: true });
    const posted = listMessages(db).messages.find(m => m.author.id === 'opencode')!;
    expect(posted).toMatchObject({ author: { kind: 'agent', label: 'OpenCode' }, depth: 1, replyTo: message.id, mentions: ['claude'] });
    expect(getRoomTask(db, task.id).interested).toEqual(['opencode']);
    const next = openReplies(db).find(r => r.agent === 'claude')!;
    expect(next).toMatchObject({ depth: 2, state: 'running' });
    expect(pendingApproval(db, next.bridgeTaskId!)).toMatchObject({ executor: 'claude' });
    const before = snapshot();
    for (let i = 0; i < 100; i++) await syncRoom(rt, { force: true });
    expect(snapshot()).toBe(before);
  });
});

describe('Build 330: the Room keeps mirroring after an empty first look', () => {
  // Scene 09 (2026-12-16): the Room panel polled while nothing was open; a sync with nothing to await finished before its promise
  // was stored, so `running` was left holding a settled promise and every later sync returned it without doing anything. The
  // worker finished ("worker finished" on the Stage), the reply never reached the Room and the chip read "in the queue" for good.
  it('a sync that found nothing does not switch off the syncs after it', async () => {
    await syncRoom(rt); // the panel opens on an empty room: no task, no reply, nothing to await
    const { message } = postMessage(db, OWNER, { body: '@opencode please read the files and tell me what pricing.py does.', clientRequestId: 'req-000330' });
    const { reply } = claimReply(db, message.id, 'opencode', 1, 'running', null);
    const bridge = submitBridgeTask(db, roomPairing(db), { clientRequestId: `room-reply-${reply.id}`, instruction: 'q', intent: 'answer', sourceRef: { kind: 'chatgpt' } }).task;
    db.run('UPDATE room_replies SET bridgeTaskId = ? WHERE id = ?', [bridge.id, reply.id]);
    recordBridgeStatus(db, bridge.id, 'completed', 'done', result('It applies a percentage discount to a price.'));
    // No throttle reset in between: this is what the polling panel does.
    await syncRoom(rt, { force: true });
    expect(listMessages(db).messages.find(m => m.author.id === 'opencode')).toMatchObject({ body: 'It applies a percentage discount to a price.', replyTo: message.id });
    expect(openReplies(db)).toHaveLength(0);
    // And the tick stays idempotent: many more syncs with nothing new write nothing.
    const before = snapshot();
    for (let i = 0; i < 200; i++) await syncRoom(rt, { force: true });
    expect(snapshot()).toBe(before);
  });

  it('concurrent syncs share one run, and the next one after it starts a new run', async () => {
    const a = syncRoom(rt, { force: true });
    const b = syncRoom(rt, { force: true });
    expect(b).toBe(a);
    await a;
    const c = syncRoom(rt, { force: true });
    expect(c).not.toBe(a);
    await c;
  });
});

describe('HTTP: who is speaking is proven, not claimed', () => {
  const TOKEN = generateToken(); const HOST = generateToken();
  let api: RunningApiServer; let base: string;
  beforeEach(async () => {
    vi.spyOn(KandevClient.prototype, 'agentBinaryInstalled').mockReturnValue(true);
    api = await startApiServer({
      db, token: TOKEN, hostToken: HOST, operatorToken: generateToken(), broadcaster: new EventBroadcaster(), dataDir: dir,
      coreInfo: () => ({ coreVersion: '0', apiVersion: 1, instanceId: 't', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
      onShutdown: () => {},
    });
    base = `http://127.0.0.1:${api.port}`;
  });
  afterEach(async () => { vi.restoreAllMocks(); await api.close(); });
  const call = async (method: string, p: string, opts: { host?: boolean; pairing?: string; body?: unknown } = {}) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'X-Client-Id': 'native-host' };
    if (opts.host) headers['X-Host-Token'] = HOST;
    if (opts.pairing) headers['X-Panda-Pairing'] = opts.pairing;
    const res = await fetch(`${base}${p}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };

  it('the app speaks as the owner, a pairing as ChatGPT, anyone else is refused; author fields in the body are ignored', async () => {
    const { token } = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT connector (test)' });
    expect((await call('GET', '/v1/room')).status).toBe(401);
    expect((await call('GET', '/v1/room', { pairing: 'not-a-token' })).status).toBe(401);
    const owner = await call('POST', '/v1/room/messages', { host: true, body: { body: 'Hello room', clientRequestId: 'http-000001', author: { id: 'claude' } } });
    expect(owner.json.message.author).toEqual({ kind: 'owner', id: 'owner', label: 'You' });
    const gpt = await call('POST', '/v1/room/messages', { pairing: token, body: { body: 'Hi', clientRequestId: 'http-000002', authorKind: 'agent', authorId: 'claude' } });
    expect(gpt.json.message.author).toEqual({ kind: 'advisor', id: 'chatgpt', label: 'ChatGPT' });
    expect((await call('POST', '/v1/room/pause', { pairing: token, body: { paused: true } })).status).toBe(403);
    expect((await call('POST', '/v1/room/pause', { host: true, body: { paused: true } })).json).toEqual({ paused: true, changed: true });
    const room = await call('GET', '/v1/room?after=0', { pairing: token });
    expect(room.json.state.paused).toBe(true);
    expect(room.json.members.map((m: { id: string }) => m.id)).toEqual(['owner', 'pandesh', 'chatgpt', 'lead', 'claude', 'opencode']);
    expect(room.json.members.find((m: { id: string }) => m.id === 'opencode').note).toMatch(/this PC.*minute/); // its limit is shown, not hidden
    const t = await call('POST', '/v1/room/tasks', { pairing: token, body: { title: 'Try it', clientRequestId: 'http-task-1' } });
    expect((await call('POST', `/v1/room/tasks/${t.json.task.id}/accept`, { pairing: token })).status).toBe(403);
  });

  it('Build 276: the owner sees the approval card on the Room task, ChatGPT only that one waits; an expired card blocks the task and Assign again shows a new one', async () => {
    const { token } = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT connector (test)' });
    const { task } = proposeTask(db, CHATGPT, { title: 'Explain the loop guard', clientRequestId: 'b276-task-1' });
    await assignRoomTask(rt, task.id, 'claude', CHATGPT);
    const owner = (await call('GET', '/v1/room?after=0', { host: true })).json.tasks.find((x: { id: string }) => x.id === task.id);
    expect(owner).toMatchObject({ status: 'assigned', approvalPending: true, approval: { executor: 'claude', agentLabel: expect.any(String), requestId: expect.stringMatching(/^apr_/) } });
    const gpt = (await call('GET', '/v1/room?after=0', { pairing: token })).json.tasks.find((x: { id: string }) => x.id === task.id);
    expect(gpt.approvalPending).toBe(true);
    expect(gpt.approval).toBeUndefined(); // ChatGPT never gets the card, so it can never decide it

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31 * 60_000);
      resetRoomSyncThrottle();
      const expired = (await call('GET', '/v1/room?after=0', { host: true })).json.tasks.find((x: { id: string }) => x.id === task.id);
      expect(expired.status).toBe('blocked');
      expect(expired.statusDetail).toMatch(/expired.*nothing was sent.*Assign it again/i);
      expect(expired.approval).toBeUndefined();
      // Repeated reads with nothing new say it once.
      for (let i = 0; i < 20; i++) { resetRoomSyncThrottle(); await call('GET', '/v1/room?after=0', { host: true }); }
      expect(listMessages(db, { after: 0, limit: 500 }).messages.filter((m) => m.taskId === task.id && /expired/.test(m.body))).toHaveLength(1);
      const again = await assignRoomTask(rt, task.id, 'claude', OWNER);
      expect(again).toMatchObject({ status: 'assigned', assignment: 2 });
      expect(pendingApproval(db, again.bridgeTaskId!)).toMatchObject({ executor: 'claude' });
    } finally { vi.useRealTimers(); }
  });

  it('Build 277: the owner connects the lead Claude Code; it speaks in its own name with ChatGPT\'s rights, and a reconnect or disconnect ends the old token', async () => {
    // Nobody but the owner can connect it.
    const { token: gptToken } = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT connector (test)' });
    expect((await call('POST', '/v1/room/lead', { pairing: gptToken, body: {} })).status).toBe(403);
    const first = (await call('POST', '/v1/room/lead', { host: true, body: {} })).json;
    expect(first.lead).toMatchObject({ connected: true });
    const lead = first.token as string;
    const posted = await call('POST', '/v1/room/messages', { pairing: lead, body: { body: 'Lead here.', clientRequestId: 'lead-000001', author: { id: 'owner' } } });
    expect(posted.json.message.author).toEqual({ kind: 'advisor', id: 'lead', label: 'Claude Code (lead)' });
    // ChatGPT is still ChatGPT; the lead has no owner rights.
    expect((await call('POST', '/v1/room/messages', { pairing: gptToken, body: { body: 'Hi', clientRequestId: 'gpt-000001' } })).json.message.author.id).toBe('chatgpt');
    expect((await call('POST', '/v1/room/pause', { pairing: lead, body: { paused: true } })).status).toBe(403);
    expect((await call('POST', '/v1/room/lead', { pairing: lead, body: { connected: false } })).status).toBe(403);
    const t = await call('POST', '/v1/room/tasks', { pairing: lead, body: { title: 'Lead task', clientRequestId: 'lead-task-1' } });
    expect(t.json.task.proposedBy).toMatchObject({ id: 'lead' });
    expect((await call('POST', `/v1/room/tasks/${t.json.task.id}/accept`, { pairing: lead })).status).toBe(403);
    // The owner sees the seat's state; ChatGPT and the lead do not get the owner-only fields.
    expect((await call('GET', '/v1/room?after=0', { host: true })).json.lead).toMatchObject({ connected: true, lastSeenAt: expect.any(String) });
    expect((await call('GET', '/v1/room?after=0', { pairing: lead })).json.lead).toBeUndefined();
    // Connecting again replaces the token at once; disconnecting ends it.
    const second = (await call('POST', '/v1/room/lead', { host: true, body: {} })).json.token as string;
    expect((await call('GET', '/v1/room?after=0', { pairing: lead })).status).toBe(401);
    expect((await call('GET', '/v1/room?after=0', { pairing: second })).status).toBe(200);
    expect((await call('POST', '/v1/room/lead', { host: true, body: { connected: false } })).json.lead).toMatchObject({ connected: false });
    expect((await call('GET', '/v1/room?after=0', { pairing: second })).status).toBe(401);
  });

  it('Build 277: an @mention that needs the owner\'s card shows it inline under that message (owner only)', async () => {
    const { token: gptToken } = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT connector (test)' });
    const msg = await call('POST', '/v1/room/messages', { pairing: gptToken, body: { body: '@claude please confirm', clientRequestId: 'gpt-mention-1' } });
    resetRoomSyncThrottle();
    const room = (await call('GET', '/v1/room?after=0', { host: true })).json;
    expect(room.cards).toHaveLength(1);
    expect(room.cards[0]).toMatchObject({ messageId: msg.json.message.id, taskId: null, approval: { executor: 'claude', requestId: expect.stringMatching(/^apr_/) } });
    expect((await call('GET', '/v1/room?after=0', { pairing: gptToken })).json.cards).toBeUndefined();
  });

  it('Build 278: every reader sees who is answering, the phase, where the owner\'s card is, the limits and the reply timings; ChatGPT never the card', async () => {
    const { token: gptToken } = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT connector (test)' });
    const msg = (await call('POST', '/v1/room/messages', { pairing: gptToken, body: { body: '@claude please confirm', clientRequestId: 'gpt-b278-1' } })).json.message;
    resetRoomSyncThrottle();
    const gpt = (await call('GET', '/v1/room?after=0', { pairing: gptToken })).json;
    expect(gpt.working).toHaveLength(1);
    expect(gpt.working[0]).toMatchObject({ agent: 'claude', replyTo: msg.id, replyToSeq: msg.seq, phase: 'waiting_for_you', waitingFor: expect.stringMatching(new RegExp(`Room › Chat, under message #${msg.seq}`)) });
    expect(gpt.working[0].timing.line).toMatch(/waiting for you .* so far/);
    expect(gpt.cards).toBeUndefined();
    expect(gpt.workers).toMatchObject({ state: expect.any(String) });
    expect(gpt.limits).toMatchObject({ ownerPresent: false, maxDepth: ROOM_MAX_DEPTH, ownerPresentMinutes: 10 });

    // An answered reply carries its timing, keyed by the reply message id.
    const { message } = postMessage(db, OWNER, { body: '@opencode hi', clientRequestId: 'req-b278-2' });
    const { reply } = claimReply(db, message.id, 'opencode', 1, 'running', null);
    const bridge = submitBridgeTask(db, roomPairing(db), { clientRequestId: `room-reply-${reply.id}`, instruction: 'q', intent: 'answer', sourceRef: { kind: 'chatgpt' } }).task;
    db.run('UPDATE room_replies SET bridgeTaskId = ? WHERE id = ?', [bridge.id, reply.id]);
    recordBridgeStatus(db, bridge.id, 'dispatching', 'Starting opencode.');
    recordBridgeStatus(db, bridge.id, 'running', 'Working.');
    recordBridgeStatus(db, bridge.id, 'verifying', 'Verifying the result.');
    recordBridgeStatus(db, bridge.id, 'completed', 'Answered.', result('--- worker answer (its own words) ---\nHi!'));
    resetRoomSyncThrottle();
    const owner = (await call('GET', '/v1/room?after=0', { host: true })).json;
    const answer = owner.messages.find((m: { author: { id: string } }) => m.author.id === 'opencode');
    expect(answer.body).toBe('Hi!');
    expect(owner.timings[answer.id]).toMatchObject({ finished: true, current: null, line: expect.stringMatching(/queue .* start .* answer \(model load \+ thinking\) .* check/) });
    expect(owner.limits.ownerPresent).toBe(true); // the owner just posted
  });

  it('2026-12-06: a mention whose card expired leaves the queue once, says nothing was sent, and repeated reads write nothing', async () => {
    // Live: two "Claude Code is in the queue · 715 min" lines; their cards had expired, the bridge task sat in awaiting_executor.
    const { token: gptToken } = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT connector (test)' });
    const msg = (await call('POST', '/v1/room/messages', { pairing: gptToken, body: { body: '@claude please confirm', clientRequestId: 'gpt-expire-1' } })).json.message;
    resetRoomSyncThrottle();
    expect((await call('GET', '/v1/room?after=0', { host: true })).json.working).toHaveLength(1);
    const bridgeTaskId = openReplies(db)[0]!.bridgeTaskId!;

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31 * 60_000);
      resetRoomSyncThrottle();
      const room = (await call('GET', '/v1/room?after=0', { host: true })).json;
      expect(room.working).toEqual([]);
      expect(openReplies(db)).toEqual([]);
      expect(getBridgeTask(db, bridgeTaskId).status).toBe('cancelled');
      const said = () => listMessages(db, { after: 0, limit: 500 }).messages.filter(m => m.replyTo === msg.id && m.kind === 'system');
      expect(said()).toHaveLength(1);
      expect(said()[0]!.body).toBe('Claude Code did not answer: the approval card expired without an answer, so nothing was sent. Mention Claude Code again to ask once more.');
      const before = snapshot();
      for (let i = 0; i < 100; i++) { resetRoomSyncThrottle(); await call('GET', '/v1/room?after=0', { host: true }); }
      expect(snapshot()).toBe(before);
    } finally { vi.useRealTimers(); }
  });
});

describe('Build 278: where a worker task\'s time went', () => {
  it('splits the real 2026-12-05 Claude Code reply into waiting for you / queue / start / answer / check', async () => {
    const { bridgeTiming, timingLine } = await import('../domain/bridgeTiming');
    const cp = (createdAt: string, status: string, detail: string) => ({ createdAt: `2026-12-05T${createdAt}Z`, status, detail });
    const t = bridgeTiming([
      cp('20:09:36.779', 'received', 'Received from ChatGPT.'),
      cp('20:09:36.779', 'awaiting_executor', 'Received. Choose an executor to start the work.'),
      cp('20:09:45.289', 'awaiting_approval', 'Waiting for your approval in Pandesh to send this task to Claude Code.'),
      cp('20:09:45.290', 'awaiting_executor', 'Waiting for your approval in Pandesh to send this task to Claude Code.'),
      cp('20:10:09.467', 'awaiting_executor', 'Approved by host:jarvis for Claude Code only.'),
      cp('20:10:17.706', 'dispatching', 'Starting claude.'),
      cp('20:10:18.301', 'running', 'Claude Code is answering. No project is shared and it may not change any file.'),
      cp('20:10:22.636', 'running', 'Working.'),
      cp('20:10:32.767', 'verifying', 'Verifying the result.'),
      cp('20:10:39.786', 'completed', 'Answered.'),
    ])!;
    expect(t.finished).toBe(true);
    expect(t.current).toBeNull();
    expect(t.phases).toEqual({ waiting_for_you: 24_178, queue: 40_927 - 24_178, start: 4_930, answer: 10_131, check: 7_019 });
    expect(t.totalMs).toBe(63_007);
    expect(timingLine(t)).toBe('63 s: waiting for you 24 s · queue 17 s · start 5 s · answer (model load + thinking) 10 s · check 7 s');
    // In progress: the phase under way is timed up to now.
    const live = bridgeTiming([cp('20:00:00.000', 'received', 'r'), cp('20:00:02.000', 'dispatching', 'Starting opencode.'), cp('20:00:03.000', 'running', 'Working.')], Date.parse('2026-12-05T20:00:13.000Z'))!;
    expect(live).toMatchObject({ current: 'answer', finished: false, phases: { queue: 2_000, start: 1_000, answer: 10_000 } });
    expect(timingLine(live)).toMatch(/answer \(model load \+ thinking\) 10 s so far/);
  });

  it('the worker coordinator says who started it: Pandesh, or already running', async () => {
    const { startWorkerHost, recheckWorkerHost, resetWorkerHost, workerHostStatus } = await import('../runtime/kandev/workerHost');
    resetWorkerHost();
    let up = false;
    const client = { healthy: async () => up, ensureRunning: async () => { up = true; } };
    expect(await startWorkerHost(client)).toMatchObject({ state: 'ready', startedBy: 'pandesh' });
    resetWorkerHost();
    expect(await startWorkerHost({ healthy: async () => true, ensureRunning: async () => { throw new Error('not called'); } })).toMatchObject({ state: 'ready', startedBy: 'already_running' });
    up = false;
    await recheckWorkerHost({ healthy: async () => up }, Date.now() + 20_000);
    expect(workerHostStatus()).toMatchObject({ state: 'unavailable', detail: expect.stringMatching(/stopped answering/) });
    resetWorkerHost();
    expect(await startWorkerHost({ healthy: async () => false, ensureRunning: async () => { throw new Error('launcher (scripts/kandev/start-kandev.ps1) was not found'); } }))
      .toMatchObject({ state: 'unavailable', detail: expect.stringMatching(/launcher/) });
    resetWorkerHost();
  });
});

describe('Build 274: what a worker reply posts', () => {
  it('posts the worker\'s own words, not KKD\'s check or its command list', async () => {
    const { answerText } = await import('../runtime/room/roomRuntime');
    const evidence = "[kkd-dev:inspected] level=worker-only; answer-only task: no project was shared.\n--- worker answer (its own words; test results are as the worker reported them) ---\nCheck that the code does what the PR claims.\n--- commands the worker ran (0) ---\nnone recorded";
    expect(answerText({ result: result(evidence) } as never)).toBe('Check that the code does what the PR claims.');
    expect(answerText({ result: result('Plain native answer.') } as never)).toBe('Plain native answer.');
  });
});
