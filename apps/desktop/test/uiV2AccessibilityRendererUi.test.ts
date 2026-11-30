/** @vitest-environment jsdom */
/**
 * The five P1 accessibility findings of the 2026-11-30 audit, checked on the real components:
 * light-theme text contrast (ink tokens), faint text, the chat's finished-reply announcement, keyboard handling of the
 * popovers and confirmations (focus in, Escape, focus back, Tab kept inside; dismissing never confirms), and labels.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AUTHORIZATION_CATEGORIES } from '../../../core/domain/permissionModes';

const bridge = {
  selectModel: vi.fn(async (_m: string) => null),
  setPermissionMode: vi.fn(async () => ({})),
  revokeAuthorization: vi.fn(async () => ({})),
  household: vi.fn(async () => ({ workloads: [] })),
  chooseFolder: vi.fn(async () => null),
  onEvent: () => () => undefined,
};
let mod: {
  useComposerControls: typeof import('../renderer-v2/src/ComposerControls').useComposerControls;
  useDialogFocus: typeof import('../renderer-v2/src/dialogFocus').useDialogFocus;
  UsabilityDialog: typeof import('../renderer-v2/src/Places').UsabilityDialog;
  ProjectPorts: typeof import('../renderer-v2/src/ProjectPorts').ProjectPorts;
  announce: typeof import('../renderer-v2/src/announce');
};
beforeAll(async () => {
  (window as unknown as { desktop: unknown }).desktop = bridge;
  mod = {
    useComposerControls: (await import('../renderer-v2/src/ComposerControls')).useComposerControls,
    useDialogFocus: (await import('../renderer-v2/src/dialogFocus')).useDialogFocus,
    UsabilityDialog: (await import('../renderer-v2/src/Places')).UsabilityDialog,
    ProjectPorts: (await import('../renderer-v2/src/ProjectPorts')).ProjectPorts,
    announce: await import('../renderer-v2/src/announce'),
  };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const tab = (shift = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Tab', shiftKey: shift });
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

describe('cloud model confirmation (composer)', () => {
  const snap = {
    coreState: 'connected', model: 'gemma4:12b', modelIsAuto: false, installedModels: ['gemma4:12b'], running: false, folder: null,
    permission: { conversationId: 'c', mode: 'ask', authorizations: [], categories: { ...AUTHORIZATION_CATEGORIES }, pending: false, activeTurnMode: null },
    cloud: { selectedModel: null, providers: [{ id: 'groq', displayName: 'Groq', enabled: true, configured: true }], listings: { groq: { pool: [{ id: 'llama', displayName: 'Llama', vision: false, tools: true }] } } },
  };
  function Harness() {
    const c = mod.useComposerControls({ snapshot: snap as never, refresh: () => undefined, onNotice: () => undefined, disabled: false });
    return React.createElement('div', null, c.panel, c.controls);
  }
  const open = () => {
    render(React.createElement(Harness));
    const select = screen.getByLabelText('Model for your next message') as HTMLSelectElement;
    select.focus();
    fireEvent.change(select, { target: { value: 'groq::llama' } });
    return select;
  };

  it('is a modal alertdialog with focus on the choice that keeps the chat on this PC', () => {
    open();
    const dialog = screen.getByRole('alertdialog', { name: 'Confirm cloud model' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Stay on this PC' }));
  });

  it('keeps Tab inside its two buttons', () => {
    open();
    const use = screen.getByRole('button', { name: 'Use this cloud model' });
    const stay = screen.getByRole('button', { name: 'Stay on this PC' });
    tab();
    expect(document.activeElement).toBe(use);
    tab(true);
    expect(document.activeElement).toBe(stay);
  });

  it('Escape stays on this PC, selects nothing and puts focus back on the model menu', async () => {
    const select = open();
    escape();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.selectModel).not.toHaveBeenCalled();
    expect(select.value).toBe('gemma4:12b');
    await waitFor(() => expect(document.activeElement).toBe(select));
  });

  it('only the explicit button selects the cloud model', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Use this cloud model' }));
    await waitFor(() => expect(bridge.selectModel).toHaveBeenCalledWith('groq::llama'));
  });
});

describe('popover focus (the routing popover uses this, FolderControl pattern)', () => {
  function Pop() {
    const [open, setOpen] = React.useState(false);
    const btn = React.useRef<HTMLButtonElement | null>(null);
    const panel = React.useRef<HTMLDivElement | null>(null);
    mod.useDialogFocus(open, panel, { onEscape: () => setOpen(false), initial: 'panel', returnTo: btn });
    return React.createElement('div', null,
      React.createElement('button', { ref: btn, type: 'button', 'aria-expanded': open, onClick: () => setOpen(!open) }, 'Route'),
      open ? React.createElement('div', { ref: panel, role: 'dialog', 'aria-label': 'How this chat is routed' }, React.createElement('button', { type: 'button' }, 'Settings')) : null);
  }
  it('moves focus in, closes on Escape and returns focus to its button', async () => {
    render(React.createElement(Pop));
    const btn = screen.getByRole('button', { name: 'Route' });
    btn.focus();
    fireEvent.click(btn);
    const dialog = screen.getByRole('dialog', { name: 'How this chat is routed' });
    expect(document.activeElement).toBe(dialog);
    escape();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(btn));
  });
});

describe('feedback dialog', () => {
  it('is modal and keeps Tab inside', () => {
    render(React.createElement(mod.UsabilityDialog, { where: 'chat', onClose: () => undefined }));
    const dialog = screen.getByRole('dialog', { name: 'Feedback' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const close = screen.getByRole('button', { name: 'Close' });
    close.focus();
    tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(close);
    tab(true);
    expect(document.activeElement).toBe(close);
  });
});

describe('Project Ports form labels', () => {
  it('names the label, folder and kind fields', async () => {
    render(React.createElement(mod.ProjectPorts, { narrow: false }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add workload' })); });
    expect(screen.getByLabelText('Workload label').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Project folder').tagName).toBe('INPUT');
    expect(screen.getByLabelText('Workload kind').tagName).toBe('SELECT');
  });
});

describe('finished replies are announced once', () => {
  const m = (id: string, role: string, content: string) => ({ id, role, content });
  it('says a new reply in the same chat, nothing on first load, a switch or a reload', () => {
    const { replyToAnnounce } = mod.announce;
    const first = replyToAnnounce(null, 'c1', [m('u1', 'user', 'hi'), m('a1', 'assistant', 'old')]);
    expect(first.text).toBeNull();
    const reload = replyToAnnounce(first.seen, 'c1', [m('u1', 'user', 'hi'), m('a1', 'assistant', 'old')]);
    expect(reload.text).toBeNull();
    const fresh = replyToAnnounce(reload.seen, 'c1', [m('a1', 'assistant', 'old'), m('u2', 'user', 'q'), m('a2', 'assistant', '**Done.** See [the file](x.txt).')]);
    expect(fresh.text).toBe('Pandesh replied: Done. See the file.');
    const other = replyToAnnounce(fresh.seen, 'c2', [m('b1', 'assistant', 'elsewhere')]);
    expect(other.text).toBeNull();
  });
  it('says the first reply of a new chat when a reply was awaited', () => {
    const { replyToAnnounce } = mod.announce;
    const empty = replyToAnnounce(null, null, []);
    expect(replyToAnnounce(empty.seen, 'new', [m('u1', 'user', 'q'), m('a1', 'assistant', 'Hello')], true).text).toBe('Pandesh replied: Hello');
    expect(replyToAnnounce(empty.seen, 'new', [m('u1', 'user', 'q'), m('a1', 'assistant', 'Hello')], false).text).toBeNull();
  });
  it('cuts a very long reply and says where the rest is', () => {
    const long = mod.announce.spokenText('word '.repeat(600));
    expect(long.length).toBeLessThan(1300);
    expect(long).toMatch(/the rest is in the conversation\)$/);
  });
});

describe('text contrast tokens (app.css)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'v2', 'app.css'), 'utf8');
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lin = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (rgb: number[]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const ratio = (a: string, b: string) => { const x = lum(hex(a)), y = lum(hex(b)); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const block = (start: string) => { const i = css.indexOf(start); return css.slice(i, css.indexOf('}', i)); };
  const tokens = (text: string) => Object.fromEntries([...text.matchAll(/--([a-z-]+):\s*(#[0-9A-Fa-f]{6}|var\(--[a-z-]+\))/g)].map((x) => [x[1], x[2]]));
  const resolve = (t: Record<string, string>, v: string): string => (v.startsWith('var(') ? resolve(t, t[v.slice(6, -1)]) : v);

  it('every text ink meets WCAG AA (4.5:1) on canvas, surface and raised in both themes', () => {
    const dark = tokens(block(':root {'));
    const light = tokens(block(':root[data-theme="light"]'));
    for (const [name, t] of [['dark', dark], ['light', light]] as const) {
      for (const ink of ['pulse-ink', 'attention-ink', 'verified-ink', 'danger-ink', 'faint-ink', 'muted', 'ink']) {
        for (const bg of ['canvas', 'surface', 'raised']) {
          const r = ratio(resolve(t, t[ink]), resolve(t, t[bg]));
          expect(r, `${name} ${ink} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('the OS light theme block carries the same inks as the chosen light theme', () => {
    const os = tokens(block(':root:not([data-theme="dark"])'));
    const chosen = tokens(block(':root[data-theme="light"]'));
    for (const ink of ['pulse-ink', 'attention-ink', 'verified-ink', 'danger-ink', 'faint-ink']) expect(os[ink], ink).toBe(chosen[ink]);
  });

  it('no text colour uses a status colour or --faint directly (they are for borders, fills and focus rings)', () => {
    const bad = [...css.matchAll(/(?:^|[;{\s])color:\s*var\(--(pulse|attention|verified|danger|faint)\)/gm)].map((x) => x[0].trim());
    expect(bad).toEqual([]);
  });
});
