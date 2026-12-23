/**
 * A list through the real executor, mission runner and engine; only the model server is scripted. Live 2026-12-22: Gemma was picked, one job was
 * handed to a 27B model, and that attempt asked again for a folder the person had allowed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { createApproval, resolveApproval } from '../domain/approvals';
import { createConversation, listMessages } from '../domain/conversations';
import { createMission, getMission } from '../domain/missions';
import { submitRequest } from '../domain/submission';
import type { InstalledModel } from '../runtime/escalation';

const SMALL = 'gemma4:12b'; const BIG = 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL';
let h: PiHarness;
afterEach(async () => { await h.close(); });

async function run(picked: boolean) {
  const used: string[] = []; let looked = 0;
  h = await createPiHarness({
    answer: 'none', // nobody is there: any card would stay open
    script: (call) => {
      const model = call.model ?? ''; used.push(model);
      if (model === SMALL) return { text: 'Here is how you could write that file yourself.' };
      return JSON.stringify(call.messages).includes('Successfully wrote') ? { text: 'I wrote notes.txt.\nStill open: nothing' } : { tool: { name: 'write_file', args: { filePath: 'notes.txt', content: 'water the beds\n' } } };
    },
  });
  // What the desktop app gives the executor: the models that are installed (the harness gives none, and then nothing could take over).
  (h.executor as unknown as { escalationInventory: () => Promise<InstalledModel[]> }).escalationInventory = async () => { looked += 1; return [{ name: SMALL, paramsB: 11.9, capabilities: ['completion', 'tools'] }, { name: BIG, paramsB: 25.2, capabilities: ['completion', 'tools'] }]; };
  const { db } = h; const conv = createConversation(db, { mode: 'baat_kar', actor: 'user' }); const folder = fs.realpathSync.native(h.workspace);
  const lead = submitRequest(db, { clientId: 'desktop', currentMessage: 'Work through my list', requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: folder, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: SMALL, toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'lead',
    modelSelection: { requiredCapabilities: { readOnlyExplanation: true, repositoryExploration: false, toolCalling: true, fileModification: false, codingComplexity: 'none', contextRequirement: 'small', vision: false, validationAndRepair: false }, selectedProvider: 'ollama', selectedModel: SMALL, selectionReason: 't', suitabilitySummary: 't', userOverrode: picked, candidates: [], escalationCandidates: [] } } as unknown as Parameters<typeof submitRequest>[1]).attempt!.id;
  const a = createApproval(db, { attemptId: lead, kind: 'mutation', summary: { toolName: 'mission_start' }, actor: 'test' });
  resolveApproval(db, a.id, { resolution: 'approved', attemptId: lead, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true });
  const m = createMission(db, { conversationId: conv.id, parentAttemptId: lead, clientId: 'desktop', objective: 'Do the jobs of the garden list', workspaceRoot: folder, selectedProvider: 'ollama', selectedModel: SMALL, fileGrant: { approvalId: a.id, folder }, list: { maxWorkMs: 3_600_000, until: null },
    steps: [{ agentId: 'operations', title: 'notes', brief: 'Create the file notes.txt with the line "water the beds"', doneWhen: 'notes.txt holds the line' }] });
  h.executor.missions().start(m.id);
  await h.waitFor(() => getMission(db, m.id).status !== 'running', 'the list to end', 90_000);
  const count = (sql: string) => db.get<{ n: number }>(sql)!.n;
  return { looked, used: new Set(used), step: getMission(db, m.id).steps[0], cards: count("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'"), handedOver: count("SELECT COUNT(DISTINCT entityId) AS n FROM runtime_events WHERE eventType IN ('attempt_escalated', 'attempt_rerouted')"),
    report: listMessages(db, conv.id).at(-1)!.content, wrote: fs.existsSync(path.join(folder, 'notes.txt')) };
}

describe('a job that the model does not get done', () => {
  it('stays with the picked model and ends open', async () => {
    const r = await run(true);
    expect([...r.used]).toEqual([SMALL]);
    expect(r).toMatchObject({ looked: 0, handedOver: 0, cards: 0, wrote: false, step: { status: 'failed' } });
    expect(r.report).toContain(`Model: ${SMALL}, for every job that ran.`);
  }, 120_000);

  it('with Auto goes to the next model, which writes in the allowed folder without a card, and the report says so', async () => {
    const r = await run(false);
    // The list runner saw that the file is missing and gave the job to the next model itself; the turn's own escalation is not in it.
    expect([...r.used]).toEqual([SMALL, BIG]);
    expect(r).toMatchObject({ handedOver: 0, cards: 0, wrote: true });
    expect(r.report).toContain(`Models: job 1: ${SMALL}, then ${BIG} (handed over).`);
  }, 120_000);
});
