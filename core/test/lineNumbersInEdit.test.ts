/** An edit that quotes the line numbers read_file shows (packaged app, 27 December 2026). */
import { describe, expect, it } from 'vitest';
import { forgivingAnchoredEdit } from '../runtime/forgivingAnchor';

const FILE = 'call the plumber\nbuy paint for the fence\nask Nora about the boat\nboat: new rope, 12 m\nrenew library card\n';
describe('line numbers in an edit', () => {
  it.each(['3. ask Nora about the boat\n4. boat: new rope, 12 m\n', '3: ask Nora about the boat\n4: boat: new rope, 12 m\n'])('%j finds those lines', (find) => {
    const r = forgivingAnchoredEdit(FILE, find, '');
    expect(r.kind).toBe('found');
    expect(r.kind === 'found' && r.content.split('\n').filter(Boolean)).toEqual(['call the plumber', 'buy paint for the fence', 'renew library card']);
  });
  it('takes them off the new text as well', () => {
    const r = forgivingAnchoredEdit(FILE, '4: boat: new rope, 12 m', '4: boat: new rope, 15 m');
    expect(r.kind === 'found' && r.content).toBe(FILE.replace('12 m', '15 m'));
  });
  it('touches nothing when the number is not the line, or the list is the text itself', () => {
    expect(forgivingAnchoredEdit(FILE, '2. ask Nora about the boat', 'x').kind).toBe('none');
    expect(forgivingAnchoredEdit(FILE, '3. ask Nora about the boat\n5. boat: new rope, 12 m', 'x').kind).toBe('none');
  });
});
