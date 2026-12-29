/**
 * The front of the prompt stays the same from call to call: only then does a local model keep what it has read (its prompt cache).
 * With every tool of the app, because the fault this is for needed two tools with one name (toolPipeline.ts, oneOfEachName).
 */
import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as path from 'node:path';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { ToolPipeline, type PipelineTool } from '../runtime/toolPipeline';
import { allAdapters } from './support/allTools';
import { createPiHarness, type PiHarness } from './support/piHarness';
import type { ScriptedModelCall, ScriptedReply } from './support/scriptedOllama';

let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });

it('of two tools with one name the first stays, and it is said once', () => {
  const notes: unknown[] = []; const t = (name: string, description: string): PipelineTool => ({ name, description, parameters: { type: 'object' }, execute: async () => ({ content: [] }) } as unknown as PipelineTool);
  const tools = [t('a', '1'), t('b', '1'), t('a', '2'), t('a', '3'), t('c', '1')];
  new ToolPipeline(() => tools, { halted: () => null, started: () => {}, note: (event, m) => notes.push([event, m]) }).adopt();
  expect(tools.map((x) => `${x.name}${(x as { description?: string }).description}`)).toEqual(['a1', 'b1', 'c1']); expect(notes).toEqual([['tool_name_twice', { tools: ['a', 'a'] }]]);
});

it('a website job with every tool of the app sends the same tools and the same beginning with each call', async () => {
  const calls: ScriptedModelCall[] = []; let n = 0;
  h = await createPiHarness({ answer: 'approve', script: (call: ScriptedModelCall): ScriptedReply => {
    if (!call.tools.length) return { text: 'GOOD' };
    calls.push(call); n += 1; return n < 8 ? (n % 2 ? { tool: { name: 'calculate', args: { expression: `${n}+1` } } } : { tool: { name: 'read_file', args: { filePath: 'index.html' } } }) : { text: 'The page is fine.' };
  }, adapters: async (db, dir) => (await allAdapters(db, dir)).registry });
  fs.writeFileSync(path.join(h.workspace, 'index.html'), '<!doctype html><h1>Shop</h1>');
  const ask = 'This folder is the website of my shop. Remind me of nothing, look at index.html, my wish goals, the prices in the menu, the calendar text and the pictures, and tell me whether the page is right.';
  const conv = createConversation(h.db, { mode: 'saath_kar', actor: 'user' }); appendMessage(h.db, conv.id, { role: 'user', content: ask, actor: 'user' });
  const { attempt } = submitRequest(h.db, { clientId: 'desktop', currentMessage: ask, requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: h.workspace, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fake-model',
    toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
  await h.executor.execute(attempt.id);
  expect(calls.length).toBeGreaterThan(6); expect(calls[0].tools).toContain('wish_status');
  for (let i = 1; i < calls.length; i += 1) {
    expect(JSON.stringify(calls[i].toolDefs)).toBe(JSON.stringify(calls[i - 1].toolDefs));
    const before = calls[i - 1].messages.map((m) => JSON.stringify(m)); expect(calls[i].messages.slice(0, before.length).map((m) => JSON.stringify(m)), `call ${i + 1}`).toEqual(before);
  }
}, 60_000);
