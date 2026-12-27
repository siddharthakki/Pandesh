/** @vitest-environment jsdom */
/** "Edit" on one's own message: it goes on in a chat of its own from the message before; the old chat is not touched. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const calls: string[] = [];
const at = '2026-12-27T12:00:00.000Z';
const messages = [
  { id: 'm1', role: 'user', content: 'My boat is called Heron.', createdAt: at }, { id: 'm2', role: 'assistant', content: 'Fine.', createdAt: at },
  { id: 'm3', role: 'user', content: 'Paint it blue.', createdAt: at }, { id: 'm4', role: 'assistant', content: 'It is blue.', createdAt: at },
];
const household = vi.fn(async (name: string, args: unknown) => { if (name !== 'chatFromHere') return { receipts: [] }; calls.push(`${name} ${JSON.stringify(args)}`); return { id: 'c2' }; });
const submitTask = vi.fn(async (goal: string, _w: unknown, _v: unknown, _c: unknown, chat: unknown) => { calls.push(`submit ${goal} -> ${String(chat)}`); return {}; });
const known: Record<string, unknown> = {
  submitTask, household, listWorkshops: vi.fn(async () => []), newConversation: vi.fn(async () => { calls.push('new'); }),
  openConversation: vi.fn(async (id: string, select: boolean) => { if (select && id === 'c2') calls.push('open c2'); return { messages: id === 'c1' ? messages : messages.slice(0, 2) }; }),
  onEvent: () => () => undefined, onVoiceEvent: () => () => undefined, listConversations: vi.fn(async () => []),
};
const bridge = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : (t[k] = /^on[A-Z]/.test(k) ? () => () => undefined : vi.fn(async () => null))) });
const snapshot = { coreState: 'connected', model: 'm', provider: 'ollama', modelIsAuto: false, installedModels: ['m'], running: false, folder: null, modelServerReachable: true, selectedConversationId: 'c1', permission: { mode: 'ask', authorizations: [] } };

let Chat: typeof import('../renderer-v2/src/Chat').Chat;
beforeAll(async () => { (window as unknown as { desktop: unknown }).desktop = bridge; ({ Chat } = await import('../renderer-v2/src/Chat')); });
afterEach(() => { cleanup(); calls.length = 0; });
const onOpenChat = vi.fn((id: string) => { calls.push(`show ${id}`); });
const mount = (over: Record<string, unknown> = {}) => render(React.createElement(Chat, { snapshot: { ...snapshot, ...over }, snapshotError: null, refresh: vi.fn(), narrow: false, openConversationId: 'c1', onOpenChat, onNewChat: vi.fn(), onOpenPalette: vi.fn(), onOpenBoard: vi.fn() } as never));
const box = () => screen.getByLabelText('Message Pandesh') as HTMLTextAreaElement;

describe('editing an earlier message', () => {
  it('goes on from the message before it, in a chat of its own', async () => {
    mount();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit' }))[1]);
    expect(box().value).toBe('Paint it blue.');
    expect(screen.getByText(/The old one stays as it is/)).toBeTruthy();
    fireEvent.change(box(), { target: { value: 'Paint it green.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(submitTask).toHaveBeenCalled());
    expect(calls).toEqual(['chatFromHere {"id":"c1","after":"m2"}', 'open c2', 'show c2', 'submit Paint it green. -> c2']);
    await waitFor(() => expect(screen.queryByText(/The old one stays as it is/)).toBeNull());
  });

  it('the first message starts a new chat; Cancel leaves everything', async () => {
    mount();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Edit' }))[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(box().value).toBe('');
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(calls).toContain('submit My boat is called Heron. -> null'));
    expect(calls).toEqual(['new', 'submit My boat is called Heron. -> null']);
  });

  it('is not offered while Pandesh works', async () => {
    mount({ running: true, activeConversationId: 'c1' });
    await screen.findByText('Paint it blue.');
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});
