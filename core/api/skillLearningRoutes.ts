/**
 * Skill learning, as the Pandesh window reads and changes it (host-only: a model or a tool can never change the mode or
 * promote a skill). The mode follows memoryLearning.ts: one stored setting. Promoting here is the same step the approval card
 * performs: the draft folder moves into the skills folder after the same checks. Nothing here grants a permission.
 */
import { CoreError } from '../domain/errors';
import { getSkillLearningSetting, isSkillLearningMode, SKILL_LEARNING_MODES, setSkillLearningMode } from '../domain/skillLearningMode';
import { allSkillRecords } from '../platform/skills/skillLedger';
import { demoteLearned, listLearned, promoteLearned } from '../platform/skills/skillWorkflow';
import { exportSkill, inspectSkill, lastUsedSkill, listCatalog, listRecycled, recycleSkill, restoreSkill, setEnabled, setNextTurnSkill } from '../platform/skills/skillAdmin';
import { importHermesSkill, listHermesSkills } from '../platform/skills/hermesSkillDrafts';
import { AGENTS, bringIn, giveTo, listShareable, listShared, SOURCES, takeBack, type Agent, type Source } from '../platform/skills/sharedSkills';
import { learnLastVerified } from '../runtime/skillLearning';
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
  // Skills the owner's Hermes worked out on this PC: see them, bring one in as a draft. Hermes' folder is only read.
  router.get('/v1/skills/hermes', (ctx) => { requireHost(ctx); return { status: 200, body: { skills: deps.dataDir ? listHermesSkills(deps.dataDir) : [] } }; });
  router.post('/v1/skills/hermes/:name/import', async (ctx, match) => {
    requireHost(ctx);
    if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder');
    const done = await importHermesSkill(deps.dataDir, match.params.name);
    if (!done.ok) throw new CoreError('conflict', done.detail);
    return { status: 200, body: done };
  });
  // One shelf for the agents on this PC: what Claude, ChatGPT and Hermes have, and what Pandesh gives them. Each step is a click of the person.
  const agentOf = (v: string): Agent => { if (!(AGENTS as readonly string[]).includes(v)) throw new CoreError('invalid_request', 'unknown agent'); return v as Agent; };
  router.get('/v1/skills/shared', (ctx) => { requireHost(ctx); return { status: 200, body: deps.dataDir ? { ...listShared(deps.dataDir), own: listShareable(deps.dataDir) } : { agents: [], skills: [], own: [] } }; });
  router.post('/v1/skills/shared/:agent/:name/:action', async (ctx, match) => {
    requireHost(ctx);
    if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder');
    const { name, action, agent } = match.params;
    if (action === 'import' && !(SOURCES as readonly string[]).includes(agent)) throw new CoreError('invalid_request', 'unknown source');
    const done = action === 'import' ? await bringIn(deps.dataDir, agent as Source, name) : action === 'give' ? giveTo(deps.dataDir, agentOf(agent), name) : action === 'take-back' ? takeBack(agentOf(agent), name) : null;
    if (!done) throw new CoreError('invalid_request', `unknown action "${action}"`);
    if (!done.ok) throw new CoreError('conflict', done.detail);
    return { status: 200, body: done };
  });
  // ---- the Skills section and the voice commands -----------------------------------------------------------------
  router.get('/v1/skills/catalog', async (ctx) => {
    requireHost(ctx);
    const setting = getSkillLearningSetting(ctx.db);
    return { status: 200, body: { mode: setting.mode, modes: SKILL_LEARNING_MODES, rows: await listCatalog(deps.dataDir ?? undefined, ctx.db), recycled: listRecycled(deps.dataDir ?? undefined) } };
  });
  router.get('/v1/skills/item/:id/inspect', async (ctx, match) => {
    requireHost(ctx);
    const detail = await inspectSkill(deps.dataDir ?? undefined, match.params.id, ctx.db);
    if (!detail) throw new CoreError('not_found', `no skill named "${match.params.id}"`);
    return { status: 200, body: detail };
  });
  router.post('/v1/skills/item/:id/:action', async (ctx, match) => {
    requireHost(ctx);
    if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder');
    const { id, action } = match.params;
    const done = action === 'enable' ? setEnabled(deps.dataDir, id, true)
      : action === 'disable' ? setEnabled(deps.dataDir, id, false)
      : action === 'delete' ? recycleSkill(deps.dataDir, id)
      : action === 'export' ? exportSkill(deps.dataDir, id)
      : action === 'promote' ? await promoteLearned(deps.dataDir, id)
      : action === 'demote' ? demoteLearned(deps.dataDir, id)
      : null;
    if (!done) throw new CoreError('invalid_request', `unknown skill action "${action}"`);
    if (!done.ok) throw new CoreError('conflict', done.detail);
    return { status: 200, body: done };
  });
  router.post('/v1/skills/recycle/:rid/restore', (ctx, match) => {
    requireHost(ctx);
    if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder');
    const done = restoreSkill(deps.dataDir, match.params.rid);
    if (!done.ok) throw new CoreError('conflict', done.detail);
    return { status: 200, body: done };
  });
  // "Use the skill X" / "do it the same way as last time": the next turn of that conversation gets the skill's guidance, once.
  router.post('/v1/skills/next-turn', async (ctx) => {
    requireHost(ctx);
    const b = bodyOf(ctx);
    const conversationId = typeof b.conversationId === 'string' && b.conversationId ? b.conversationId : null;
    const rows = await listCatalog(deps.dataDir ?? undefined, ctx.db);
    const usable = new Map(rows.filter((r) => r.status === 'learned' || r.status === 'user' || r.status === 'imported' || r.status === 'built-in').map((r) => [r.id, r]));
    const skillId = b.useLast === true ? lastUsedSkill(ctx.db, new Set(usable.keys()))?.id : typeof b.skillId === 'string' ? b.skillId : undefined;
    if (!skillId) return { status: 200, body: { ok: false, reason: b.useLast === true ? 'no_last_skill' : 'no_skill' } };
    const row = usable.get(skillId);
    if (!row) return { status: 200, body: { ok: false, reason: 'not_active', skillId } };
    setNextTurnSkill(ctx.db, skillId, conversationId);
    return { status: 200, body: { ok: true, skillId, name: row.name } };
  });
  // "Save this as a skill": the last finished turn of the conversation, if Core verified it.
  router.post('/v1/skills/learn-last', (ctx) => {
    requireHost(ctx);
    const conversationId = typeof bodyOf(ctx).conversationId === 'string' ? String(bodyOf(ctx).conversationId) : null;
    return { status: 200, body: learnLastVerified({ db: ctx.db, dataDir: deps.dataDir ?? undefined, conversationId }) };
  });
}
