import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createOperatorCapabilityAdapter, routineStepRefusal } from '../runtime/operatorCapability';

describe('"Send to" in File Explorer', () => {
  it.each(['Send to', 'Senden an', 'the "Send to" menu item'])('is a list of places, not sending: %s', (name) => {
    expect(routineStepRefusal({ action: 'click', name }, undefined, true)).toBeNull();
    expect(routineStepRefusal({ action: 'click', look: name }, undefined, true)).toBeNull();
    if (/send to/i.test(name)) expect(routineStepRefusal({ action: 'click', name })).toMatch(/operate_send/); // in any other app
  });
  it.each(['Mail recipient', 'E-Mail-Empfänger', 'Fax recipient', 'Bluetooth device', 'Share', 'Delete', 'Löschen', 'Send to Mia'])('its entries that send, and Delete, still need the card: %s', (name) => {
    expect(routineStepRefusal({ action: 'click', name }, undefined, true)).toMatch(/operate_send/);
  });
});

/** Explorer on a folder with "trip" and "b.txt"; a right-click opens the menu after `slow` reads. */
function explorer(opts: { selected?: string[]; opens?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-menu-')); const win = { window_id: 9, pid: 7, app_name: 'explorer.exe', title: `${path.basename(dir)} - File Explorer`, z_index: 1 };
  let started = false; let menu = false; let selected = new Set(opts.selected ?? []); const did: string[] = [];
  const a = createOperatorCapabilityAdapter({ dataDir: dir, launchExplorer: () => { started = true; }, findExplorer: async () => 9, selectOnlyInExplorer: async (_h: number, n: string) => { did.push(`only ${n}`); selected = new Set([n]); return true; },
    driver: { stop: () => undefined, call: async (name: string, args: Record<string, unknown>) => {
      if (name === 'list_windows') return { text: '', structured: { windows: started ? [win] : [] }, isError: false };
      if (name === 'run_steps') { const s = (args.steps as Array<{ tool: string; args: Record<string, unknown> }>)[0]; did.push(`${s.tool} ${String(s.args.name ?? '')}`); if (s.tool === 'right_click') menu = opts.opens !== false; return { text: '', structured: { ok: true, steps: [{ ok: true }] }, isError: false }; }
      const elements = [...['trip', 'b.txt'].map((n, i) => ({ element_index: i, element_token: `t${i}`, role: 'ListItem', label: n, value: n, selected: selected.has(n) })), ...(menu ? ['Compress to...', 'Delete', 'Show more options'].map((n, i) => ({ element_index: 10 + i, element_token: `m${i}`, role: 'MenuItem', label: n })) : [])];
      return { text: '', structured: { elements, tree_markdown: '' }, isError: false };
    } } as never });
  const go = async (tool: string, args: Record<string, unknown>) => a.run({ id: tool, name: tool, arguments: args } as never, { cwd: dir, correlationId: 'c' } as never);
  return { did, act: async (...steps: unknown[]) => { const o = await go('operate_open_app', { app: 'explorer', folder: dir }); expect(o.status, o.output).toBe('succeeded'); return go('operate_act', { app: 'explorer', steps }); } };
}

describe('a right-click in Pandesh\'s own File Explorer window', () => {
  it('opens the menu of the file alone and says what is in it', async () => {
    const e = explorer({ selected: ['b.txt'] }); const r = await e.act({ action: 'right-click', name: 'trip' });
    expect(r.output).toMatch(/done: right-click "trip"; its menu is open: "Compress to\.\.\.", "Delete"\. Click one/);
    expect(e.did).toEqual(['only trip', 'right_click trip']);
  }, 20_000);
  it('is refused for what is not there, and Delete in the menu is refused as anywhere', async () => {
    expect((await explorer().act({ action: 'right_click', name: 'gone.txt' })).output).toMatch(/no file or folder named exactly "gone.txt"/);
    const e = explorer(); expect((await e.act({ action: 'right_click', name: 'trip' }, { action: 'click', name: 'Delete', role: 'menuitem' })).output).toMatch(/operate_send.*Nothing in this call ran/); expect(e.did).toEqual([]);
    expect((await explorer().act({ action: 'click', name: 'Show more options' })).output).toMatch(/older menu, which Pandesh cannot read/);
  }, 20_000);
  it('says so when no menu opens', async () => { expect((await explorer({ opens: false }).act({ action: 'right_click', name: 'trip' })).output).toMatch(/its menu did not open/); }, 20_000);
});
