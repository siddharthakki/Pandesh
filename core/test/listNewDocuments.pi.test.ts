/** New Office files in a list, through the real executor, mission runner, dispatch and document tool; only the model is scripted. */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterToolResult, createPiHarness, type PiHarness } from './support/piHarness';
import { createApproval, resolveApproval } from '../domain/approvals';
import { createConversation, listMessages } from '../domain/conversations';
import { createMission, getMission } from '../domain/missions';
import { submitRequest } from '../domain/submission';
import { NEW_DOCUMENTS_LINE, newDocumentsIn } from '../domain/permissionModes';
import { createDocumentToolsAdapter } from '../runtime/documentToolsCapability';

let h: PiHarness;
afterEach(async () => { await h.close(); });

/** One job "make costs.xlsx" with nobody there; the person approved the start card in the words it has now, or in those of before. */
async function run(card: string, there = false) {
  h = await createPiHarness({
    answer: 'none', capabilities: [createDocumentToolsAdapter({ browserBin: null })], files: there ? { 'costs.xlsx': 'the old one' } : {},
    script: (call) => (afterToolResult(call) ? { text: 'Done.\nStill open: nothing' } : { tool: { name: 'create_office_document', args: { output: 'costs.xlsx', sheets: [{ name: 'Costs', rows: [['what', 'EUR'], ['seeds', 12]] }], ...(there ? { overwrite: true } : {}) } } }),
  });
  const { db } = h; const conv = createConversation(db, { mode: 'baat_kar', actor: 'user' }); const folder = fs.realpathSync.native(h.workspace);
  const lead = submitRequest(db, { clientId: 'desktop', currentMessage: 'Work through my list', requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: folder, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fake-model', toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'lead' } as unknown as Parameters<typeof submitRequest>[1]).attempt!.id;
  const a = createApproval(db, { attemptId: lead, kind: 'mutation', summary: { toolName: 'mission_start', cardText: card, ...newDocumentsIn(card) }, actor: 'test' });
  resolveApproval(db, a.id, { resolution: 'approved', attemptId: lead, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'host:test', hostVerified: true });
  const m = createMission(db, { conversationId: conv.id, parentAttemptId: lead, clientId: 'desktop', objective: 'Do the jobs of the garden list', workspaceRoot: folder, selectedProvider: 'ollama', selectedModel: 'fake-model', fileGrant: { approvalId: a.id, folder }, list: { maxWorkMs: 3_600_000, until: null },
    steps: [{ agentId: 'operations', title: 'costs', brief: 'Create the workbook costs.xlsx with the costs of the seeds', doneWhen: 'costs.xlsx lists the seeds' }] });
  h.executor.missions().start(m.id);
  const pending = () => db.get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'")!.n;
  await h.waitFor(() => getMission(db, m.id).status !== 'running' || pending() > 0, 'the end or a card', 90_000);
  const file = path.join(folder, 'costs.xlsx');
  const r = { cards: pending(), step: getMission(db, m.id).steps[0], size: fs.existsSync(file) ? fs.statSync(file).size : 0, report: listMessages(db, conv.id).at(-1)?.content ?? '' };
  if (getMission(db, m.id).status === 'running') { h.executor.missions().cancel(m.id); await h.waitFor(() => getMission(db, m.id).status !== 'running', 'the list to stop', 30_000); }
  return r;
}

describe('a new workbook in an unattended list', () => {
  it('is made without a card, and counted in the report', async () => {
    const r = await run(`Pandesh wants to work through a list. ${NEW_DOCUMENTS_LINE}`);
    expect(r.cards).toBe(0); expect(r.size).toBeGreaterThan(1000);
    expect(r.step.artifacts.map((x) => path.basename(x.path))).toEqual(['costs.xlsx']);
    expect(r.report).toMatch(/Files?: `[^`]*costs\.xlsx`/);
  }, 120_000);

  it('asks under a permission from before, and never replaces a workbook that is there', async () => {
    const old = await run('Pandesh wants to work through a list.'); expect([old.cards, old.size]).toEqual([1, 0]); await h.close();
    // Core refuses this one before any card: a file written from scratch would lose what it holds.
    const replace = await run(NEW_DOCUMENTS_LINE, true); expect(replace.size).toBe('the old one'.length); expect(replace.step.status).toBe('failed');
  }, 120_000);
});
