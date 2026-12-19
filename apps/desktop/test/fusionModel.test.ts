import { describe, expect, it } from 'vitest';
import { autoMap, confirmationText, decodeDrag, encodeDrag, refusalText, resolveDrop } from '../renderer-v2/src/apps/fusionModel';

const a = { appId: 'app_aaaaaaaaaaaa', appTitle: 'Research', table: 'items', rows: 4 };
const b = { appId: 'app_bbbbbbbbbbbb', appTitle: 'Budget', table: 'lines', rows: 2 };

describe('fusion drag model', () => {
  it('round-trips a drag payload and rejects junk', () => {
    expect(decodeDrag(encodeDrag(a))).toEqual(a);
    for (const bad of [null, '', 'x', '{"kind":"other"}', '{"kind":"pandesh-table","appId":"","table":"t"}']) expect(decodeDrag(bad)).toBeNull();
  });
  it('resolves a drop: source feeds target; a table on itself is nothing', () => {
    expect(resolveDrop(a, b)).toEqual({ source: a, destination: b });
    expect(resolveDrop(a, a)).toBeNull();
    expect(resolveDrop(null, b)).toBeNull();
    expect(resolveDrop(a, { ...a, table: 'other' })).not.toBeNull();
  });
  it('maps same-named columns, skipping calculated ones', () => {
    expect(autoMap(['name', 'price'], [{ key: 'name' }, { key: 'price', compute: 'x' }, { key: 'qty' }])).toEqual({ name: 'name' });
  });
  it('confirmation names both ends and the rows replaced', () => {
    const c = confirmationText({ source: a, destination: b });
    expect(c.title).toBe('Connect Research to Budget?');
    expect(c.lines[0]).toContain('Research / items  →  Budget / lines');
    expect(c.lines[1]).toBe('2 current rows of lines will be replaced.');
    expect(confirmationText({ source: a, destination: { ...b, rows: 1 } }).lines[1]).toContain('1 current row of');
    expect(confirmationText({ source: a, destination: { ...b, rows: 0 } }).lines[1]).toContain('nothing is replaced');
  });
  it('shows Core refusals as they are', () => {
    expect(refusalText({ message: 'x', details: { errors: ['that link would close a loop', 'lines.qty is required, so it must be mapped'] } }))
      .toBe('Not connected: that link would close a loop; lines.qty is required, so it must be mapped');
    expect(refusalText(new Error('Core is not running'))).toBe('Not connected: Core is not running');
  });
});

describe('refusal after the IPC flattens the error', () => {
  it('reads the errors the host put into the message', () => {
    expect(refusalText(new Error("Error invoking remote method 'x': Error: errors: [that link would close a loop; Budget / lines is already fed by another link]")))
      .toBe('Not connected: that link would close a loop; Budget / lines is already fed by another link');
  });
});
