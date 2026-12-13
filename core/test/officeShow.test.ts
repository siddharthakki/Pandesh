import { describe, expect, it } from 'vitest';
import { showInOfficeApp } from '../runtime/officeCom';

describe('"open Word and show me the edit" (round 2, 2026-12-13): the checked file is left open on the screen', () => {
  it('hands the file to Windows and reports the window that shows it', async () => {
    let started = '';
    let calls = 0;
    const snapshot = () => ({ procs: [], windows: calls++ < 2 ? [] : [{ pid: 7, hwnd: 9, title: 'report-final.docx - Word' }] });
    const r = await showInOfficeApp('word', 'C:\\work\\report-final.docx', { snapshot, start: (f) => { started = f; }, waitMs: 5000 });
    expect(started).toBe('C:\\work\\report-final.docx');
    expect(r.shown).toBe(true);
    expect(r.text).toMatch(/Word is open on the screen showing report-final\.docx \(window "report-final\.docx - Word"\)/);
  });
  it('says NOT SHOWN when no window shows the file', async () => {
    const r = await showInOfficeApp('excel', 'C:\\work\\totals.xlsx', { snapshot: () => ({ procs: [], windows: [{ pid: 1, hwnd: 2, title: 'Book1 - Excel' }] }), start: () => undefined, waitMs: 600 });
    expect(r.shown).toBe(false);
    expect(r.text).toMatch(/^NOT SHOWN: totals\.xlsx/);
  });
});
