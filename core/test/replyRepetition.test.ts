import { describe, it, expect } from 'vitest';
import { collapseRepeatedSentences, endsInRepetition, loopAtEnd, loopNote } from '../runtime/replyRepetition';

const loop = "Sure, here is the plan. " + "Actually, I'll do it.".repeat(40);

describe('an answer that only repeats itself (2026-12-24)', () => {
  const line = '  ctx.fillRect(12, 40, 8, 8); ctx.fill();\n';
  it('is seen at its end, with the block that repeats', () => {
    expect(loopAtEnd('const a = 1;\n' + line.repeat(200))).toMatchObject({ copies: expect.any(Number) }); expect(loopAtEnd('x'.repeat(50) + line.repeat(200))!.block).toHaveLength(line.length);
    expect(loopNote(line)).toContain('ctx.fillRect(12, 40, 8, 8); ctx.fill();');
  });
  it('is not a list of similar lines, a short repeat, a map of zeros or a text that went on', () => {
    expect(loopAtEnd(Array.from({ length: 400 }, (_, i) => `  ctx.fillRect(${i}, 40, 8, 8);\n`).join(''))).toBeNull();
    expect(loopAtEnd('begin ' + line.repeat(40))).toBeNull(); expect(loopAtEnd('const map = [' + '0,'.repeat(4_000))).toBeNull(); expect(loopAtEnd('const map = [' + '0,'.repeat(20_000))).not.toBeNull();
    expect(loopAtEnd(line.repeat(200) + '}\nfunction next() { return 1; }')).toBeNull();
    const words = 'the cat sat on a red mat and looked at the moon while rain fell over old roofs near the quiet harbour'.split(' '); let r = 5; expect(loopAtEnd(Array.from({ length: 3_000 }, () => words[(r = (r * 48271) % 2147483647) % words.length]).join(' '))).toBeNull();
  });
});

describe('stream repetition guard (Build 262)', () => {
  it('spots a sentence looping at the end of the stream, glued or spaced', () => {
    expect(endsInRepetition(loop)).toBe(true);
    expect(endsInRepetition('Done. Done. Done. Done.')).toBe(false); // too short to be a loop signal
    expect(endsInRepetition('I checked the file. I checked the file. I checked the file.')).toBe(true);
    expect(endsInRepetition('I checked the file. I checked the file. Then I ran the tests.')).toBe(false);
  });

  it('keeps one copy in the stored reply and leaves normal text alone', () => {
    expect(collapseRepeatedSentences(loop)).toBe("Sure, here is the plan. Actually, I'll do it.");
    const normal = 'Step one is done. Step two is done. Step one is done.';
    expect(collapseRepeatedSentences(normal)).toBe(normal);
    expect(collapseRepeatedSentences('Twice is fine. Twice is fine.')).toBe('Twice is fine. Twice is fine.');
  });
});
