/** @vitest-environment jsdom */
/**
 * The model picker is in the chat, in sight, under the message box (owner, Build 341, 2026-12-22: "where is the model picker?").
 * It had moved into a popover behind the status label in the top bar. The picker's own tests render the control alone, so
 * they stayed green; these render the whole Chat.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const selectModel = vi.fn(async (_model: string) => null);
const known: Record<string, unknown> = { selectModel, onEvent: () => () => undefined, onVoiceEvent: () => () => undefined, listConversations: vi.fn(async () => []) };
const bridge = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : (t[k] = /^on[A-Z]/.test(k) ? () => () => undefined : vi.fn(async () => null))) });
const snapshot = { coreState: 'connected', model: 'gemma4:12b', provider: 'ollama', modelIsAuto: false, installedModels: ['gemma4:12b', 'qwen3:8b'], running: false, folder: null, modelServerReachable: true, permission: { mode: 'ask', authorizations: [] } };

let Chat: typeof import('../renderer-v2/src/Chat').Chat;
beforeAll(async () => {
  (window as unknown as { desktop: unknown }).desktop = bridge;
  ({ Chat } = await import('../renderer-v2/src/Chat'));
});
afterEach(() => { cleanup(); selectModel.mockClear(); });

const mount = (narrow = false, over: Record<string, unknown> = {}) => render(React.createElement(Chat, { snapshot: { ...snapshot, ...over }, snapshotError: null, refresh: vi.fn(), narrow, openConversationId: null, onOpenPalette: vi.fn(), onOpenBoard: vi.fn() } as never));

describe('UI v2 chat: the model picker', () => {
  it.each([[false], [true]])('is under the message box without opening anything (narrow window: %s), and picks', async (narrow) => {
    const { container } = mount(narrow);
    const picker = container.querySelector('.composer-controls select#v2-model') as HTMLSelectElement;
    expect(picker).not.toBeNull();
    expect(picker.disabled).toBe(false);
    fireEvent.change(picker, { target: { value: 'qwen3:8b' } });
    await waitFor(() => expect(selectModel).toHaveBeenCalledWith('qwen3:8b'));
  });

  it('shows the pick at once while the model loads, says so, and goes back when it is refused', async () => {
    let finish!: (ok: boolean) => void;
    selectModel.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = (ok) => (ok ? resolve(null) : reject(new Error('it does not fit in graphics memory'))); }));
    const { container } = mount();
    const picker = container.querySelector('#v2-model') as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'qwen3:8b' } });
    await waitFor(() => expect(screen.getByText(/Getting it ready/)).toBeTruthy());
    expect(picker.value).toBe('qwen3:8b');
    finish(false);
    await waitFor(() => expect(picker.value).toBe('gemma4:12b'));
    expect(screen.queryByText(/Getting it ready/)).toBeNull();
    expect(container.textContent).toContain('it does not fit in graphics memory');
  });

  it('while Pandesh works, "Change model" says why it waits instead of doing nothing', () => {
    mount(false, { running: true });
    fireEvent.click(screen.getByRole('button', { name: /Local · gemma4:12b/ }));
    expect((screen.getByRole('button', { name: 'Change model' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('dialog', { name: 'How this chat is routed' }).textContent).toContain('pick another model when it is done');
  });

  it('"Change model" in the top bar opens that same picker', () => {
    const { container } = mount();
    const showPicker = vi.fn();
    const picker = container.querySelector('#v2-model') as HTMLSelectElement;
    picker.showPicker = showPicker;
    fireEvent.click(screen.getByRole('button', { name: /Local · gemma4:12b/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Change model' }));
    expect(showPicker).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(picker);
    expect(screen.queryByRole('dialog', { name: 'How this chat is routed' })).toBeNull();
    expect(container.querySelectorAll('#v2-model')).toHaveLength(1);
  });
});
