import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { dispatchCapability, resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createComputerUseCapabilityAdapter } from '../runtime/computerUseCapability';
import { neverInTheirWindow, WINDOW_LINE, windowStepCard, windowStepCover } from '../domain/windowSteps';

const click = (element: string) => ({ action: 'click', window: 'Notes', element });
const key = (text: string) => ({ action: 'key', window: 'Notes', text });

describe('what Pandesh never does in a window the user opened', () => {
  it('closes nothing, throws nothing away, leaves the clipboard alone', () => {
    for (const n of ['Close', 'Close Tab', 'Close window', 'Exit', 'Exit\tAlt+F4', 'Exit (Alt+F4)', 'Quit', 'Quit Notepad', 'Beenden', 'Schließen', 'Tab schließen', 'Paint beenden', "Don't save", 'Don’t Save', 'Do not save', 'Nicht speichern', 'Discard changes', 'Verwerfen', 'Close without saving', 'Sign out', 'Shut down', 'Paste', 'Cut', 'Kopieren'])
      expect(neverInTheirWindow(click(n)), n).toMatch(/^NOT DONE/);
    for (const k of ['%{F4}', '^w', '^q', '^{F4}', '^+w', '% ', '%fx', '^a', '^v', '^x', '^c', '{DEL}', '{BACKSPACE 40}', '{LEFT 2500}', '#', 'hello']) expect(neverInTheirWindow(key(k)), k).toMatch(/^NOT DONE/);
  });
  it('does the ordinary work', () => {
    for (const n of ['Save', 'Speichern', 'File', 'New tab', 'Bold', 'Exit full screen', 'Seven', 'Cancel', 'OK', 'Closed captions', 'Saveas']) expect(neverInTheirWindow(click(n)), n).toBeNull();
    for (const k of ['{ENTER}', '{TAB}{TAB}', '{DOWN 5}', '^s', '^{END}', '^f', '+{TAB}', '{esc}']) expect(neverInTheirWindow(key(k)), k).toBeNull();
    expect(neverInTheirWindow({ action: 'type', window: 'Notes', text: 'close the door' })).toBeNull();
    expect(neverInTheirWindow({ action: 'read', window: 'Notes' })).toBeNull();
  });
});

describe('one OK for a window', () => {
  const step = (args: Record<string, unknown>, scopeIdentity = 'turn') => ({ toolName: 'desktop_act', arguments: args, scopeIdentity });
  const approved = (args: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id: 'a1', status: 'approved', summary: { toolName: 'desktop_act', arguments: args, scopeIdentity: 'turn', policyDecision: 'review_required' }, presentation: { cardText: windowStepCard('desktop_act', args) }, ...over });

  it('is said on the card and covers the next steps there', () => {
    expect(windowStepCard('desktop_act', click('Bold'))).toBe(`Pandesh wants to click "Bold" in your window "Notes"\n${WINDOW_LINE}`);
    expect(windowStepCard('desktop_act', { action: 'type', window: 'Notes', text: 'Hello' })).toContain('type in your window "Notes":\nHello');
    expect(windowStepCard('write_file', {})).toBeNull();
    const ok = [approved(click('Bold'))];
    for (const next of [click('Italic'), { action: 'type', window: 'notes', text: 'Hello' }, key('^s'), { action: 'read', window: 'Notes' }]) expect(windowStepCover(ok, step(next)), JSON.stringify(next)).toBe('a1');
  });
  it('does not reach further than it said', () => {
    const ok = [approved(click('Bold'))];
    for (const next of [click('Send'), click('Löschen'), click('Buy now'), click('Yes'), key('{ENTER}'), { action: 'type', window: 'Notes', text: 'Hi\n' }, { action: 'set_text', window: 'Notes', text: 'x', replace: true }, { action: 'click', window: 'Mail', element: 'Bold' }]) expect(windowStepCover(ok, step(next)), JSON.stringify(next)).toBeNull();
    expect(windowStepCover(ok, step(click('Italic'), 'another turn'))).toBeNull();
    // A card for a step that asks for itself, one only for reading, and a no, cover nothing more.
    for (const card of [approved(click('Send')), approved({ action: 'read', window: 'Notes' }), approved(click('Bold'), { status: 'rejected' })]) expect(windowStepCover([card], step(click('Italic')))).toBeNull();
  });
});

describe('the cards of a job in one window, through the real dispatch', () => {
  let dir: string; let db: CoreDatabase; let ran: string[];
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-window-steps-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; ran = []; });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const registry = () => new GovernedCapabilityRegistry().register(createComputerUseCapabilityAdapter({ runScript: (async (s: string) => { ran.push(/\$Action = '(\w+)'/.exec(s)![1]); return { succeeded: true, output: 'done', exitCode: 0 }; }) as never }));
  const call = (args: Record<string, unknown>) => dispatchCapability(db, registry(), { correlationId: 'one-answer', scopeIdentity: 'one-answer', toolName: 'desktop_act', arguments: args, cwd: dir, actor: 'core', clientId: 'client-1' });

  it('asks once, goes on in that window, and asks again before it sends or works elsewhere', async () => {
    const first = await call({ action: 'click', window: 'Notes', element: 'Bold' });
    if (first.outcome !== 'approval_required') throw new Error(first.outcome);
    expect(first.approval.presentation?.cardText).toContain(WINDOW_LINE); expect(ran).toEqual([]);
    const a = first.approval;
    resolveCapabilityApproval(db, { hostVerified: true, approvalId: a.id, resolution: 'approved', attemptId: a.attemptId, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, actor: 'client-1', clientId: 'client-1', idempotencyKey: 'ok-1' });
    expect((await call({ action: 'click', window: 'Notes', element: 'Bold' })).outcome).toBe('executed');
    expect((await call({ action: 'type', window: 'Notes', text: 'Hello' })).outcome).toBe('executed');
    expect((await call({ action: 'read', window: 'Notes' })).outcome).toBe('executed');
    expect((await call({ action: 'click', window: 'Notes', element: 'Exit' })).outcome).toBe('denied');
    expect(ran).toEqual(['click', 'type', 'read']);
    expect((await call({ action: 'click', window: 'Mail', element: 'Bold' })).outcome).toBe('approval_required');
    expect((await call({ action: 'click', window: 'Notes', element: 'Send' })).outcome).toBe('approval_required');
    expect(ran).toHaveLength(3);
  });
});
