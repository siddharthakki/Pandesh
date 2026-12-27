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

/** Looking at a file changes nothing either, and a question about it needs just that. */
const LOOKS = /^(?:read_file|document_read|document_ocr|media_inspect|list_directory|search_files|find_files|search_content|read_file_outside_workspace|list_directory_outside_workspace|system_query|system_folder_sizes|system_hardware_telemetry|list_printers)$/;
/**
 * "The program in this folder adds wrong. Can you fix it?" is an order with a question mark. It names no file, so "every named file was read" held for
 * none at all, and a repair that was only described passed for the answer from Build 390 to 395 (found 27 Dec 2026 by folderLook.test.ts).
 */
const WORK = String.raw`(?:fix|repair|correct|change|update|replace|rename|move|delete|remove|edit|insert|save|write|create|add(?!\s+(?:\S+\s+){0,3}(?:up|together)\b))`;
const ASKS_FOR_WORK = new RegExp(String.raw`\b(?:can|could|would|will)\s+you\s+(?:(?:please|also|just|then|now|maybe|quickly)\s+)*${WORK}\b|\bplease\s+${WORK}\b|(?:^|[.!?,;:]\s*|\band\s+)(?:fix|repair|correct|change|update)\s+(?:it|this|that|them)\b|(?<!\p{L})(?:kannst|könntest|würdest|kann|könnte)\s+(?:du|sie)\s[^?]{0,120}(?:reparier|korrigier|änder|beheb|ersetz|umbenenn|verschieb|lösch|entfern|speicher|ergänz|einfüg)`, 'iu');

/**
 * "I want to make the pancakes from recipe.txt for 7 people. How much of everything?" - the person cooks, Pandesh reads and reckons. "Make" and a file
 * name made it an order, and the right amounts were marked NOT DONE (27 Dec 2026). A question whose named files were all read is in doubt as well.
 */
function asksAboutWhatWasRead(q: OrderDoubt): boolean {
  if (!/\?/.test(q.requestText) || ASKS_FOR_WORK.test(q.requestText)) return false;
  const read = q.calls.filter((c) => LOOKS.test(c.tool) && c.status === 'completed').map((c) => JSON.stringify(c.args ?? {}).toLowerCase()).join(' ');
  const named = q.requestText.match(new RegExp(NAMES_A_FILE.source, 'gi')) ?? [];
  return named.every((f) => read.includes(f.toLowerCase().replace(/^.*[\\/]/, '')));
}

export interface OrderDoubt { requestText: string; reply: string; calls: readonly Call[]; /** Reminder, note, memory: said in so many words. */ needs: readonly string[]; /** Files the request asks for. */ files: readonly string[]; incomplete: boolean; claimsWithoutTool: boolean }

/** Whether the rule's "order" is in doubt: a real reply, nothing done, and nothing in the request that only an order has. */
export function orderInDoubt(asked: OrderDoubt): boolean {
  // The record holds a step twice: when it began ("running") and how it ended. One that never ended is no plain case.
  const ended = asked.calls.filter((c) => c.status !== 'running'); if (asked.calls.length - ended.length > ended.length) return false;
  const q = { ...asked, calls: ended };
  if (q.incomplete || q.claimsWithoutTool || q.needs.length) return false;
  const aboutRead = asksAboutWhatWasRead(q); // then the files it names are what it is about, not what it wants made
  if (q.files.length && !aboutRead) return false;
  if (NAMES_A_FILE.test(q.requestText) && !aboutRead) return false;
  if (q.calls.some((c) => !(AIDS.test(c.tool) || (aboutRead && LOOKS.test(c.tool) && c.status === 'completed')) || (c.tool === 'web_research' && c.status !== 'completed'))) return false; // something ran or was refused: the records decide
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

const squeeze = (s: string): string => s.replace(/[*_`>]/g, '').replace(/[“”„«»]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const SAYS_ALREADY = /(?<!\p{L})(?:already|nothing (?:to|left to) (?:add|change|do)|no change (?:was |is )?(?:needed|necessary|made)|bereits|schon|nichts zu (?:ändern|ergänzen|tun))(?!\p{L})/iu;
/**
 * "Add that I want a written confirmation": the letter had the sentence, Pandesh read the file, quoted the line and changed nothing. That is the right
 * end of an order, and it was stamped NOT DONE (27 Dec 2026). It counts only when the quoted words really stand in what was read, and nothing
 * but looking happened.
 */
export function alreadyThere(reply: string, calls: readonly Call[], textOf: (result: unknown) => string): boolean {
  if (!SAYS_ALREADY.test(reply)) return false;
  const ended = calls.filter((c) => c.status !== 'running'); if (ended.some((c) => !AIDS.test(c.tool) && !(LOOKS.test(c.tool) && c.status === 'completed'))) return false;
  const read = squeeze(ended.filter((c) => LOOKS.test(c.tool)).map((c) => textOf(c.result)).join('\n')); if (!read) return false;
  return [...reply.matchAll(/["“„»]([^"“”„«»]{25,800})["”“«]/g)].some((m) => read.includes(squeeze(m[1]!).replace(/[.…]+$/, '')));
}
