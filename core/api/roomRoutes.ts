/**
 * HTTP surface of the Room (`/v1/room/*`, Build 273).
 *
 * Who posts is decided by proof, never by the request: the Pandesh app (verified host) is the owner; a valid bridge pairing (the
 * ChatGPT connector or the paired browser) is ChatGPT. Worker agents and Pandesh only speak through Core itself. ChatGPT may talk,
 * propose, say who should take a task and ask for an assignment; it cannot accept a task for the owner, pause or resume the room, or
 * bypass an approval (a cloud agent still waits for the owner's card).
 */
import type { Router } from './router';
import type { ApiContext, ApiResult } from './context';
import { CoreError } from '../domain/errors';
import { ROOM_LEAD_PAIRING_ID, authenticatePairing, issueRoomLeadToken, revokePairing, roomLeadStatus } from '../domain/pandaBridge';
import { listPendingApprovals, pendingApproval } from '../domain/bridgeApprovals';
import { getBridgeTask } from '../domain/pandaBridge';
import { KandevClient } from '../runtime/kandev/kandevClient';
import { bridgeServices } from '../runtime/kandev/bridgeServices';
import type { BridgeRuntime } from '../runtime/kandev/pandaBridge';
import type { RuntimeExecutor } from '../runtime/executor';
import {
  CHATGPT, LEAD, OWNER, ROOM_COLUMNS, ROOM_MEMBERS, STATUS_LABEL, acceptTask, expressInterest, getRoomTask, listMessages, listRoomTasks, postMessage, proposeTask,
  roomState, setPaused, type RoomAuthor,
} from '../domain/room';
import { ROOM_INTENTS, ROOM_PAIRING_ID, assignRoomTask, syncRoom, triggerMentions, type RoomIntent } from '../runtime/room/roomRuntime';

export interface RoomRouteOptions { dataDir: string; executor?: RuntimeExecutor; kandev?: KandevClient }

function body(ctx: ApiContext): Record<string, unknown> {
  if (ctx.body === undefined || ctx.body === null) return {};
  if (typeof ctx.body !== 'object' || Array.isArray(ctx.body)) throw new CoreError('invalid_request', 'request body must be a JSON object');
  return ctx.body as Record<string, unknown>;
}
const isHost = (ctx: ApiContext) => Boolean(ctx.principal?.isTrustedHost && ctx.principal.source === 'host_transport' && !ctx.principal.isModelOrTool);

/**
 * The owner (Pandesh app), the lead Claude Code (its own pairing, Build 277) or ChatGPT (any other valid pairing). Anything else is
 * refused before any room data is read.
 */
function author(ctx: ApiContext): RoomAuthor {
  if (isHost(ctx)) return OWNER;
  const pairing = authenticatePairing(ctx.db, ctx.pairingToken);
  if (pairing.id === ROOM_PAIRING_ID) throw new CoreError('forbidden', 'not allowed');
  return pairing.id === ROOM_LEAD_PAIRING_ID ? LEAD : CHATGPT;
}
function ownerOnly(ctx: ApiContext, what: string): void {
  if (!isHost(ctx)) throw new CoreError('forbidden', `only the owner can ${what}, in the Pandesh app`);
}
const ok = (status: number, payload: unknown): ApiResult => ({ status, body: payload });

/**
 * Build 276: the board with each task's waiting approval card. The owner gets the whole card (Allow / Don't allow are on the task in the
 * Room); ChatGPT only learns that a card is waiting, never its contents, and it can never decide it.
 */
/**
 * Build 277: every approval card the Room caused (an @mention reply or a task assignment), linked to the message or task it is for, so
 * the Room shows Allow / Don't allow inline where the conversation is. Owner only; the same Core record as Work and the Stage.
 */
function roomCards(ctx: ApiContext) {
  if (!isHost(ctx)) return [];
  const out: Array<{ approval: ReturnType<typeof listPendingApprovals>[number]; messageId: string | null; taskId: string | null }> = [];
  for (const a of listPendingApprovals(ctx.db)) {
    let pairingId: string | null = null;
    try { pairingId = getBridgeTask(ctx.db, a.taskId).pairingId; } catch { continue; }
    if (pairingId !== ROOM_PAIRING_ID) continue;
    const reply = ctx.db.get<{ messageId: string }>('SELECT messageId FROM room_replies WHERE bridgeTaskId = ?', [a.taskId]);
    const task = ctx.db.get<{ id: string }>('SELECT id FROM room_tasks WHERE bridgeTaskId = ?', [a.taskId]);
    out.push({ approval: a, messageId: reply?.messageId ?? null, taskId: task?.id ?? null });
  }
  return out;
}

function boardTasks(ctx: ApiContext) {
  const host = isHost(ctx);
  return listRoomTasks(ctx.db).map((t) => {
    const card = t.bridgeTaskId && (t.status === 'assigned' || t.status === 'review') ? pendingApproval(ctx.db, t.bridgeTaskId) : null;
    return card ? { ...t, approvalPending: true, ...(host ? { approval: card } : {}) } : t;
  });
}

export function registerRoomRoutes(router: Router<ApiContext, ApiResult>, options: RoomRouteOptions): void {
  const kandev = options.kandev ?? new KandevClient();
  const runtime = (ctx: ApiContext): BridgeRuntime => ({ db: ctx.db, kandev, dataDir: options.dataDir, executor: options.executor, services: bridgeServices(options.dataDir) });
  const sync = async (ctx: ApiContext) => { try { await syncRoom(runtime(ctx)); } catch (err) { console.error('[room] sync failed:', err instanceof Error ? err.message : err); } };
  const after = (ctx: ApiContext) => { const n = Number(ctx.query.get('after') ?? 0); return Number.isFinite(n) ? n : 0; };

  /** Everything a reader needs in one call: who is here, the board, the messages after `after`, and the cursor for the next call. */
  router.get('/v1/room', async (ctx) => {
    author(ctx);
    await sync(ctx);
    const { messages, cursor } = listMessages(ctx.db, { after: after(ctx), limit: Number(ctx.query.get('limit') ?? 100) });
    return ok(200, {
      room: 'engineering', state: roomState(ctx.db),
      members: ROOM_MEMBERS.map(({ id, label, role, note }) => ({ id, label, role, mention: `@${id}`, ...(note ? { note } : {}) })),
      columns: ROOM_COLUMNS.map(id => ({ id, label: STATUS_LABEL[id] })),
      tasks: boardTasks(ctx), messages, cursor,
      ...(isHost(ctx) ? { lead: roomLeadStatus(ctx.db), cards: roomCards(ctx) } : {}),
    });
  });
  router.get('/v1/room/messages', async (ctx) => {
    author(ctx);
    await sync(ctx);
    return ok(200, listMessages(ctx.db, { after: after(ctx), limit: Number(ctx.query.get('limit') ?? 100) }));
  });
  router.post('/v1/room/messages', async (ctx) => {
    const who = author(ctx);
    const b = body(ctx);
    const { message, duplicate } = postMessage(ctx.db, who, { body: b.body, clientRequestId: b.clientRequestId, replyTo: b.replyTo });
    if (!duplicate) { try { await triggerMentions(runtime(ctx), message); } catch (err) { console.error('[room] mentions failed:', err instanceof Error ? err.message : err); } }
    return ok(duplicate ? 200 : 201, { message, duplicate });
  });
  router.get('/v1/room/tasks', async (ctx) => {
    author(ctx);
    await sync(ctx);
    return ok(200, { tasks: boardTasks(ctx), columns: ROOM_COLUMNS.map(id => ({ id, label: STATUS_LABEL[id] })) });
  });
  router.post('/v1/room/tasks', (ctx) => {
    const who = author(ctx);
    const b = body(ctx);
    const { task, duplicate } = proposeTask(ctx.db, who, { title: b.title, detail: b.detail, clientRequestId: b.clientRequestId });
    return ok(duplicate ? 200 : 201, { task, duplicate });
  });
  /** Ask Pandesh to give a task to a worker. A cloud worker waits for the owner's approval card; Pause blocks everyone but the owner. */
  router.post('/v1/room/tasks/:id/assign', async (ctx, match) => {
    const who = author(ctx);
    const b = body(ctx);
    const intent = (typeof b.intent === 'string' && b.intent ? b.intent : 'answer') as RoomIntent;
    if (!ROOM_INTENTS.includes(intent)) throw new CoreError('invalid_request', `intent must be one of ${ROOM_INTENTS.join(', ')}`);
    const task = await assignRoomTask(runtime(ctx), match.params.id, String(b.agent ?? ''), who, intent);
    return ok(200, { task });
  });
  /** Say who would like a task: the caller itself, or (owner/ChatGPT relaying) a named member. Assignment is still Pandesh's step. */
  router.post('/v1/room/tasks/:id/interest', (ctx, match) => {
    const who = author(ctx);
    const b = body(ctx);
    return ok(200, { task: expressInterest(ctx.db, match.params.id, typeof b.agent === 'string' && b.agent ? b.agent : who.id) });
  });
  router.post('/v1/room/tasks/:id/accept', (ctx, match) => {
    ownerOnly(ctx, 'accept a task as done');
    getRoomTask(ctx.db, match.params.id);
    return ok(200, { task: acceptTask(ctx.db, match.params.id) });
  });
  /**
   * Build 277: the owner connects (or disconnects) the lead Claude Code. The token goes to the desktop host only, which keeps it in
   * Pandesh's data folder; connecting again replaces it.
   */
  router.post('/v1/room/lead', (ctx) => {
    ownerOnly(ctx, 'connect Claude Code (lead)');
    if (body(ctx).connected === false) {
      if (roomLeadStatus(ctx.db).connected) revokePairing(ctx.db, ROOM_LEAD_PAIRING_ID, 'disconnected by the owner in the Room');
      return ok(200, { lead: roomLeadStatus(ctx.db) });
    }
    const { token } = issueRoomLeadToken(ctx.db);
    return ok(200, { lead: roomLeadStatus(ctx.db), token });
  });
  router.post('/v1/room/pause', (ctx) => {
    ownerOnly(ctx, 'pause or resume the room');
    return ok(200, setPaused(ctx.db, body(ctx).paused === true));
  });
}
