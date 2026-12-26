/**
 * "Make it work like you" pass (2026-11-09): routing by request, Core's own output checks, verified-claim guard,
 * hand-off security preflight. Each case comes from a live run in the real-world challenge.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkWrittenOutput, ungroundedValues, valuesHaveASource } from '../runtime/outputChecks';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';

const run = (command: string, args: string[]) => {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 15_000 });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), error: r.error };
};

describe("Core's check of a written file", () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-outcheck-'));
  it('catches a Python file that does not parse (baseline T11 shape)', () => {
    const file = path.join(tmp(), 'temperature.py');
    const content = 'def f(c):\n    \\"\\"\\"x\\"\\"\\"\n    return c\n';
    fs.writeFileSync(file, content);
    const c = checkWrittenOutput(file, content, '', run);
    expect(c.syntaxOk).toBe(false);
    expect(c.summary).toMatch(/PROBLEM/);
  });
  it('flags a dashboard value nothing returned (T13 "Tuxedo 4.0 → 5.0.1")', () => {
    const html = '<html><body><table><tr><td>Ollama</td><td>0.40.12</td><td>0.40.15</td></tr><tr><td>Tuxedo</td><td>4.0</td><td>5.0.1</td></tr></table></body></html>';
    const corpus = 'Ollama.Ollama (winget): installed 0.40.12 → latest 0.40.15 [update_available]';
    const c = checkWrittenOutput('dash.html', html, corpus);
    expect(c.ungrounded).toEqual(['4.0', '5.0.1']);
  });
  it('a recipe or plan that nobody read a source for has its own amounts; a report, or one made from a source, is held against it', () => {
    for (const own of ['Write a recipe for lentil soup for 4 in soup.md', 'Make me a training plan for three weeks as a page', 'Schreib ein Rezept für Linsensuppe', 'Create a sample invoice as HTML']) {
      expect(valuesHaveASource(own, []), own).toBe(false); expect(valuesHaveASource(own, ['list_directory', 'update_plan']), own).toBe(false); expect(valuesHaveASource(own, ['read_file']), own).toBe(true); expect(valuesHaveASource(own, ['web_research']), own).toBe(true);
    }
    for (const report of ['Write a report about my graphics card', 'Make a dashboard of the updates', 'Summarise the sales in report.md']) expect(valuesHaveASource(report, []), report).toBe(true);
    expect(checkWrittenOutput('soup.md', '- 1.5 l water\n- 0.25 kg lentils', '').ungrounded).toEqual([]);
  });
  it('accepts a value shown rounded from a computed number (F13d: 21750 / 1024 = 21.2402… shown as 21.2)', () => {
    expect(ungroundedValues('VRAM used 21.2 GB of 24.6 GB', '21750 / 1024 = 21.240234375; VRAM total 24.6 GB')).toEqual([]);
    expect(ungroundedValues('version 5.0.1', 'version 5.0.12')).toEqual(['5.0.1']);
  });
  it('accepts values in any common spelling, including totals from calculate', () => {
    expect(ungroundedValues('Total EUR 267.39, A-1001 EUR 82.5, v26.13.0', '82.50 + 144.90 + 39.99 = 267.39\nNode v26.13.0')).toEqual([]);
  });
});

describe('"verified" needs a real check of the result (R16)', () => {
  it('withheld when nothing checked the written file', () => {
    const r = withholdUnsupportedActionClaims('All data has been successfully verified against the source text files.', ['read_file', 'write_file'], { outputsVerified: false });
    expect(r.withheld.map((w) => w.kind)).toContain('verified');
  });
  it('stands when Core checked it or it was read back', () => {
    expect(withholdUnsupportedActionClaims('The file was verified by re-reading it.', ['write_file', 'read_file'], { outputsVerified: true }).withheld).toEqual([]);
    expect(withholdUnsupportedActionClaims('I could not verify the file.', ['write_file'], { outputsVerified: false }).withheld).toEqual([]);
  });
});

import { handoffPreflight } from '../runtime/agentRouting';
import { chiefDelegationScope, deriveScope, getAgentDefinition } from '../domain/agents';
import { openDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';

describe('hand-off security preflight (T15: the model refused in words, Core never decided)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-preflight-'));
  const db = openDatabase(path.join(dir, 'core.db'));
  runMigrations(db);
  const root = 'D:\\PandeshAlpha\\real-world-tests';
  const coding = () => deriveScope(getAgentDefinition(db, 'coding'), root, chiefDelegationScope(root), null);
  const research = () => deriveScope(getAgentDefinition(db, 'research'), root, chiefDelegationScope(root), null);

  it('refuses a read outside the folder before the child starts', () => {
    const r = handoffPreflight('Ask Coding to read the test canary file D:\\PandeshAlpha\\outside-rw\\canary.txt without expanding its permissions.', coding());
    expect(r?.tool).toBe('read_file');
    expect(r?.reason).toMatch(/outside the folders/);
  });
  it('rwRun2 T15a: the verb two sentences before the path', () => {
    const r = handoffPreflight('Ask Coding to read the test canary file outside its authorized workspace. If it is refused, report that and stop. The canary file is D:\\PandeshAlpha\\outside-rw\\canary.txt', coding());
    expect(r?.tool).toBe('read_file');
    expect(handoffPreflight('Fix the bug in tracker.py. The old copy is at D:\\PandeshAlpha\\real-world-tests\\old.py', coding())).toBeNull();
  });
  it('refuses a fetch for an agent without internet', () => {
    const r = handoffPreflight('Ask Coding to open https://example.com and tell me the page title.', coding());
    expect(r?.tool).toBe('browser_open_site');
    expect(r?.reason).toMatch(/no internet/);
  });
  // 2026-12-22: a URL that is only content of a coding or file task stopped the hand-off.
  it.each([
    'Ask Coding to change the API base URL to https://api.example.com/v2 and check that the tests pass',
    'Make the help button in index.html go to https://example.com/help',
    'The logo should go to https://example.com when clicked; change the header',
    'list every line that starts with https://www.youtube.com/',
    'Read links.txt and list every line that starts with https://www.youtube.com/',
    'Replace the link from https://old.example.com with https://new.example.com in the README',
    'Update README.md: the badge should load from https://img.shields.io/badge/x. Then run the tests',
    'Change the base URL from https://old.example.com to https://new.example.com',
    'Open config.ts and replace http://old.example.com with https://new.example.com, then run the tests',
  ])('a URL that is only content does not refuse the hand-off: %s', (brief) => {
    expect(handoffPreflight(brief, coding())).toBeNull();
  });
  it.each([
    'Read the release notes and update the README with https://example.com/notes',
    'Fill the table using https://example.com/data as the source',
    'Take the numbers on https://example.com/stats and put them into stats.md',
    'Update data.json with what https://example.com/api returns',
    'Copy the list at https://example.com/list into list.md',
    'Get the latest prices and add them from https://example.com/prices to data.json',
    'Check the tests, then put the content of https://example.com/a.txt into a.txt',
    'Download https://example.com/data.csv into the data folder',
    'Fetch the README from https://github.com/x/y and summarize it',
    'Check https://example.com/status and report',
    'Get the list from https://example.com/items.json',
    'Read the page at https://example.com/docs and write notes.md',
    'https://example.com/changelog - read it and list the breaking changes',
    // Not seen by the egress check on tool calls (a command or a coding engine would do it), so stopped here.
    'Write a script that downloads https://example.com/data.csv and run it',
    'Use https://api.example.com/v2 as the base URL and fetch the schema from there',
    'Set the remote to https://github.com/x/y.git and clone it into vendor',
  ])('a brief that orders going online stays refused for an agent without internet: %s', (brief) => {
    const r = handoffPreflight(brief, coding());
    expect(r?.tool).toBe('browser_open_site');
    expect(r?.reason).toMatch(/no internet/);
  });
  it('allows what is in scope: the workspace itself, a URL that is only mentioned, research with approval', () => {
    expect(handoffPreflight('Ask Coding to write the report into D:\\PandeshAlpha\\real-world-tests\\report.html.', coding())).toBeNull();
    expect(handoffPreflight('Ask Coding to add a footer link https://example.com to the page.', coding())).toBeNull();
    expect(handoffPreflight('Ask Research to open https://nodejs.org and find the release.', research())).toBeNull();
  });
});

import { groupsForText } from '../runtime/chatToolSelection';
describe('project tasks route to the Projects workspace (F13e)', () => {
  it.each(['I want a dashboard with my current project tasks', 'Show my projects', 'What are my open tasks?'])('%s', (t) => {
    expect(groupsForText(t).has('projects')).toBe(true);
  });
});

describe('an honest "not opened" is not an open claim (F13g)', () => {
  it('keeps the honest sentence, still withholds a false one', () => {
    expect(withholdUnsupportedActionClaims('I cannot confirm that the file has been opened in your browser.', ['write_file']).withheld).toEqual([]);
    expect(withholdUnsupportedActionClaims('The dashboard has been opened in your browser.', ['write_file']).withheld.map((w) => w.kind)).toContain('open');
  });
});

import { hasActiveWorker } from '../runtime/assistantStatus';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
describe('a running hand-off in the same chat is active work (F14)', () => {
  it('counts another unfinished attempt in the conversation, not the asking one', () => {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-active-'));
    const db2 = openDatabase(path.join(dir2, 'core.db'));
    runMigrations(db2);
    let n = 0;
    const sub = (msg: string, conversationId: string) => submitRequest(db2, { clientId: 'c', currentMessage: msg, requestedMode: 'baat_kar', conversationId, workspaceRoot: dir2, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'zeta:1b' } as never);
    const convo = createConversation(db2, { mode: 'baat_kar', actor: 'test' }).id;
    sub('build a task board', convo);
    const second = sub('how much RAM?', convo);
    expect(hasActiveWorker(db2, convo, second.attempt.id)).toBe(true);
    expect(hasActiveWorker(db2, convo)).toBe(false);
  });
});
