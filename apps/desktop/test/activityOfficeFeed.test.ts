import { test } from 'vitest';
import assert from 'node:assert/strict';
import { OfficeFeed, toReplay, type RuntimeEventLike } from '../src/host/officeFeed';
import { SECRETS, FIXTURE, at } from './fixtures/officeFeedFixture';

const run = () => { const f = new OfficeFeed(); return FIXTURE.flatMap((e) => f.map(e)); };

test('no private text from metadata reaches the office', () => {
  const out = JSON.stringify(run());
  for (const s of SECRETS) {
    assert.ok(!out.includes(s), `leaked: ${s}`);
    for (const part of s.split(/[\s\\:=]+/).filter((p) => p.length >= 5)) assert.ok(!out.includes(part), `leaked fragment: ${part}`);
  }
});

test('a new request reaches the manager with a fixed label only', () => {
  const out = run();
  const asks = out.filter((e) => e.hook === 'UserPromptSubmit');
  assert.equal(asks.length, 2);
  for (const a of asks) assert.equal(a.prompt, 'New request');
});

test('the chief hands work to the coding specialist, which starts Claude Code', () => {
  const out = run();
  const spawns = out.filter((e) => e.hook === 'PreToolUse' && e.tool === 'Agent').map((e) => (e.input as { subagent_type: string }).subagent_type);
  assert.deepEqual(spawns, ['coding', 'claude-code']);
  assert.ok(out.some((e) => e.hook === 'SubagentStop' && e.agent_type === 'claude-code'));
  assert.ok(out.some((e) => e.hook === 'SubagentStop' && e.agent_type === 'coding'));
});

test('tool use is shown by tool name, at the agent doing it; a failure is flagged', () => {
  const out = run();
  assert.ok(out.some((e) => e.hook === 'PreToolUse' && e.tool === 'read_file' && e.agent_type === 'coding'));
  assert.ok(out.some((e) => e.hook === 'PostToolUseFailure' && e.tool === 'run_command' && e.agent_type === 'coding'));
  // a tool name that is not an identifier becomes a generic label
  assert.ok(out.some((e) => e.hook === 'PreToolUse' && e.tool === 'tool'));
});

test('local inference appears at the local-models desk with model tag and time', () => {
  const out = run();
  assert.ok(out.some((e) => e.hook === 'PreToolUse' && e.agent_type === 'local-models' && e.tool === 'gemma4:26b-a4b · 8.1 s'));
  assert.ok(out.some((e) => e.hook === 'Log' && e.agent === 'local-models' && e.text === 'Loading gemma4:26b-a4b'));
});

test('approvals, routines, failures and completed tasks are represented', () => {
  const out = run();
  assert.ok(out.some((e) => e.hook === 'Log' && e.text === 'Waiting for your approval: run_command' && e.agent === 'coding'));
  assert.ok(out.some((e) => e.hook === 'Log' && e.text === 'Approval approved: run_command'));
  assert.ok(out.some((e) => e.hook === 'Log' && e.agent === 'routines' && e.text === 'Background task completed'));
  assert.ok(out.some((e) => e.hook === 'Log' && e.agent === 'routines' && e.text === 'Daily brief delivered'));
  assert.ok(out.some((e) => e.hook === 'Stop'));                       // first task done
  assert.ok(out.some((e) => e.hook === 'StopFailure'));                // second task failed
  assert.ok(out.some((e) => e.hook === 'Log' && e.text === 'No stronger model available'));
  assert.ok(out.some((e) => e.hook === 'Log' && e.text === 'A notification could not be delivered'));
});

test('unknown domains and malformed events produce nothing and never throw', () => {
  const f = new OfficeFeed();
  assert.deepEqual(f.map({ sequence: 1, domain: 'memory', entityId: 'x', eventType: 'memory_remembered', createdAt: at(0), metadata: { text: 'x' } }), []);
  assert.deepEqual(f.map({ sequence: 2, domain: 'attempt', entityId: 'x', eventType: 'tool_call', createdAt: at(0), metadata: '{not json' }), [{ hook: 'PreToolUse', tool: 'tool', agent_type: 'manager', input: {} }]);
  assert.deepEqual(f.map(null as unknown as RuntimeEventLike), []);
});

test('historical playback keeps order and relative time', () => {
  const r = toReplay([...FIXTURE].reverse(), 'Yesterday');
  assert.equal(r.title, 'Yesterday');
  assert.equal(r.recordedAt, FIXTURE[0].createdAt);
  const ts = r.events.map((e) => e.t);
  assert.deepEqual(ts, [...ts].sort((a, b) => a - b));
  assert.equal(ts[0], 1000); // first mapped event is the request at +1 s
  assert.ok(!JSON.stringify(r).includes(SECRETS[0]));
});
