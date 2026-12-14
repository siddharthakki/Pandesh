/**
 * Skill learning, as the Pandesh window reads and changes it (host-only: a model or a tool can never change the mode or
 * promote a skill). The mode follows memoryLearning.ts: one stored setting. Promoting here is the same step the approval card
 * performs: the draft folder moves into the skills folder after the same checks. Nothing here grants a permission.
 */
import { CoreError } from '../domain/errors';
import { getSkillLearningSetting, isSkillLearningMode, SKILL_LEARNING_MODES, setSkillLearningMode } from '../domain/skillLearningMode';
import { allSkillRecords } from '../platform/skills/skillLedger';
import { demoteLearned, listLearned, promoteLearned } from '../platform/skills/skillWorkflow';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): string {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
  return p.id;
}
const bodyOf = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' && !Array.isArray(ctx.body) ? ctx.body as Record<string, unknown> : {});

export function registerSkillLearningRoutes(router: Router<ApiContext, ApiResult>, deps: { dataDir: string | null }): void {
  router.get('/v1/skills/learning', (ctx) => {
    requireHost(ctx);
    const setting = getSkillLearningSetting(ctx.db);
    const records = allSkillRecords(ctx.db);
    const learned = listLearned(deps.dataDir ?? undefined).map((l) => ({
      id: l.id, status: l.location === 'skill' ? 'active' : 'draft', version: l.workflow.version, learnedRuns: l.workflow.counters.learned,
      steps: l.workflow.steps.map((s) => ({ tool: s.tool, consequential: s.consequential, checks: s.checks })), supersedes: l.workflow.supersedes ?? null,
      firstLearnedAt: l.workflow.provenance.firstLearnedAt, lastLearnedAt: l.workflow.provenance.lastLearnedAt, record: records.get(l.id) ?? { successes: 0, failures: 0, neutral: 0, uses: 0 },
    }));
    return { status: 200, body: { mode: setting.mode, modes: SKILL_LEARNING_MODES, updatedAt: setting.updatedAt, learned } };
  });
  router.patch('/v1/skills/learning/mode', (ctx) => {
    const who = requireHost(ctx);
    const mode = bodyOf(ctx).mode;
    if (!isSkillLearningMode(mode)) throw new CoreError('invalid_request', `mode must be one of ${SKILL_LEARNING_MODES.join(', ')}`);
    return { status: 200, body: setSkillLearningMode(ctx.db, mode, who) };
  });
  router.post('/v1/skills/learned/:id/promote', async (ctx, match) => {
    requireHost(ctx);
    if (bodyOf(ctx).confirm !== true) throw new CoreError('invalid_request', 'the owner must confirm (confirm: true) after seeing the steps');
    if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder');
    const done = await promoteLearned(deps.dataDir, match.params.id);
    if (!done.ok) throw new CoreError('conflict', done.detail);
    return { status: 200, body: done };
  });
  router.post('/v1/skills/learned/:id/demote', (ctx, match) => {
    requireHost(ctx);
    if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder');
    const done = demoteLearned(deps.dataDir, match.params.id);
    if (!done.ok) throw new CoreError('conflict', done.detail);
    return { status: 200, body: done };
  });
}
