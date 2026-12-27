/**
 * Was that an order, or is the reply the answer? A rule made of words decides the plain cases only. "Name three board games for four
 * people" has the word "game" in it: the rule took it for an order to make one, called a perfect answer NOT DONE and had it done over
 * twice (live 2026-12-23). So when the rule says "order", nothing was called and there is a real reply, the loaded model gets one closed
 * question. No answer, or none that is clear: it was a question.
 */
import { askLoadedModel, type AnswerCheckDeps } from './answerDelivered';
import { announcesNextStep } from './continuePush';
import { announcesWorkStarting } from './assistantStatus';
import { endsOnAnnouncingColon, replyAsksUser, replyDeclinesOrWaits } from './replyReading';
import type { Call } from './turnFacts';

const NAMES_A_FILE = /(?<![\w.])[\w-]+\.(?:[a-z][a-z0-9]{1,4})\b(?!\.\w)|\b[A-Za-z]:[\\/]/i;

/**
 * Aids to thinking: they change nothing on the PC and prove no order. "When am I done with the book?" was worked out with the calculator, the
 * date was right, and the answer was stamped NOT DONE because "something ran" (27 Dec 2026).
 */
const AIDS = /^(?:update_task_outcome|update_plan|request_tools|calculate|money_calculator|resolve_time|get_route|web_research)$/;

export interface OrderDoubt { requestText: string; reply: string; calls: readonly Call[]; /** Reminder, note, memory: said in so many words. */ needs: readonly string[]; /** Files the request asks for. */ files: readonly string[]; incomplete: boolean; claimsWithoutTool: boolean }

/** Whether the rule's "order" is in doubt: a real reply, nothing done, and nothing in the request that only an order has. */
export function orderInDoubt(q: OrderDoubt): boolean {
  if (q.incomplete || q.claimsWithoutTool || q.needs.length || q.files.length || NAMES_A_FILE.test(q.requestText)) return false;
  if (q.calls.some((c) => !AIDS.test(c.tool) || (c.tool === 'web_research' && c.status !== 'completed'))) return false; // something ran or was refused: the records decide
  const tail = q.reply.trim().split(/\n\s*\n/).pop() ?? '';
  return !(announcesWorkStarting(q.reply) || announcesNextStep(tail) || endsOnAnnouncingColon(q.reply) || replyAsksUser(q.reply) || replyDeclinesOrWaits(q.reply));
}

/** "Make a small table of these costs": the table stands in the reply, so it was the answer. */
const WANTS_A_TABLE = /(?<!\p{L})(?:table|tabelle|overview|übersicht|timetable|plan|comparison|vergleich)(?!\p{L})/iu;
const HAS_A_TABLE = /^\|.+\|\s*\n\|[\s:|-]+\|\s*\n\|.+\|/m;

export async function wasAnOrder(deps: AnswerCheckDeps, request: string, reply: string): Promise<boolean> {
  if (WANTS_A_TABLE.test(request) && HAS_A_TABLE.test(reply)) return false;
  const said = await askLoadedModel(deps, [
    { role: 'system', content: 'You read one message of a person and the reply of an assistant. Answer with exactly one word: CHANGE or ANSWER.' },
    { role: 'user', content: `The person wrote:\n<<<\n${request.trim().slice(0, 1_500)}\n>>>\n\nThe assistant replied:\n<<<\n${reply.trim().slice(0, 1_500)}\n>>>\n\nDid the person want something made, changed, sent or opened on the PC, which this text alone does not do (CHANGE)? Or is this reply the answer they wanted (ANSWER)?` },
  ]);
  return /\bCHANGE\b/i.test(said ?? '') && !/\bANSWER\b/i.test(said ?? '');
}
