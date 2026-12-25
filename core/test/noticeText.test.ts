import { describe, expect, it } from 'vitest';
import { inShort } from '../runtime/noticeText';

describe('an answer in a few plain words', () => {
  it('without the marks of formatting', () => {
    expect(inShort('## Good morning\n\n**3 mails** need you:\n- Bank: _new card_\n- [Invoice 7](https://example.com/7)\n\n| Time | What |\n|---|---|\n| 09:00 | Dentist |')).toBe('Good morning. 3 mails need you: Bank: new card. Invoice 7. Time, What. 09:00, Dentist.');
    expect(inShort('Done.\n```js\nlet x = 1\n```\nfile_name_v2.txt is ready')).toBe('Done. file_name_v2.txt is ready.');
  });
  it('is cut at a word, and nothing stays nothing', () => { const s = inShort('word '.repeat(200)); expect(s.length).toBeLessThanOrEqual(300); expect(s).toMatch(/word…$/); expect(inShort('  \n')).toBe(''); expect(inShort('```\nonly code\n```')).toBe(''); });
});
