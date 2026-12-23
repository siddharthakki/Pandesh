/**
 * Just enough of vitest to run the repository's own *.live.test.ts files inside the sandbox from one bundled file (the
 * sandbox gets no node_modules). `expect` is vitest's own.
 */
import * as chai from 'chai';
import { ASYMMETRIC_MATCHERS_OBJECT, JestAsymmetricMatchers, JestChaiExpect, JestExtend, customMatchers } from '@vitest/expect';

chai.use(JestExtend); chai.use(JestChaiExpect); chai.use(JestAsymmetricMatchers);
export const expect = (value, message) => chai.expect(value, message);
Object.assign(expect, chai.expect);
chai.expect.extend(expect, customMatchers);
Object.assign(expect, globalThis[ASYMMETRIC_MATCHERS_OBJECT] ?? {});

const tests = []; const before = []; const after = []; const names = [];
export function describe(name, body) { names.push(name); body(); names.pop(); }
describe.skipIf = (skip) => (name, body) => { if (skip) tests.push({ name, skipped: true }); else describe(name, body); };
export function it(name, body, timeoutMs = 15_000) { tests.push({ name: [...names, name].join(' > '), body, timeoutMs }); }
export const test = it;
export const beforeAll = (f) => before.push(f);
export const afterAll = (f) => after.push(f);

/** Runs what was registered, in order. A skipped suite counts as not run, never as passed. */
export async function run() {
  const results = [];
  for (const f of before) await f();
  for (const t of tests) {
    if (t.skipped) { results.push({ name: t.name, state: 'skipped' }); continue; }
    const started = Date.now(); let timer;
    try {
      await Promise.race([t.body(), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`not finished within ${t.timeoutMs} ms`)), t.timeoutMs); })]);
      results.push({ name: t.name, state: 'passed', ms: Date.now() - started });
    } catch (e) { results.push({ name: t.name, state: 'failed', ms: Date.now() - started, error: String(e?.message ?? e).slice(0, 2000) }); } finally { clearTimeout(timer); }
  }
  for (const f of after) { try { await f(); } catch (e) { console.error(`cleanup: ${e.message}`); } }
  return results;
}
