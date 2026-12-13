import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ambiguousActionableRole, editorValue, operatorBypassRefusal, operatorSavePaths } from '../runtime/operatorCapability';

describe('a name that matches a control and its own label (Notepad File menu, 2026-12-13)', () => {
  it('picks the one actionable role from the driver message', () => {
    const msg = '2 elements match element "Save as" in window 69044; add `nth` or a more exact name: nth 0: [13] MenuItem "Save as"; nth 1: [14] Text "Save as"';
    expect(ambiguousActionableRole(msg)).toBe('menuitem');
  });
  it('does not guess when two controls match or the message is something else', () => {
    expect(ambiguousActionableRole('2 elements match element "OK" in window 1; nth 0: [3] Button "OK"; nth 1: [9] Button "OK"')).toBeNull();
    expect(ambiguousActionableRole('2 elements match element "x"; nth 0: [3] Text "x"; nth 1: [9] Text "x"')).toBeNull();
    expect(ambiguousActionableRole('element not found')).toBeNull();
  });
});

describe('write_file in place of an app save (2026-12-13)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opbypass-'));
  const target = path.join(dir, 'how-are-you.txt');
  const calls = [{ tool: 'operate_act', args: { steps: [{ action: 'type', text: 'How are you?' }, { action: 'type', text: target }, { action: 'key', keys: ['enter'] }] } }];
  it('finds the path a save step typed, not the document text', () => {
    expect(operatorSavePaths(calls)).toEqual([target.replace(/\\/g, '/').toLowerCase()]);
  });
  it('refuses write_file to that path, saying the file is checked when it exists and not substituted when it does not', () => {
    expect(operatorBypassRefusal('write_file', target, null, calls)).toMatch(/does not produce|did not produce/);
    fs.writeFileSync(target, 'How are you?');
    expect(operatorBypassRefusal('write_file', target, null, calls)).toMatch(/just saved through the app's own Save dialog \(12 bytes\)/);
  });
  it('leaves other paths, other tools and turns without an operator step alone', () => {
    expect(operatorBypassRefusal('write_file', path.join(dir, 'other.txt'), null, calls)).toBeNull();
    expect(operatorBypassRefusal('read_file', target, null, calls)).toBeNull();
    expect(operatorBypassRefusal('write_file', target, null, [])).toBeNull();
  });
});

describe('reading the editor back after typing', () => {
  const tree = (v: string) => `- Window "Untitled - Notepad"\n    - [0] Document "Text editor" [${v}actions=[set_value,text,scroll]]\n        - [1] List [id=TabListView actions=[scroll]]`;
  it('returns the editor text, empty when no value, null when there is no editor', () => {
    expect(editorValue(tree('value="How are you?" '))).toBe('How are you?');
    expect(editorValue(tree(''))).toBe('');
    expect(editorValue('- Window "Save as"\n    - [5] ListItem "Text Document" [value="Text Document" actions=[select,set_value]]')).toBeNull();
    expect(editorValue('- Window "Calculator"\n  - [0] Button "One" [actions=[invoke]]')).toBeNull();
  });
});
