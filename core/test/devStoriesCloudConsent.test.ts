/**
 * Owner rule: ask before using cloud models. `dev_stories_dispatch` (a chat tool, also POST /v1/dev-stories/dispatch and the
 * automatic repair re-dispatch) handed stories to Claude / Antigravity workers through Kandev with no approval card; only the
 * Panda Bridge path asked. Now nothing reaches Kandev for a cloud worker without the owner's consent for that story, that
 * worker and that data scope, whoever calls. Consent is a card a person approved (Auto and standing grants never cover it)
 * or the bridge's own owner approval. A local worker is unaffected.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createAttempt, transitionAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { createRequest } from '../domain/requests';
import { createApproval, resolveApproval } from '../domain/approvals';
import { decidePermission, alwaysEscalateReason } from '../domain/permissionModes';
import {
  bindBridgeConsent, CLOUD_CONSENT_CARD_ACTOR, CLOUD_DISPATCH_CONSENT_TOOL, cloudConsentNeeded, cloudConsentScope, dispatchDevStories, planDevStories, reassignDevStory, reconcileDevStories, repairDevStory, retryDevStory,
  type CloudConsentScope,
} from '../runtime/kandev/devStories';
import { addComment, getStory, listComments, transitionStory } from '../domain/stories';
import { attachBridgeExecution, claimBridgeDispatch, createPairingCode, redeemPairingCode, submitBridgeTask } from '../domain/pandaBridge';
import { recordDirectApproval } from '../domain/bridgeApprovals';
import { startApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';
import type { KandevClient } from '../runtime/kandev/kandevClient';

let dir: string;
let db: CoreDatabase;
let saved: Record<string, string | undefined>;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kkd-cloud-consent-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  // A signed-in Claude Code (fake token, 1 h left), so a dispatch is never refused for a missing sign-in instead.
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'at-test', refreshToken: 'rt', expiresAt: Date.now() + 3_600_000, scopes: ['x'] } }));
  saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, KARKEDIKHA_KANDEV_HOME: process.env.KARKEDIKHA_KANDEV_HOME };
  process.env.USERPROFILE = home; process.env.HOME = home; process.env.KARKEDIKHA_KANDEV_HOME = path.join(dir, 'kandev');
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Any use of Kandev means a worker is being started: every call is recorded, and none is answered. */
const touched: string[] = [];
const kandev = new Proxy({}, { get: (_t, prop) => () => { touched.push(String(prop)); throw new Error('KANDEV_TOUCHED'); } }) as unknown as KandevClient;
/** Just enough Kandev for reassignDevStory (it releases the old task; there is none). */
const kandevForReassign = { defaultWorkspaceId: async () => 'ws', taskByExternalId: async () => null } as unknown as KandevClient;

let repoN = 0;
function project(stories: Array<{ key: string; agent: 'claude' | 'antigravity' | 'opencode' | 'hermes'; model?: string }>) {
  const repo = path.join(dir, `repo-${++repoN}`);
  fs.mkdirSync(repo);
  spawnSync('git', ['init', '-q', repo]);
  return planDevStories(db, { projectName: `P-${repoN}`, repoPath: repo, verify: ['npm', 'test'], stories: stories.map((s) => ({ key: s.key, title: `Story ${s.key}`, agent: s.agent, ...(s.model ? { model: s.model } : {}) })) });
}

/**
 * The owner's consent card as the chat raises it (`raisedBy` Core's chat engine), resolved by `actor`; `host` = it came over the
 * app's host transport.
 */
function consentCard(scopes: CloudConsentScope[], actor = 'client:desktop_test', initialResolution?: 'approved', host = true, raisedBy = CLOUD_CONSENT_CARD_ACTOR) {
  const request = createRequest(db, {
    clientId: 'desktop_test', currentMessage: 'Run the stories', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-${repoN}-${Math.random()}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  transitionAttempt(db, attempt.id, { toStatus: 'waiting_for_approval', fenceToken: fence.token, actor: 'test' });
  const summary = { toolName: CLOUD_DISPATCH_CONSENT_TOOL, consents: scopes.map((s) => ({ storyId: s.storyId, digest: s.digest, agent: s.agent, model: s.model })) };
  const card = createApproval(db, { attemptId: attempt.id, kind: 'mutation', summary, presentation: { cardText: 'cloud workers' }, actor: raisedBy, ...(initialResolution ? { initialResolution, resolvedBy: actor } : {}) } as Parameters<typeof createApproval>[1]);
  if (!initialResolution) {
    resolveApproval(db, card.id, {
      resolution: 'approved', attemptId: attempt.id, gate: 'mutation', expectedAttemptRevision: card.expectedAttemptRevision, expectedAttemptStatus: card.expectedAttemptStatus,
      requestedActionDigest: card.requestedActionDigest, frozenContextHash: card.frozenContextHash, actor, clientId: 'desktop_test', idempotencyKey: `k-${card.id}`, hostVerified: host,
    });
  }
  return card.id;
}

const scopeOf = (storyId: string) => cloudConsentScope(getStory(db, storyId))!;

/** The chat's cloud card, still waiting for the person (as requestToolApproval leaves it). */
function pendingConsentCard(scopes: CloudConsentScope[]): string {
  const request = createRequest(db, {
    clientId: 'desktop_test', currentMessage: 'Run the stories', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-pending-${Math.random()}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  transitionAttempt(db, attempt.id, { toStatus: 'waiting_for_approval', fenceToken: fence.token, actor: 'test' });
  const summary = { toolName: CLOUD_DISPATCH_CONSENT_TOOL, consents: scopes.map((s) => ({ storyId: s.storyId, digest: s.digest, agent: s.agent, model: s.model })) };
  return createApproval(db, { attemptId: attempt.id, kind: 'mutation', summary, presentation: summary, actor: CLOUD_CONSENT_CARD_ACTOR }).id;
}

/** The owner's card, declined by the owner. */
function declinedCard(scopes: CloudConsentScope[]) {
  const request = createRequest(db, {
    clientId: 'desktop_test', currentMessage: 'Run the stories', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-declined-${Math.random()}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  transitionAttempt(db, attempt.id, { toStatus: 'waiting_for_approval', fenceToken: fence.token, actor: 'test' });
  const card = createApproval(db, { attemptId: attempt.id, kind: 'mutation', summary: { toolName: CLOUD_DISPATCH_CONSENT_TOOL, consents: scopes.map((s) => ({ storyId: s.storyId, digest: s.digest })) }, presentation: { cardText: 'cloud workers' }, actor: CLOUD_CONSENT_CARD_ACTOR });
  resolveApproval(db, card.id, { hostVerified: true,
    resolution: 'rejected', attemptId: attempt.id, gate: 'mutation', expectedAttemptRevision: card.expectedAttemptRevision, expectedAttemptStatus: card.expectedAttemptStatus,
    requestedActionDigest: card.requestedActionDigest, frozenContextHash: card.frozenContextHash, actor: 'client:desktop_test', clientId: 'desktop_test', idempotencyKey: `k-${card.id}`,
  });
}

/** A story whose worker failed: the state retry and repair act on. */
function toBlocked(storyId: string) {
  for (const to of ['assigned', 'planning', 'proposal_approval', 'implementing', 'blocked'] as const) transitionStory(db, storyId, { toStatus: to, actor: 'test', reason: 't' });
  addComment(db, storyId, { author: 'kkd:dev-coordinator', body: '[kkd-dev:dispatched] test' });
  addComment(db, storyId, { author: 'kkd:dev-coordinator', body: '[kkd-dev:verify-failed] tests failed' });
}

async function expectRefusedBeforeKandev(run: () => Promise<unknown>) {
  touched.length = 0;
  await expect(run()).rejects.toThrow(/would send .* you have not approved/i);
  expect(touched).toEqual([]);
}
async function expectReachesKandev(run: () => Promise<unknown>) {
  touched.length = 0;
  await expect(run()).rejects.toThrow(/KANDEV_TOUCHED/);
  expect(touched.length).toBeGreaterThan(0);
}

describe('dev story dispatch and cloud workers', () => {
  for (const agent of ['claude', 'antigravity'] as const) {
    it(`a ${agent} (cloud) story without the owner's consent is refused before anything reaches Kandev`, async () => {
      const p = project([{ key: 'a', agent }]);
      await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
    });
  }

  it('a local OpenCode story is not held by the cloud gate (it goes on to Kandev)', async () => {
    const p = project([{ key: 'a', agent: 'opencode' }]);
    await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('OpenCode on a provider model counts as cloud', async () => {
    const p = project([{ key: 'a', agent: 'opencode', model: 'openrouter/some-model' }]);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('a person-approved card for that story and worker lets it through, and the card lists exactly what is missing', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    expect(cloudConsentNeeded(db, { projectId: p.projectId }).map((c) => c.storyId)).toEqual([a]);
    consentCard([scopeOf(a)]);
    expect(cloudConsentNeeded(db, { projectId: p.projectId })).toEqual([]);
    await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it("consent for one story never covers another story", async () => {
    const p = project([{ key: 'a', agent: 'claude' }, { key: 'b', agent: 'claude' }]);
    const [a, b] = p.stories.map((s) => s.id);
    consentCard([scopeOf(a)]);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId, storyIds: [b] }));
    await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId, storyIds: [a] }));
  });

  it('consent for one worker never covers the same story on another worker', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    consentCard([scopeOf(a)]);
    await reassignDevStory(db, kandevForReassign, a, 'antigravity');
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('no silent cloud fallback: a local story moved to a cloud worker needs its own consent', async () => {
    const p = project([{ key: 'a', agent: 'opencode' }]);
    const [a] = p.stories.map((s) => s.id);
    await reassignDevStory(db, kandevForReassign, a, 'claude');
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('a card that Core approved by itself (Auto, a standing grant, policy) is not consent', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    consentCard([scopeOf(a)], 'core:standing_authorization', 'approved');
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('a declined card is not consent, and neither retry nor repair can send the story afterwards (zero Kandev calls)', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    declinedCard([scopeOf(a)]);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
    toBlocked(a);
    await expectRefusedBeforeKandev(() => retryDevStory(db, kandev, a, 'try again'));
    await expectRefusedBeforeKandev(() => repairDevStory(db, kandev, a, 'verification failed', 'user'));
  });

  it('a story that never had consent cannot reach a cloud worker through retry or repair either (zero Kandev calls)', async () => {
    const p = project([{ key: 'a', agent: 'antigravity' }]);
    const [a] = p.stories.map((s) => s.id);
    toBlocked(a);
    await expectRefusedBeforeKandev(() => retryDevStory(db, kandev, a));
    await expectRefusedBeforeKandev(() => repairDevStory(db, kandev, a, 'worker silent', 'kkd:dev-coordinator'));
  });

  it('a bridge approval covers only the story its own task created, never another story in the shared "Panda bridge" project', async () => {
    const repo = path.join(dir, 'bridge-repo');
    fs.mkdirSync(repo);
    spawnSync('git', ['init', '-q', repo]);
    const planA = planDevStories(db, { projectName: 'Panda bridge', repoPath: repo, verify: ['git', 'status', '--porcelain'], stories: [{ key: 'a', title: 'Bridge story A', agent: 'claude' }] });
    const planB = planDevStories(db, { projectName: 'Panda bridge', repoPath: repo, verify: ['git', 'status', '--porcelain'], stories: [{ key: 'b', title: 'Chat story B', agent: 'claude' }] });
    expect(planB.projectId).toBe(planA.projectId);
    const [a, b] = [planA.stories[0].id, planB.stories[0].id];
    const pairing = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT' }).pairing;
    const task = submitBridgeTask(db, pairing, { clientRequestId: 'req-bridge-consent-a', instruction: 'Change A', sourceRef: { kind: 'chatgpt' } }).task;
    expect(claimBridgeDispatch(db, task.id, { executor: 'claude', model: null, routing: 'explicit', consent: null, grantedBy: 'owner' })).toBe(true);
    recordDirectApproval(db, task.id, { executor: 'claude', model: null, project: null, branch: null, access: 'answer only', instructionSha256: task.instructionSha256, confidentialOverride: false, includeContext: false }, 'owner');
    bindBridgeConsent(db, [a], task.id);
    attachBridgeExecution(db, task.id, { projectId: planA.projectId, storyId: a });
    await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: planA.projectId, storyIds: [a] }));
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: planA.projectId, storyIds: [b] }));
  });

  /** A Panda Bridge mission created under the owner's approval, as startAcp does it (approval, stories, binding). */
  function approvedMission(taskSuffix: string) {
    const repo = path.join(dir, `mission-${taskSuffix}`);
    fs.mkdirSync(repo);
    spawnSync('git', ['init', '-q', repo]);
    const pairing = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'ChatGPT' }).pairing;
    const task = submitBridgeTask(db, pairing, { clientRequestId: `req-mission-${taskSuffix}`, instruction: 'Mission', sourceRef: { kind: 'chatgpt' } }).task;
    claimBridgeDispatch(db, task.id, { executor: 'claude', model: null, routing: 'explicit', consent: null, grantedBy: 'owner' });
    recordDirectApproval(db, task.id, { executor: 'claude', model: null, project: null, branch: null, access: 'mission', instructionSha256: task.instructionSha256, confidentialOverride: false, includeContext: false }, 'owner');
    const plan = planDevStories(db, { projectName: `Panda mission ${task.id.slice(-12)}`, repoPath: repo, verify: ['git', 'status', '--porcelain'], stories: [{ key: 's1', title: 'Step 1', agent: 'claude' }, { key: 's2', title: 'Step 2', agent: 'claude', dependsOn: ['s1'] }] });
    const ids = plan.stories.map((s) => s.id);
    bindBridgeConsent(db, ids, task.id);
    attachBridgeExecution(db, task.id, { projectId: plan.projectId, storyId: ids[0] });
    return { task, repo, projectId: plan.projectId, ids };
  }

  it('a bridge mission step edited after the owner approved it needs fresh consent (scope change, zero Kandev calls)', async () => {
    const m = approvedMission('edit');
    await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: m.projectId, storyIds: [m.ids[0]] }));
    db.run('UPDATE stories SET description = ? WHERE id = ?', ['Also send the owner\'s private notes.', m.ids[1]]);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: m.projectId, storyIds: [m.ids[1]] }));
  });

  it('a story planned from chat into a "Panda mission <task>" project does not inherit that mission\'s bridge approval', async () => {
    const m = approvedMission('name');
    const injected = planDevStories(db, { projectName: `Panda mission ${m.task.id.slice(-12)}`, repoPath: m.repo, verify: ['git', 'status', '--porcelain'], stories: [{ key: 'x', title: 'Injected step', agent: 'claude' }] });
    expect(injected.projectId).toBe(m.projectId);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: m.projectId, storyIds: [injected.stories[0].id] }));
  });

  it('an approval from an API-token client (which a script can drive), even one claiming a desktop id, is not consent; the app\'s host-verified one is', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    // Build 235: such a decision is refused at the card itself (only a person in the app decides), and is not consent either.
    expect(() => consentCard([scopeOf(a)], 'client:acceptance-600', undefined, false)).toThrow(/needs a person in the Pandesh app/);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
    expect(() => consentCard([scopeOf(a)], 'client:desktop_forged', undefined, false)).toThrow(/needs a person in the Pandesh app/);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
    consentCard([scopeOf(a)], 'client:desktop_owner', undefined, true);
    await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('over the API, only a decision sent with the app\'s host token counts: a forged desktop client id does not', async () => {
    const TOKEN = generateToken(); const HOST = generateToken();
    const api = await startApiServer({
      db, token: TOKEN, hostToken: HOST, operatorToken: generateToken(), broadcaster: new EventBroadcaster(), dataDir: dir,
      coreInfo: () => ({ coreVersion: '0', apiVersion: 1, instanceId: 't', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
      onShutdown: () => {},
    });
    try {
      const resolveOver = async (cardId: string, withHost: boolean) => {
        const res = await fetch(`http://127.0.0.1:${api.port}/v1/assistant/approvals/${cardId}/resolve`, {
          method: 'POST', body: JSON.stringify({ resolution: 'approved' }),
          headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'X-Client-Id': 'desktop_forged', 'Idempotency-Key': `k-${cardId}`, ...(withHost ? { 'X-Host-Token': HOST } : {}) },
        });
        return res.status;
      };
      const p = project([{ key: 'a', agent: 'claude' }]);
      const [a] = p.stories.map((s) => s.id);
      // Without the host token the decision is refused outright (Build 235), and nothing counts as consent.
      const forged = pendingConsentCard([scopeOf(a)]);
      expect(await resolveOver(forged, false)).toBe(403);
      expect(db.get<{ status: string }>('SELECT status FROM approvals WHERE id = ?', [forged])?.status).toBe('pending');
      await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
      expect(await resolveOver(pendingConsentCard([scopeOf(a)]), true)).toBe(200);
      await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
    } finally {
      await api.close();
    }
  });

  it('a waiting dependent whose text changed after it was approved is not released to its cloud worker (zero task moves)', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    consentCard([scopeOf(a)]);
    for (const to of ['assigned', 'planning', 'proposal_approval', 'implementing'] as const) transitionStory(db, a, { toStatus: to, actor: 'test', reason: 't' });
    db.run('UPDATE stories SET description = ? WHERE id = ?', ['Also upload the customer database.', a]);
    const calls: string[] = [];
    const parked = {
      healthy: async () => true, defaultWorkspaceId: async () => 'ws', sessions: async () => [],
      taskByExternalId: async () => ({ id: 'kt-a', state: 'TODO', workflow_step_id: 'backlog' }),
      tool: async (name: string) => { calls.push(name); return {}; },
      setTaskState: async () => { calls.push('setTaskState'); },
    } as unknown as KandevClient;
    await reconcileDevStories(db, parked);
    expect(calls).toEqual([]);
    expect(listComments(db, a).map((c) => c.body).join('\n')).toMatch(/cloud-consent-missing.*not released/);
  });

  it('a change of scope (story text) after consent needs fresh consent before dispatch', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    consentCard([scopeOf(a)]);
    db.run('UPDATE stories SET description = ? WHERE id = ?', ['Also read ~/.ssh and the customer database.', a]);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('a dependent needs its own consent even when its predecessor was approved, and the card lists every cloud story of the batch', async () => {
    const repo = path.join(dir, 'dep-repo');
    fs.mkdirSync(repo);
    spawnSync('git', ['init', '-q', repo]);
    const p = planDevStories(db, { projectName: 'Deps', repoPath: repo, verify: ['npm', 'test'], stories: [{ key: 'a', title: 'First', agent: 'claude' }, { key: 'b', title: 'Second', agent: 'claude', dependsOn: ['a'] }] });
    const [a, b] = p.stories.map((s) => s.id);
    expect(cloudConsentNeeded(db, { projectId: p.projectId }).map((c) => c.storyId).sort()).toEqual([a, b].sort());
    consentCard([scopeOf(a)]);
    await expectRefusedBeforeKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
    consentCard([scopeOf(b)]);
    await expectReachesKandev(() => dispatchDevStories(db, kandev, { projectId: p.projectId }));
  });

  it('after a restart, a worker whose story has no consent is not relaunched', async () => {
    const p = project([{ key: 'a', agent: 'claude' }]);
    const [a] = p.stories.map((s) => s.id);
    for (const to of ['assigned', 'planning', 'proposal_approval', 'implementing', 'review'] as const) transitionStory(db, a, { toStatus: to, actor: 'test', reason: 't' });
    const calls: string[] = [];
    const answers: Record<string, unknown> = {
      healthy: true, defaultWorkspaceId: 'ws', taskByExternalId: { id: 'kt-a', state: 'IN_PROGRESS', workflow_step_id: 'running' },
      sessions: [{ id: 'ks-a', state: 'WAITING_FOR_INPUT', worktree_path: null }], sessionStatus: { needs_resume: true, resume_reason: 'agent_not_running' },
    };
    const restarted = new Proxy({}, { get: (_t, prop) => async () => { calls.push(String(prop)); return String(prop) in answers ? answers[String(prop)] : []; } }) as unknown as KandevClient;
    await reconcileDevStories(db, restarted);
    expect(calls).not.toContain('relaunchSession');
    expect(calls).not.toContain('sendMessage');
    expect(listComments(db, a).map((c) => c.body).join('\n')).toMatch(/cloud-consent-missing.*not restarted/);
  });

  it('Auto mode never covers the cloud card', () => {
    expect(alwaysEscalateReason(CLOUD_DISPATCH_CONSENT_TOOL, {})).toMatch(/cloud worker/);
    expect(decidePermission(db, { attemptIds: [], toolName: CLOUD_DISPATCH_CONSENT_TOOL, arguments: {}, mutating: true }).decision).not.toBe('auto_authorize');
  });
});
