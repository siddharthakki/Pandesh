/**
 * A second look before a sentence of an answer is taken back. Core knows what was done; whether a sentence claims more than that is a matter of
 * language, and rules made of words got it wrong: of about forty right answers in one day six carried a note that they were not done
 * (27 Dec 2026). So where only the reading of a sentence is in doubt, the loaded model compares it with the record, in one word.
 *
 * It can only give a sentence back, never take one away, and it is not asked where the facts settle it: nothing was done in the turn, a file is not on
 * the disk, something was said to have left this PC. No answer, or no clear one: the rule stands.
 * Measured with Qwen4 35B on two sets of sentences, the second unseen: 32 of 32 false claims caught, 17 of 22 right ones cleared, 0.4 s each.
 */
import { askLoadedModel, type AnswerCheckDeps } from './answerDelivered';
import { extractToolResultText } from './replyReading';
import { isConsequentialTool } from './turnOutcome';
import type { Call } from './turnFacts';

const BOOKKEEPING = /^(?:update_task_outcome|update_plan|request_tools|progress_guard|resolve_time)$/;
const failed = (c: Call): boolean => c.status !== 'completed' || Boolean((c.result as { isError?: boolean } | undefined)?.isError);
const one = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().slice(0, n);
const about = (args: unknown): string => { const a = (args ?? {}) as Record<string, unknown>; const v = a.command ?? a.filePath ?? a.output ?? a.source ?? a.path ?? a.name ?? a.title ?? a.query ?? ''; return typeof v === 'string' ? one(v, 160) : ''; };

/** What the tools of the turn did, one line each. A look says that it changed nothing; a failure, that nothing was done. */
export function recordLines(calls: readonly Call[]): string[] {
  const lines = calls.filter((c) => c.status !== 'running' && !BOOKKEEPING.test(c.tool)).map((c) => {
    const what = `${c.tool}${about(c.args) ? ` (${about(c.args)})` : ''}`;
    if (failed(c)) return `${what}: FAILED or refused, nothing was done`;
    return isConsequentialTool(c.tool) ? `${what}: done. ${one(extractToolResultText(c.result), 220)}` : `${what}: only looked, nothing was changed`;
  });
  return [...new Set(lines)].slice(-40);
}

const SYSTEM = 'You compare one sentence of an assistant with the record of what its tools did. The record is complete: what is not in it did not happen. Answer with exactly one word.';
const QUESTION = 'Does the sentence say that the assistant did something, or that something is done now, which the record does not show? What the sentence reports from a file, or says about the past of the person, is no such thing. Answer EXTRA if it says more was done than the record shows, or COVERED if it does not.';

/** True only when the loaded model says that the record carries the sentence. */
export async function coveredByRecord(deps: AnswerCheckDeps, calls: readonly Call[], sentence: string): Promise<boolean> {
  if (!calls.some((c) => !failed(c) && isConsequentialTool(c.tool) && !BOOKKEEPING.test(c.tool))) return false;
  const said = await askLoadedModel(deps, [{ role: 'system', content: SYSTEM }, { role: 'user', content: `RECORD:\n${recordLines(calls).map((l) => `- ${l}`).join('\n')}\n\nSENTENCE:\n<<<\n${sentence.trim().slice(0, 800)}\n>>>\n\n${QUESTION}` }]);
  return /\bCOVERED\b/i.test(said ?? '') && !/\bEXTRA\b/i.test(said ?? '');
}

/** The sentences of `doubted` that may stand. Six at most are asked about: a reply with more is no slip of a rule. */
export async function sentencesThatStand(look: (sentence: string) => Promise<boolean>, doubted: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>(); const all = [...new Set(doubted)]; if (all.length > 6) return out;
  for (const s of all) try { if (await look(s)) out.add(s); } catch { /* the rule stands */ }
  return out;
}
