/**
 * Build 326, tools batch: run_checks output keeps its real tail and says what was cut; the consequential-tool judgement
 * agrees with the capability registry; invalid-argument results join the unknown-tool streak; the journal refuses a
 * consequential call it could not record; a call that finished is not journaled as cancelled.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { validateToolArguments } from '@earendil-works/pi-ai';
import {
  createBoundedCapture, isInvalidArgumentsResult, isUnknownToolResult, journalStartRefusal, journalStatusForResult, runShellCommand, headTailWithNotice, COMMAND_OUTPUT_CHARS,
} from '../runtime/piAgentEngine';
import { isConsequentialTool } from '../runtime/turnOutcome';
import { createN8nCapabilityAdapter } from '../runtime/n8nCapability';
import { createBotCapabilityAdapter } from '../runtime/bots/botCapability';
import { createOperatorCapabilityAdapter } from '../runtime/operatorCapability';
import { createComputerUseCapabilityAdapter } from '../runtime/computerUseCapability';
import type { GovernedCapabilityAdapter } from '../runtime/governedCapability';

describe('T1: run_checks output keeps the start and the real tail and says what was cut', () => {
  it('headTailWithNotice is silent for a short output and counts the characters left out for a long one', () => {
    expect(headTailWithNotice('all good\n5 passed')).toBe('all good\n5 passed');
    const long = `${'x'.repeat(20_000)}\nTests: 3 failed, 12 passed`;
    const shown = headTailWithNotice(long);
    expect(shown.startsWith('xxx')).toBe(true);
    const omitted = Number(/\[output cut: (\d+) characters are left out here/.exec(shown)![1]);
    // One very long first line is cut inside it; the tail starts at the last line, which is the only line break near it.
    expect(omitted).toBeGreaterThanOrEqual(long.length - COMMAND_OUTPUT_CHARS);
    expect(shown.endsWith('Tests: 3 failed, 12 passed')).toBe(true);
  });

  it('the bounded capture keeps the start and the end of a huge stream, counts the gap, and stays bounded', () => {
    const cap = createBoundedCapture(1_000, 1_000);
    let total = 0;
    for (let i = 0; i < 5_000; i++) { const line = `line ${i} ${'.'.repeat(90)}\n`; total += line.length; cap.push(line); }
    cap.push('FINAL: 7 tests passed\n'); total += 'FINAL: 7 tests passed\n'.length;
    const text = cap.text();
    expect(text.startsWith('line 0 ')).toBe(true);
    expect(text.endsWith('FINAL: 7 tests passed\n')).toBe(true);
    const omitted = Number(/\[\.\.\. (\d+) characters of output left out here/.exec(text)![1]);
    expect(omitted).toBe(total - 2_000);
    expect(text.length).toBeLessThan(2_200);
    const small = createBoundedCapture(1_000, 1_000); small.push('short'); expect(small.text()).toBe('short');
  });

  it('runShellCommand returns the final lines of a command that printed far more than the capture limit', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-shell-'));
    try {
      const script = path.join(dir, 'noisy.js');
      fs.writeFileSync(script, "const line = 'noise '.repeat(20) + '\\n';\nfor (let i = 0; i < 4000; i++) process.stdout.write(line);\nprocess.stdout.write('Tests: 1 failed, 9 passed\\n');\nprocess.exit(1);\n");
      const run = await runShellCommand(`"${process.execPath}" "${script}"`, dir, 60_000);
      expect(run.code).toBe(1);
      // 4000 lines of 121 characters is about 484,000: more than the old 200,000 limit, which dropped the end.
      expect(run.stdout.trimEnd().endsWith('Tests: 1 failed, 9 passed')).toBe(true);
      expect(run.stdout).toMatch(/characters of output left out here/);
      expect(run.stdout.length).toBeLessThan(210_000);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }, 90_000);
});

describe('T2: the consequential judgement agrees with the capability registry', () => {
  // Tools the registry flags consequential only so that each call asks first; they read or change nothing. The two
  // opens ask first as well, but opening is preparation: counted as an action it turns a failed send into "partly done".
  const READ_BUT_ASKS_FIRST = new Set(['desktop_screenshot', 'desktop_windows_list', 'desktop_act', 'operate_open_app', 'operate_browser_open']);
  const adapters = (): GovernedCapabilityAdapter[] => [
    createN8nCapabilityAdapter(),
    createBotCapabilityAdapter({ db: null as never, dataDir: path.join(os.tmpdir(), 'pandesh-unused') }),
    createOperatorCapabilityAdapter({ driverBin: null, dataDir: path.join(os.tmpdir(), 'pandesh-unused') }),
    createComputerUseCapabilityAdapter({}),
  ];

  it('every tool a registry adapter flags consequential is judged consequential (so the lists cannot drift apart again)', () => {
    const missing: string[] = [];
    let seen = 0;
    for (const adapter of adapters()) {
      for (const def of adapter.definitions()) {
        seen += 1;
        if (adapter.classify(def.name) === 'consequential' && !READ_BUT_ASKS_FIRST.has(def.name) && !isConsequentialTool(def.name)) missing.push(`${adapter.id}:${def.name}`);
      }
    }
    expect(seen).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it('what the registry itself calls read-only is not judged consequential', () => {
    for (const name of ['bot_list', 'bot_ask', 'operate_read', 'operate_act', 'operate_draw', 'operate_browser_search', 'operate_browser_read', 'operate_browser_act', 'n8n_find_workflows', 'n8n_run_readonly_workflow', 'desktop_screenshot', 'desktop_windows_list', 'desktop_act']) {
      expect(isConsequentialTool(name), name).toBe(false);
    }
    for (const name of ['operate_open_app', 'operate_browser_open']) expect(isConsequentialTool(name), name).toBe(false);
    for (const name of ['n8n_run_workflow', 'bot_create', 'bot_schedule', 'bot_set_status', 'operate_send', 'operate_browser_send']) {
      expect(isConsequentialTool(name), name).toBe(true);
    }
  });
});

describe('T5: invalid-argument results join the unknown-tool streak', () => {
  it('recognises the real pi-ai validation failure, and not other errors', () => {
    const tool = { name: 'create_note', description: 'x', parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] } } as never;
    let message = '';
    try { validateToolArguments(tool, { type: 'toolCall', id: 'c1', name: 'create_note', arguments: {} } as never); } catch (error) { message = (error as Error).message; }
    expect(message).toMatch(/^Validation failed for tool "create_note"/);
    expect(isInvalidArgumentsResult(message)).toBe(true);
    expect(isUnknownToolResult(message)).toBe(false);
    expect(isInvalidArgumentsResult('Tool create_note not found')).toBe(false);
    expect(isInvalidArgumentsResult('NOT DONE: the note was refused')).toBe(false);
  });
});

describe('T4: the journal refuses a consequential call it could not record', () => {
  it('refuses a consequential tool without a start record, lets read-only tools through', () => {
    expect(journalStartRefusal('create_reminder', false)).toMatch(/^NOT DONE .*could not record this action/);
    expect(journalStartRefusal('operate_send', false)).toMatch(/^NOT DONE/);
    expect(journalStartRefusal('read_file', false)).toBeNull();
    expect(journalStartRefusal('web_research', false)).toBeNull();
    expect(journalStartRefusal('create_reminder', true)).toBeNull();
  });
});

describe('T6: a call that finished is not journaled as cancelled', () => {
  it('cancelled only for an error result while Stop is set', () => {
    expect(journalStatusForResult(false, true)).toBe('succeeded');
    expect(journalStatusForResult(false, false)).toBe('succeeded');
    expect(journalStatusForResult(true, true)).toBe('cancelled');
    expect(journalStatusForResult(true, false)).toBe('failed');
  });
});
