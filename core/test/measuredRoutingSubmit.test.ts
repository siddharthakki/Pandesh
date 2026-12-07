/**
 * Build 242: measured routing through the real submission path. Shadow records the measured decision next to the static
 * selection; 'on' applies it; an explicit pick never meets the router; the input builder falls back to "no GPU view" when
 * no inference coordinator is registered (main without Build 241).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
import { getAttemptContext } from '../domain/attemptContext';
import { measuredRoutingInputFor } from '../runtime/routing/measuredRoutingInput';
import { getRoutingFitOracle, setRoutingFitOracle, type FitOracle } from '../runtime/routing/routingSnapshot';

const G12 = 'gemma4:12b';
const G26 = 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL';
const Q27 = 'qwen3.8:27b-mtp-q4_K_M';
const catalog = { reachable: true, models: [G26, Q27, G12] };
const comfyOracle: FitOracle = {
  previewFit: async (ms) => new Map(ms.map((m) => [m.model, m.model === G12 ? { kind: 'grant' as const, needMiB: 8581, evict: [], reason: 'fits' } : { kind: 'refuse' as const, needMiB: 16186, reason: 'no room beside other GPU users' }])),
  residentModels: async () => new Set<string>(),
};

describe('measured routing on the submission path (Build 242)', () => {
  let dir: string;
  let db: CoreDatabase;
  let conversationId: string;
  let n = 0;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'measured-submit-'));
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    conversationId = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
  });
  afterEach(() => { setRoutingFitOracle(undefined); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const submitAuto = async (text: string, mode: string) => {
    const measuredRouting = await measuredRoutingInputFor({ db, text, hasWorkspace: false, memorySave: false, candidates: [G26, Q27, G12], mode, oracle: comfyOracle });
    const r = submitRequest(db, {
      clientId: 'test-client', currentMessage: text, requestedMode: 'baat_kar', conversationId, capability: { hasWorkspace: false, gitCapable: false },
      correlationId: `c-${++n}`, toolPermissionPolicy: {}, installedModelsCatalog: catalog, ...(measuredRouting ? { measuredRouting } : {}),
    });
    const ev = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'model_selection_decided'", [r.attempt!.id]);
    return { attempt: r.attempt!.id, event: JSON.parse(ev!.metadata) as Record<string, any> };
  };

  it('shadow: the static model runs and the measured choice is recorded with it, without request text', async () => {
    const { attempt, event } = await submitAuto('Remind me tomorrow at 9 to call Dr Zebulon', 'shadow');
    expect(getAttemptContext(db, attempt).selectedModel).toBe(G26);
    expect(event.selectedModel).toBe(G26);
    expect(event.measuredRouting).toMatchObject({ mode: 'shadow', applied: false, measuredModel: G12, staticModel: G26, taskClass: 'everyday_action' });
    expect(JSON.stringify(event)).not.toMatch(/Zebulon/);
    expect(getAttemptContext(db, attempt).modelSelection?.measuredRouting?.measuredModel).toBe(G12);
  });

  it('on: the measured model runs', async () => {
    const { attempt, event } = await submitAuto('Remind me tomorrow at 9 to call the dentist', 'on');
    expect(getAttemptContext(db, attempt).selectedModel).toBe(G12);
    expect(event.selectionReason).toMatch(/^Measured routing:/);
  });

  it('off: nothing measured is built or recorded', async () => {
    const { event } = await submitAuto('Remind me tomorrow at 9 to call the dentist', 'off');
    expect(event.measuredRouting).toBeUndefined();
    expect(event.selectedModel).toBe(G26);
  });

  it('an explicit pick never meets the router, whatever the mode', () => {
    const r = submitRequest(db, {
      clientId: 'test-client', currentMessage: 'Remind me at 9', requestedMode: 'baat_kar', conversationId, capability: { hasWorkspace: false, gitCapable: false },
      correlationId: `c-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: Q27, installedModelsCatalog: catalog,
      measuredRouting: { mode: 'on', task: { text: 'Remind me at 9' } },
    });
    expect(getAttemptContext(db, r.attempt!.id).selectedModel).toBe(Q27);
    expect(getAttemptContext(db, r.attempt!.id).modelSelection?.measuredRouting).toBeUndefined();
  });

  it('no coordinator registered (main without Build 241): no GPU view, routing still works', async () => {
    expect(getRoutingFitOracle()).toBeUndefined();
    const input = await measuredRoutingInputFor({ db, text: 'hi', hasWorkspace: false, memorySave: false, candidates: [G26, G12], mode: 'shadow' });
    expect(input).toEqual({ mode: 'shadow', task: { text: 'hi', hasWorkspace: false, hasImage: false, memorySave: false } });
    setRoutingFitOracle(comfyOracle);
    expect((await measuredRoutingInputFor({ db, text: 'hi', hasWorkspace: false, memorySave: false, candidates: [G26, G12], mode: 'shadow' }))?.snapshot?.fit?.get(G26)?.verdict).toBe('refuse');
  });

  it('an image attachment marks the request as needing sight', async () => {
    db.run("INSERT INTO attachments (id, conversationId, originalName, declaredMimeType, kind, byteSize, status, createdAt) VALUES ('att-1', ?, 'shot.png', 'image/png', 'image', 10, 'ready', ?)", [conversationId, new Date().toISOString()]);
    const input = await measuredRoutingInputFor({ db, text: 'what is this?', hasWorkspace: false, attachmentIds: ['att-1'], memorySave: false, candidates: [G26], mode: 'shadow' });
    expect(input?.task.hasImage).toBe(true);
  });
});
