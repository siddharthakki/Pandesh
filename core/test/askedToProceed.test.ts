import { describe, expect, it } from 'vitest';
import { askedToProceed } from '../runtime/piAgentEngine';

describe('a reply that asks whether to go on with work the user asked for (chat run 2026-12-13)', () => {
  it('"May I proceed?" and "Would you like me to copy it now?" ask; an offer of something else or a report does not', () => {
    expect(askedToProceed('I am now ready to copy and rename this file into the `archive` folder. May I proceed with these steps?')).toBe(true);
    expect(askedToProceed('Would you like me to copy it now?')).toBe(true);
    expect(askedToProceed('Would you like me to try a different approach?')).toBe(false);
    expect(askedToProceed('Done. The receipt is R-1001.')).toBe(false);
  });
});
