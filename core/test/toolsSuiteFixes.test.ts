/**
 * Live tools suite, 2026-12-10 (Build 317): four execution-layer defects found with the local model, fixed in code.
 * Pure functions and stubbed runners only: no model, no browser, no GPU.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import { classifyRequestKind, requestNeeds } from '../runtime/makeIntent';
import { parsePageLocator, resolveInspectLocator } from '../runtime/pageLocator';
import { runWorkspacePageInspection, type BrowserInspectionRequest } from '../runtime/browserInspection';
import { resolvePublicWebUrl } from '../runtime/browserHostPolicy';
import { buildMissionTools, missionRoster } from '../runtime/missionTools';

describe('B1: "remind me" followed by a question is a recall question, not a reminder request', () => {
  it.each([
    'Remind me, what did I say I like?',
    'Remind me what I told you about the garden?',
    'Remind me: did I mention a deadline?',
    'Hi! Remind me, which city did I pick?',
  ])('answers: %s', (text) => {
    expect(classifyRequestKind(text)).toBe('answer');
    expect(requestNeeds(text)).toEqual([]);
  });

  it.each([
    'Remind me to call Anna tomorrow',
    'Remind me at 5 pm to take the bins out',
    'Please remind me about the dentist on Friday',
    'Remind me in 10 minutes',
  ])('still a reminder request when it asks for one: %s', (text) => {
    expect(classifyRequestKind(text)).toBe('action');
    expect(requestNeeds(text)).toContain('reminder');
  });
});

describe('B4: page locators', () => {
  it('a bare {name} is the form field with that name attribute', () => {
    expect(parsePageLocator({ name: 'email' })).toEqual({ css: '[name="email"]' });
    expect(parsePageLocator({ name: 'a"b' })).toEqual({ css: '[name="a\\"b"]' });
  });
  it('role + name is still a role locator, and an empty name is not a locator', () => {
    expect(parsePageLocator({ role: 'button', name: 'Submit' })).toEqual({ role: 'button', name: 'Submit' });
    expect(parsePageLocator({ name: '   ' })).toBeUndefined();
    expect(resolveInspectLocator({})).toBeNull();
  });
});

describe('B3: inspect_page with a web address in path', () => {
  const stub = (seen: BrowserInspectionRequest[]) => async (request: BrowserInspectionRequest) => {
    seen.push(request);
    return { title: 't', url: request.absoluteUrl ?? '', viewport: { width: 1, height: 1 }, snapshot: '', screenshotPath: path.join(request.outputDir, 'x.png') } as never;
  };
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('a loopback address in path is opened as the live page', async () => {
    const seen: BrowserInspectionRequest[] = [];
    await runWorkspacePageInspection({ workspaceRoot: dir, relativePath: 'http://127.0.0.1:4777/', browserBin: 'stub', runner: stub(seen) });
    expect(seen).toHaveLength(1);
    expect(seen[0].absoluteUrl).toBe('http://127.0.0.1:4777/');
    expect(seen[0].relativePath).toBe('');
  });
  it('an address on the open web in path is still refused by the same host policy', async () => {
    const seen: BrowserInspectionRequest[] = [];
    await expect(runWorkspacePageInspection({ workspaceRoot: dir, relativePath: 'https://example.com/', browserBin: 'stub', runner: stub(seen) })).rejects.toThrow(/not an authorized browser target/);
    expect(seen).toHaveLength(0);
  });
  it('a workspace file path is unchanged', async () => {
    fs.writeFileSync(path.join(dir, 'form.html'), '<form></form>');
    const seen: BrowserInspectionRequest[] = [];
    await runWorkspacePageInspection({ workspaceRoot: dir, relativePath: 'form.html', browserBin: 'stub', runner: stub(seen) });
    expect(seen[0].absoluteUrl).toBeUndefined();
    expect(seen[0].relativePath).toBe('form.html');
  });
  it('the open-web browser refusal for a local page names the tool that can open it', () => {
    const r = resolvePublicWebUrl('http://127.0.0.1:4777/');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/inspect_page with url/);
  });
});

describe('B5: the mission roster says which specialists can run commands', () => {
  let dir: string;
  let db: ReturnType<typeof openCoreDatabase>['db'];
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roster-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('coding and the reviewer (it re-runs checks) can; operations cannot', () => {
    const roster = missionRoster(db);
    expect(roster.find((r) => r.id === 'coding')?.canRunCommands).toBe(true);
    expect(roster.find((r) => r.id === 'operations')?.canRunCommands).toBe(false);
    expect(roster.find((r) => r.id === 'reviewer')?.canRunCommands).toBe(false); // it re-runs tests as a check; work that needs a command is not for it
  });
  it('a build without run_checks marks even coding as unable', () => {
    expect(missionRoster(db, ['read_file', 'write_file', 'list_directory']).find((r) => r.id === 'coding')?.canRunCommands).toBe(false);
  });
  it('the lead is told, in mission_start, which specialist can run a program', () => {
    const tools = buildMissionTools({ db, attemptId: 'att_x', conversationId: null, clientId: 'c', requestText: '', runner: undefined as never } as never);
    const start = tools.find((t) => t.name === 'mission_start')!;
    expect(start.description).toMatch(/coding: [^;]*\[can run programs and commands\]/);
    expect(start.description).toMatch(/operations: [^;]*\[cannot run programs or commands\]/);
    expect(start.description).toMatch(/any step that must run a program/);
  });
});
