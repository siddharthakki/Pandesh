/** @vitest-environment jsdom */
/**
 * The v2 composer has the two choices the Classic composer has: the model for the next message and the
 * conversation's permission mode (Ask / Auto / Plan only, with Auto's scope, expiry and Revoke). Before this, v2
 * had neither, so a person using v2 could not pick a model or turn on Auto at all.
 *
 * Renders the real controls against a mocked host bridge and checks the calls they make.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AUTHORIZATION_CATEGORIES } from '../../../core/domain/permissionModes';

type Snap = Record<string, any>;
const bridge = {
  selectModel: vi.fn(async (_model: string) => null),
  listModels: vi.fn(async () => ['gemma4:12b', 'qwen3:8b']),
  setPermissionMode: vi.fn(async (_mode: string, _grant?: unknown) => ({})),
  revokeAuthorization: vi.fn(async (_id: string) => ({})),
  setFullAccess: vi.fn(async (_on: boolean) => ({})),
  onEvent: () => () => undefined,
};

let useComposerControls: typeof import('../renderer-v2/src/ComposerControls').useComposerControls;

beforeAll(async () => {
  // bridge.ts reads window.desktop when it loads, as it does in the app.
  (window as unknown as { desktop: unknown }).desktop = bridge;
  ({ useComposerControls } = await import('../renderer-v2/src/ComposerControls'));
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function snapshot(over: Snap = {}): Snap {
  return {
    coreState: 'connected', model: 'gemma4:12b', modelIsAuto: false, installedModels: ['gemma4:12b', 'qwen3:8b'], running: false, folder: null,
    permission: { conversationId: 'conv_1', mode: 'ask', authorizations: [], categories: { ...AUTHORIZATION_CATEGORIES }, pending: false, activeTurnMode: null },
    ...over,
  };
}

function Harness({ snap, refresh, onNotice }: { snap: Snap; refresh: () => void; onNotice: (n: unknown) => void }) {
  const c = useComposerControls({ snapshot: snap as never, refresh, onNotice, disabled: false });
  return React.createElement('div', null, c.panel, c.controls);
}

function mount(snap: Snap) {
  const refresh = vi.fn();
  const onNotice = vi.fn();
  render(React.createElement(Harness, { snap, refresh, onNotice }));
  return { refresh, onNotice };
}

describe('UI v2 composer — model menu', () => {
  it('lists Auto and the installed models and switches the model through the host', async () => {
    const { refresh } = mount(snapshot());
    const select = screen.getByLabelText('Model for your next message') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['__auto__', 'gemma4:12b', 'qwen3:8b']);
    expect(select.value).toBe('gemma4:12b');
    fireEvent.change(select, { target: { value: 'qwen3:8b' } });
    await waitFor(() => expect(bridge.selectModel).toHaveBeenCalledWith('qwen3:8b'));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    fireEvent.change(select, { target: { value: '__auto__' } });
    await waitFor(() => expect(bridge.selectModel).toHaveBeenLastCalledWith('__auto__'));
  });

  // 2026-12-08: llama-swap was started an hour after Pandesh and the menu kept saying "Not running" until a model was picked.
  it('opening the menu asks the host for a fresh engine and model list (not on every click), without picking a model', async () => {
    const { refresh } = mount(snapshot());
    const select = screen.getByLabelText('Model for your next message');
    fireEvent.mouseDown(select);
    await waitFor(() => expect(bridge.listModels).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    fireEvent.focus(select);
    fireEvent.mouseDown(select);
    expect(bridge.listModels).toHaveBeenCalledTimes(1);
    expect(bridge.selectModel).not.toHaveBeenCalled();
  });

  it('cannot be changed while a task runs, and reports a refused switch', async () => {
    mount(snapshot({ running: true }));
    expect((screen.getByLabelText('Model for your next message') as HTMLSelectElement).disabled).toBe(true);
    cleanup();
    bridge.selectModel.mockRejectedValueOnce(new Error("Error invoking remote method 'desktop:selectModel': Error: model 'x' is not installed in Ollama"));
    const { onNotice } = mount(snapshot());
    fireEvent.change(screen.getByLabelText('Model for your next message'), { target: { value: 'qwen3:8b' } });
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith({ text: "model 'x' is not installed in Ollama", error: true }));
  });
});

describe('UI v2 composer — Ask / Auto / Plan only', () => {
  it('switches to Plan only and back to Ask without a form', async () => {
    mount(snapshot());
    const mode = screen.getByLabelText('Permission mode') as HTMLSelectElement;
    expect([...mode.options].map((o) => o.text)).toEqual(['Ask permission', 'Auto (governed)', 'Plan only', 'Full Access…']);
    fireEvent.change(mode, { target: { value: 'plan' } });
    await waitFor(() => expect(bridge.setPermissionMode).toHaveBeenCalledWith('plan'));
    expect(screen.queryByRole('form', { name: 'Turn on Auto' })).toBeNull();
  });

  it('turns on Auto only with what the person ticked, for the expiry they chose', async () => {
    mount(snapshot());
    fireEvent.change(screen.getByLabelText('Permission mode'), { target: { value: 'auto' } });
    const form = screen.getByRole('form', { name: 'Turn on Auto' });
    expect(form.textContent).toMatch(/Still asks you: outbound email and messages/);
    expect(bridge.setPermissionMode).not.toHaveBeenCalled();

    // Nothing ticked: refused here, nothing sent to the host.
    fireEvent.click(screen.getByRole('button', { name: 'Turn on Auto' }));
    expect(screen.getByRole('alert').textContent).toMatch(/Tick at least one thing Auto may do/);
    expect(bridge.setPermissionMode).not.toHaveBeenCalled();

    // Workspace categories need a folder; public web research does not.
    const git = screen.getByRole('checkbox', { name: /git add and git commit/ }) as HTMLInputElement;
    expect(git.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Public web searches/ }));
    fireEvent.change(screen.getByLabelText(/^For/), { target: { value: '480' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on Auto' }));
    await waitFor(() => expect(bridge.setPermissionMode).toHaveBeenCalledWith('auto', { categories: ['web_research_public'], expiresInMinutes: 480 }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Turn on Auto' })).toBeNull());
  });

  it('Cancel leaves the mode as it was', () => {
    mount(snapshot());
    fireEvent.change(screen.getByLabelText('Permission mode'), { target: { value: 'auto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form', { name: 'Turn on Auto' })).toBeNull();
    expect((screen.getByLabelText('Permission mode') as HTMLSelectElement).value).toBe('ask');
    expect(bridge.setPermissionMode).not.toHaveBeenCalled();
  });

  it('in Auto with nothing granted, says so and offers to choose what Auto may do', () => {
    mount(snapshot({ permission: { conversationId: 'conv_1', mode: 'auto', authorizations: [], categories: { ...AUTHORIZATION_CATEGORIES }, pending: false, activeTurnMode: null } }));
    expect((screen.getByLabelText('Permission mode') as HTMLSelectElement).selectedOptions[0].text).toBe('Auto · nothing granted');
    expect(screen.getByText('Auto has no active authorization, so everything still asks you.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose what Auto may do…' }));
    expect(screen.getByRole('form', { name: 'Turn on Auto' })).toBeTruthy();
  });

  it('shows an active Auto grant with its expiry, what it covers, and Revoke', async () => {
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    mount(snapshot({
      folder: 'C:\\work\\demo',
      permission: { conversationId: 'conv_1', mode: 'auto', categories: { ...AUTHORIZATION_CATEGORIES }, pending: false, activeTurnMode: null,
        authorizations: [{ id: 'auth_7', categories: ['workspace_read_commands'], workspaceRoot: 'C:\\work\\demo', expiresAt, pinnedScripts: [] }] },
    }));
    const mode = screen.getByLabelText('Permission mode') as HTMLSelectElement;
    expect(mode.value).toBe('auto');
    expect(mode.selectedOptions[0].text).toMatch(/^Auto · until /);
    // Build 307: one short line; what it covers is behind Details.
    expect(screen.getByText(/^Auto in demo until .+: 1 kind of action without asking$/)).toBeTruthy();
    expect(screen.getByText('Details')).toBeTruthy();
    expect(screen.getByText(AUTHORIZATION_CATEGORIES.workspace_read_commands)).toBeTruthy();
    expect(screen.getByText('Folder: C:\\work\\demo. Everything else still asks you.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(bridge.revokeAuthorization).toHaveBeenCalledWith('auth_7'));
  });
});

describe('UI v2 composer — Full Access', () => {
  const withFull = (on: boolean) => { const s = snapshot(); s.permission.fullAccess = on; return s; };
  const open = () => { fireEvent.change(screen.getByLabelText('Permission mode'), { target: { value: 'full' } }); return screen.getByRole('alertdialog', { name: 'Turn on Full Access?' }); };

  it('explains what it does, what still asks and the risk, and turns on only from its own button', async () => {
    const { onNotice } = mount(withFull(false));
    const dialog = open();
    expect(dialog.textContent).toMatch(/Still asks you.*Deleting files itself.*Sending or posting.*Payments/s);
    expect(dialog.textContent).toMatch(/read your other files and use the internet/);
    expect(document.activeElement?.textContent).toBe('Keep asking me');
    expect(bridge.setFullAccess).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on Full Access' }));
    await waitFor(() => expect(bridge.setFullAccess).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onNotice).toHaveBeenCalledWith({ text: 'Full Access is on from your next message.' });
  });

  it('Escape and "Keep asking me" change nothing', () => {
    mount(withFull(false));
    fireEvent.keyDown(open(), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Keep asking me' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.setFullAccess).not.toHaveBeenCalled();
    expect(bridge.setPermissionMode).not.toHaveBeenCalled();
  });

  it('is one setting: the menu says Full Access while it is on, and picking anything else turns it off, also during a task', async () => {
    const s = withFull(true);
    s.running = true;
    mount(s);
    const menu = screen.getByLabelText('Permission mode') as HTMLSelectElement;
    expect(menu.selectedOptions[0].text).toBe('Full Access');
    expect(menu.disabled).toBe(false);
    fireEvent.change(menu, { target: { value: 'ask' } });
    await waitFor(() => expect(bridge.setFullAccess).toHaveBeenCalledWith(false));
  });

  it('picking Plan only turns it off first, then plans; a chat already in Plan only says so', async () => {
    mount(withFull(true));
    fireEvent.change(screen.getByLabelText('Permission mode'), { target: { value: 'plan' } });
    await waitFor(() => expect(bridge.setPermissionMode).toHaveBeenCalledWith('plan'));
    expect(bridge.setFullAccess).toHaveBeenCalledWith(false);
    cleanup();
    const s = withFull(true);
    s.permission.mode = 'plan';
    mount(s);
    expect((screen.getByLabelText('Permission mode') as HTMLSelectElement).value).toBe('plan');
  });

  it('when turning it off fails, nothing else changes', async () => {
    bridge.setFullAccess.mockRejectedValueOnce(new Error('no connection'));
    const { onNotice } = mount(withFull(true));
    fireEvent.change(screen.getByLabelText('Permission mode'), { target: { value: 'plan' } });
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith({ text: 'Full Access was not changed: no connection', error: true }));
    expect(bridge.setPermissionMode).not.toHaveBeenCalled();
  });

  it('keeps the dialog open and says so when Core refuses', async () => {
    bridge.setFullAccess.mockRejectedValueOnce(new Error('needs a person'));
    const { onNotice } = mount(withFull(false));
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on Full Access' }));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith({ text: 'Full Access was not changed: needs a person', error: true }));
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
  });
});
