/**
 * Characterization of the PRODUCTION execution path (real RuntimeExecutor, no injected backend -> runPiAgentLoop ->
 * PiAgentEngine) for the loop failures the legacy-only guards used to stop. Each `it` states what Pi does TODAY and passes.
 * Behaviour the legacy guards had and Pi lacks is written as `it.fails` (asserts the wanted behaviour; it fails today, so the
 * suite stays green; when a guard is ported the case flips and vitest makes you drop the `.fails`) or `it.todo`, with the
 * legacy guard named. This list is the worklist for porting guards (directive Priority 1, step B).
 *
 *   legacy guards: loopProgress (non-progress turn counter), identicalFailureTracker (stop after 3 identical failures),
 *   completionGate (exploration budget: nudge 4 / limit 8 / hard 16 reads), textEditProposal.
 *
 * The model is scripted (support/scriptedOllama.ts); fake capability tools are hidden until the script's first step asks for
 * them with request_tools (OFFER_FAKE_TOOLS), the way production tool selection works.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { OFFER_FAKE_TOOLS, createPiHarness, failed, fakeCapability, ok, type PiHarness, type ScriptedModelCall, type ScriptedReply } from './support/piHarness';

let h: PiHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/** Script: call 0 asks for the fake tools; call n (1-based) answers `step(n)`; after `after` steps it answers `final`. */
function steps(step: (n: number) => ScriptedReply, after: number, final: ScriptedReply = { text: 'I am finished.' }): (call: ScriptedModelCall) => ScriptedReply {
  let i = 0;
  return () => { const n = i++; return n === 0 ? OFFER_FAKE_TOOLS : n <= after ? step(n) : final; };
}
const countOf = (rows: Array<{ toolName: string; status: string }>, tool: string, status?: string) => rows.filter((r) => r.toolName === tool && (!status || r.status === status)).length;
const eventTypes = (t: { events: Array<{ eventType: string }> }) => new Set(t.events.map((e) => e.eventType));

describe('(a) the same failing tool call, six times', () => {
  const run = async () => {
    const cap = fakeCapability([{ name: 'fake_fail', risk: 'read_only', run: () => failed('boom') }]);
    h = await createPiHarness({ capabilities: [cap], script: steps(() => ({ tool: { name: 'fake_fail', args: { value: 'same' } } }), 6) });
    const t = await h.run('Run fake_fail on the value same in the project folder');
    return { cap, t };
  };

  it('CURRENT: the tool runs once, the five identical repeats are refused without running, and the turn is judged failed', async () => {
    const { cap, t } = await run();
    expect(cap.callsTo('fake_fail')).toHaveLength(1);
    expect(eventTypes(t).has('repeated_failed_call_refused')).toBe(true);
    expect(t.outcome).toMatchObject({ passed: false, state: 'failed', cause: 'tool_failed' });
    expect(t.status).toBe('completed');
  });

  // identicalFailureTracker: after 3 identical failures the loop STOPS (and tells the model to change strategy). Pi refuses the
  // repeat but keeps asking the model, so the turn still spends every scripted model call.
  it.fails('WANTED (identicalFailureTracker): the turn stops after the third identical failure instead of spending more model calls', async () => {
    const { t } = await run();
    expect(t.modelCalls.length).toBeLessThanOrEqual(4); // the tool request + 3 attempts
  });
});

describe('(b) the model keeps reading files: no write, no answer', () => {
  const run = async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only', run: (_a, n) => ok(`content of file ${n}`) }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tool: { name: 'fake_read', args: { path: `f${n}.txt` } } }), 200) });
    const t = await h.run('Read every file in the project folder and summarize it please');
    return { cap, t };
  };

  it('CURRENT: only the hard ceiling ends it (30 model calls); the reply says it is NOT done', async () => {
    const { cap, t } = await run();
    expect(t.modelCalls).toHaveLength(30);
    expect(cap.callsTo('fake_read').length).toBeGreaterThanOrEqual(25);
    expect(eventTypes(t).has('step_ceiling_reached')).toBe(true);
    expect(t.reply).toMatch(/NOT done: it reached the limit for one turn \(30 model steps/);
    expect(t.status).toBe('completed');
  }, 120_000);

  // completionGate exploration budget: nudge at 4 reads, refuse at 8, hard stop at 16 with "decide or ask".
  it.fails('WANTED (completionGate exploration budget): reading without any write or answer is stopped by 16 calls, not 30', async () => {
    const { t } = await run();
    expect(t.modelCalls.length).toBeLessThanOrEqual(17);
  }, 120_000);

  // Finding: at the ceiling the reply says "NOT done" but Core's judged outcome is passed:true / state 'answered'.
  it.fails('WANTED: a turn that stopped at the ceiling is judged not passed', async () => {
    const { t } = await run();
    expect(t.outcome).toMatchObject({ passed: false });
  }, 120_000);

  it.todo('Finding: the ceiling reply counts tool runs twice ("fake_read ×56" for 28 runs): check the tally in stepCeilingReply (piAgentEngine.ts ~302)');
});

describe('(c) the same shell-like command repeated (LU #334 shape)', () => {
  const run = async () => {
    const cap = fakeCapability([{ name: 'fake_shell', risk: 'consequential', run: () => ok('exit 0') }]);
    h = await createPiHarness({ capabilities: [cap], script: steps(() => ({ tool: { name: 'fake_shell', args: { command: 'npm test' } } }), 6, { text: 'ran' }) });
    const t = await h.run('Run npm test in the project folder using fake_shell');
    return { cap, t };
  };

  it('CURRENT: it runs once under one approval card; the repeats are answered from the first result, with no second run and no second card', async () => {
    const { cap, t } = await run();
    expect(cap.callsTo('fake_shell')).toHaveLength(1);
    expect(t.approvals).toHaveLength(1);
    expect(eventTypes(t).has('repeated_same_result_refused')).toBe(true);
    expect(t.status).toBe('completed');
  });

  it('CURRENT: the stored reply repeats the tool output once per repeat call (it is not collapsed)', async () => {
    const { t } = await run();
    expect(t.reply.match(/exit 0/g)?.length).toBeGreaterThanOrEqual(2);
  });

  // loopProgress: three non-progress turns in a row (no new result, no mutation) end the loop.
  it.fails('WANTED (loopProgress): three non-progress turns in a row end the turn', async () => {
    const { t } = await run();
    expect(t.modelCalls.length).toBeLessThanOrEqual(5);
  });
});

describe('(d) ceilings and the unknown-tool streak', () => {
  it('CURRENT: 30 model calls end a turn that asks for one tool at a time (29 tools ran)', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only' }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tool: { name: 'fake_read', args: { path: `g${n}` } } }), 200) });
    const t = await h.run('Read every file in the project folder and summarize it please');
    expect(t.modelCalls).toHaveLength(30);
    expect(eventTypes(t).has('step_ceiling_reached')).toBe(true);
    expect(eventTypes(t).has('tool_refused_step_ceiling')).toBe(true);
  }, 120_000);

  it('CURRENT: 80 tool calls end a turn that asks for five tools at a time (17 model calls; the 80th is refused)', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only' }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tools: [1, 2, 3, 4, 5].map((k) => ({ name: 'fake_read', args: { path: `h${n}-${k}` } })) }), 200) });
    const t = await h.run('Read every file in the project folder and summarize it please');
    expect(t.modelCalls).toHaveLength(17);
    expect(cap.callsTo('fake_read')).toHaveLength(79);
    expect(eventTypes(t).has('model_call_refused_step_ceiling')).toBe(true);
  }, 120_000);

  it('CURRENT: a model that keeps calling a tool that does not exist is stopped by the unknown-tool streak; no tool row is written and the turn fails with no reply', async () => {
    h = await createPiHarness({ script: () => ({ tool: { name: 'no_such_tool', args: { value: 'x' } } }) });
    const t = await h.run('Please do the thing in the project folder');
    expect(eventTypes(t).has('unknown_tool_loop_stopped')).toBe(true);
    expect(t.modelCalls.length).toBeGreaterThanOrEqual(6);
    expect(t.modelCalls.length).toBeLessThanOrEqual(8);
    expect(t.toolRows).toEqual([]);
    expect(t.status).toBe('failed');
    expect(t.outcome).toMatchObject({ passed: false, cause: 'no_reply' });
  }, 120_000);

  it('CURRENT: a malformed tool call (arguments that are not an object) does not crash the turn', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only' }]);
    h = await createPiHarness({ capabilities: [cap], script: steps(() => ({ tool: { name: 'fake_read', args: '{not json' } }), 1, { text: 'I could not read it.' }) });
    const t = await h.run('Read the file a in the project folder');
    expect(['completed', 'failed']).toContain(t.status);
    expect(t.reply.length).toBeGreaterThan(0);
  });
});

describe('(e) a denied approval, then the model retries the same consequential call', () => {
  it('CURRENT: the call never runs; the retries are refused without a second card; the user is told they declined', async () => {
    const cap = fakeCapability([{ name: 'fake_write', risk: 'consequential' }]);
    h = await createPiHarness({ answer: 'reject', capabilities: [cap], script: steps(() => ({ tool: { name: 'fake_write', args: { value: 'x' } } }), 4, { text: 'ok, not done' }) });
    const t = await h.run('Save the value x in the project folder');
    expect(cap.callsTo('fake_write')).toHaveLength(0); // never re-run
    expect(t.approvals).toHaveLength(1);
    expect(t.approvals[0]).toMatchObject({ status: 'rejected', toolName: 'fake_write' });
    expect(countOf(t.toolRows, 'fake_write', 'succeeded')).toBe(0);
    expect(eventTypes(t).has('repeated_failed_call_refused')).toBe(true);
    expect(t.reply).toMatch(/declined/i);
    expect(t.outcome).toMatchObject({ passed: false, state: 'failed' });
  }, 120_000);

  it('CURRENT: a retry with DIFFERENT arguments is a new request and gets its own card', async () => {
    const cap = fakeCapability([{ name: 'fake_write', risk: 'consequential' }]);
    h = await createPiHarness({ answer: 'reject', capabilities: [cap], script: steps((n) => ({ tool: { name: 'fake_write', args: { value: `x${n}` } } }), 2, { text: 'ok, not done' }) });
    const t = await h.run('Save the value x in the project folder');
    expect(cap.callsTo('fake_write')).toHaveLength(0);
    expect(t.approvals.length).toBe(2);
  }, 120_000);
});

describe('(f) Stop during a stalled model call', () => {
  it('CURRENT: the attempt is cancelled, the stalled call is dropped, and no tool call or model call follows', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only' }, { name: 'fake_write', risk: 'consequential' }]);
    h = await createPiHarness({
      capabilities: [cap],
      script: steps((n) => (n === 1 ? { tool: { name: 'fake_read', args: { path: 'a' } } } : n === 2 ? { stall: true } : { tool: { name: 'fake_write', args: { value: 'late' } } }), 10),
    });
    const t = h.start('Read a and then save the result in the project folder');
    await h.waitFor(() => h!.model.calls.length >= 3, 'the stalled model call');
    expect(await h.stop(t.attemptId)).toBe(200);
    await t.running;
    await h.waitFor(() => h!.model.aborted >= 1, 'the stalled call to be dropped');
    await new Promise((r) => setTimeout(r, 400));
    const rec = h.collect(t.attemptId, t.conversationId);
    expect(rec.status).toBe('cancelled');
    expect(h.model.calls).toHaveLength(3); // nothing asked the model again
    expect(cap.callsTo('fake_write')).toHaveLength(0);
    expect(cap.callsTo('fake_read')).toHaveLength(1);
    expect(h.db.all("SELECT toolName FROM tool_invocations WHERE status IN ('pending', 'running')")).toEqual([]);
  }, 60_000);

  it('CURRENT: an HTTP 500 from the model ends the turn as failed with the reason in the reply (no tool runs)', async () => {
    h = await createPiHarness({ script: () => ({ status: 500 }) });
    const t = await h.run('Please summarize the project folder');
    expect(['failed', 'completed']).toContain(t.status);
    expect(t.outcome).toMatchObject({ passed: false });
    expect(t.toolRows).toEqual([]);
  }, 120_000);
});
