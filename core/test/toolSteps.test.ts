import { describe, expect, it } from 'vitest';
import { openCoreDatabase } from '../db/openCore';

const openCore = (file: string) => openCoreDatabase(file).db;
import { DbStepStore, MemoryStepStore, reportText, runSteps, StepSheet, type RunnableStep, type Seen, type StepStore } from '../runtime/toolSteps';

const call = { toolName: 'form', target: 'window 1' };
/** Steps that write their name into `did`; the ones named in `broken` fail. */
function steps(names: string[], did: string[], broken: Set<string>, look?: (n: string) => Seen): RunnableStep[] {
  return names.map((n) => ({ key: { type: n }, label: `type ${n}`, ...(look ? { look: () => look(n) } : {}), run: async () => { if (broken.has(n)) return { ok: false, why: `no field for ${n}` }; did.push(n); return { ok: true }; } }));
}

const stores: Array<[string, () => StepStore]> = [
  ['in memory', () => new MemoryStepStore()],
  ['in the event log', () => new DbStepStore(openCore(':memory:'), ['attempt_1'])],
];

describe.each(stores)('steps of one call, recorded %s', (_name, make) => {
  it('goes on with the open steps when the same call comes again', async () => {
    const store = make(); const did: string[] = [];
    const first = await runSteps(store, call, steps(['a', 'b', 'c'], did, new Set(['c'])));
    expect(first.state).toBe('partly');
    expect(reportText(first)).toMatch(/^PARTLY DONE: 2 of 3 steps\nAlready done:\n1\. type a\n2\. type b\nFailed:\n3\. type c/);
    const second = await runSteps(store, call, steps(['a', 'b', 'c'], did, new Set()));
    expect(second.state).toBe('done');
    expect(did).toEqual(['a', 'b', 'c']);
  });

  it('goes on when the failed step was put right, and remembers it over several tries', async () => {
    const store = make(); const did: string[] = [];
    await runSteps(store, call, steps(['a', 'x', 'c'], did, new Set(['x'])));
    await runSteps(store, call, steps(['a', 'b', 'y'], did, new Set(['y'])));
    expect((await runSteps(store, call, steps(['a', 'b', 'c'], did, new Set()))).state).toBe('done');
    expect(did).toEqual(['a', 'b', 'c']);
  });

  it('runs a finished call again, and other steps or another target from the start', async () => {
    const store = make(); const did: string[] = [];
    await runSteps(store, call, steps(['a'], did, new Set()));
    await runSteps(store, call, steps(['a'], did, new Set()));
    expect(did).toEqual(['a', 'a']);
    await runSteps(store, call, steps(['b', 'c'], did, new Set(['c'])));
    await runSteps(store, { ...call, target: 'window 2' }, steps(['b', 'c'], did, new Set()));
    await runSteps(store, call, steps(['d', 'b'], did, new Set()));
    expect(did).toEqual(['a', 'a', 'b', 'b', 'c', 'd', 'b']);
  });

  it('never repeats a step whose end nobody recorded, unless the world shows that it did not happen', async () => {
    for (const [seen, expected, state] of [['unknown', ['a'], 'partly'], ['happened', ['a', 'c'], 'done'], ['not_happened', ['a', 'b', 'c'], 'done']] as const) {
      const store = make(); const did: string[] = [];
      const cut = StepSheet.open(store, call, steps(['a', 'b', 'c'], did, new Set()));
      cut.began(0); did.push('a'); cut.ended(0, { ok: true }); cut.began(1); // the program ends here
      const again = await runSteps(store, call, steps(['a', 'b', 'c'], did, new Set(), (n) => (n === 'a' ? 'happened' : n === 'b' ? seen : 'unknown')));
      expect([did, again.state]).toEqual([expected, state]);
      if (seen === 'unknown') expect(reportText(again)).toMatch(/Not known whether it happened:\n2\. type b[\s\S]*look at what it did/);
    }
  });

  it('does a step again when the world no longer shows it, and always repeats one that later steps rely on', async () => {
    const store = make(); const did: string[] = [];
    const safe = (broken: Set<string>): RunnableStep[] => steps(['focus', 'b', 'c'], did, broken, (n) => (n === 'b' ? 'not_happened' : 'unknown')).map((s, i) => (i === 0 ? { ...s, repeat: 'safe' } : s));
    await runSteps(store, call, safe(new Set(['c'])));
    await runSteps(store, call, safe(new Set()));
    expect(did).toEqual(['focus', 'b', 'focus', 'b', 'c']);
  });
});

it('a later attempt goes on with what the attempt before it left open', async () => {
  const db = openCore(':memory:'); const did: string[] = [];
  await runSteps(new DbStepStore(db, ['attempt_1']), call, steps(['a', 'b'], did, new Set(['b'])));
  await runSteps(new DbStepStore(db, ['attempt_2', 'attempt_1']), call, steps(['a', 'b'], did, new Set()));
  await runSteps(new DbStepStore(db, ['attempt_3', 'attempt_2', 'attempt_1']), call, steps(['a', 'b'], did, new Set()));
  expect(did).toEqual(['a', 'b', 'a', 'b']);
});
