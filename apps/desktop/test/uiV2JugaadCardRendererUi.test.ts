/** @vitest-environment jsdom */
/** JUGAAD could not be paired at all: its screen had gone with the old window. Connections → JUGAAD shows the address and the one-time code. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const PORT = 38421; const DEVICE = { id: 'ph1', label: 'Example Phone', createdAt: '2027-01-01T10:00:00Z', lastSeenAt: null, revokedAt: null };
const fresh = () => ({ listening: true, error: null, port: PORT, settings: { enabled: true, bind: 'loopback' as 'loopback' | 'lan', port: PORT }, lanAddresses: ['192.0.2.10'], devices: [] as typeof DEVICE[] });
let companion = fresh(); let forwards: number[] | undefined = [PORT];
const household = vi.fn(async (action: string, args?: Record<string, unknown>) => {
  if (action === 'overview') return { companion: { ...companion } };
  if (action === 'pairingCode') return { code: 'ABCD2345', expiresAt: new Date(Date.now() + 600_000).toISOString() };
  if (action === 'companionSettings') { companion.settings.enabled = args?.enabled === true; return {}; }
  if (action === 'revokeDevice') { companion.devices = []; return {}; }
  throw new Error(`unexpected ${action}`);
});
const bridge = { household, getMobilePairing: vi.fn(async () => ({ secure: { state: 'ready', url: 'https://desktop-1.tailnet-0000.ts.net/', detail: '', ...(forwards ? { forwards } : {}) } })), copyToClipboard: vi.fn(async () => ({ copied: true })), onEvent: () => () => undefined };
let m: typeof import('../renderer-v2/src/JugaadPhone');
beforeAll(async () => { (window as unknown as { desktop: unknown }).desktop = bridge; window.confirm = () => true; m = await import('../renderer-v2/src/JugaadPhone'); });
afterEach(() => { cleanup(); vi.clearAllMocks(); companion = fresh(); forwards = [PORT]; });
const mount = () => render(React.createElement(m.JugaadCard));

describe('Connections → JUGAAD', () => {
  it('makes a code only when asked, and shows it with the address the phone can reach', async () => {
    mount(); const pair = await screen.findByRole('button', { name: 'Pair JUGAAD' }); expect(household).not.toHaveBeenCalledWith('pairingCode', undefined); expect(screen.queryByText('ABCD2345')).toBeNull();
    fireEvent.click(pair); expect(await screen.findByText('ABCD2345')).toBeTruthy(); expect(screen.getByText(`desktop-1.tailnet-0000.ts.net:${PORT}`)).toBeTruthy();
  });
  it('without the way through Tailscale it gives the command and no code', async () => {
    forwards = undefined; mount(); expect(await screen.findByText(`tailscale serve --bg --tcp ${PORT} tcp://127.0.0.1:${PORT}`)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Pair JUGAAD' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('a paired phone is named and can be unpaired; off can be turned on', async () => {
    companion.devices = [DEVICE, { ...DEVICE, id: 'old', label: 'Gone', revokedAt: '2027-01-01T11:00:00Z' } as never]; mount();
    expect(await screen.findByText('Example Phone')).toBeTruthy(); expect(screen.queryByText('Gone')).toBeNull(); expect(screen.getByText('1 phone paired')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Unpair' })); await waitFor(() => expect(household).toHaveBeenCalledWith('revokeDevice', { id: 'ph1' }));
    cleanup(); companion = fresh(); companion.settings.enabled = false; mount(); fireEvent.click(await screen.findByRole('button', { name: 'Turn on' })); await waitFor(() => expect(household).toHaveBeenCalledWith('companionSettings', { enabled: true }));
  });
  it('the address: Tailscale first, the home network only when JUGAAD listens there, else none', () => {
    const at = (bind: 'lan' | 'loopback', f?: number[]) => m.jugaadAddress({ settings: { enabled: true, bind, port: PORT }, lanAddresses: ['192.0.2.10'] }, { state: 'ready', url: 'https://pc.example.ts.net/', detail: '', forwards: f });
    expect([at('loopback', [PORT]), at('lan'), at('loopback', [1234]), at('loopback')]).toEqual([`pc.example.ts.net:${PORT}`, `192.0.2.10:${PORT}`, null, null]);
  });
});
