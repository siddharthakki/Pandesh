/**
 * Build 330 (scene 03): "Run the unit tests, find out why they fail, fix the bug and run them again." ended "Done, but not
 * checked" although the last test run passed after the edit and the edited file was read back. The model's plan bookkeeping
 * was never what decided it: run_checks carries no read-back, and a write that names no file in the request does not
 * "cover the objective". A passing check after the LAST change is that evidence, when the request asked for checks.
 */
import { describe, expect, it } from 'vitest';
import { asksToRunChecks, evaluateTurnOutcome, judgeTurn, type CallVerification, type TurnToolCall } from '../runtime/turnOutcome';

const ok = (text: string, verification?: CallVerification) => ({ content: [{ type: 'text', text }], ...(verification ? { details: { verification } } : {}) });
const call = (tool: string, result: unknown, status = 'completed', args?: unknown): TurnToolCall => ({ tool, status, result, ...(args ? { args } : {}) });
// What the recorded write_file read-back said: file exists, content as written, parses; the request named no file, so coversObjective is unknown.
const fileReadBack: CallVerification = { ok: true, checks: [{ name: 'file_exists', ok: true }, { name: 'content_as_written', ok: true }, { name: 'parses', ok: true }] };
const failedRun = () => call('run_checks', ok('Check failed. Exit code 1.\nFAILED test_x'), 'failed', { command: 'python -m pytest -q' });
const passedRun = () => call('run_checks', ok('Check passed with output:\n3 passed in 0.01s'), 'completed', { command: 'python -m pytest -q' });
const write = () => call('write_file', ok('Successfully wrote file: pricing.py', fileReadBack), 'completed', { filePath: 'pricing.py' });
const plan = () => call('update_plan', ok('Plan shown to the person'));
const outcome = () => call('update_task_outcome', ok('Task record updated'));

function judge(calls: TurnToolCall[], extra: Partial<Parameters<typeof judgeTurn>[0]> = {}) {
  return judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0, checksAsked: true, ...extra });
}

describe('a passing check after the last change verifies a turn that asked for checks', () => {
  it('the recorded scene 03 sequence (fail, fix, pass, plan only half ticked) is verified', () => {
    const j = judge([plan(), failedRun(), write(), passedRun(), plan(), plan(), outcome()]);
    expect(j.state).toBe('verified');
    expect(j.cause).toBe('checked_after_change');
    expect(j.checks.some((c) => c.name === 'check_passed_after_change' && c.ok)).toBe(true);
  });

  it('the same turn without the request asking for checks stays executed_unverified', () => {
    expect(judge([failedRun(), write(), passedRun()], { checksAsked: false }).state).toBe('executed_unverified');
  });

  it('a check that passed BEFORE the last change is not evidence for the code as it is now', () => {
    expect(judge([passedRun(), write()]).state).toBe('executed_unverified');
  });

  it('a note written after the test run does not make the run old, a program does', () => {
    const file = (filePath: string) => call('write_file', ok(`Successfully wrote file: ${filePath}`, fileReadBack), 'completed', { filePath });
    expect(judge([write(), passedRun(), file('FINDINGS.md')]).state).toBe('verified');
    expect(judge([write(), passedRun(), file('FINDINGS.md'), file('b.py')]).state).toBe('executed_unverified');
    // Only a note was written: no test says anything about it.
    expect(judge([passedRun(), file('FINDINGS.md')]).state).toBe('executed_unverified');
  });

  it('a failed final check is never verified', () => {
    const j = judge([write(), failedRun()]);
    expect(j.state).not.toBe('verified');
  });

  it('a check that was not run ("Not run: …") is not evidence', () => {
    const notRun = call('run_checks', ok('Not run: the command was not approved'), 'completed', { command: 'pytest' });
    expect(judge([write(), notRun]).state).not.toBe('verified');
  });

  it('a write whose own read-back is missing keeps the turn unverified', () => {
    const bareWrite = call('write_file', ok('Successfully wrote file: pricing.py'), 'completed', { filePath: 'pricing.py' });
    expect(judge([bareWrite, passedRun()]).state).toBe('executed_unverified');
  });

  it('any other action in the turn that is not itself verified keeps it unverified', () => {
    const open = call('open_app', ok('Started notepad'), 'completed', { app: 'notepad' });
    expect(judge([write(), passedRun(), open]).state).toBe('executed_unverified');
  });
});

describe('asksToRunChecks', () => {
  it('names tests and checks, not any request', () => {
    expect(asksToRunChecks('Run the unit tests in this folder, find out why they fail, fix the bug and run them again.')).toBe(true);
    expect(asksToRunChecks('make sure pytest passes')).toBe(true);
    expect(asksToRunChecks('Create a file called order-note.txt with the text: hello.')).toBe(false);
  });
});
