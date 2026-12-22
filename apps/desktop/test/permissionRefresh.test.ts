/**
 * The permission panel's lookups: a mode changed during a lookup is shown, a Core that answers without a catalogue is not
 * polled in a loop, and a later read recovers after repeated failures.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DesktopSession } from '../src/host/desktopSession';

type Internals = { client: unknown; coreState: string; selectedConversationId: string | null; permission: { mode: string; conversationId?: string | null }; permissionFor(id: string | null): { mode: string }; refreshPermission(): Promise<void> };
let dataDir: string; let internal: Internals;
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'panda-permission-refresh-'));
  internal = new DesktopSession({ productRoot: process.cwd(), dataDir }) as unknown as Internals;
  internal.coreState = 'connected';
});
afterEach(() => { vi.useRealTimers(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe('permission lookups', () => {
  it('shows a mode that changed while a lookup was running', async () => {
    let mode = 'ask'; let release = () => {};
    const gate = new Promise<void>((r) => { release = r; }); let first = true;
    internal.selectedConversationId = 'c1';
    internal.client = { getConversationPermission: async () => { const seen = mode; if (first) { first = false; await gate; } return { mode: seen, authorizations: [], categories: { a: 'A' } }; } };
    const running = internal.refreshPermission(); await flush();
    mode = 'auto';
    const after = internal.refreshPermission();
    release(); await running; await after;
    expect(internal.permission.mode).toBe('auto');
  });

  it.each([['answers', false], ['fails', true]])('shows the conversation opened during a lookup that then %s', async (_word, fails) => {
    let release = () => {}; const gate = new Promise<void>((r) => { release = r; });
    internal.client = { getConversationPermission: async (id: string) => {
      if (id === 'c1') { await gate; if (fails) throw new Error('404'); }
      return { mode: id === 'c1' ? 'auto' : 'plan', authorizations: [], categories: { a: 'A' } };
    } };
    internal.selectedConversationId = 'c1';
    const running = internal.refreshPermission(); await flush();
    internal.selectedConversationId = 'c2';
    internal.permissionFor('c2');
    release(); await running;
    expect(internal.permission).toMatchObject({ conversationId: 'c2', mode: 'plan' });
  });

  it('does not poll in a loop when Core reports no catalogue, over hundreds of snapshots', async () => {
    const folder = vi.fn(async () => { throw new Error('down'); });
    internal.selectedConversationId = null;
    internal.client = { getFolderPermissions: folder };
    for (let i = 0; i < 500; i++) { internal.permissionFor(null); await flush(); }
    expect(folder).toHaveBeenCalledTimes(1);
  });

  it('slows down after three failures and still recovers without a reconnect', async () => {
    let up = false;
    const get = vi.fn(async () => { if (!up) throw new Error('404'); return { mode: 'auto', authorizations: [], categories: { a: 'A' } }; });
    internal.selectedConversationId = 'c1';
    internal.client = { getConversationPermission: get };
    for (let i = 0; i < 3; i++) { internal.permissionFor('c1'); await flush(); vi.setSystemTime(Date.now() + 4_001); }
    expect(get).toHaveBeenCalledTimes(3);
    internal.permissionFor('c1'); await flush();
    expect(get).toHaveBeenCalledTimes(3);
    up = true; vi.setSystemTime(Date.now() + 60_000);
    internal.permissionFor('c1'); await flush();
    expect(internal.permissionFor('c1').mode).toBe('auto');
  });
});
