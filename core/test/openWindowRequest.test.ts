import { describe, expect, it } from 'vitest';
import { speaksOfAnOpenWindow } from '../runtime/openWindowRequest';

describe('a window that is on the screen already', () => {
  it.each(['click Press Me in the window titled "Setup"', 'type hello into the Notes - today window', 'read what stands on the old printer dialog'])('%s', (t) => expect(speaksOfAnOpenWindow(t)).toBe(true));
  it.each(['open Notepad and type hello in the Notepad window', 'press the flowers into the album', 'read the report in the folder'])('not: %s', (t) => expect(speaksOfAnOpenWindow(t)).toBe(false));
});
