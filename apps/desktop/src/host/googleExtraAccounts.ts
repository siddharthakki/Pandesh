/**
 * Build 258: the owner's other Google accounts (the main one stays in gmailTokenManager.ts, unchanged).
 *
 * Same OAuth client, same consent flow (with Google's account chooser), same encrypted storage as the main account:
 * one safeStorage-encrypted file holds every extra account's refresh token plus the owner's names for all accounts.
 * Each extra account refreshes on its own timer and pushes its access token into Core with `primary: false`, so Core
 * can run any Gmail/Calendar tool on it (core/runtime/connectors/googleAccountScope.ts). Core never sees a refresh token.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  judgeReconsent, reconsentScopes, refreshAccessToken, resolveGmailOAuthClientConfig, revokeGoogleToken, runGmailOAuthConnectFlow,
  type FetchLike, type GmailOAuthClientConfig, type GoogleService, type OpenExternal,
} from './gmailOAuth';
import { computeRefreshDelayMs, type GmailCoreTokenSink } from './gmailTokenManager';
import { tryElectronSecretBox, type SecretBox } from './connectorCredentials';

export interface ExtraGoogleAccountStatus {
  accountEmail: string;
  label: string | null;
  connected: boolean;
  lastError: string | null;
  lastRefreshedAt: string | null;
  scopes: string[];
}

interface StoredAccount { refreshToken: string; accountEmail: string; scopes: string[] }
interface StoredBlob { accounts: StoredAccount[]; labels: Record<string, string> }

const FILE = 'google.extra-accounts.credential.bin';
const MARGIN_MS = 5 * 60_000;
const MIN_DELAY_MS = 5_000;
const MAX_ACCOUNTS = 8;

const keyOf = (email: string) => email.trim().toLowerCase();

export interface GoogleExtraAccountsOptions {
  dataDir: string;
  getClient: () => GmailCoreTokenSink | null;
  /** The main account's email (gmailTokenManager), so it is never added twice. */
  getPrimaryEmail: () => string | null;
  getSecretBox?: () => SecretBox | null;
  resolveClientConfig?: () => GmailOAuthClientConfig;
  openExternal?: OpenExternal;
  fetchFn?: FetchLike;
  onChange?: () => void;
  now?: () => number;
}

export class GoogleExtraAccounts {
  private readonly o: Required<Pick<GoogleExtraAccountsOptions, 'getSecretBox' | 'resolveClientConfig' | 'now'>> & GoogleExtraAccountsOptions;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly status = new Map<string, ExtraGoogleAccountStatus>();
  private connectAbort: AbortController | null = null;

  constructor(options: GoogleExtraAccountsOptions) {
    this.o = { getSecretBox: tryElectronSecretBox, resolveClientConfig: resolveGmailOAuthClientConfig, now: Date.now, ...options };
    for (const a of this.read().accounts) this.status.set(keyOf(a.accountEmail), { accountEmail: a.accountEmail, label: this.labelOf(a.accountEmail), connected: true, lastError: null, lastRefreshedAt: null, scopes: a.scopes });
  }

  private filePath(): string { return path.join(this.o.dataDir, FILE); }

  private read(): StoredBlob {
    const box = this.o.getSecretBox();
    if (!box?.isEncryptionAvailable()) return { accounts: [], labels: {} };
    try {
      const cipher = fs.readFileSync(this.filePath());
      if (!cipher.length) return { accounts: [], labels: {} };
      const parsed = JSON.parse(box.decryptString(cipher)) as Partial<StoredBlob>;
      const accounts = Array.isArray(parsed.accounts) ? parsed.accounts.filter((a): a is StoredAccount => Boolean(a && typeof a.refreshToken === 'string' && typeof a.accountEmail === 'string')) : [];
      return { accounts: accounts.map((a) => ({ ...a, scopes: Array.isArray(a.scopes) ? a.scopes : [] })), labels: parsed.labels && typeof parsed.labels === 'object' ? parsed.labels : {} };
    } catch {
      return { accounts: [], labels: {} };
    }
  }

  private write(blob: StoredBlob): void {
    const box = this.o.getSecretBox();
    if (!box?.isEncryptionAvailable()) throw new Error('host encrypted storage is not available; refusing to store a Google account');
    fs.mkdirSync(this.o.dataDir, { recursive: true });
    fs.writeFileSync(this.filePath(), box.encryptString(JSON.stringify(blob)), { mode: 0o600 });
  }

  /** The owner's name for any Google account (main or extra); null when none. */
  labelOf(email: string): string | null {
    return this.read().labels[keyOf(email)] ?? null;
  }

  list(): ExtraGoogleAccountStatus[] {
    return [...this.status.values()].map((s) => ({ ...s, label: this.labelOf(s.accountEmail) }));
  }

  private emit(): void { this.o.onChange?.(); }

  private schedule(email: string, expiresAt: string): void {
    const k = keyOf(email);
    const old = this.timers.get(k);
    if (old) clearTimeout(old);
    const t = setTimeout(() => { void this.refresh(email); }, computeRefreshDelayMs(expiresAt, MARGIN_MS, MIN_DELAY_MS, this.o.now()));
    t.unref?.();
    this.timers.set(k, t);
  }

  private async push(email: string, accessToken: string, expiresAt: string, scopes: string[]): Promise<void> {
    const client = this.o.getClient();
    if (!client) return;
    await client.pushGmailAccessToken({ accessToken, expiresAt, accountEmail: email, scopes, primary: false, label: this.labelOf(email) });
  }

  /** Opens Google's account chooser; the chosen account becomes an extra account (or is refreshed if it already is). */
  async add(): Promise<ExtraGoogleAccountStatus> {
    const box = this.o.getSecretBox();
    if (!box?.isEncryptionAvailable()) throw new Error('host encrypted storage is not available; refusing to connect a Google account');
    const blob = this.read();
    if (blob.accounts.length >= MAX_ACCOUNTS) throw new Error(`At most ${MAX_ACCOUNTS} extra Google accounts can be connected.`);
    const abort = new AbortController();
    this.connectAbort = abort;
    let result: Awaited<ReturnType<typeof runGmailOAuthConnectFlow>>;
    try {
      result = await runGmailOAuthConnectFlow({ client: this.o.resolveClientConfig(), openExternal: this.o.openExternal, fetchFn: this.o.fetchFn, signal: abort.signal, selectAccount: true });
    } finally {
      if (this.connectAbort === abort) this.connectAbort = null;
    }
    const primary = this.o.getPrimaryEmail();
    if (primary && keyOf(primary) === keyOf(result.accountEmail)) {
      throw new Error(`${result.accountEmail} is already your main Google account. Pick another account in Google's chooser.`);
    }
    const k = keyOf(result.accountEmail);
    const accounts = blob.accounts.filter((a) => keyOf(a.accountEmail) !== k);
    accounts.push({ refreshToken: result.refreshToken, accountEmail: result.accountEmail, scopes: result.scopes });
    this.write({ ...blob, accounts });
    await this.push(result.accountEmail, result.accessToken, result.expiresAt, result.scopes);
    const s: ExtraGoogleAccountStatus = { accountEmail: result.accountEmail, label: this.labelOf(result.accountEmail), connected: true, lastError: null, lastRefreshedAt: new Date(this.o.now()).toISOString(), scopes: result.scopes };
    this.status.set(k, s);
    this.schedule(result.accountEmail, result.expiresAt);
    this.emit();
    return s;
  }

  /**
   * Build 261: turns Google services (Drive, Tasks) on for one extra account: the complete scope set again (no
   * incremental authorization for desktop apps), same account enforced, exactly the granted scopes stored. When Google
   * grants none of the new services nothing changes and the old sign-in keeps working.
   */
  async enableServices(email: string, add: readonly GoogleService[]): Promise<{ enabled: GoogleService[]; declined: GoogleService[]; lost: string[] }> {
    const box = this.o.getSecretBox();
    if (!box?.isEncryptionAvailable()) throw new Error('host encrypted storage is not available; refusing to change Google permissions');
    if (!add.length) throw new Error('Pick a Google service to turn on.');
    const k = keyOf(email);
    const found = this.read().accounts.find((a) => keyOf(a.accountEmail) === k);
    if (!found) throw new Error(`${email} is not one of your connected Google accounts.`);
    const abort = new AbortController();
    this.connectAbort = abort;
    let result: Awaited<ReturnType<typeof runGmailOAuthConnectFlow>>;
    try {
      result = await runGmailOAuthConnectFlow({
        client: this.o.resolveClientConfig(), openExternal: this.o.openExternal, fetchFn: this.o.fetchFn, signal: abort.signal,
        scopes: reconsentScopes(found.scopes, add), loginHint: found.accountEmail, expectedAccountEmail: found.accountEmail,
      });
    } finally {
      if (this.connectAbort === abort) this.connectAbort = null;
    }
    const verdict = judgeReconsent(found.scopes, result.scopes, add);
    if (!verdict.enabled.length) throw new Error('Google did not grant the new permission. Nothing was changed; try again and keep the boxes ticked on Google\'s screen.');
    // Re-read: the blob may have changed while the browser was open.
    const blob = this.read();
    const accounts = blob.accounts.map((a) => (keyOf(a.accountEmail) === k ? { refreshToken: result.refreshToken, accountEmail: a.accountEmail, scopes: result.scopes } : a));
    this.write({ ...blob, accounts });
    await this.push(found.accountEmail, result.accessToken, result.expiresAt, result.scopes);
    this.status.set(k, { accountEmail: found.accountEmail, label: this.labelOf(found.accountEmail), connected: true, lastError: null, lastRefreshedAt: new Date(this.o.now()).toISOString(), scopes: result.scopes });
    this.schedule(found.accountEmail, result.expiresAt);
    this.emit();
    return verdict;
  }

  cancelAdd(): boolean {
    if (!this.connectAbort) return false;
    this.connectAbort.abort();
    return true;
  }

  /** Names any Google account (main or extra); an empty name removes it. Core learns it on the next push. */
  async rename(email: string, label: string): Promise<void> {
    const blob = this.read();
    const k = keyOf(email);
    const clean = label.trim().slice(0, 40);
    const labels = { ...blob.labels };
    if (clean) labels[k] = clean; else delete labels[k];
    this.write({ ...blob, labels });
    const s = this.status.get(k);
    if (s) { this.status.set(k, { ...s, label: clean || null }); await this.refresh(email); }
    this.emit();
  }

  /** Disconnects one extra account: revoke at Google (best effort), forget it here, clear it in Core. */
  async remove(email: string): Promise<void> {
    const k = keyOf(email);
    const blob = this.read();
    const found = blob.accounts.find((a) => keyOf(a.accountEmail) === k);
    if (found) await revokeGoogleToken({ token: found.refreshToken, fetchFn: this.o.fetchFn });
    const labels = { ...blob.labels };
    delete labels[k];
    this.write({ accounts: blob.accounts.filter((a) => keyOf(a.accountEmail) !== k), labels });
    const t = this.timers.get(k);
    if (t) clearTimeout(t);
    this.timers.delete(k);
    this.status.delete(k);
    try { await this.o.getClient()?.clearGmailAccessToken(email); } catch { /* Core may be down; it has no token after a restart anyway */ }
    this.emit();
  }

  /** Mints a fresh access token for one extra account and pushes it into Core. Revoked grants are dropped honestly. */
  async refresh(email: string): Promise<void> {
    const k = keyOf(email);
    const found = this.read().accounts.find((a) => keyOf(a.accountEmail) === k);
    if (!found) return;
    try {
      const cfg = this.o.resolveClientConfig();
      const r = await refreshAccessToken({ clientId: cfg.clientId, clientSecret: cfg.clientSecret, refreshToken: found.refreshToken, fetchFn: this.o.fetchFn });
      const expiresAt = new Date(this.o.now() + r.expiresInSeconds * 1000).toISOString();
      const scopes = r.scopes ?? found.scopes;
      await this.push(found.accountEmail, r.accessToken, expiresAt, scopes);
      this.status.set(k, { accountEmail: found.accountEmail, label: this.labelOf(found.accountEmail), connected: true, lastError: null, lastRefreshedAt: new Date(this.o.now()).toISOString(), scopes });
      this.schedule(found.accountEmail, expiresAt);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const revoked = /invalid_grant/i.test(message);
      this.status.set(k, { accountEmail: found.accountEmail, label: this.labelOf(found.accountEmail), connected: !revoked, lastError: revoked ? 'Google no longer accepts this sign-in (revoked or expired). Add the account again.' : message, lastRefreshedAt: this.status.get(k)?.lastRefreshedAt ?? null, scopes: found.scopes });
      // Transient failure: one bounded retry in 2 minutes (the next Core reconnect also refreshes). Revoked: no retry.
      if (!revoked) this.schedule(found.accountEmail, new Date(this.o.now() + MARGIN_MS + 120_000).toISOString());
    }
    this.emit();
  }

  /** Core (re)connected: push every extra account's token now. */
  async onCoreReady(): Promise<void> {
    for (const a of this.read().accounts) await this.refresh(a.accountEmail);
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
