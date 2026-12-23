import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { keptFileRefusal, keptFilesRule, ruleCovers } from '../runtime/keptFiles';
import { deliverableLedger, namedOutputFiles } from '../runtime/deliverableLedger';

let ws: string; let start: number;
const put = (rel: string, text = 'x', old = false) => {
  const f = path.join(ws, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text);
  if (old) { const t = new Date(Date.now() - 3_600_000); fs.utimesSync(f, t, t); }
  return f;
};
beforeEach(() => { ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-kept-')); start = Date.now(); });
afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));
const judge = (requestText: string, written: string[]) => deliverableLedger({ requestText, workspace: ws, writtenFiles: written, turnStartMs: start });

describe('a rule about a file that is already there', () => {
  it.each([
    'Save it as plan.txt. If that name is taken, do not replace the old file; save it as plan-2.txt instead.',
    'Save it as plan.txt, or as plan-2.txt if that name is taken.',
    'Save it as plan.txt. If plan.txt already exists, leave the old one and save it as plan-2.txt.',
    'Speichere es als plan.txt. Falls der Name vergeben ist, die alte Datei nicht überschreiben, sondern als plan-2.txt speichern.',
    'Speichere es als plan.txt. Wenn es die Datei schon gibt, lass die alte Datei stehen und nimm plan-2.txt.',
  ])('gives the other name: %s', (text) => {
    expect(keptFilesRule(text)?.instead).toEqual(['plan-2.txt']);
  });
  it.each([
    'Create plan.txt and never overwrite an existing file.',
    'Write plan.txt but keep the old version.',
    'Create plan.txt without replacing the old one.',
    'Create plan.txt, vorhandene Dateien nicht überschreiben.',
    'Create plan.txt, ohne die alte zu ersetzen.',
    'Create plan.txt. Überschreibe die alte Datei bitte nicht.',
    'Create plan.txt. Die alte Datei bleibt, wie sie ist.',
  ])('knows the wording: %s', (text) => {
    const rule = keptFilesRule(text);
    expect(rule && ruleCovers(rule, 'plan.txt')).toBe(true);
  });
  it.each([
    'Create plan.txt with a plan for March.',
    'Open menu.txt and replace every word rice, but do not replace the words inside other words. Save as menu.txt.',
    'Im Text menu.txt das Wort Reis nicht ersetzen, und speichern.',
    'Add the summary to notes.txt, do not overwrite it.',
    'Create note.txt with the text "do not replace the old file".',
    'Change the number of Jonas in contacts.txt and leave everything else as it is.',
  ])('is not read into: %s', (text) => {
    expect(keptFilesRule(text)).toBeNull();
  });
});

describe('the ledger and the rule', () => {
  const ASK = 'Write "Plan for March" and save it as plan.txt. If that name is taken, do not replace the old file; save it as plan-2.txt instead.';
  it('takes the file under the other name as the result', () => {
    put('plan.txt', 'old plan', true);
    const r = judge(ASK, [put('plan-2.txt', 'Plan for March')]);
    expect(r.missing).toEqual([]);
    expect(r.present.join(' ')).toMatch(/plan-2\.txt/);
  });
  it('checks what the file under the other name holds', () => {
    put('plan.txt', 'old plan', true);
    expect(judge(ASK, [put('plan-2.txt', 'Something else')]).missing.join(' ')).toMatch(/plan-2\.txt holds exactly/);
  });
  it('asks for the other name, never for the forbidden one', () => {
    put('plan.txt', 'old plan', true);
    const r = judge(ASK, []);
    expect(r.missing).toHaveLength(1);
    expect(r.missing[0]).toMatch(/^plan-2\.txt /);
  });
  it('takes a name the app or the agent chose when the person gave none', () => {
    put('plan.txt', 'old plan', true);
    const text = 'Create plan.txt, vorhandene Dateien nicht überschreiben.';
    expect(judge(text, [put('plan (2).txt', 'new')]).missing).toEqual([]);
    expect(judge(text, [put('picture.png', 'new')]).missing[0]).toMatch(/beside plan\.txt/);
  });
  it('does not expect the other name when the first one was free', () => {
    const text = 'Save it as plan.txt. If that name is taken, save it as plan-2.txt.';
    expect(judge(text, [put('plan.txt', 'new')]).missing).toEqual([]);
    expect(namedOutputFiles(text)).toEqual(['plan.txt']);
  });
  it('still asks for the file when nothing was said about the old one', () => {
    put('plan.txt', 'old plan', true);
    expect(judge('Save it as plan.txt.', [put('plan-2.txt', 'new')]).missing).toEqual(['plan.txt']);
  });
});

describe('write_file and the rule', () => {
  const ASK = 'Create plan.txt. Leave the old one if there is one.';
  it('refuses to replace the old file, and lets a new one, an own one and an addition through', () => {
    const f = put('plan.txt', 'old plan', true);
    expect(keptFileRefusal(ASK, f, 'new plan', [])).toMatch(/must not be replaced/);
    expect(keptFileRefusal(ASK, f, 'old plan\nnew plan', [])).toBeNull();
    expect(keptFileRefusal(ASK, f, 'new plan', [f])).toBeNull();
    expect(keptFileRefusal(ASK, path.join(ws, 'plan-2.txt'), 'new plan', [])).toBeNull();
    expect(keptFileRefusal('Create plan.txt.', f, 'new plan', [])).toBeNull();
  });
});
