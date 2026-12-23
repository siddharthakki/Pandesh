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
/** The exploration budget (ProgressGuard) is 16 by default; cases about the hard ceilings raise it so the ceilings are what ends the turn. */
async function withExplorationLimit<T>(limit: number, body: () => Promise<T>): Promise<T> {
  const before = process.env.KARKEDIKHA_EXPLORATION_LIMIT;
  process.env.KARKEDIKHA_EXPLORATION_LIMIT = String(limit);
  try { return await body(); } finally { if (before === undefined) delete process.env.KARKEDIKHA_EXPLORATION_LIMIT; else process.env.KARKEDIKHA_EXPLORATION_LIMIT = before; }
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
    expect(t.outcome).toMatchObject({ passed: false, state: 'failed' });
    expect(t.status).toBe('completed');
  });

  // Was it.fails (identicalFailureTracker): flipped by ProgressGuard (progressGuard.ts). The third identical attempt ends the turn.
  it('ProgressGuard: the turn ends at the third identical failure, judged with cause progress_guard_identical_failure', async () => {
    const { cap, t } = await run();
    expect(t.modelCalls.length).toBeLessThanOrEqual(4); // the tool request + 3 attempts
    expect(cap.callsTo('fake_fail')).toHaveLength(1);
    expect(eventTypes(t).has('progress_guard_stopped')).toBe(true);
    expect(t.outcome).toMatchObject({ passed: false, state: 'failed', cause: 'progress_guard_identical_failure' });
    expect(t.reply).toMatch(/NOT done: Pandesh stopped this turn because fake_fail failed 1 time with the same arguments, and 2 more identical attempts were refused/);
  });
});

describe('(b) the model keeps reading files: no write, no answer', () => {
  /** Reads that add nothing: every file it asks for is missing (a model hunting for a file that is not there). */
  const runMissing = async (limit?: number) => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only', run: () => failed('no such file') }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tool: { name: 'fake_read', args: { path: `f${n}.txt` } } }), 200) });
    const go = () => h!.run('Read every file in the project folder and summarize it please');
    const t = limit ? await withExplorationLimit(limit, go) : await go();
    return { cap, t };
  };
  /** Reads of new targets, each with new content: real reading work. */
  const runDistinct = async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only', run: (_a, n) => ok(`content of file ${n}`) }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tool: { name: 'fake_read', args: { path: `f${n}.txt` } } }), 200) });
    const t = await h.run('Read every file in the project folder and summarize it please');
    return { cap, t };
  };

  it('CURRENT: endless reading of NEW files is bounded only by the hard ceiling (60 model calls since the 2026-12-19 audit change); judged with a guard cause, not success', async () => {
    const { cap, t } = await runDistinct();
    expect(t.modelCalls).toHaveLength(60);
    expect(cap.callsTo('fake_read').length).toBeGreaterThanOrEqual(25);
    expect(eventTypes(t).has('step_ceiling_reached')).toBe(true);
    expect(eventTypes(t).has('progress_guard_stopped')).toBe(false);
    expect(t.reply).toMatch(/NOT done: it reached the limit for one turn \(60 model steps/);
    expect(t.status).toBe('completed');
    expect(t.outcome).toMatchObject({ passed: false, state: 'failed', cause: 'progress_guard_step_ceiling' });
  }, 120_000);

  // Was it.fails (completionGate exploration budget). Flipped by ProgressGuard: reads that add nothing, 16 of them.
  it('ProgressGuard: reads that add nothing (every file missing) with no write or answer are stopped at 16, with a note to the model halfway', async () => {
    const { cap, t } = await runMissing();
    expect(t.modelCalls.length).toBeLessThanOrEqual(17);
    expect(cap.callsTo('fake_read')).toHaveLength(16);
    expect(eventTypes(t).has('progress_guard_stopped')).toBe(true);
    expect(t.outcome).toMatchObject({ passed: false, cause: 'progress_guard_exploration' });
    expect(t.reply).toMatch(/NOT done: Pandesh stopped this turn because 16 read-only calls added nothing new/);
    expect(JSON.stringify(t.modelCalls.flatMap((c) => c.messages))).toMatch(/lookups have run without anything being changed/);
  }, 120_000);

  it('ProgressGuard: a limit set higher (KARKEDIKHA_EXPLORATION_LIMIT) is honoured', async () => {
    const { cap } = await runMissing(24);
    expect(cap.callsTo('fake_read')).toHaveLength(24);
  }, 120_000);

  it('ProgressGuard: "summarise every PDF" is NOT stopped: 30 distinct file reads, no plan update, then the answer', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only', run: (_a, n) => ok(`text of pdf ${n}`) }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tools: [0, 1, 2].map((k) => ({ name: 'fake_read', args: { path: `doc${n}-${k}.pdf` } })) }), 10, { text: 'Summary of all documents.' }) });
    const t = await h.run('Read every document in the project folder and summarize them please');
    expect(eventTypes(t).has('progress_guard_stopped')).toBe(false);
    expect(cap.callsTo('fake_read')).toHaveLength(30);
    expect(t.outcome.cause).not.toMatch(/^progress_guard_/);
    expect(t.reply).toMatch(/Summary of all documents/);
  }, 120_000);

  it('ProgressGuard: a long task that changes something is NOT stopped: 20 distinct reads with a plan update every 5, then a write, then the answer', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only', run: (_a, n) => ok(`content ${n}`) }, { name: 'fake_write', risk: 'consequential' }]);
    let i = 0;
    h = await createPiHarness({
      capabilities: [cap],
      script: () => {
        const n = i++;
        if (n === 0) return OFFER_FAKE_TOOLS;
        if (n <= 25 && n % 6 === 0) return { tool: { name: 'update_plan', args: { steps: [{ text: `step ${n}`, status: 'in_progress' }] } } };
        if (n <= 24) return { tool: { name: 'fake_read', args: { path: `doc${n}.txt` } } };
        if (n === 25) return { tool: { name: 'fake_write', args: { value: 'summary' } } };
        return { text: 'Wrote the summary.' };
      },
    });
    const t = await h.run('Read every document in the project folder, then save a summary of them');
    expect(eventTypes(t).has('progress_guard_stopped')).toBe(false);
    expect(cap.callsTo('fake_read').length).toBeGreaterThanOrEqual(20);
    expect(cap.callsTo('fake_write')).toHaveLength(1);
    expect(t.outcome.cause).not.toMatch(/^progress_guard_/);
  }, 120_000);

  it('ProgressGuard: a write resets the count (10 empty reads, write, 10, write, 10 is fine)', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only', run: () => failed('no such file') }, { name: 'fake_write', risk: 'consequential' }]);
    let i = 0;
    h = await createPiHarness({
      capabilities: [cap],
      script: () => {
        const n = i++;
        if (n === 0) return OFFER_FAKE_TOOLS;
        if (n === 11 || n === 22) return { tool: { name: 'fake_write', args: { value: `part ${n}` } } };
        if (n <= 32) return { tool: { name: 'fake_read', args: { path: `p${n}` } } };
        return { text: 'Done.' };
      },
    });
    const t = await h.run('Read the documents in the project folder and save notes as you go');
    expect(eventTypes(t).has('progress_guard_stopped')).toBe(false);
    expect(cap.callsTo('fake_write')).toHaveLength(2);
  }, 120_000);

  it.todo('textEditProposal (legacy-only): an anchored small edit tool for Pi is not part of the progress guard; port separately');
});

describe('(c) the same shell-like command repeated (LU #334 shape)', () => {
  const run = async (repeats = 6) => {
    const cap = fakeCapability([{ name: 'fake_shell', risk: 'consequential', run: () => ok('exit 0') }]);
    h = await createPiHarness({ capabilities: [cap], script: steps(() => ({ tool: { name: 'fake_shell', args: { command: 'npm test' } } }), repeats, { text: 'ran' }) });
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

  // Was it.fails (loopProgress). Flipped by ProgressGuard: the 3rd repeat is refused with a message, the 6th repeat ends the turn.
  it('ProgressGuard: the 3rd repeat is refused with "you are repeating", the 6th ends the turn with cause progress_guard_no_progress', async () => {
    const { cap, t } = await run(20);
    expect(cap.callsTo('fake_shell')).toHaveLength(1);
    expect(t.modelCalls.length).toBeLessThanOrEqual(8); // the tool request + the first call + 6 repeats
    expect(JSON.stringify(t.modelCalls.flatMap((c) => c.messages))).toMatch(/you are repeating the same fake_shell call/);
    expect(t.outcome).toMatchObject({ passed: false, cause: 'progress_guard_no_progress' });
    expect(t.reply).toMatch(/NOT done: Pandesh stopped this turn because the same call \(fake_shell\) was repeated 6 times/);
  });

  it('ProgressGuard: the same command after a change is NOT a repeat (run npm test, fix, run npm test again)', async () => {
    const cap = fakeCapability([{ name: 'fake_shell', risk: 'consequential', run: () => ok('exit 0') }, { name: 'fake_write', risk: 'consequential' }]);
    let i = 0;
    h = await createPiHarness({ capabilities: [cap], script: () => { const n = i++; return n === 0 ? OFFER_FAKE_TOOLS : [1, 3, 5, 7, 9, 11, 13].includes(n) ? { tool: { name: 'fake_shell', args: { command: 'npm test' } } } : n <= 14 ? { tool: { name: 'fake_write', args: { value: `fix ${n}` } } } : { text: 'All checked.' }; } });
    const t = await h.run('Run npm test with fake_shell, fix what fails with fake_write, and run it again');
    expect(eventTypes(t).has('progress_guard_stopped')).toBe(false);
    expect(cap.callsTo('fake_write').length).toBeGreaterThanOrEqual(5);
  }, 120_000);
});

describe('(d) ceilings and the unknown-tool streak', () => {
  it('CURRENT: 60 model calls end a turn that asks for one tool at a time (59 tools ran; raised from 30 on 2026-12-19)', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only' }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tool: { name: 'fake_read', args: { path: `g${n}` } } }), 200) });
    const t = await withExplorationLimit(1000, () => h!.run('Read every file in the project folder and summarize it please'));
    expect(t.modelCalls).toHaveLength(60);
    expect(eventTypes(t).has('step_ceiling_reached')).toBe(true);
    expect(eventTypes(t).has('tool_refused_step_ceiling')).toBe(true);
  }, 120_000);

  it('CURRENT: 80 tool calls end a turn that asks for five tools at a time (17 model calls; the 80th is refused)', async () => {
    const cap = fakeCapability([{ name: 'fake_read', risk: 'read_only' }]);
    h = await createPiHarness({ capabilities: [cap], script: steps((n) => ({ tools: [1, 2, 3, 4, 5].map((k) => ({ name: 'fake_read', args: { path: `h${n}-${k}` } })) }), 200) });
    const t = await withExplorationLimit(1000, () => h!.run('Read every file in the project folder and summarize it please'));
    expect(t.modelCalls).toHaveLength(17);
    expect(cap.callsTo('fake_read')).toHaveLength(79);
    // The stop of the ceiling is no failed model call: nothing tries another one, so none has to be refused (2026-12-23).
    expect(eventTypes(t).has('step_ceiling_reached')).toBe(true);
    expect(eventTypes(t).has('model_call_retried_after_error')).toBe(false);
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
    // Build 324 acceptance C1: the stopped turn has its receipt, CANCELLED, with the read it did before the stop.
    const receipt = h.db.get<{ state: string; evidenceJson: string }>('SELECT state, evidenceJson FROM attempt_receipts WHERE attemptId = ?', [t.attemptId]);
    expect(receipt?.state).toBe('CANCELLED');
    expect(JSON.parse(receipt!.evidenceJson).toolCalls.map((c: { tool: string }) => c.tool)).toContain('fake_read');
  }, 60_000);

  it('CURRENT: an HTTP 500 from the model ends the turn as failed with the reason in the reply (no tool runs)', async () => {
    h = await createPiHarness({ script: () => ({ status: 500 }) });
    const t = await h.run('Please summarize the project folder');
    expect(['failed', 'completed']).toContain(t.status);
    expect(t.outcome).toMatchObject({ passed: false });
    expect(t.toolRows).toEqual([]);
  }, 120_000);
});
