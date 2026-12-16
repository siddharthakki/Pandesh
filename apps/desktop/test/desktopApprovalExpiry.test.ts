/**
 * An approval card must never stay on screen as if it were still actionable
 * after Core retired the request (nobody answered it). The card is cleared and
 * the desktop says what actually happened: nothing was approved.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DesktopSession } from '../src/host/desktopSession';
import type { RuntimeEventRecord } from '../../../../core/shared/wireTypes';

interface EmittedEvent {
  kind: string;
  summary?: string;
}

function sessionWithPendingApproval(dataDir: string) {
  const host = new DesktopSession({ productRoot: process.cwd(), dataDir });
  const events: EmittedEvent[] = [];
  const internal = host as unknown as {
    folder: string | null;
    coreState: string;
    active: unknown;
    pending: unknown;
    emit: (event: EmittedEvent) => void;
    handleRuntimeEvent: (event: RuntimeEventRecord) => Promise<void>;
  };
  internal.folder = 'C:\\Projects\\fixture-repo';
  internal.coreState = 'connected';
  internal.active = {
    attemptId: 'att-1', requestId: 'req-1', conversationId: 'conv-1', goal: 'g', tokenBuffer: '', terminal: false,
  };
  internal.pending = {
    card: { approvalId: 'appr-1', gate: 'mutation', toolName: 'web_research', scope: 'search the web', paths: [], detail: 'search the web' },
    envelope: {
      approvalId: 'appr-1', attemptId: 'att-1', expectedAttemptRevision: 1,
      expectedAttemptStatus: 'waiting_for_approval', requestedActionDigest: 'd', frozenContextHash: 'h',
    },
  };
  internal.emit = (event: EmittedEvent) => { events.push(event); };
  return { host, events, internal };
}

function expiredEvent(approvalId: string): RuntimeEventRecord {
  return {
    sequence: 1,
    id: 'revt-1',
    domain: 'approval',
    entityId: approvalId,
    eventType: 'approval_expired',
    actor: 'core:executor',
    clientId: null,
    metadata: { reason: 'no answer was recorded before the request stopped waiting' },
    createdAt: new Date().toISOString(),
    resultingRevision: 2,
  } as unknown as RuntimeEventRecord;
}

describe('an expired approval clears the desktop card', () => {
  it('drops the pending card and states that nothing was approved', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-approval-expired-'));
    const { host, events, internal } = sessionWithPendingApproval(dataDir);

    await internal.handleRuntimeEvent(expiredEvent('appr-1'));

    expect(internal.pending).toBeUndefined();
    const status = events.find((event) => event.kind === 'status');
    expect(status?.summary).toMatch(/expired/i);
    expect(status?.summary).toMatch(/nothing was approved/i);
    expect(status?.summary).not.toMatch(/denied|refused/i);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('leaves an unrelated approval alone', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-approval-expired-other-'));
    const { host, events, internal } = sessionWithPendingApproval(dataDir);

    await internal.handleRuntimeEvent(expiredEvent('appr-other'));

    expect(internal.pending).toBeDefined();
    expect(events.filter((event) => event.kind === 'status')).toHaveLength(0);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});

function supersededEvent(approvalId: string): RuntimeEventRecord {
  return { ...expiredEvent(approvalId), eventType: 'approval_superseded', metadata: {} } as unknown as RuntimeEventRecord;
}
function requestedEvent(approvalId: string): RuntimeEventRecord {
  return { ...expiredEvent(approvalId), eventType: 'approval_requested', metadata: {} } as unknown as RuntimeEventRecord;
}

function action(approvalId: string, status: string, actionable: boolean) {
  return {
    approvalId, attemptId: 'att-1', kind: 'mutation', status, actionable, toolName: 'write_file', arguments: {}, requestedAt: new Date().toISOString(),
    resolvedAt: null, resolution: null, expectedAttemptRevision: 2, expectedAttemptStatus: 'waiting_for_approval',
    requestedActionDigest: 'd2', frozenContextHash: 'h2', revision: 1, presentation: null, outcome: 'pending', invocation: null,
  };
}

describe('Build 326: a superseded approval clears the desktop card, and a new request replaces a stale one', () => {
  it('drops a superseded pending card and says it was replaced, not refused', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-approval-superseded-'));
    const { events, internal } = sessionWithPendingApproval(dataDir);

    await internal.handleRuntimeEvent(supersededEvent('appr-1'));

    expect(internal.pending).toBeUndefined();
    const status = events.find((event) => event.kind === 'status');
    expect(status?.summary).toMatch(/replaced by a newer request/i);
    expect(status?.summary).not.toMatch(/denied|refused|expired/i);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('leaves the card alone when a different approval was superseded', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-approval-superseded-other-'));
    const { events, internal } = sessionWithPendingApproval(dataDir);

    await internal.handleRuntimeEvent(supersededEvent('appr-other'));

    expect(internal.pending).toBeDefined();
    expect(events.filter((event) => event.kind === 'status')).toHaveLength(0);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('a new request replaces a card Core no longer lists as pending, and loads the new one', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-approval-replace-'));
    const { internal } = sessionWithPendingApproval(dataDir);
    const mutable = internal as unknown as { client: unknown };
    mutable.client = { listCapabilityActions: async () => ({ attemptId: 'att-1', actions: [action('appr-1', 'superseded', false), action('appr-2', 'pending', true)] }) };

    await internal.handleRuntimeEvent(requestedEvent('appr-2'));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect((internal.pending as { envelope: { approvalId: string } }).envelope.approvalId).toBe('appr-2');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('a new request never replaces a card that is still pending and actionable', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-approval-keep-'));
    const { internal } = sessionWithPendingApproval(dataDir);
    const mutable = internal as unknown as { client: unknown };
    mutable.client = { listCapabilityActions: async () => ({ attemptId: 'att-1', actions: [action('appr-1', 'pending', true), action('appr-2', 'pending', true)] }) };

    await internal.handleRuntimeEvent(requestedEvent('appr-2'));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect((internal.pending as { envelope: { approvalId: string } }).envelope.approvalId).toBe('appr-1');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
});
