import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { asideOpen } from '../renderer-v2/src/chatPaneModel';
import { followsSelection, windowConversation } from '../renderer-v2/src/chatWorkspace';
import { approvalBelongsHere } from '../renderer-v2/src/chatModel';

const base = { forcedOpen: false, longRun: true, failedRun: false, closedForThisTask: false, hasContent: true, decisionPending: false, overlays: true };

describe('Activity pane vs a pending approval (owner 2026-12-18, Room #506)', () => {
  it('opens by itself on a long run with nothing to decide', () => {
    expect(asideOpen(base)).toBe(true);
  });
  it('never covers the Allow / Don\'t allow bar in the panda panel or a capsule', () => {
    expect(asideOpen({ ...base, decisionPending: true })).toBe(false);
    expect(asideOpen({ ...base, decisionPending: true, forcedOpen: true })).toBe(false);
  });
  it('in the wide window a pending decision does not open the pane by itself, but the owner may open it', () => {
    expect(asideOpen({ ...base, overlays: false, decisionPending: true })).toBe(false);
    expect(asideOpen({ ...base, overlays: false, decisionPending: true, forcedOpen: true })).toBe(true);
  });
  it('stays closed with nothing to show', () => {
    expect(asideOpen({ ...base, hasContent: false, forcedOpen: true })).toBe(false);
  });
});

describe('each window keeps its own conversation (Room #506/#507)', () => {
  it('a new panda panel or capsule with no chat of its own starts a NEW chat, never another window\'s selection', () => {
    expect(windowConversation(undefined, 'companion', 'conv_carmo', 'main')).toBeNull();
    expect(windowConversation(undefined, 'companion', 'conv_carmo', undefined)).toBeNull();
    expect(windowConversation(undefined, 'capsule:abcdef012345', 'conv_carmo', 'companion')).toBeNull();
  });
  it('a fresh main window does not take a chat the panda panel or a capsule just made', () => {
    expect(windowConversation(undefined, 'main', 'conv_carmo', 'companion')).toBeNull();
    expect(windowConversation(undefined, 'main', 'conv_carmo', 'capsule:abcdef012345')).toBeNull();
    expect(followsSelection('companion', 'main', false)).toBe(false);
  });
  it('the main window still starts on its own last selection after a restart', () => {
    expect(windowConversation(undefined, 'main', 'conv_main', 'main')).toBe('conv_main');
    expect(windowConversation(undefined, 'main', 'conv_main', undefined)).toBe('conv_main');
  });
  it('a remembered chat always wins', () => {
    expect(windowConversation('conv_own', 'companion', 'conv_other', 'main')).toBe('conv_own');
    expect(windowConversation(null, 'main', 'conv_other', 'main')).toBeNull();
  });
});

describe('an approval from another chat is still reachable', () => {
  it('it does not belong to this chat (so a narrow window shows it labelled as another chat)', () => {
    expect(approvalBelongsHere({ conversationId: 'conv_main' }, 'conv_panda')).toBe(false);
    expect(approvalBelongsHere({ conversationId: 'conv_main' }, 'conv_main')).toBe(true);
  });
  it('Chat.tsx falls back to the unfiltered approval only in a narrow window and labels it', () => {
    const chat = fs.readFileSync(path.join(__dirname, '..', 'renderer-v2', 'src', 'Chat.tsx'), 'utf8');
    expect(chat).toContain('const otherDecision = !decision && narrow ? pendingDecision(snapshot) : null;');
    expect(chat).toContain('From another chat: ');
  });
});

describe('Workshop results reach the window that shows their chat (owner 2026-12-18: "showing a different conversation")', () => {
  it('only the window showing the command\'s chat answers; the others stay silent', async () => {
    const { workshopCommandIsMine } = await import('../renderer-v2/src/workshop/workshopRouting');
    expect(workshopCommandIsMine('conv_a', 'conv_a')).toBe(true);
    expect(workshopCommandIsMine('conv_a', 'conv_b')).toBe(false);
    expect(workshopCommandIsMine('conv_a', null)).toBe(false);
    expect(workshopCommandIsMine(null, 'conv_b')).toBe(true);
  });
});
