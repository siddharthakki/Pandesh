import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OTHER_CHAT_BUSY, planSubmit, readSelectedBy, requestedConversation } from '../src/host/workspaceRouting';
import { followsSelection } from '../renderer-v2/src/chatWorkspace';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const read2 = read;

describe('Phase 0: the main window and the panda panel are separate chat workspaces', () => {
  it('a message goes into the conversation its window shows', () => {
    expect(planSubmit({ requested: 'A', selected: 'A', busy: false, running: null })).toEqual({ kind: 'send' });
    expect(planSubmit({ requested: 'B', selected: 'A', busy: false, running: null })).toEqual({ kind: 'select', conversationId: 'B' });
    expect(planSubmit({ requested: null, selected: 'A', busy: false, running: null })).toEqual({ kind: 'new' }); // a new chat in this window
    expect(planSubmit({ requested: null, selected: null, busy: false, running: null })).toEqual({ kind: 'send' });
  });

  it('while Pandesh works, only that chat may steer it; the other window is told plainly, and nothing is sent', () => {
    expect(planSubmit({ requested: 'A', selected: 'A', busy: true, running: 'A' })).toEqual({ kind: 'send' }); // steer or queue, as before
    expect(planSubmit({ requested: 'B', selected: 'A', busy: true, running: 'A' })).toEqual({ kind: 'refuse', message: OTHER_CHAT_BUSY });
    expect(planSubmit({ requested: null, selected: 'A', busy: true, running: 'A' })).toEqual({ kind: 'refuse', message: OTHER_CHAT_BUSY });
  });

  it('an older page that does not say its conversation keeps the old behaviour; odd ids are ignored', () => {
    expect(planSubmit({ requested: undefined, selected: 'A', busy: true, running: 'B' })).toEqual({ kind: 'send' });
    expect(requestedConversation(undefined)).toBeUndefined();
    expect(requestedConversation(null)).toBeNull();
    expect(requestedConversation('conv_01J-abc')).toBe('conv_01J-abc');
    expect(requestedConversation('../x y')).toBeUndefined();
    expect(requestedConversation({ id: 'A' })).toBeUndefined();
    expect(requestedConversation('x'.repeat(200))).toBeUndefined();
  });

  it('the host applies the plan before submitting and records which window chose the conversation', () => {
    const main = read('src/main.ts');
    const handler = main.slice(main.indexOf('ipcMain.handle(DESKTOP_CHANNELS.submitTask'), main.indexOf('ipcMain.handle(DESKTOP_CHANNELS.selectWorker'));
    expect(handler).toContain("if (plan.kind === 'refuse') throw new Error(plan.message);");
    expect(handler.indexOf('planSubmit(')).toBeLessThan(handler.indexOf('session.isBusy()')); // decided before any steering
    expect(handler).toContain('setSelectedBy(workspaceOf(event.sender));');
    expect(main).toContain('text: JSON.stringify({ ...session.snapshot(), selectedBy }),');
    // P0.5 run: getSnapshot used to leave it out, so both windows read it as the main window's choice.
    expect(main).toContain('ipcMain.handle(DESKTOP_CHANNELS.getSnapshot, () => (session ? { ...session.snapshot(), selectedBy } : null));');
    expect(main).not.toMatch(/summary: JSON\.stringify\(session\.snapshot\(\)\)/);
    expect(read('src/preload.ts')).toContain('ipcRenderer.invoke(DESKTOP_CHANNELS.submitTask, goal, worker, voiceTurnId, cloudApproved, conversationId)');
  });

  it('a chat follows a selection only when its own window made it, said explicitly (P0.5 run: a silent snapshot moved the main chat)', () => {
    expect(followsSelection('companion', 'companion', true)).toBe(true);
    expect(followsSelection('companion', 'main', true)).toBe(false); // the panda started a new chat: the main chat stays
    expect(followsSelection(undefined, 'main', true)).toBe(false); // a snapshot that does not say is not followed
    expect(followsSelection(undefined, 'main', false)).toBe(true); // except the main window at start
    expect(followsSelection(undefined, 'companion', false)).toBe(false);
    expect(followsSelection('main', 'companion', false)).toBe(false);
  });

  it('after a restart each window keeps its own chat (P0.5 run: the main window opened the panda\'s last chat)', () => {
    const files: Record<string, string> = { 'D:/data/selected-workspace.json': JSON.stringify({ by: 'companion' }) };
    const read = (f: string) => { if (!(f in files)) throw new Error('ENOENT'); return files[f]!; };
    expect(readSelectedBy('D:/data', read)).toBe('companion');
    expect(readSelectedBy('D:/other', read)).toBe('main'); // never recorded: as before
    expect(readSelectedBy('D:/data', () => '{bad json')).toBe('main');
    // The host restores the panda's selection and says so; the main window, which remembers its own chat, stays on it.
    expect(followsSelection(readSelectedBy('D:/data', read), 'main', true)).toBe(false);
    expect(followsSelection(readSelectedBy('D:/data', read), 'companion', true)).toBe(true);
    const main = read2('src/main.ts');
    expect(main).toContain('if (by === selectedBy) return;'); // written only when it changes
    expect(read2('renderer-v2/src/Chat.tsx')).not.toContain("if (workspace === 'main') return undefined;");
  });

  it('each chat follows the selection only when its own window made it; the panda panel is its own workspace', () => {
    const chat = read('renderer-v2/src/Chat.tsx');
    expect(chat).toContain('if (followsSelection(snapshot.selectedBy, workspace, own !== undefined))');
    expect(chat).toContain('await api.submitTask(goal, undefined, turnId, undefined, convId)');
    expect(read('renderer-v2/src/companion/CompanionApp.tsx')).toContain('workspace="companion"');
  });
});
