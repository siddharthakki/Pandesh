/**
 * The turn's visible step list (harness slice, Build 257).
 *
 * For a request with several steps the model writes a short plan with `update_plan` and ticks it off as it works.
 * Core keeps the list, streams it to the chat as a live checklist, and at the end of the turn names every step that
 * was not finished, so the closing reply can never quietly skip one.
 *
 * The list is bookkeeping, never evidence: a step marked done proves nothing by itself.
 */

export type PlanStatus = 'pending' | 'in_progress' | 'completed';
export interface PlanItem { content: string; status: PlanStatus }

export const MAX_PLAN_ITEMS = 10;
const MAX_ITEM_CHARS = 80;
const STATUSES: readonly PlanStatus[] = ['pending', 'in_progress', 'completed'];

function clean(text: unknown): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ITEM_CHARS);
  // Never end on a lone high surrogate: a cut through an emoji pair leaves an invalid character that renders broken in the checklist.
  return /[\uD800-\uDBFF]$/.test(s) ? s.slice(0, -1) : s;
}

/**
 * Apply one update_plan call. `items` replaces the whole list; `advance` completes the step in progress and starts
 * the next pending one. Exactly one step stays in progress while work remains.
 */
export function applyPlanUpdate(current: PlanItem[], args: any): { items: PlanItem[]; error?: string } {
  if (Array.isArray(args?.items)) {
    const items: PlanItem[] = [];
    for (const raw of args.items) {
      const content = clean(typeof raw === 'string' ? raw : raw?.content);
      if (!content) continue;
      const status = STATUSES.includes(raw?.status) ? raw.status as PlanStatus : 'pending';
      items.push({ content, status });
    }
    if (!items.length) return { items: current, error: 'The plan needs at least one step with a "content" text.' };
    if (items.length > MAX_PLAN_ITEMS) return { items: current, error: `Keep the plan to ${MAX_PLAN_ITEMS} steps or fewer.` };
    return { items: normalise(items) };
  }
  if (args?.advance === true) {
    if (!current.length) return { items: current, error: 'There is no plan yet: call update_plan with "items" first.' };
    const items = current.map((item) => ({ ...item }));
    const running = items.findIndex((item) => item.status === 'in_progress');
    if (running >= 0) items[running].status = 'completed';
    const next = items.findIndex((item) => item.status === 'pending');
    if (next >= 0) items[next].status = 'in_progress';
    return { items };
  }
  return { items: current, error: 'Pass "items" (the whole plan) or "advance": true.' };
}

/** At most one step in progress; when none is and work remains, the first pending step starts. */
function normalise(items: PlanItem[]): PlanItem[] {
  let seen = false;
  for (const item of items) {
    if (item.status !== 'in_progress') continue;
    if (seen) item.status = 'pending';
    seen = true;
  }
  if (!seen) {
    const first = items.find((item) => item.status === 'pending');
    if (first) first.status = 'in_progress';
  }
  return items;
}

const MARK: Record<PlanStatus, string> = { completed: '[x]', in_progress: '[>]', pending: '[ ]' };

export function renderTurnPlan(items: PlanItem[]): string {
  return items.map((item) => `${MARK[item.status]} ${item.content}`).join('\n');
}

/**
 * Whether Core itself verified the turn's work as complete: the last state-changing call succeeded and its own read-back
 * says it covers what was asked. Clean replay f12-s6 (2026-12-14): the chest was made and checked, the model just never
 * ticked its plan, and the reply ended "0 of 3 done" under a finished task.
 */
export function workVerifiedComplete(
  calls: ReadonlyArray<{ tool: string; status: string; result?: unknown }>,
  isConsequential: (tool: string) => boolean,
  verificationOf: (result: unknown) => { ok: boolean; coversObjective?: boolean; checks: unknown[] } | undefined,
): boolean {
  // The model's own bookkeeping (its plan, its task record) is not the work (q12-s6: update_task_outcome came last).
  const work = calls.filter((c) => isConsequential(c.tool) && c.status !== 'running' && !/^(?:update_plan|update_task_outcome|request_tools)$/.test(c.tool));
  const last = work[work.length - 1];
  if (!last || last.status !== 'completed' || (last.result as { isError?: boolean } | undefined)?.isError) return false;
  const v = verificationOf(last.result);
  return !!v && v.ok && v.coversObjective === true && v.checks.length > 0;
}

/** The closing note for steps the turn did not finish; null when every step is done or there was no plan. */
export function unfinishedPlanNote(items: PlanItem[]): string | null {
  const open = items.filter((item) => item.status !== 'completed');
  if (!items.length || !open.length) return null;
  const names = open.map((item) => `"${item.content}"`).join(', ');
  return `Plan steps not ticked off (${items.length - open.length} of ${items.length} done): ${names}.`;
}

const ACTION_START = /^(?:please\s+)?(?:then\s+|also\s+|finally\s+|first\s+|next\s+)?(?:work\s+out|find(?:\s+out)?|look\s+up|calculate|compute|compare|create|make|write|draft|build|add|check|verify|test|tell|send|email|open|draw|search|read|summari[sz]e|save|fix|run|plan|book|list|convert|download|rename|move|copy|delete|update|install|schedule|remind|set\s+up|translate|research|collect|organi[sz]e|clean|generate|export|print|go\s+to|fill(?:\s+in)?|sort|count|get)\b/i;

/**
 * How many distinct actions the request names (0 when fewer than 3). Clauses split on commas, semicolons, "and",
 * "then" and line breaks (numbered and bulleted lines count); each clause that starts with an action verb is a step.
 */
export function multiStepRequest(text: string): number {
  const clauses = String(text ?? '')
    .split(/\r?\n|[;,:]|\band then\b|\bafter that\b|\bthen\b|\band\b/i)
    .map((c) => c.replace(/^\s*(?:[-*•]|\d+[.)]|step\s+\d+:?)\s*/i, '').trim())
    .filter(Boolean);
  const steps = clauses.filter((c) => ACTION_START.test(c)).length;
  return steps >= 3 ? steps : 0;
}

export const UPDATE_PLAN_DESCRIPTION =
  'Show the person your step list for this request; it appears live in the chat. For 3 or more distinct steps; not for a quick answer. '
  + 'First call: "items" with the whole plan in order, short imperative phrases (at most ~8 words), the first step "in_progress". '
  + 'Then "advance": true as each step finishes. If the plan changes, send "items" again. '
  + 'A step marked done is not proof; the tools that ran are. Steps still open at the end are reported to the person as not finished.';
