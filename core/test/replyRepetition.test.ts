import { describe, it, expect } from 'vitest';
import { collapseRepeatedSentences, endsInRepetition } from '../runtime/replyRepetition';

const loop = "Sure, here is the plan. " + "Actually, I'll do it.".repeat(40);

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
