/** When a changed copy of a picture needs a card: not with Full Access on and not inside an Auto folder, everywhere else yes. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { registerArtifact } from '../domain/artifacts';
import { dispatchCapability } from '../domain/capabilityDispatch';
import { appendMessage, createConversation } from '../domain/conversations';
import { setConversationPermissionMode, setFolderAuto, setFullAccess } from '../domain/permissionModes';
import { submitRequest } from '../domain/submission';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createPictureEditAdapter } from '../runtime/pictureEditCapability';
import { encodePng } from '../runtime/pictures/png';

const ENV = ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA'] as const;
let saved: Record<string, string | undefined>; let dir: string; let home: string; let open: string; let other: string; let db: CoreDatabase; let conv: string; let registry: GovernedCapabilityRegistry; let looked: number;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'picture-cards-'))); home = path.join(dir, 'users', 'home'); open = path.join(dir, 'work', 'open'); other = path.join(dir, 'work', 'other');
  for (const d of [path.join(home, 'AppData', 'Local'), path.join(home, 'AppData', 'Roaming'), open, other]) fs.mkdirSync(d, { recursive: true });
  // The temp folder sits under the real AppData, so a stand-in user folder is used (as in fullAccess.test.ts).
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]])); process.env.USERPROFILE = home; process.env.HOME = home; process.env.APPDATA = path.join(home, 'AppData', 'Roaming'); process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
  const png = encodePng({ width: 8, height: 8, data: Buffer.alloc(256, 200) }); fs.writeFileSync(path.join(open, 'a.png'), png); fs.writeFileSync(path.join(other, 'b.png'), png);
  db = openCoreDatabase(path.join(dir, 'core.db')).db; conv = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id; looked = 0;
  // Nobody can look at the picture, so what runs ends at the rule about people: enough to tell a run from a card.
  registry = new GovernedCapabilityRegistry().register(createPictureEditAdapter({ db, dataDir: path.join(dir, 'data'), comfyUrl: 'http://127.0.0.1:9', inspectImage: async () => { looked++; return { ok: false, reason: 'nobody' }; }, room: async () => '', wake: async () => ({ started: false, ready: false, detail: 'not there' }) } as never));
});
afterEach(() => { db.close(); for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } fs.rmSync(dir, { recursive: true, force: true }); });

const full = () => setFullAccess(db, { on: true, actor: 'host:desktop', hostVerified: true });
const auto = (folder = open) => setFolderAuto(db, { folder, on: true, actor: 'desktop', hostVerified: true, home });
const change = (picture = 'a.png') => ({ picture, change: 'recolor', thing: 'box', to: 'red' });
/** From a turn of the chat. */
async function chat(args: Record<string, unknown>, more: { local?: boolean; person?: boolean; policy?: Record<string, unknown>; tool?: string } = {}) {
  const turn = submitRequest(db, { clientId: 'desktop', currentMessage: `please ${Math.random()}`, requestedMode: 'saath_kar', conversationId: conv, workspaceRoot: open, requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: { profile: 'p', ...more.policy }, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`, personOrigin: more.person ?? true } as never).attempt.id;
  return dispatchCapability(db, registry, { correlationId: conv, permissionScope: turn, toolName: more.tool ?? 'picture_change', arguments: args, cwd: open, actor: 'core', clientId: 'core', localModelTurn: more.local ?? true });
}
/** Straight from the window. */
const window = (args: Record<string, unknown>, more: Record<string, unknown> = {}) => dispatchCapability(db, registry, { correlationId: conv, toolName: 'picture_change', arguments: args, cwd: open, actor: 'desktop', clientId: 'desktop', personAsksNow: true, ...more });
const both = async (picture = 'a.png') => [(await chat(change(picture))).outcome, (await window(change(picture))).outcome];

describe('a card or none', () => {
  it('asks by default, in the chat and in the window', async () => { expect(await both()).toEqual(['approval_required', 'approval_required']); expect(looked).toBe(0); });
  it('needs none with Full Access, wherever the new file lands', async () => { full(); expect(await both()).toEqual(['executed', 'executed']); expect(await both(path.join(other, 'b.png'))).toEqual(['executed', 'executed']); expect((await chat({ picture: 'a.png' }, { tool: 'picture_remove_background' })).outcome).toBe('executed'); });
  it('needs none inside an Auto folder; another folder keeps its card', async () => { auto(); expect(await both()).toEqual(['executed', 'executed']); expect(await both(path.join(other, 'b.png'))).toEqual(['approval_required', 'approval_required']); });
  it('only the place of the new file counts, not the open folder', async () => { auto(other); expect(await both()).toEqual(['approval_required', 'approval_required']); expect(await both(path.join(other, 'b.png'))).toEqual(['executed', 'executed']); });
  it('asks again as soon as it is turned off', async () => { full(); auto(); setFullAccess(db, { on: false, actor: 'desktop' }); setFolderAuto(db, { folder: open, on: false, actor: 'desktop' }); expect(await both()).toEqual(['approval_required', 'approval_required']); });
  it('an attached picture with no folder open stays in Pandesh\'s own place: no card with Full Access, one without', async () => {
    const own = path.join(dir, 'data', 'attachment-references', 'me.png'); fs.mkdirSync(path.dirname(own), { recursive: true }); fs.copyFileSync(path.join(open, 'a.png'), own); const a = registerArtifact(db, { conversationId: conv, attemptId: null, kind: 'image', title: 'me.png', mimeType: 'image/png', absolutePath: own, source: 'user_attachment', metadata: {}, actor: 'test', clientId: null });
    const ask = () => window(change(a.id), { cwd: path.join(dir, 'data') }); auto(); expect((await ask()).outcome).toBe('approval_required'); full(); expect((await window({ ...change(a.id), to: 'green' }, { cwd: path.join(dir, 'data') })).outcome).toBe('executed');
  });
  it('a place the caller names itself does not count', async () => { auto(); const r = await window({ ...change(path.join(other, 'b.png')), output: path.join(open, 'x.png') }); expect(r.outcome).toBe('approval_required'); });
  it('asks for a turn no person started, or a model that is not on this PC', async () => { full(); expect((await chat(change(), { person: false })).outcome).toBe('approval_required'); expect((await chat(change(), { local: false })).outcome).toBe('approval_required'); });
  it('a caller that is not the window gets no permission from it', async () => { full(); auto(); expect((await window(change(), { personAsksNow: undefined })).outcome).toBe('approval_required'); });
});

describe('what stays refused', () => {
  it('a folder that may only be read, in the chat and in the window', async () => {
    full(); auto(); expect(await chat(change(), { policy: { workspaceAccess: 'read' } })).toMatchObject({ outcome: 'denied' }); expect(await window(change(path.join(open, 'a.png')), { cwd: path.join(dir, 'data'), readOnlyFolder: open })).toMatchObject({ outcome: 'denied', reason: expect.stringMatching(/Read-only folder/) });
    expect((await window(change(path.join(other, 'b.png')), { readOnlyFolder: open })).outcome).toBe('executed'); expect(fs.readdirSync(open)).toEqual(['a.png']);
  });
  it('Plan Only', async () => { full(); auto(); setConversationPermissionMode(db, conv, 'plan', 'desktop', true); expect([(await chat(change())).outcome, (await window(change())).outcome]).toEqual(['denied', 'denied']); });
  it('the rules about people hold with everything on', async () => {
    full(); auto(); appendMessage(db, conv, { role: 'user', content: 'make her skirt in a.png shorter', actor: 'test' } as never);
    expect(await window({ picture: 'a.png', change: 'replace', thing: 'cloth', to: 'short cloth' })).toMatchObject({ outcome: 'denied', reason: expect.stringMatching(/don't change the clothes/) });
  });
  it('and nobody could look means no', async () => { full(); const r = await window(change()); expect(r).toMatchObject({ outcome: 'executed', toolInvocation: { status: 'failed' } }); expect(JSON.stringify(r)).toMatch(/could not make sure/); expect(looked).toBeGreaterThan(0); expect(fs.readdirSync(open)).toEqual(['a.png']); });
});
