/**
 * Build 235: the general authorization boundary (reviewer option A). A person on a device (the Pandesh app, or the paired phone
 * through it: the verified host transport) approves, rejects, creates and widens grants; an API-token client, a model or a tool
 * never does, whatever client id it sends; automation only exercises existing grants; Core's lifecycle (expiry, cancellation,
 * reconciliation) still works; a refused attempt has no side effects; authority with no person decision on record is withdrawn.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createRequest } from '../domain/requests';
import { createAttempt, transitionAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { createApproval, expireApproval, expirePendingApprovalsForAttempt, getApproval, resolveApproval } from '../domain/approvals';
import { createConversation } from '../domain/conversations';
import { createStandingAuthorization, getConversationPermissionMode, isActive, listStandingAuthorizations, revokeStandingAuthorization, setConversationPermissionMode } from '../domain/permissionModes';
import { getConnectorPermissions, setConnectorPermission } from '../domain/connectors';
import { GRANT_PROVENANCE_ACTOR, retireUnprovenGrants } from '../domain/grantProvenance';
import { startApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';
import { createComputerUseCapabilityAdapter } from '../runtime/computerUseCapability';

let dir: string;
let db: CoreDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kkd-person-boundary-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A turn waiting on a card, as Core leaves it. */
function pendingCard(toolName = 'write_file') {
  const request = createRequest(db, {
    clientId: 'desktop_x', currentMessage: 'Do it', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-${Math.random()}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  transitionAttempt(db, attempt.id, { toStatus: 'waiting_for_approval', fenceToken: fence.token, actor: 'test' });
  return createApproval(db, { attemptId: attempt.id, kind: 'mutation', summary: { toolName, path: 'C:/x.txt' }, presentation: { cardText: 'Write x.txt' }, actor: 'karkedikha:pi' });
}
const eventCount = (entityId: string) => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events WHERE entityId = ?', [entityId])!.n;

async function withApi<T>(run: (call: (method: string, url: string, body: unknown, who?: 'host' | 'token' | 'model') => Promise<{ status: number; json: any }>) => Promise<T>): Promise<T> {
  const TOKEN = generateToken(); const HOST = generateToken();
  const api = await startApiServer({
    db, token: TOKEN, hostToken: HOST, operatorToken: generateToken(), broadcaster: new EventBroadcaster(), dataDir: dir,
    coreInfo: () => ({ coreVersion: '0', apiVersion: 1, instanceId: 't', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
    onShutdown: () => {},
  });
  try {
    return await run(async (method, url, body, who = 'token') => {
      const res = await fetch(`http://127.0.0.1:${api.port}${url}`, {
        method, body: JSON.stringify(body),
        headers: {
          Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'Idempotency-Key': `k-${Math.random()}`,
          // A forged desktop id on every non-host call: it must prove nothing.
          'X-Client-Id': who === 'model' ? 'model-runtime' : 'desktop_3861252c-forged',
          ...(who === 'host' ? { 'X-Host-Token': HOST } : {}), ...(who === 'model' ? { 'X-Caller-Type': 'model' } : {}),
        },
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    });
  } finally {
    await api.close();
  }
}

const envelope = (c: ReturnType<typeof getApproval>) => ({
  attemptId: c.attemptId, gate: c.kind, expectedAttemptRevision: c.expectedAttemptRevision, expectedAttemptStatus: c.expectedAttemptStatus,
  requestedActionDigest: c.requestedActionDigest, frozenContextHash: c.frozenContextHash,
});

describe('1-3, 7. who can approve or reject a card', () => {
  it('a token client (even sending the desktop\'s id) and a model are refused on every resolve route, with no side effects; the app is accepted', async () => {
    await withApi(async (call) => {
      for (const route of ['/v1/approvals/:id/resolve', '/v1/assistant/approvals/:id/resolve', '/v1/capabilities/approvals/:id/resolve']) {
        for (const who of ['token', 'model'] as const) {
          for (const resolution of ['approved', 'rejected'] as const) {
            const card = pendingCard();
            const before = eventCount(card.id);
            const r = await call('POST', route.replace(':id', card.id), { resolution, ...envelope(card), approvalId: card.id }, who);
            expect(r.status, `${route} ${who} ${resolution}`).toBe(403);
            expect(getApproval(db, card.id).status).toBe('pending'); // no side effect: not resolved, not expired
            expect(eventCount(card.id)).toBe(before);
          }
        }
      }
      // (1) Control: a genuine decision from the app (host transport) goes through.
      const card = pendingCard();
      const ok = await call('POST', `/v1/approvals/${card.id}/resolve`, { resolution: 'approved', ...envelope(card), expectedRevision: card.revision }, 'host');
      expect(ok.status).toBe(200);
      expect(getApproval(db, card.id).status).toBe('approved');
      const resolved = db.get<{ actor: string; hv: number }>("SELECT actor, json_extract(metadata,'$.hostVerified') hv FROM runtime_events WHERE entityId = ? AND eventType = 'approval_resolved'", [card.id])!;
      expect(resolved).toMatchObject({ actor: 'host:jarvis', hv: 1 });
    });
  });

  it('the domain itself refuses a decision that does not carry the verified person flag (no route can skip it)', () => {
    const card = pendingCard();
    expect(() => resolveApproval(db, card.id, { resolution: 'approved', ...envelope(card), actor: 'client:desktop_x' })).toThrow(/needs a person in the Pandesh app/);
    expect(getApproval(db, card.id).status).toBe('pending');
  });
});

describe('4-5. grants: created and widened only by a person; exercised and narrowed by automation', () => {
  it('a token client or a model cannot switch a chat to Auto, create a standing authorization or grant a connector tier; the app can', async () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Grants' });
    await withApi(async (call) => {
      for (const who of ['token', 'model'] as const) {
        expect((await call('POST', `/v1/conversations/${conv.id}/permission-mode`, { mode: 'auto' }, who)).status).toBe(403);
        expect((await call('POST', `/v1/conversations/${conv.id}/authorizations`, { categories: ['web_research_public'], expiresInMinutes: 30 }, who)).status).toBe(403);
      }
      expect(getConversationPermissionMode(db, conv.id)).toBe('ask');
      expect(listStandingAuthorizations(db, conv.id)).toHaveLength(0);
      // Narrowing is anyone's: Ask -> Plan Only by a token client.
      expect((await call('POST', `/v1/conversations/${conv.id}/permission-mode`, { mode: 'plan' }, 'token')).status).toBe(200);
      // ...and widening back is not.
      expect((await call('POST', `/v1/conversations/${conv.id}/permission-mode`, { mode: 'ask' }, 'token')).status).toBe(403);
      // Control: the person in the app widens and grants.
      expect((await call('POST', `/v1/conversations/${conv.id}/permission-mode`, { mode: 'auto' }, 'host')).status).toBe(200);
      const granted = await call('POST', `/v1/conversations/${conv.id}/authorizations`, { categories: ['web_research_public'], expiresInMinutes: 30 }, 'host');
      expect(granted.status).toBe(201);
      expect(listStandingAuthorizations(db, conv.id)[0].createdBy).toBe('host:jarvis');
      // Revoking (narrowing) stays open to automation.
      expect((await call('POST', `/v1/authorizations/${granted.json.id}/revoke`, { reason: 'done' }, 'token')).status).toBe(200);
    });
  });

  it('connector tiers: granting needs the app, withdrawing does not', () => {
    expect(() => setConnectorPermission(db, { connectorId: 'gmail', tier: 'read', granted: true, actor: 'client:x' })).toThrow(/needs a person/);
    expect(getConnectorPermissions(db, 'gmail').read).toBe(false);
    setConnectorPermission(db, { connectorId: 'gmail', tier: 'read', granted: true, actor: 'host:jarvis', hostVerified: true });
    expect(getConnectorPermissions(db, 'gmail').read).toBe(true);
    setConnectorPermission(db, { connectorId: 'gmail', tier: 'read', granted: false, actor: 'client:x' });
    expect(getConnectorPermissions(db, 'gmail').read).toBe(false);
  });
});

describe('6. Core\'s lifecycle still works without a person', () => {
  it('expiry, cancellation and narrowing are Core\'s or anyone\'s; they never need the app', () => {
    const a = pendingCard();
    expireApproval(db, a.id, { actor: 'core:cancellation-recovery', reason: 'owner ended' });
    expect(getApproval(db, a.id).status).toBe('expired');
    const b = pendingCard();
    expirePendingApprovalsForAttempt(db, b.attemptId, { actor: 'core:executor', reason: 'cancelled' });
    expect(getApproval(db, b.id).status).toBe('expired');
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Narrow' });
    setConversationPermissionMode(db, conv.id, 'auto', 'host:jarvis', true);
    const auth = createStandingAuthorization(db, { conversationId: conv.id, categories: ['web_research_public'], expiresInMinutes: 30, actor: 'host:jarvis', hostVerified: true });
    expect(revokeStandingAuthorization(db, auth.id, 'core:executor').revokedAt).toBeTruthy();
    expect(setConversationPermissionMode(db, conv.id, 'ask', 'client:automation').mode).toBe('ask');
  });
});

describe('authority with no person decision on record is withdrawn (Build 235 start-up sweep)', () => {
  it('withdraws token-granted connector tiers, Auto chats, standing authorizations and running mission authorizations; keeps the app\'s; a second run writes nothing', () => {
    // As Builds <= 234 recorded them: granted by the desktop's plain bearer token (a client actor).
    db.run("INSERT INTO connector_permissions (connectorId, tier, granted, updatedAt, updatedBy) VALUES ('gmail','execute',1,'2026-11-18T00:00:00Z','client:desktop_3861'), ('google_calendar','read',1,'2026-11-18T00:00:00Z','host:jarvis')");
    const old = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Old auto' });
    const kept = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Person auto' });
    db.run("INSERT INTO conversation_permission_modes (conversationId, mode, updatedAt, updatedBy) VALUES (?, 'auto', '2026-11-05T00:00:00Z', 'client:desktop_3861'), (?, 'auto', '2026-11-30T00:00:00Z', 'host:jarvis')", [old.id, kept.id]);
    const keptAuth = createStandingAuthorization(db, { conversationId: kept.id, categories: ['web_research_public'], expiresInMinutes: 60, actor: 'host:jarvis', hostVerified: true });
    const oldAuth = createStandingAuthorization(db, { conversationId: kept.id, categories: ['web_research_public'], expiresInMinutes: 60, actor: 'host:jarvis', hostVerified: true });
    db.run("UPDATE standing_authorizations SET createdBy = 'client:acceptance-600' WHERE id = ?", [oldAuth.id]);
    const running = pendingCard();
    db.run("INSERT INTO mission_authorizations (id, attemptId, digest, envelopeJson, status, authorizedAt, authorizedBy, createdAt) VALUES ('ma_old', ?, 'd', '{}', 'authorized', '2026-11-30T00:00:00Z', 'client:acceptance-600', '2026-11-30T00:00:00Z')", [running.attemptId]);

    const sweep = retireUnprovenGrants(db);
    expect(sweep.connectorPermissions).toEqual(['gmail:execute']);
    expect(sweep.autoChats).toEqual([old.id]);
    expect(sweep.standingAuthorizations).toEqual([oldAuth.id]);
    expect(sweep.missionAuthorizations).toEqual(['ma_old']);
    expect(getConnectorPermissions(db, 'gmail').execute).toBe(false);
    expect(getConnectorPermissions(db, 'google_calendar').read).toBe(true);
    expect(getConversationPermissionMode(db, old.id)).toBe('ask');
    expect(getConversationPermissionMode(db, kept.id)).toBe('auto');
    expect(isActive(listStandingAuthorizations(db, kept.id).find((a) => a.id === keptAuth.id)!)).toBe(true);
    expect(db.get<{ status: string }>("SELECT status FROM mission_authorizations WHERE id = 'ma_old'")!.status).toBe('rejected');
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events WHERE actor = ?', [GRANT_PROVENANCE_ACTOR])!.n).toBeGreaterThan(0);

    // Idempotent and bounded: run it many times with nothing changed, nothing is written.
    const total = () => db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM runtime_events) + (SELECT COUNT(*) FROM connector_permissions WHERE granted = 1) AS n')!.n;
    const before = total();
    for (let i = 0; i < 200; i++) expect(retireUnprovenGrants(db)).toEqual({ connectorPermissions: [], autoChats: [], standingAuthorizations: [], missionAuthorizations: [] });
    expect(total()).toBe(before);
  });
});

describe('4. Pandesh never operates its own windows (an agent cannot click its own approval through desktop automation)', () => {
  it('desktop_act checks the target window against Core and the app that started it, before it touches the window', async () => {
    const scripts: string[] = [];
    const adapter = createComputerUseCapabilityAdapter({ runScript: (async (script: string) => { scripts.push(script); return { succeeded: true, output: "NOT DONE: 'Pandesh' is a Pandesh window.", exitCode: 3 }; }) as never });
    // Since 2026-12-15 desktop_act only reads (CU-1), so a click on 'Allow' is refused outright; the read keeps the window check.
    expect((await adapter.run({ id: '0', name: 'desktop_act', arguments: { action: 'click', window: 'Pandesh', element: 'Allow' } } as never)).status).toBe('failed');
    expect(scripts).toHaveLength(0);
    const r = await adapter.run({ id: '1', name: 'desktop_act', arguments: { action: 'read', window: 'Pandesh' } } as never);
    expect(r.status).toBe('failed');
    expect(scripts[0]).toContain(`$OwnPids = @(${process.pid}, ${process.ppid})`);
    const check = scripts[0].indexOf("is a Pandesh window");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(scripts[0].indexOf('SetForegroundWindow([IntPtr]$win'));
    expect(check).toBeLessThan(scripts[0].indexOf('$p.Invoke()'));
  });

  it.skipIf(process.platform !== 'win32' || Boolean(process.env.CI))('for real: a visible window titled "Pandesh …" is refused, while a PandeshTest window is operable', async () => {
    const show = (title: string) => spawn('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Text = '${title}'; $f.ShowDialog()`], { windowsHide: false });
    const own = show('Pandesh approvals boundary test');
    const other = show('PandeshTest boundary window');
    try {
      await new Promise((r) => setTimeout(r, 4000));
      const adapter = createComputerUseCapabilityAdapter();
      const refused = await adapter.run({ id: '2', name: 'desktop_act', arguments: { action: 'read', window: 'Pandesh approvals boundary test' } } as never);
      expect(refused.status).toBe('failed');
      expect(refused.output).toMatch(/is a Pandesh window/);
      const allowed = await adapter.run({ id: '3', name: 'desktop_act', arguments: { action: 'read', window: 'PandeshTest boundary window' } } as never);
      expect(allowed.output).not.toMatch(/is a Pandesh window/);
    } finally {
      own.kill(); other.kill();
    }
  }, 60_000);
});
