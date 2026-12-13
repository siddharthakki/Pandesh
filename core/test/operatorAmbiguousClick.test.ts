import { describe, expect, it } from 'vitest';
import { ambiguousActionableRole } from '../runtime/operatorCapability';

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
