import { describe, expect, it } from 'vitest';
import { applyPlanUpdate, multiStepRequest, renderTurnPlan, unfinishedPlanNote, workVerifiedComplete, type PlanItem } from '../runtime/turnPlan';
import { verificationOf } from '../runtime/turnOutcome';
import { BASE_TOOLS } from '../runtime/chatToolSelection';
import { isCloudSafeTool } from '../runtime/cloudDataBoundary';

describe('the turn plan (harness slice)', () => {
  it('starts the first step, advances one at a time, and keeps one step in progress', () => {
    let plan: PlanItem[] = [];
    const first = applyPlanUpdate(plan, { items: [{ content: 'Read the budget file' }, { content: 'Build the spreadsheet' }, 'Check the totals'] });
    expect(first.error).toBeUndefined();
    plan = first.items;
    expect(plan.map((i) => i.status)).toEqual(['in_progress', 'pending', 'pending']);
    plan = applyPlanUpdate(plan, { advance: true }).items;
    expect(plan.map((i) => i.status)).toEqual(['completed', 'in_progress', 'pending']);
    expect(renderTurnPlan(plan)).toBe('[x] Read the budget file\n[>] Build the spreadsheet\n[ ] Check the totals');
    plan = applyPlanUpdate(applyPlanUpdate(plan, { advance: true }).items, { advance: true }).items;
    expect(plan.every((i) => i.status === 'completed')).toBe(true);
    expect(unfinishedPlanNote(plan)).toBeNull();
  });

  it('names the steps that were not ticked off', () => {
    const plan = applyPlanUpdate([], { items: [{ content: 'Open Paint', status: 'completed' }, { content: 'Draw the house' }, { content: 'Save the picture' }] }).items;
    expect(unfinishedPlanNote(plan)).toBe('Plan steps not ticked off (1 of 3 done): "Draw the house", "Save the picture".');
  });

  it('keeps only one step in progress and refuses an empty, oversized or missing plan', () => {
    const two = applyPlanUpdate([], { items: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'in_progress' }] }).items;
    expect(two.map((i) => i.status)).toEqual(['in_progress', 'pending']);
    expect(applyPlanUpdate([], { items: [{ content: '  ' }] }).error).toMatch(/at least one step/);
    expect(applyPlanUpdate([], { items: Array.from({ length: 11 }, (_, i) => `step ${i}`) }).error).toMatch(/10 steps/);
    expect(applyPlanUpdate([], { advance: true }).error).toMatch(/no plan yet/);
    expect(applyPlanUpdate([], {}).error).toMatch(/Pass "items"/);
    expect(applyPlanUpdate([], { items: ['x'.repeat(200)] }).items[0].content).toHaveLength(80);
  });

  it('never cuts a step text through the middle of an emoji pair', () => {
    // The 80-character cut used to be able to land between the two halves of an emoji, leaving a lone surrogate:
    // the checklist showed a broken character and the recorded plan event carried an invalid JSON escape.
    const step = applyPlanUpdate([], { items: [{ content: 'a'.repeat(79) + '\u{1F600} emoji step' }] }).items[0].content;
    expect(step).toHaveLength(79);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(step)).toBe(false);
  });

  it('recognises a request with several distinct steps, and not a single ask', () => {
    expect(multiStepRequest('Three things please: work out the current time in Tokyo and in New York, calculate how many hours apart they are, and then tell me how many hours from now it will be 9am in Tokyo.')).toBe(3);
    expect(multiStepRequest('1. Read budget.txt\n2. Make a spreadsheet from it\n3. Check the totals\n4. Email it to me')).toBe(4);
    expect(multiStepRequest('Find a pancake recipe, write it into recipe.md and then open it')).toBe(3);
    expect(multiStepRequest('What time is it in Tokyo?')).toBe(0);
    expect(multiStepRequest('Write a poem about cats and dogs')).toBe(0);
    expect(multiStepRequest('Open Paint and draw a house')).toBe(0);
  });

  it('is offered on every request and is safe on a cloud turn', () => {
    expect(BASE_TOOLS.has('update_plan')).toBe(true);
    expect(isCloudSafeTool('update_plan')).toBe(true);
  });
});

describe('a plan the model never ticked off, under work Core verified (clean replay f12-s6)', () => {
  const v = (coversObjective: boolean) => ({ details: { verification: { ok: true, coversObjective, checks: [{ name: 'chest.blend has ChestBody', ok: true }] } } });
  const isC = (t: string) => t === 'blender_run';
  it('is verified complete only when the last state-changing call succeeded and its read-back covers the request', () => {
    expect(workVerifiedComplete([{ tool: 'blender_run', status: 'failed' }, { tool: 'blender_run', status: 'completed', result: v(true) }], isC, verificationOf)).toBe(true);
    expect(workVerifiedComplete([{ tool: 'blender_run', status: 'completed', result: v(false) }], isC, verificationOf)).toBe(false);
    expect(workVerifiedComplete([{ tool: 'blender_run', status: 'completed', result: v(true) }, { tool: 'blender_run', status: 'failed' }], isC, verificationOf)).toBe(false);
    expect(workVerifiedComplete([{ tool: 'blender_run', status: 'completed', result: {} }], isC, verificationOf)).toBe(false);
    expect(workVerifiedComplete([{ tool: 'read_file', status: 'completed', result: v(true) }], isC, verificationOf)).toBe(false);
    expect(workVerifiedComplete([{ tool: 'blender_run', status: 'completed', result: v(true) }, { tool: 'update_task_outcome', status: 'completed', result: {} }], (x) => isC(x) || x === 'update_task_outcome', verificationOf)).toBe(true);
  });
});
