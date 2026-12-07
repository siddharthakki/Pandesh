import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearGmailAccessToken, getGmailAccessToken, getGmailAccountEmail, googleScopeGranted, listGoogleAccounts,
  resolveGoogleAccount, runWithGoogleAccount, setGmailAccessToken,
} from '../runtime/connectors/gmailAccessTokenStore';
import { googleAccountsTurnFact, scopeGoogleExecutor, scopeGooglePrepare } from '../runtime/connectors/googleAccountScope';
import type { ToolExecutionContext } from '../runtime/toolRunner';

const later = () => new Date(Date.now() + 3600_000).toISOString();
const CAL = 'https://www.googleapis.com/auth/calendar.events';
const ctx = {} as ToolExecutionContext;

describe('Google accounts (Build 258)', () => {
  beforeEach(() => clearGmailAccessToken());

  it('one account pushed the old way is the main account, exactly as before', () => {
    setGmailAccessToken('tok-a', later(), 'a@example.com', [CAL]);
    expect(getGmailAccountEmail()).toBe('a@example.com');
    expect(getGmailAccessToken()).toBe('tok-a');
    expect(googleScopeGranted(CAL)).toBe(true);
    expect(listGoogleAccounts()).toEqual([expect.objectContaining({ accountEmail: 'a@example.com', primary: true, tokenFresh: true })]);
  });

  it('several accounts: readers answer for the account in scope, the main one otherwise', () => {
    setGmailAccessToken('tok-a', later(), 'a@example.com', [CAL], { label: 'Personal' });
    setGmailAccessToken('tok-w', later(), 'w@work.example', [], { label: 'Work' });
    expect(getGmailAccessToken()).toBe('tok-a');
    runWithGoogleAccount('W@work.example', () => {
      expect(getGmailAccessToken()).toBe('tok-w');
      expect(googleScopeGranted(CAL)).toBe(false);
    });
    setGmailAccessToken('tok-w2', later(), 'w@work.example', [], { primary: true });
    expect(getGmailAccountEmail()).toBe('w@work.example');
    expect(listGoogleAccounts()[0]).toEqual(expect.objectContaining({ accountEmail: 'w@work.example', label: 'Work', primary: true }));
  });

  it('resolves email, name, part of a name, "all", and refuses unknown or ambiguous names', () => {
    setGmailAccessToken('t1', later(), 'me@gmail.com', [], { label: 'Personal' });
    setGmailAccessToken('t2', later(), 'me@company.com', [], { label: 'Work' });
    expect(resolveGoogleAccount(undefined)).toEqual({ kind: 'one', accountEmail: 'me@gmail.com' });
    expect(resolveGoogleAccount('work')).toEqual({ kind: 'one', accountEmail: 'me@company.com' });
    expect(resolveGoogleAccount('company')).toEqual({ kind: 'one', accountEmail: 'me@company.com' });
    expect(resolveGoogleAccount('all')).toEqual({ kind: 'all', accountEmails: ['me@gmail.com', 'me@company.com'] });
    expect(resolveGoogleAccount('school').kind).toBe('unknown');
    expect(resolveGoogleAccount('me@').kind).toBe('unknown');
  });

  it('disconnecting the main account makes another one main; clearing all leaves nothing', () => {
    setGmailAccessToken('t1', later(), 'a@x.com');
    setGmailAccessToken('t2', later(), 'b@x.com');
    clearGmailAccessToken('a@x.com');
    expect(getGmailAccountEmail()).toBe('b@x.com');
    clearGmailAccessToken();
    expect(listGoogleAccounts()).toEqual([]);
    expect(getGmailAccessToken()).toBeNull();
  });

  it('a tool call runs on the named account; "all" runs every account for searches only', async () => {
    setGmailAccessToken('t1', later(), 'me@gmail.com', [], { label: 'Personal' });
    setGmailAccessToken('t2', later(), 'me@company.com', [], { label: 'Work' });
    const seen: Array<[string, string | null, Record<string, unknown>]> = [];
    const run = scopeGoogleExecutor(async (name, args) => {
      seen.push([name, getGmailAccountEmail(), args]);
      return { status: 'succeeded', exitCode: 0, output: `hits for ${getGmailAccountEmail()}` };
    });
    const one = await run('gmail_search', { query: 'invoice', account: 'work' }, ctx);
    expect(seen[0]).toEqual(['gmail_search', 'me@company.com', { query: 'invoice' }]);
    expect(one.output).toContain('Google account: Work (me@company.com)');
    const all = await run('gmail_search', { query: 'invoice', account: 'all' }, ctx);
    expect(all.output).toContain('=== Google account: Personal (me@gmail.com) ===');
    expect(all.output).toContain('hits for me@company.com');
    const refused = await run('gmail_send_draft', { draftId: 'd1', account: 'all' }, ctx);
    expect(refused.status).toBe('failed');
    expect(seen).toHaveLength(3);
  });

  it('an approved change keeps its account, so the card and the execution match', async () => {
    setGmailAccessToken('t1', later(), 'me@gmail.com');
    setGmailAccessToken('t2', later(), 'me@company.com', [], { label: 'Work' });
    const prepare = scopeGooglePrepare(async (_n, args) => ({ ok: true, arguments: { ...args, etag: `e-${getGmailAccountEmail()}` } }));
    const r = await prepare('calendar_create_event', { title: 'Standup', account: 'work' });
    expect(r).toEqual({ ok: true, arguments: { title: 'Standup', etag: 'e-me@company.com', account: 'me@company.com' } });
  });

  it('with nothing connected the adapter answers for itself (no new refusal)', async () => {
    const run = scopeGoogleExecutor(async () => ({ status: 'failed', exitCode: null, output: 'no Gmail access token available' }));
    expect((await run('gmail_search', { query: 'x' }, ctx)).output).toBe('no Gmail access token available');
  });

  it('Build 279: a pasted Drive link with no account named is tried on each account with Drive (main first) until one opens it', async () => {
    const DRIVE = 'https://www.googleapis.com/auth/drive.readonly';
    setGmailAccessToken('t1', later(), 'me@gmail.com', [DRIVE], { label: 'Personal' });
    setGmailAccessToken('t2', later(), 'nodrive@gmail.com', [], { label: 'Old' });
    setGmailAccessToken('t3', later(), 'me@company.com', [DRIVE], { label: 'Work' });
    const tried: string[] = [];
    const run = scopeGoogleExecutor(async (_name, args) => {
      tried.push(getGmailAccountEmail()!);
      return getGmailAccountEmail() === 'me@company.com'
        ? { status: 'succeeded', exitCode: 0, output: `read ${String(args.fileId)}` }
        : { status: 'failed', exitCode: null, output: 'File not found', resultCategory: 'drive_read_failed' };
    });
    const r = await run('drive_read_file', { fileId: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit?gid=1#gid=1' }, ctx);
    expect(tried).toEqual(['me@gmail.com', 'me@company.com']); // the account without Drive is skipped
    expect(r).toMatchObject({ status: 'succeeded', output: expect.stringMatching(/^Google account: Work \(me@company\.com\)\n/) });
    // Named account: exactly that one, no fallback.
    tried.length = 0;
    expect((await run('drive_read_file', { fileId: 'x1234567890', account: 'personal' }, ctx)).status).toBe('failed');
    expect(tried).toEqual(['me@gmail.com']);
    // Nobody can open it: one plain failure naming each account.
    const none = scopeGoogleExecutor(async () => ({ status: 'failed', exitCode: null, output: 'File not found', resultCategory: 'drive_read_failed' }));
    const n = await none('drive_read_file', { fileId: 'x1234567890' }, ctx);
    expect(n.output).toMatch(/None of the connected Google accounts with Drive could open this file:\nPersonal \(me@gmail\.com\): File not found\nWork/);
  });

  it('the turn fact appears only with two or more accounts', () => {
    setGmailAccessToken('t1', later(), 'me@gmail.com');
    expect(googleAccountsTurnFact()).toBeNull();
    setGmailAccessToken('t2', later(), 'me@company.com', [], { label: 'Work' });
    expect(googleAccountsTurnFact()).toContain('Work: me@company.com');
  });

  it('gives Core parsed per-account data beside the unchanged model-facing text', async () => {
    setGmailAccessToken('t1', later(), 'me@gmail.com', [], { label: 'Personal' });
    setGmailAccessToken('t2', later(), 'me@company.com', [], { label: 'Work' });
    const run = scopeGoogleExecutor(async () => ({
      status: 'succeeded' as const,
      exitCode: 0,
      output: JSON.stringify({ results: [{ id: getGmailAccountEmail() }], counts: { matched: 1 } }),
    }));

    const one = await run('gmail_search', { query: 'invoice', account: 'work' }, ctx);
    expect(one.output).toBe(`Google account: Work (me@company.com)\n${JSON.stringify({ results: [{ id: 'me@company.com' }], counts: { matched: 1 } })}`);
    expect(one.connectorAccounts).toEqual([{
      accountEmail: 'me@company.com',
      accountLabel: 'Work (me@company.com)',
      ok: true,
      data: { results: [{ id: 'me@company.com' }], counts: { matched: 1 } },
    }]);

    const all = await run('gmail_search', { query: 'invoice', account: 'all' }, ctx);
    expect(all.connectorAccounts?.map((entry) => [entry.accountEmail, entry.ok])).toEqual([
      ['me@gmail.com', true],
      ['me@company.com', true],
    ]);
    expect(all.connectorAccounts?.[1].data).toEqual({ results: [{ id: 'me@company.com' }], counts: { matched: 1 } });
  });

  it('records a failed account and a skipped service with their real reasons', async () => {
    const DRIVE = 'https://www.googleapis.com/auth/drive.readonly';
    setGmailAccessToken('t1', later(), 'me@gmail.com', [DRIVE], { label: 'Personal' });
    setGmailAccessToken('t2', later(), 'me@company.com', [], { label: 'Work' });

    const gmail = scopeGoogleExecutor(async () => getGmailAccountEmail() === 'me@company.com'
      ? { status: 'failed' as const, exitCode: null, output: 'Gmail quota exceeded\nRetry later.' }
      : { status: 'succeeded' as const, exitCode: 0, output: JSON.stringify({ results: [] }) });
    const all = await gmail('gmail_search', { query: 'invoice', account: 'all' }, ctx);
    expect(all.status).toBe('succeeded');
    expect(all.connectorAccounts).toEqual([
      { accountEmail: 'me@gmail.com', accountLabel: 'Personal (me@gmail.com)', ok: true, data: { results: [] } },
      { accountEmail: 'me@company.com', accountLabel: 'Work (me@company.com)', ok: false, reason: 'Gmail quota exceeded' },
    ]);
    expect(all.output).toContain('Work (me@company.com) (FAILED)');

    const drive = scopeGoogleExecutor(async () => ({ status: 'succeeded' as const, exitCode: 0, output: JSON.stringify({ files: [] }) }));
    const driveAll = await drive('drive_search', { query: 'invoice', account: 'all' }, ctx);
    expect(driveAll.connectorAccounts?.[1]).toEqual({
      accountEmail: 'me@company.com',
      accountLabel: 'Work (me@company.com)',
      ok: false,
      reason: 'this service is not turned on for this account',
    });
  });
});
