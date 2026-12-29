/** A check that was red before the job is not the job's failure; a new error in it is (Pandesh's own job on its code, 29 December 2026). */
import { afterEach, describe, expect, it } from 'vitest';
import { collectHandover, renderJobReport } from '../runtime/jobHandover';
import { goesOnAsServer, serverAddress } from '../runtime/longCommand';
import { onlyOldFaults, ordersRepair } from '../runtime/oldFaults';
import { createPiHarness, type PiHarness } from './support/piHarness';

let h: PiHarness | null = null; afterEach(async () => { await h?.close(); h = null; });
const OLD = "Exit code 2\nsrc/main.ts(20,8): error TS2307: Cannot find module 'electron'.\nsrc/main.ts(118,28): error TS2503: Cannot find namespace 'Electron'.\nsrc/main.ts(140,3): error TS2503: Cannot find namespace 'Electron'.";

describe('errors from before', () => {
  it('the same errors on other lines are old; one more of the same kind, another one, or a cut output are not', () => {
    expect(onlyOldFaults(OLD, OLD)).toBe(3);
    expect(onlyOldFaults(OLD.replace('118,28', '131,28').replace('140,3', '153,3'), OLD)).toBe(3);
    expect(onlyOldFaults(OLD.split('\n').slice(0, 3).join('\n'), OLD)).toBe(2);
    expect(onlyOldFaults(`${OLD}\nsrc/main.ts(300,1): error TS2503: Cannot find namespace 'Electron'.`, OLD)).toBeNull();
    expect(onlyOldFaults(`${OLD}\nsrc/new.ts(3,1): error TS1005: ';' expected.`, OLD)).toBeNull();
    expect(onlyOldFaults(OLD, undefined)).toBeNull();
    expect(onlyOldFaults('Exit code 1', 'Exit code 1')).toBeNull();
    const cut = `${OLD}\n[... 900 characters of output left out here ...]\nend`; expect(onlyOldFaults(cut, cut)).toBeNull();
    expect(onlyOldFaults('FAIL a.test.ts > adds 12ms', 'FAIL a.test.ts > adds 30ms')).toBe(1);
  });
  it('an order to remove the errors counts them', () => {
    for (const t of ['Fix the type errors in this folder.', 'Make the tests pass.', 'The build is broken, look at it', 'Behebe die Fehler im Typcheck', 'npm test fails, why?']) expect(ordersRepair(t), t).toBe(true);
    for (const t of ['Build a file view. Check the types with npx tsc (compare with how it was before you changed anything).', 'Add a list. Each new test has to fail without your change.', 'Add a dark look and repair what does not look good. Run the tests.', 'Baue eine Seite für meinen Laden und prüfe sie.']) expect(ordersRepair(t), t).toBe(false);
  });
  it('the folder of a server is no check, its own name is', () => {
    const up = 'STILL RUNNING after 20 s\nREADY port=64780';
    expect(goesOnAsServer('npx esbuild a.ts --outfile=.tmp/view-check/a.mjs && node .tmp/view-check/runner.mjs', up)).toBe(true);
    expect(goesOnAsServer('node D:\\work\\tests\\serve.mjs', up)).toBe(true);
    for (const c of ['node tools/check.mjs', 'node tools/run-tests.mjs', 'npx vitest run src/a.spec.ts', 'npm run build']) expect(goesOnAsServer(c, up), c).toBe(false);
    expect(serverAddress('node .tmp/build/serve.mjs', 'on http://localhost:4100/')).toBe('http://localhost:4100/');
  });
});

const CHECK = "const fs = require('fs'); console.log(\"src/main.ts(20,8): error TS2307: Cannot find module 'electron'.\"); if (fs.existsSync('bad.txt')) console.log(\"src/bad.ts(1,1): error TS1005: ';' expected.\"); process.exit(2);\n";
const run = (timeoutSeconds: number) => ({ tool: { name: 'run_checks', args: { command: 'node typecheck.cjs', timeoutSeconds } } });
const job = async (request: string, file: string) => {
  let n = 0;
  h = await createPiHarness({ answer: 'approve', files: { 'typecheck.cjs': CHECK }, script: (call) => {
    if (!call.tools.length) return { text: 'GOOD' }; n += 1;
    return [run(60), { tool: { name: 'write_file', args: { filePath: file, content: 'hello\n' } } }, run(90)][n - 1] ?? { text: `I wrote ${file}. The new file works.` };
  } });
  const t = await h.run(request); const reply = String(t.reply ?? ''); const facts = collectHandover(h.db, t.attemptId);
  return { facts, reply, report: renderJobReport(facts, 'It is done.', Date.now()), reason: h.db.get<{ r: string | null }>('SELECT failureReason AS r FROM attempts WHERE id = ?', [t.attemptId])?.r ?? '' };
};
describe('in a job', () => {
  it('old errors only: nothing is open, and the report names them', async () => {
    const { facts, report, reason, reply } = await job('Write a file hello.txt that says hello in this folder. Run node typecheck.cjs before and after.', 'hello.txt');
    expect(facts.checksFailing).toEqual([]); expect(report).toContain('fails exactly as it did before this job: node typecheck.cjs (1 error, none new)'); expect(report).not.toContain('check failing now'); expect(reason).not.toMatch(/successful check/); expect(reply).not.toMatch(/NOT COMPLETE|NOT DONE|PARTLY/);
  }, 90_000);
  it('a new error is the job\'s', async () => {
    const { facts, reason } = await job('Write a file bad.txt that says hello in this folder. Run node typecheck.cjs before and after.', 'bad.txt');
    expect(facts.checksFailing.length).toBe(1); expect(facts.checksAsBefore).toEqual([]); expect(reason).toMatch(/successful check/);
  }, 90_000);
});
