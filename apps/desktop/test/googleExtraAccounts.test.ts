import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GoogleExtraAccounts } from '../src/host/googleExtraAccounts';
import type { FetchLike, FetchJsonResponse } from '../src/host/gmailOAuth';
import type { GmailCoreTokenSink } from '../src/host/gmailTokenManager';
import type { SecretBox } from '../src/host/openRouterCredential';

let dir: string;
const managers: GoogleExtraAccounts[] = [];
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-extra-')); });
afterEach(() => { for (const m of managers.splice(0)) m.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });

const box = (): SecretBox => ({ isEncryptionAvailable: () => true, encryptString: (p: string) => Buffer.from(`enc:${p}`, 'utf8'), decryptString: (c: Buffer) => c.toString('utf8').replace(/^enc:/, '') });
const jsonRes = (status: number, body: Record<string, unknown>): FetchJsonResponse => ({ ok: status < 300, status, json: async () => body });
const status = { id: 'gmail' as const, label: 'Gmail', state: 'connected' as const, reason: null, checkedAt: '', permissions: { read: true, draft: true, execute: true } };

function sink() {
  const pushes: Array<Record<string, unknown>> = [];
  const clears: Array<string | undefined> = [];
  const s: GmailCoreTokenSink = {
    async pushGmailAccessToken(input) { pushes.push(input); return { connector: status }; },
    async clearGmailAccessToken(email) { clears.push(email); return { connector: status }; },
    async retryConnectorProbe() { return { connector: status }; },
  };
  return { s, pushes, clears };
}

/** A fake Google: the browser "signs in" as `who`; refresh answers with `refresh`. */
function google(who: () => string, refresh: () => FetchJsonResponse = () => jsonRes(200, { access_token: 'at-r', expires_in: 3600 })) {
  const urls: string[] = [];
  const openExternal = async (url: string) => {
    urls.push(url);
    const u = new URL(url);
    await fetch(`${u.searchParams.get('redirect_uri')}?code=c&state=${u.searchParams.get('state')}`);
  };
  const fetchFn: FetchLike = async (url, init) => {
    const s = String(url);
    if (s.includes('/token') && String(init?.body ?? '').includes('refresh_token=')) return refresh();
    if (s.includes('/token')) return jsonRes(200, { access_token: `at-${who()}`, refresh_token: `rt-${who()}`, expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/calendar.events' });
    if (s.includes('userinfo')) return jsonRes(200, { email: who() });
    if (s.includes('revoke')) return jsonRes(200, {});
    throw new Error(`unexpected fetch ${s}`);
  };
  return { urls, openExternal, fetchFn };
}

function make(who: () => string, primary = 'main@gmail.com', refresh?: () => FetchJsonResponse) {
  const core = sink();
  const g = google(who, refresh);
  const m = new GoogleExtraAccounts({ dataDir: dir, getClient: () => core.s, getPrimaryEmail: () => primary, getSecretBox: box, resolveClientConfig: () => ({ clientId: 'client-1' }), openExternal: g.openExternal, fetchFn: g.fetchFn });
  managers.push(m);
  return { m, core, g };
}

describe('GoogleExtraAccounts (Build 258)', () => {
  it('adds an account through Google\'s chooser, stores it encrypted, and pushes it to Core as not-main', async () => {
    const { m, core, g } = make(() => 'work@company.com');
    await m.add();
    expect(new URL(g.urls[0]).searchParams.get('prompt')).toBe('consent select_account');
    expect(core.pushes[0]).toMatchObject({ accountEmail: 'work@company.com', accessToken: 'at-work@company.com', primary: false });
    expect(m.list()).toEqual([expect.objectContaining({ accountEmail: 'work@company.com', connected: true })]);
    const raw = fs.readFileSync(path.join(dir, 'google.extra-accounts.credential.bin'), 'utf8');
    expect(raw.startsWith('enc:')).toBe(true);
  });

  it('refuses to add the main account a second time', async () => {
    const { m } = make(() => 'main@gmail.com');
    await expect(m.add()).rejects.toThrow(/already your main Google account/);
    expect(m.list()).toEqual([]);
  });

  it('names an account (main or extra) and sends the name with the next push', async () => {
    const { m, core } = make(() => 'work@company.com');
    await m.add();
    await m.rename('work@company.com', '  Work  ');
    expect(m.labelOf('WORK@company.com')).toBe('Work');
    expect(core.pushes.at(-1)).toMatchObject({ accountEmail: 'work@company.com', label: 'Work', primary: false });
    await m.rename('main@gmail.com', 'Personal');
    expect(m.labelOf('main@gmail.com')).toBe('Personal');
  });

  it('survives a restart: a new manager knows the stored accounts and pushes them when Core is ready', async () => {
    const first = make(() => 'work@company.com');
    await first.m.add();
    const second = make(() => 'unused@x.com');
    expect(second.m.list().map((a) => a.accountEmail)).toEqual(['work@company.com']);
    await second.m.onCoreReady();
    expect(second.core.pushes[0]).toMatchObject({ accountEmail: 'work@company.com', accessToken: 'at-r', primary: false });
  });

  it('disconnecting one account clears only that account in Core', async () => {
    const { m, core } = make(() => 'work@company.com');
    await m.add();
    await m.remove('work@company.com');
    expect(core.clears).toEqual(['work@company.com']);
    expect(m.list()).toEqual([]);
  });

  it('a revoked grant shows as disconnected with what to do, and is not retried', async () => {
    const { m } = make(() => 'work@company.com', 'main@gmail.com', () => jsonRes(400, { error: 'invalid_grant' }));
    await m.add();
    await m.refresh('work@company.com');
    expect(m.list()[0]).toMatchObject({ connected: false, lastError: expect.stringMatching(/Add the account again/) });
  });
});
