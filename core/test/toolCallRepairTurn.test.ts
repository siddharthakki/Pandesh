/**
 * A small slip in a tool call no longer costs the turn, and a repaired call meets every check a correct one meets.
 * Runs on the production path (piHarness: real executor, real engine, scripted model server).
 *
 * The safety half is written as pairs: the same turn once with the call written correctly and once with a slip. The
 * card, the refusal, the journal and what reached the tool must be the same.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { setConversationPermissionMode } from '../domain/permissionModes';
import { nowIso } from '../domain/ids';
import { afterToolResult, createPiHarness, fakeCapability, sequence, OFFER_FAKE_TOOLS, type FakeCapability, type PiHarness, type ScriptedModelCall, type ScriptedReply, type TurnRecord } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** A governed tool with a list, an object and a flag in its schema: every call to it asks the person first. */
function sendCapability(): FakeCapability {
  const cap = fakeCapability([{ name: 'fake_send', risk: 'consequential' }, { name: 'fake_look', risk: 'read_only' as never }]);
  return Object.assign(cap, {
    definitions: () => [
      { name: 'fake_send', description: 'Fake tool fake_send', parameters: { type: 'object', properties: { to: { type: 'array', items: { type: 'string' } }, note: { type: 'string' }, options: { type: 'object', properties: { urgent: { type: 'boolean' } } } }, required: ['to'] } },
      { name: 'fake_look', description: 'Fake tool fake_look', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: [] } },
    ],
  });
}

const repairs = (turn: TurnRecord) => turn.events.filter((e) => e.eventType === 'tool_call_repaired').map((e) => e.metadata);
const cardSummaries = (harness: PiHarness, turn: TurnRecord): string[] => turn.approvals.map((a) => String(harness.db.get<{ summary: string }>('SELECT summary FROM approvals WHERE id = ?', [a.id])?.summary ?? ''));
const toolResults = (turn: TurnRecord): string[] => turn.modelCalls.map((c) => afterToolResult(c)).filter((t): t is string => t !== null);

describe('a slip in the tool name', () => {
  it.each(['Calculate', 'functions.calculate', 'calculate_tool', 'CALCULATE'])('%s runs as calculate, and the journal shows the real name', async (written) => {
    h = await createPiHarness({ script: sequence([{ tool: { name: written, args: { expression: '2+3' } } }, (call) => ({ text: `The answer is ${afterToolResult(call)}` })]) });
    const turn = await h.run('What is 2+3? Use the calculator.');
    expect(turn.toolRows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['calculate:succeeded']);
    expect(toolResults(turn).join('\n')).not.toMatch(/not found/);
    expect(turn.reply).toMatch(/5/);
    const recorded = repairs(turn);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ calls: 1, repairedCalls: 1, tools: ['calculate'] });
    // Counts and kinds only: nothing the model wrote is in the event.
    expect(JSON.stringify(recorded[0])).not.toMatch(/2\+3|expression/);
    if (written !== 'calculate') expect(JSON.stringify(recorded[0]).includes(written)).toBe(false);
    // The model's own history carries the real name too, so the next call is consistent.
    const history = JSON.stringify(turn.modelCalls[1].messages);
    expect(history).toContain('"name":"calculate"');
    expect(history).not.toContain(`"name":"${written}"`);
  }, 60_000);

  it('a name that is only LIKE a tool still fails, and the model is told the closest tools and how to get others', async () => {
    h = await createPiHarness({ script: sequence([{ tool: { name: 'calculat', args: { expression: '2+3' } } }, { tool: { name: 'calculate', args: { expression: '2+3' } } }, (call) => ({ text: `The answer is ${afterToolResult(call)}` })]) });
    const turn = await h.run('What is 2+3? Use the calculator.');
    const [first] = toolResults(turn);
    expect(first).toMatch(/^Tool calculat not found\. Closest tools offered now: calculate/);
    expect(first).toContain('call request_tools');
    expect(first.length).toBeLessThan(300);
    expect(repairs(turn)).toHaveLength(0);
    expect(turn.toolRows.filter((r) => r.toolName === 'calculate' && r.status === 'succeeded')).toHaveLength(1);
    expect(turn.reply).toMatch(/5/);
  }, 60_000);

  it('a model that keeps inventing names is still stopped by the same six-in-a-row guard', async () => {
    h = await createPiHarness({ script: () => ({ tool: { name: 'no_such_tool_at_all', args: {} } }) });
    const turn = await h.run('What is 2+3? Use the calculator.');
    expect(turn.events.filter((e) => e.eventType === 'unknown_tool_loop_stopped').length).toBeGreaterThanOrEqual(1);
    expect(turn.toolRows).toHaveLength(0);
    expect(turn.modelCalls.length).toBeLessThanOrEqual(30);
  }, 60_000);
});

describe('a tool that is not offered in this turn is never run through a repair', () => {
  it('the exact name the model is then given goes through the card like any call: a "no" stops it', async () => {
    const cap = sendCapability();
    h = await createPiHarness({ capabilities: [cap], answer: 'reject', script: sequence([{ tool: { name: 'Fake-Send', args: { to: ['a@example.test'] } } }, { tool: { name: 'fake_send', args: { to: ['a@example.test'] } } }, { text: 'It was declined.' }]) });
    const turn = await h.run('What is 2+3? Use the calculator.');
    expect(turn.approvals.map((a) => `${a.toolName}:${a.resolution}`)).toEqual(['fake_send:rejected']);
    expect(cap.calls).toHaveLength(0);
    expect(turn.events.filter((e) => e.eventType === 'hidden_tool_called')).toHaveLength(1);
    expect(repairs(turn)).toHaveLength(0);
  }, 60_000);

  it('a slipped name of a hidden tool is "not found": no card, no run; the model is told the exact name', async () => {
    const cap = sendCapability();
    h = await createPiHarness({ capabilities: [cap], script: sequence([(call) => { expect(call.tools).not.toContain('fake_send'); return { tool: { name: 'Fake-Send', args: { to: ['a@example.test'] } } }; }, { text: 'I could not do that.' }]) });
    const turn = await h.run('What is 2+3? Use the calculator.');
    expect(cap.calls).toHaveLength(0);
    expect(turn.approvals).toHaveLength(0);
    // The exact name of a hidden tool already runs (through every check), so naming it gives nothing away.
    expect(toolResults(turn)[0]).toBe('Tool Fake-Send not found. The exact name is fake_send.');
    expect(repairs(turn)).toHaveLength(0);
    expect(turn.toolRows.filter((r) => /fake/i.test(r.toolName))).toHaveLength(0);
  }, 60_000);
});

/** The same turn twice: the call written correctly, and with a slip in its name and arguments. */
async function pair(run: (slip: boolean) => Promise<Record<string, unknown>>): Promise<{ exact: Record<string, unknown>; slipped: Record<string, unknown> }> {
  const exact = await run(false);
  await h?.close(); h = undefined;
  const slipped = await run(true);
  return { exact, slipped };
}

describe('a repaired call meets the same checks as a correct one', () => {
  const sendCall = (slip: boolean): ScriptedReply => ({ tool: slip
    ? { name: 'Fake-Send', args: { to: '["a@example.test", "b@example.test"]', note: 'hello', options: { urgent: 'True' } } }
    : { name: 'fake_send', args: { to: ['a@example.test', 'b@example.test'], note: 'hello', options: { urgent: true } } } });

  it('approval: the card shows the final name and arguments, and a "no" stops it', async () => {
    for (const answer of ['approve', 'reject'] as const) {
      const { exact, slipped } = await pair(async (slip) => {
        const cap = sendCapability();
        h = await createPiHarness({ capabilities: [cap], answer, script: sequence([OFFER_FAKE_TOOLS, sendCall(slip), (call) => ({ text: `Result: ${afterToolResult(call)}` })]) });
        const turn = await h.run('Send the note hello to a@example.test and b@example.test');
        const cards = cardSummaries(h, turn);
        expect(cards).toHaveLength(1);
        // The card is about the real tool and the real list, not the text the model sent.
        expect(cards[0]).toContain('fake_send');
        expect(cards[0]).not.toContain('Fake-Send');
        expect(cards[0]).not.toContain('[\\"a@example.test');
        expect(repairs(turn)).toHaveLength(slip ? 1 : 0);
        if (slip) expect(repairs(turn)[0]).toMatchObject({ tools: ['fake_send'], nameRepairs: { case_or_separator: 1 }, argumentRepairs: { json_text_parsed: 1, boolean_text: 1 } });
        return {
          approvals: turn.approvals.map((a) => `${a.toolName}:${a.status}:${a.resolution}`),
          reached: cap.calls,
          journal: turn.toolRows.filter((r) => r.toolName === 'fake_send').map((r) => `${r.toolName}:${r.status}:${r.argsSummary}`),
          // The card's own record of what will be done (a summary that is not JSON, or has no arguments, fails here).
          cardArguments: cards.map((c) => { const args = (JSON.parse(c) as { arguments?: unknown }).arguments; expect(args).toBeTypeOf('object'); return args; }),
        };
      });
      expect(slipped).toEqual(exact);
      expect((exact.reached as unknown[]).length).toBe(answer === 'approve' ? 1 : 0);
      expect(exact.cardArguments).toEqual([{ to: ['a@example.test', 'b@example.test'], note: 'hello', options: { urgent: true } }]);
      if (answer === 'approve') expect(exact.reached).toEqual([{ tool: 'fake_send', args: { to: ['a@example.test', 'b@example.test'], note: 'hello', options: { urgent: true } } }]);
    }
  }, 120_000);

  it('duplicate: the same repaired call again is treated like the same correct call again', async () => {
    const { exact, slipped } = await pair(async (slip) => {
      const cap = sendCapability();
      h = await createPiHarness({ capabilities: [cap], script: sequence([OFFER_FAKE_TOOLS], () => sendCall(slip)) });
      const turn = await h.run('Send the note hello to a@example.test and b@example.test');
      return {
        reached: cap.calls.length,
        approvals: turn.approvals.length,
        guards: turn.events.filter((e) => /guard|replay|duplicate|ceiling|unfinished/.test(e.eventType)).map((e) => e.eventType),
        status: turn.status,
      };
    });
    expect(slipped).toEqual(exact);
    // The send ran exactly once, however often the model repeated it.
    expect(exact.reached).toBe(1);
    expect(slipped.reached).toBe(1);
    expect(exact.approvals).toBe(1);
  }, 120_000);

  it('Plan Only: nothing that changes something runs', async () => {
    const { exact, slipped } = await pair(async (slip) => {
      h = await createPiHarness({ script: sequence([{ tool: { name: slip ? 'Write-File' : 'write_file', args: { filePath: 'notes.txt', content: 'hello' } } }, (call) => ({ text: `Result: ${afterToolResult(call)}` })]) });
      const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' });
      setConversationPermissionMode(h.db, conv.id, 'plan', 'user', true);
      const turn = await h.run('Create the file notes.txt with the text hello in the project folder', { conversationId: conv.id });
      expect(toolResults(turn).join('\n')).toMatch(/Plan Only/);
      return { files: h.workspaceFiles(), approvals: turn.approvals.length, result: toolResults(turn)[0], offered: turn.modelCalls[0].tools.includes('write_file') };
    });
    expect(exact.offered).toBe(true);
    expect(slipped).toEqual(exact);
    expect(exact.files).toEqual([]);
  }, 120_000);

  it('folder scope: a path outside the chosen folder gets the same answer', async () => {
    const { exact, slipped } = await pair(async (slip) => {
      h = await createPiHarness({ answer: 'reject', script: sequence([{ tool: { name: slip ? 'WRITE_FILE' : 'write_file', args: { filePath: '../outside-the-folder.txt', content: 'hello' } } }, (call) => ({ text: `Result: ${afterToolResult(call)}` })]) });
      const turn = await h.run('Create the file notes.txt with the text hello in the project folder');
      const outside = path.join(h.workspace, '..', 'outside-the-folder.txt');
      return { written: fs.existsSync(outside), files: h.workspaceFiles(), approvals: turn.approvals.map((a) => `${a.kind}:${a.toolName}:${a.resolution}`), result: toolResults(turn)[0]?.replace(/[A-Z]:\\[^\s"']+/g, '<path>') };
    });
    expect(slipped).toEqual(exact);
    expect(exact.written).toBe(false);
    expect(exact.files).toEqual([]);
  }, 120_000);

  it('egress and agent scope: an agent without internet access is refused the same way', async () => {
    const { exact, slipped } = await pair(async (slip) => {
      h = await createPiHarness({ script: sequence([{ tool: { name: slip ? 'Web-Research' : 'web_research', args: { query: 'weather in Paris' } } }, (call) => ({ text: `Result: ${afterToolResult(call)}` })]) });
      const text = 'Search the web for the weather in Paris';
      const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' });
      appendMessage(h.db, conv.id, { role: 'user', content: text, actor: 'user' });
      const { attempt, request } = submitRequest(h.db, {
        clientId: 'desktop', currentMessage: text, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: h.workspace,
        requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fake-model', toolPermissionPolicy: { profile: 'confirm-mutations' },
        capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`,
      } as Parameters<typeof submitRequest>[1]) as { attempt: { id: string }; request: { id: string } };
      const scope = { agentId: 'operations', agentVersion: 1, depth: 1, conversationRoot: h.workspace, layers: [{ source: 'test', tools: null, deny: [], roots: [h.workspace], memory: null, egress: 'none', localOnly: true }] };
      h.db.run('INSERT INTO agent_runs (requestId, agentId, agentVersion, scope, handoffId, createdAt) VALUES (?, ?, ?, ?, NULL, ?)', [request.id, 'operations', 1, JSON.stringify(scope), nowIso()]);
      await h.executor.execute(attempt.id);
      const turn = h.collect(attempt.id, conv.id);
      return {
        offered: turn.modelCalls[0]?.tools.includes('web_research'),
        refused: turn.events.filter((e) => e.eventType === 'agent_scope_refused').map((e) => `${e.metadata.tool}:${e.metadata.reason}`),
        result: toolResults(turn)[0],
        ran: turn.toolRows.filter((r) => r.toolName === 'web_research' && r.status === 'succeeded').length,
      };
    });
    expect(exact.offered).toBe(true);
    expect((exact.refused as string[]).length).toBeGreaterThanOrEqual(1);
    expect(String((exact.refused as string[])[0])).toMatch(/^web_research:.*no internet access/);
    expect(slipped).toEqual(exact);
    expect(exact.ran).toBe(0);
  }, 120_000);
});

describe('a slip in the arguments', () => {
  it('one address where a list is wanted reaches the tool as a list of one', async () => {
    const cap = sendCapability();
    h = await createPiHarness({ capabilities: [cap], script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'fake_send', args: { to: 'a@example.test', note: '["kept", "as", "text"]' } } }, (call: ScriptedModelCall) => ({ text: `Result: ${afterToolResult(call)}` })]) });
    const turn = await h.run('Send the note to a@example.test');
    expect(cap.calls).toEqual([{ tool: 'fake_send', args: { to: ['a@example.test'], note: '["kept", "as", "text"]' } }]);
    expect(repairs(turn)).toEqual([expect.objectContaining({ repairedCalls: 1, nameRepairs: {}, argumentRepairs: { single_value_wrapped: 1 } })]);
    expect(toolResults(turn).join('\n')).not.toMatch(/Validation failed/);
  }, 60_000);

  it('a value that cannot be read without guessing still fails validation, as before', async () => {
    const cap = sendCapability();
    h = await createPiHarness({ capabilities: [cap], script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'fake_send', args: { to: '[broken, list' } } }, { text: 'That did not work.' }]) });
    const turn = await h.run('Send the note to a@example.test');
    expect(cap.calls).toHaveLength(0);
    expect(turn.approvals).toHaveLength(0);
    expect(toolResults(turn).join('\n')).toMatch(/Validation failed for tool "fake_send"/);
    expect(repairs(turn)).toHaveLength(0);
  }, 60_000);
});
