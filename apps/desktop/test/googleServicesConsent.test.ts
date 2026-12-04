/**
 * Build 261: turning Drive/Tasks on for an account. Google gives desktop apps no incremental authorization, so the
 * re-consent asks for the COMPLETE scope set (what the account has + the new services) and Pandesh keeps exactly what
 * Google returns. A refusal leaves the existing sign-in untouched.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GmailTokenManager, type GmailCoreTokenSink } from '../src/host/gmailTokenManager';
import {
  GMAIL_OAUTH_SCOPES, GOOGLE_DRIVE_SCOPE, GOOGLE_TASKS_SCOPE, googleServicesOf, judgeReconsent, reconsentScopes,
  type FetchJsonResponse, type FetchLike,
} from '../src/host/gmailOAuth';
import type { SecretBox } from '../src/host/openRouterCredential';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-services-consent-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const box = (): SecretBox => ({ isEncryptionAvailable: () => true, encryptString: (p: string) => Buffer.from(p, 'utf8'), decryptString: (c: Buffer) => c.toString('utf8') });
const res = (body: Record<string, unknown>, status = 200): FetchJsonResponse => ({ ok: status < 300, status, json: async () => body });
const BASE = [...GMAIL_OAUTH_SCOPES];

function sink(): GmailCoreTokenSink & { pushes: Array<{ scopes?: string[] }> } {
  const status = { id: 'gmail' as const, label: 'Gmail', state: 'connected' as const, reason: null, checkedAt: new Date().toISOString(), permissions: { read: true, draft: true, execute: true } };
  const pushes: Array<{ scopes?: string[] }> = [];
  return {
    pushes,
    async pushGmailAccessToken(input) { pushes.push(input); return { connector: status }; },
    async clearGmailAccessToken() { return { connector: status }; },
    async retryConnectorProbe() { return { connector: status }; },
  };
}

function google(opts: { grant: string[]; email?: string; refresh?: string }) {
  const authUrls: URL[] = [];
  const fetchFn: FetchLike = async (url) => {
    const s = String(url);
    if (s.includes('/token')) return res({ access_token: 'at', refresh_token: opts.refresh ?? 'rt', expires_in: 3600, scope: opts.grant.join(' ') });
    if (s.includes('userinfo')) return res({ email: opts.email ?? 'me@example.com' });
    return res({});
  };
  const openExternal = async (url: string) => {
    const parsed = new URL(url);
    authUrls.push(parsed);
    await fetch(`${parsed.searchParams.get('redirect_uri')}?code=c&state=${parsed.searchParams.get('state')}`);
  };
  return { authUrls, fetchFn, openExternal };
}

async function connected(second: ReturnType<typeof google>, core = sink()) {
  const first = google({ grant: BASE, refresh: 'rt-old' });
  let phase = 0;
  const manager = new GmailTokenManager({
    dataDir: dir, getSecretBox: box, getClient: () => core, resolveClientConfig: () => ({ clientId: 'client-1' }),
    openExternal: (url) => (phase === 0 ? first : second).openExternal(url),
    fetchFn: (url, init) => (phase === 0 ? first : second).fetchFn(url, init),
  });
  await manager.connect();
  phase = 1;
  return { manager, core };
}

describe('Google services scope helpers', () => {
  it('asks for the complete set: identity + what the account keeps + the new services, never unknown scopes', () => {
    const asked = reconsentScopes([...BASE, 'https://www.googleapis.com/auth/something.else'], ['drive', 'tasks']);
    expect(asked).toEqual(expect.arrayContaining([...BASE, GOOGLE_DRIVE_SCOPE, GOOGLE_TASKS_SCOPE]));
    expect(asked).not.toContain('https://www.googleapis.com/auth/something.else');
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('judges what Google granted, declined, and dropped', () => {
    const v = judgeReconsent(BASE, [...BASE.filter((s) => !s.includes('calendar')), GOOGLE_DRIVE_SCOPE], ['drive', 'tasks']);
    expect(v).toEqual({ enabled: ['drive'], declined: ['tasks'], lost: ['https://www.googleapis.com/auth/calendar.events'] });
    expect(googleServicesOf([GOOGLE_TASKS_SCOPE])).toEqual({ drive: false, tasks: true });
  });
});

describe('enableServices on the main account', () => {
  it('requests the full scope set without include_granted_scopes, for the same account, and stores exactly the grant', async () => {
    const second = google({ grant: [...BASE, GOOGLE_DRIVE_SCOPE, GOOGLE_TASKS_SCOPE], refresh: 'rt-new' });
    const { manager, core } = await connected(second);
    const verdict = await manager.enableServices(['drive', 'tasks']);
    expect(verdict).toEqual({ enabled: ['drive', 'tasks'], declined: [], lost: [] });
    const q = second.authUrls[0].searchParams;
    expect(q.get('scope')?.split(' ')).toEqual(expect.arrayContaining([...BASE, GOOGLE_DRIVE_SCOPE, GOOGLE_TASKS_SCOPE]));
    expect(q.get('include_granted_scopes')).toBeNull();
    expect(q.get('login_hint')).toBe('me@example.com');
    expect(manager.getStatus().scopes).toEqual(expect.arrayContaining([GOOGLE_DRIVE_SCOPE, GOOGLE_TASKS_SCOPE]));
    expect(core.pushes.at(-1)?.scopes).toContain(GOOGLE_DRIVE_SCOPE);
  });

  it('keeps only what Google granted (no merging of old scopes)', async () => {
    const granted = [...BASE.filter((s) => !s.includes('calendar')), GOOGLE_TASKS_SCOPE];
    const { manager } = await connected(google({ grant: granted }));
    const verdict = await manager.enableServices(['drive', 'tasks']);
    expect(verdict.enabled).toEqual(['tasks']);
    expect(verdict.declined).toEqual(['drive']);
    expect(verdict.lost).toEqual(['https://www.googleapis.com/auth/calendar.events']);
    expect(manager.getStatus().scopes).not.toContain('https://www.googleapis.com/auth/calendar.events');
  });

  it('changes nothing when Google grants none of the new services', async () => {
    const core = sink();
    const { manager } = await connected(google({ grant: BASE }), core);
    const pushesBefore = core.pushes.length;
    await expect(manager.enableServices(['drive'])).rejects.toThrow(/did not grant the new permission/);
    expect(manager.getStatus().connected).toBe(true);
    expect(manager.getStatus().scopes).not.toContain(GOOGLE_DRIVE_SCOPE);
    expect(core.pushes.length).toBe(pushesBefore);
  });

  it('refuses a sign-in for a different Google account', async () => {
    const { manager } = await connected(google({ grant: [...BASE, GOOGLE_DRIVE_SCOPE], email: 'other@example.com' }));
    await expect(manager.enableServices(['drive'])).rejects.toThrow(/not me@example.com/);
    expect(manager.getStatus().accountEmail).toBe('me@example.com');
    expect(manager.getStatus().scopes).not.toContain(GOOGLE_DRIVE_SCOPE);
  });
});
