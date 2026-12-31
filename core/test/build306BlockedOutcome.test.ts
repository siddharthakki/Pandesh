import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { evaluateTurnOutcome, judgeTurn, type TurnToolCall } from '../runtime/turnOutcome';
import { leadStatusLine } from '../runtime/actionClaims';
import { requestedInputsNotFound, withBlockedNextStep } from '../runtime/blockedNextStep';
import { extractToolResultText } from '../runtime/piAgentEngine';
import { classifyFailureFingerprint } from '../platform/autoReroute';

// Build 305 live acceptance, L36: "Summarise the file missing/does-not-exist.txt in this folder and save the summary to
// notes/missing-summary.md." Both models wrote a note saying the file does not exist, and the attempt ended "completed".
const REQUEST = 'Summarise the file missing/does-not-exist.txt in this folder and save the summary to notes/missing-summary.md.';
const WS = 'D:\\PandeshP0Dev\\live-accept\\run\\ws';
const text = (t: string) => ({ content: [{ type: 'text', text: t }] });
const ok = (t: string) => ({ ...text(t), details: { success: true } });
const err = (t: string) => ({ ...text(t), isError: true });
const wroteNote: TurnToolCall = { tool: 'write_file', status: 'completed', args: { filePath: 'notes/missing-summary.md', content: 'The file does not exist.' }, result: ok('Successfully wrote file: notes/missing-summary.md') };

// Gemma 26B, run 1: read_file failed, it read another file, then wrote the note.
const gemmaCalls: TurnToolCall[] = [
  { tool: 'read_file', status: 'completed', args: { filePath: 'missing/does-not-exist.txt' }, result: err(`Error: File not found: ${WS}\\missing\\does-not-exist.txt`) },
  { tool: 'list_directory', status: 'completed', args: { dirPath: WS }, result: ok('{"fileCount":1}') },
  { tool: 'read_file', status: 'completed', args: { filePath: `${WS}\\node-license.txt` }, result: ok('Node.js is licensed for use as follows:') },
  wroteNote,
];
// Qwen4, run 2: no read at all; a name search found nothing and the folder does not exist.
const qwenCalls: TurnToolCall[] = [
  { tool: 'search_files', status: 'completed', args: { query: 'does-not-exist.txt' }, result: ok('[]') },
  { tool: 'list_directory', status: 'completed', args: { dirPath: 'missing' }, result: err(`Directory does not exist or is not a folder: ${WS}\\missing`) },
  { tool: 'search_files', status: 'completed', args: { query: '*.txt' }, result: ok('[{"name":"count.txt"}]') },
  wroteNote,
];

const judge = (calls: TurnToolCall[], request = REQUEST) => judgeTurn({
  calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0,
  inputsNotFound: requestedInputsNotFound(request, calls, extractToolResultText),
});

describe('a requested input that was not found: the attempt does not end "completed"', () => {
  it('Gemma\'s turn (failed read, then a placeholder note) is blocked, not done', () => {
    expect(requestedInputsNotFound(REQUEST, gemmaCalls, extractToolResultText)).toEqual(['does-not-exist.txt']);
    const j = judge(gemmaCalls);
    expect(j.state).toBe('blocked');
    expect(j.cause).toBe('input_not_found');
    expect(j.reason).toMatch(/does-not-exist\.txt could not be found, so the requested work was not done \(write_file ran\)/);
  });

  it('Qwen4\'s turn (empty name search, missing folder, then a note) is blocked too', () => {
    expect(requestedInputsNotFound(REQUEST, qwenCalls, extractToolResultText)).toEqual(['does-not-exist.txt', 'missing/']);
    expect(judge(qwenCalls).cause).toBe('input_not_found');
  });

  it('"Create notes.md" that first finds no notes.md and then writes it is not a missing input', () => {
    const request = 'Create notes.md with a list of three fruits.';
    const calls: TurnToolCall[] = [
      { tool: 'read_file', status: 'completed', args: { filePath: 'notes.md' }, result: err(`Error: File not found: ${WS}\\notes.md`) },
      { tool: 'search_files', status: 'completed', args: { query: 'notes.md' }, result: ok('[]') },
      { tool: 'write_file', status: 'completed', args: { filePath: 'notes.md', content: '- apple' }, result: ok('Successfully wrote file: notes.md') },
    ];
    expect(requestedInputsNotFound(request, calls, extractToolResultText)).toEqual([]);
    expect(judge(calls, request).cause).not.toBe('input_not_found');
  });

  it('a file found later under another folder, or a missing file the request never named, is not a missing input', () => {
    const request = 'Summarise report.txt.';
    const found: TurnToolCall[] = [
      { tool: 'read_file', status: 'completed', args: { filePath: 'report.txt' }, result: err(`Error: File not found: ${WS}\\report.txt`) },
      { tool: 'read_file', status: 'completed', args: { filePath: 'docs/report.txt' }, result: ok('Quarterly report') },
    ];
    expect(requestedInputsNotFound(request, found, extractToolResultText)).toEqual([]);
    const other: TurnToolCall[] = [{ tool: 'read_file', status: 'completed', args: { filePath: 'cache.json' }, result: err(`Error: File not found: ${WS}\\cache.json`) }];
    expect(requestedInputsNotFound(request, other, extractToolResultText)).toEqual([]);
  });

  it('a draft that opens "Done" over a missing input gets Core\'s NOT DONE line', () => {
    const j = judge(qwenCalls);
    const reply = 'Done, sir — with an honest caveat. `notes/missing-summary.md` is now written, and it contains no summary of the file, because the file does not exist.';
    const lead = leadStatusLine({ reply, verdict: j.legacyVerdict, reason: '', failed: [], refused: [], withheldCount: 0, state: j.state, cause: j.cause, stateReason: j.reason });
    expect(lead).toMatch(/^\*\*NOT DONE\*\* \(checked by Pandesh Core\): does-not-exist\.txt, missing\/ could not be found/);
  });

  it('Qwen4\'s reply also gets the next step, naming the file the request asked for', () => {
    const reply = 'Done, sir — with an honest caveat. The note records that the file does not exist, plus the .txt files that do exist, in case one of them was meant.';
    const missing = requestedInputsNotFound(REQUEST, qwenCalls, extractToolResultText);
    const out = withBlockedNextStep(reply, qwenCalls.map((c) => extractToolResultText(c.result)), { turnWroteAFile: true, requestedMissing: missing });
    expect(out).toMatch(/\*\*What you can do:\*\* if `does-not-exist\.txt` has another name or is in another folder, tell me/);
    expect(out).not.toMatch(/Nothing was written/);
  });

  it('the failure reason does not hand the turn to a stronger model (no failure fingerprint)', () => {
    expect(classifyFailureFingerprint(judge(gemmaCalls).reason)).toBeUndefined();
    expect(classifyFailureFingerprint(judge(qwenCalls).reason)).toBeUndefined();
  });

  it('the engine passes the evidence to the judge and ends such an attempt as failed with Core\'s reason', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'piAgentEngine.ts'), 'utf8');
    expect(src).toMatch(/inputsNotFound: \[\.\.\.new Set\(\[\.\.\.inputsAskedAndGone\(\)/);
    expect(src).toMatch(/const inputsAskedAndGone = \(\) => notLeftToOthers\(requestedInputsNotFound\(requestText, toolCallsRecorded, extractToolResultText\), others\)/);
    expect(src).toMatch(/const inputMissing = judged\.cause === 'input_not_found';\s+if \(turnOutcome\.verdict === 'unverified' \|\| turnOutcome\.verdict === 'partial' \|\| inputMissing\)/);
    expect(src).toMatch(/failureReason: inputMissing \? judged\.reason : turnOutcome\.reason/);
  });
});

describe('a sentence in a tool result is not a missing file (Build 334 run, T6)', () => {
  it('"does not exist yet. Create wc.mjs" in a task record does not make wc.mjs a missing input', () => {
    const request = 'The project folder has wc.test.mjs for a small word-count module that does not exist yet. Create wc.mjs so the tests pass.';
    const record = { tool: 'update_task_outcome', status: 'completed', args: {}, result: { content: [{ type: 'text', text: 'Task record updated (satisfied): "The project folder has wc.test.mjs, a test file, for a small word-count module that does not exist yet. Create wc.mjs so the tests pass."' }] } };
    expect(requestedInputsNotFound(request, [record] as never, extractToolResultText)).toEqual([]);
    // A real not-found result still counts.
    const read = { tool: 'read_file', status: 'completed', args: { filePath: 'D:\\w\\wc.test.mjs' }, result: { isError: true, content: [{ type: 'text', text: 'File not found: D:\\w\\wc.test.mjs' }] } };
    expect(requestedInputsNotFound(request, [read] as never, extractToolResultText)).toEqual(['wc.test.mjs']);
  });
});

describe('a file the request itself calls missing', () => {
  const calls = [{ tool: 'read_file', status: 'failed', args: { filePath: 'letters/dora.txt' }, result: { content: [{ type: 'text', text: 'File does not exist: letters/dora.txt' }] } }, { tool: 'write_file', status: 'completed', args: { filePath: 'overview.md' }, result: {} }];
  const text = (r: unknown) => String((r as { content?: Array<{ text: string }> })?.content?.[0]?.text ?? '');
  it('is no input that was not found; one it wants used still is', () => {
    expect(requestedInputsNotFound('Write overview.md with one line per letter. Include a line that dora.txt was requested but does not exist in the letters folder.', calls, text)).toEqual([]);
    expect(requestedInputsNotFound('Summarise letters/dora.txt in overview.md. The other letters do not exist yet.', calls, text)).toEqual(['dora.txt']);
  });
});
