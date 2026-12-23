/** What the window does itself with a message about a picture: a photo that is there is edited, a new one fits the wish. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopSession } from '../src/host/desktopSession';

interface Plan { toolName: string; prompt: string; arguments: Record<string, unknown>; attachedImage?: { name: string } }
type Inside = { client: unknown; coreState: string; folder: string | null; workspaceAccess: string; selectedConversationId: string | null; planMediaRequest: (text: string, staged?: unknown[]) => Promise<Plan | null> };
let dir: string; let folder: string; let host: DesktopSession; let inside: Inside; let pictures: unknown[]; let dispatch: ReturnType<typeof vi.fn>;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picture-window-')); folder = path.join(dir, 'open'); fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'kitchen.jpg'), 'x'); pictures = [];
  host = new DesktopSession({ productRoot: process.cwd(), dataDir: dir, probeImageStudio: async () => ({ studio: true, comfyui: true, ollama: true, detail: 'ready', checkpoints: [{ name: 'a.safetensors', category: 'general' }] }) } as never);
  dispatch = vi.fn().mockResolvedValue({ outcome: 'approval_required', attemptId: 'at', approval: { id: 'ap', attemptId: 'at', expectedAttemptRevision: 1, expectedAttemptStatus: 'waiting_for_approval', requestedActionDigest: 'd', frozenContextHash: 'c', presentation: {} } });
  inside = host as unknown as Inside; inside.client = { createConversation: async () => ({ id: 'c1' }), listArtifacts: async () => ({ artifacts: pictures }), dispatchCapability: dispatch, resolveCapabilityApproval: async () => ({}) };
  inside.coreState = 'connected'; inside.folder = folder; inside.workspaceAccess = 'read_write'; inside.selectedConversationId = 'c1';
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const attached = [{ kind: 'image', name: 'desk.png', stagedPath: 'x' }];

describe('a photo that is there', () => {
  it.each([
    ['Can you make the lamp in this photo green?', { change: 'recolor', thing: 'lamp', to: '#2a8f3c' }],
    ['Mach die Lampe auf dem Foto grün.', { change: 'recolor', thing: 'Lampe', to: '#2a8f3c' }],
    ['Remove the cable from this picture', { change: 'remove', thing: 'cable' }],
    ['Entferne bitte das Kabel aus meinem Foto', { change: 'remove', thing: 'Kabel' }],
  ])('attached: "%s" is an edit of it', async (text, args) => { const p = await inside.planMediaRequest(text, attached); expect(p).toMatchObject({ toolName: 'picture_change', arguments: args, attachedImage: { name: 'desk.png' } }); });
  it.each([['Remove the background of this photo'], ['Stell das Foto bitte frei'], ['Mach den Hintergrund von diesem Bild weg']])('attached: "%s" takes the background away', async (text) => { expect((await inside.planMediaRequest(text, attached))?.toolName).toBe('picture_remove_background'); });
  it('named by its file, in the open folder', async () => { expect(await inside.planMediaRequest('make the chair in kitchen.jpg red')).toMatchObject({ toolName: 'picture_change', arguments: { change: 'recolor', picture: path.join(folder, 'kitchen.jpg') } }); });
  it('is never drawn anew when nobody can tell which one', async () => { expect(await inside.planMediaRequest('make the chair in this photo red')).toBeNull(); expect(await inside.planMediaRequest('make the chair in gone.jpg red')).toBeNull(); });
  it('in a folder that may only be read: the chat answers', async () => { inside.workspaceAccess = 'read_only'; expect(await inside.planMediaRequest('make the chair in kitchen.jpg red')).toBeNull(); });
  it('the last picture of the chat, but only when the thing is on it', async () => {
    pictures = [{ id: 'artifact_1', kind: 'image', availability: 'ready', createdAt: '2026-01-01', title: 'hut', metadata: { prompt: 'a hut with a red door by a lake' } }];
    expect(await inside.planMediaRequest('make the door green')).toMatchObject({ toolName: 'picture_change', arguments: { picture: 'artifact_1' } });
    expect(await inside.planMediaRequest('remove the last paragraph')).toBeNull();
  });
  it('asks Core with a card and says that the original stays', async () => {
    const r = await host.submitTask('make the chair in kitchen.jpg red'); expect(r.model).toBe('image-studio'); expect(dispatch.mock.calls[0][0]).toMatchObject({ toolName: 'picture_change', cwd: folder, arguments: { change: 'recolor', asked: 'make the chair in kitchen.jpg red' } }); expect(host.snapshot().pendingImageApproval).toMatchObject({ approvalId: 'ap' });
  });
  it('shows the finished picture at once when Core needed no card', async () => {
    dispatch.mockResolvedValue({ outcome: 'executed', attemptId: 'at', toolInvocation: { status: 'succeeded', evidence: { output: JSON.stringify({ artifactIds: ['artifact_9'], message: '"chair" is now red.' }) } } }); const said: string[] = []; host.onEvent((e) => { if (e.kind === 'result') said.push(e.summary); });
    await host.submitTask('make the chair in kitchen.jpg red'); expect(said).toHaveLength(1); expect(said[0]).toMatch(/^!\[.*\]\(artifact:artifact_9\)\n\n"chair" is now red\.$/); expect(dispatch).toHaveBeenCalledTimes(1); expect(host.snapshot().pendingImageApproval ?? null).toBeNull();
  });
  it('Stop reaches a change that runs without a card, and nothing is said after it', async () => {
    let end: (v: unknown) => void = () => {}; dispatch.mockReturnValue(new Promise((r) => { end = r; })); const cancel = vi.fn(async () => { end({ outcome: 'executed', attemptId: 'at', toolInvocation: { status: 'cancelled', evidence: { output: 'Stopped.' } } }); }); const said: string[] = []; host.onEvent((e) => { if (e.kind === 'result') said.push(String(e.text)); });
    Object.assign(inside.client as object, { cancelCapabilityAction: cancel, listCapabilityActions: async () => ({ attemptId: 'at', actions: [{ toolName: 'picture_change', attemptId: 'at', invocation: { status: 'pending' } }] }) });
    const turn = host.submitTask('make the chair in kitchen.jpg red'); await new Promise((r) => setTimeout(r, 1200)); await host.cancel(); await turn; expect(cancel).toHaveBeenCalledWith('at'); expect(said).toEqual(['Image request stopped — nothing was generated.']);
  });
  it('tells Core which open folder may only be read', async () => { inside.workspaceAccess = 'read_only'; fs.writeFileSync(path.join(dir, 'away.jpg'), 'x'); await host.submitTask(`make the chair in ${path.join(dir, 'away.jpg')} red`); expect(dispatch.mock.calls[0][0]).toMatchObject({ toolName: 'picture_change', readOnlyFolder: folder }); });
  it("shows Core's polite no as the answer, without a card", async () => {
    dispatch.mockResolvedValue({ outcome: 'denied', attemptId: 'at', reason: 'I don\'t change clothes. Nothing was done and no approval was asked.' }); const said: string[] = []; host.onEvent((e) => { if (e.kind === 'result') said.push(e.summary); });
    await host.submitTask('make the jacket in kitchen.jpg red'); expect(said).toEqual(["I don't change clothes."]); expect(host.snapshot().pendingImageApproval ?? null).toBeNull();
  });
});

describe('a new picture', () => {
  it.each([
    ['Mach ein Bild von einem Leuchtturm', 1024, 1024], ['Erstelle mir ein Hintergrundbild fürs Handy mit einem Wald', 768, 1344], ['Create a desktop wallpaper image of a forest', 1344, 768],
  ])('"%s" is seen and gets its format and the open folder', async (text, width, height) => { const p = await inside.planMediaRequest(text); expect(p).toMatchObject({ toolName: 'image_generate', arguments: { width, height, saveTo: '.' } }); expect(p!.arguments.name).toBeTruthy(); });
  it('is not saved into a folder that may only be read, or when none is open', async () => { inside.workspaceAccess = 'read_only'; expect((await inside.planMediaRequest('Mach ein Bild von einem Leuchtturm'))!.arguments).not.toHaveProperty('saveTo'); inside.workspaceAccess = 'read_write'; inside.folder = null; expect((await inside.planMediaRequest('Mach ein Bild von einem Leuchtturm'))!.arguments).not.toHaveProperty('saveTo'); });
  it.each([['Mach dir ein Bild von der Lage'], ['Wie macht man ein gutes Bild von einem Leuchtturm?'], ['Beschreibe das Bild']])('"%s" is none', async (text) => { expect(await inside.planMediaRequest(text)).toBeNull(); });
});
