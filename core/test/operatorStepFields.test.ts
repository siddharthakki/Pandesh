import { describe, expect, it } from 'vitest';
import * as os from 'node:os';
import { createOperatorCapabilityAdapter, stepTarget, stepsOf } from '../runtime/operatorCapability';
import { chooseSameNamed, plainLabel, sameNamed, stepFieldRefusal } from '../runtime/operatorStepFields';

describe('a field Pandesh does not use', () => {
  it.each([
    [{ action: 'type', key: 'Dentist on Thursday' }, /text goes in "text", not in "key".*"text": "Dentist on Thursday"/],
    [{ action: 'type', value: 'x' }, /"text", not in "value"/],
    [{ action: 'type' }, /"text" is missing/],
    [{ action: 'type', text: '' }, /"text" is empty/],
    [{ action: 'set_value', id: 1001, text: 'rice' }, /"id" is not used.*"name".*"nth"/],
    [{ action: 'type', text: 'x', look: 'the line with Jonas' }, /Click the field first/],
    [{ action: 'click', x: 10, y: 20 }, /never clicks a point/],
    [{ action: 'click', name: 'move_to', text: 'C:\\x' }, /move_to is an action of its own/],
    [{ action: 'key', keys: ['ctrl', 's'], text: 'x' }, /Text is its own step/],
    [{ action: 'save_as', path: 'C:\\x\\a.txt' }, /full path goes in "text", not in "path"/],
    [{ action: 'rename', name: 'a.txt', new_name: 'b.txt' }, /new name goes in "text"/],
    [{ action: 'scroll', direction: 'down', amount: 3 }, /"amount" is not a field/],
  ])('is refused with the right one: %j', (step, why) => { expect(stepFieldRefusal([{ action: 'click', name: 'File' }, step])).toMatch(why); expect(stepFieldRefusal([step])).toMatch(/^step 1/); });
  it('lets every step through that says all it means', () => {
    expect(stepFieldRefusal([{ action: 'click', element: 'File', role: 'MenuItem', reason: 'open the menu' }, { action: 'type', text: 'a' }, { action: 'set_value', name: 'Find', text: '' }, { action: 'key', text: 'a' },
      { action: 'hotkey', keys: ['ctrl', 's'] }, { action: 'save_as', name: 'a.txt', text: 'C:\\x' }, { action: 'click', look: 'the red square', expect: 'x' }, { action: 'select', text: 'a.txt' }, { action: 'click', name: 'Close', nth: 1 }])).toBeNull();
  });
});

const SAVE = '5 elements match menuitem "Save" in window 1; add `nth` or a more exact name: nth 0: [4] MenuItem "Save\tCtrl+S"; nth 1: [5] MenuItem "Save As..."; nth 2: [6] MenuItem "Save a Copy As..."; nth 3: [7] MenuItem "Save All"; nth 4: [8] MenuItem "Load Session"';
const CLOSE = '3 elements match element "Close"; nth 0: [23] MenuItem "Close"; nth 1: [37] MenuItem "Close"; nth 2: [40] Button "Close"';

describe('several controls with one name', () => {
  it('means the one whose whole name it is', () => {
    expect(plainLabel('&Save\tCtrl+S')).toBe('Save'); expect(plainLabel('Speichern unter...')).toBe('Speichern unter');
    expect(stepTarget({ action: 'click', name: 'Save\tCtrl+S' })).toEqual({ name: 'Save' });
    expect(chooseSameNamed(sameNamed(SAVE), 'Save', [])?.nth).toBe(0);
    expect(chooseSameNamed(sameNamed(SAVE), 'Session', [])).toBeNull();
  });
  it('means the item of the menu that is open, and is left to the model when that does not tell', () => {
    const at = (w: number) => ({ x: 1, y: 1, w, h: w });
    expect(chooseSameNamed(sameNamed(CLOSE), 'Close', [{ role: 'MenuItem', label: 'Close', frame: at(0) }, { role: 'MenuItem', label: 'Close', frame: at(20) }, { role: 'Button', label: 'Close', frame: at(20) }])?.nth).toBe(1);
    expect(chooseSameNamed(sameNamed(CLOSE), 'Close', [])).toBeNull();
  });

  /** Notepad with five menu items that hold "Save"; the driver answers as cua-driver does. */
  function app(message: string, menuCommand = false) {
    const ran: Array<Record<string, unknown>> = []; const win = { window_id: 77, pid: 4242, app_name: 'Notepad.exe', title: 'Untitled - Notepad', z_index: 1 }; let launched = false;
    const a = createOperatorCapabilityAdapter({ dataDir: os.tmpdir(), windowText: { find: async () => ({ kind: 'unknown' }), read: async () => null, menuCommand: async () => menuCommand } as never, driver: { stop: () => undefined, call: async (name: string, args: Record<string, unknown>) => {
      if (name === 'launch_app') { launched = true; return { text: 'ok', structured: { pid: 4242, windows: [win] }, isError: false }; }
      if (name === 'list_windows') return { text: '', structured: { windows: launched ? [win] : [] }, isError: false };
      if (name === 'run_steps') {
        const step = (args.steps as Array<{ args: Record<string, unknown> }>)[0]; ran.push(step.args);
        return step.args.nth === undefined ? { text: message, structured: { ok: false, steps: [{ ok: false, message }] }, isError: false } : { text: '', structured: { ok: true, steps: [{ ok: true }] }, isError: false };
      }
      return { text: '', structured: { tree_markdown: '- Document "Text editor"' }, isError: false };
    } } as never });
    const go = async (tool: string, args: Record<string, unknown>) => a.run({ id: tool, name: tool, arguments: args } as never, { cwd: os.tmpdir(), correlationId: 'c' } as never);
    return { ran, act: async (steps: unknown[]) => { await go('operate_open_app', { app: 'notepad' }); return go('operate_act', { app: 'notepad', steps }); } };
  }
  it('clicks the exact one, or runs the menu bar\'s own command', async () => {
    const plain = app(SAVE); const r = await plain.act([{ action: 'click', name: 'Save', role: 'menuitem' }]);
    expect(r.output).toMatch(/Already done:\n1\. click "Save"/); expect(plain.ran.at(-1)).toMatchObject({ name: 'Save', nth: 0 });
    const menu = app(SAVE, true); expect((await menu.act([{ action: 'click', name: 'Save', role: 'menuitem' }])).status).toBe('succeeded'); expect(menu.ran.every((x) => x.nth === undefined)).toBe(true);
  });
  it('names the choices when it cannot tell, takes the counted one, and checks what that one is called', async () => {
    const r = await app(CLOSE).act([{ action: 'click', name: 'Close' }]);
    expect(r.status).toBe('failed'); expect(r.output).toMatch(/3 controls fit the name "Close", so nothing was clicked: nth 0: menuitem "Close"; .*nth 2: button "Close"/);
    const second = app(CLOSE); expect((await second.act([{ action: 'click', name: 'Close', nth: 2 }])).status).toBe('succeeded'); expect(second.ran.at(-1)).toMatchObject({ nth: 2 });
    const mail = app('2 elements match element "S"; nth 0: [1] Button "Size"; nth 1: [2] Button "Send"'); const no = await mail.act([{ action: 'click', name: 'S', nth: 1 }]);
    expect(no.output).toMatch(/that one is "Send".*operate_send/); expect(mail.ran.every((x) => x.nth === undefined)).toBe(true);
  });
  it('types nothing at all when one step of the call is written wrong', async () => {
    const n = app(CLOSE); const r = await n.act([{ action: 'click', name: 'x' }, { action: 'type', text: 'Dentist', id: 7 }]);
    expect(r.output).toMatch(/"id" is not used.*Nothing in this call ran/); expect(n.ran).toEqual([]);
  });
  it('knows a right-click by its other names', () => { expect(stepsOf([{ action: 'right-click', name: 'trip' }, { action: 'context_menu', name: 'trip' }]).map((s) => s.action)).toEqual(['right_click', 'right_click']); });
});
