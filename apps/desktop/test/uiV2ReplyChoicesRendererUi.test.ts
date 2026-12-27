/** @vitest-environment jsdom */
/** Answers to tap under the last question: a tap sends the words, a draft in the box stays, and while Pandesh works there are none. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const submitTask = vi.fn(async (..._a: unknown[]) => ({}));
const at = '2026-12-27T12:00:00.000Z';
const messages = [
  { id: 'm1', role: 'user', content: 'Tidy my budgets', createdAt: at },
  { id: 'm2', role: 'assistant', content: 'I found two. Which one do you want to keep?', createdAt: at, choices: ['The one from May', 'The one from June'] },
];
const known: Record<string, unknown> = { submitTask, listWorkshops: vi.fn(async () => []), openConversation: vi.fn(async () => ({ messages })), household: vi.fn(async () => ({ receipts: [] })), onEvent: () => () => undefined, onVoiceEvent: () => () => undefined, listConversations: vi.fn(async () => []) };
const bridge = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : (t[k] = /^on[A-Z]/.test(k) ? () => () => undefined : vi.fn(async () => null))) });
const snapshot = { coreState: 'connected', model: 'm', provider: 'ollama', modelIsAuto: false, installedModels: ['m'], running: false, folder: null, modelServerReachable: true, selectedConversationId: 'c1', permission: { mode: 'ask', authorizations: [] } };

let Chat: typeof import('../renderer-v2/src/Chat').Chat;
beforeAll(async () => { (window as unknown as { desktop: unknown }).desktop = bridge; ({ Chat } = await import('../renderer-v2/src/Chat')); });
afterEach(() => { cleanup(); submitTask.mockClear(); });
const mount = (over: Record<string, unknown> = {}) => render(React.createElement(Chat, { snapshot: { ...snapshot, ...over }, snapshotError: null, refresh: vi.fn(), narrow: false, openConversationId: 'c1', onOpenPalette: vi.fn(), onOpenBoard: vi.fn() } as never));

describe('answers to tap', () => {
  it('send their words, and keep what was being typed', async () => {
    mount();
    const button = await screen.findByRole('button', { name: 'The one from June' });
    const box = screen.getByLabelText('Message Pandesh') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'half a thought' } });
    fireEvent.click(button);
    await waitFor(() => expect(submitTask).toHaveBeenCalledTimes(1));
    expect(submitTask.mock.calls[0][0]).toBe('The one from June');
    await waitFor(() => expect(box.value).toBe('half a thought'));
  });

  it('are not there while Pandesh works', async () => {
    mount({ running: true, activeConversationId: 'c1' });
    await screen.findByText(/Which one do you want to keep/);
    expect(screen.queryByRole('button', { name: 'The one from June' })).toBeNull();
  });
});
