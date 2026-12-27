import { describe, expect, it } from 'vitest';
import { auditPromises } from '../runtime/assistantStatus';

const FACTS = { activeWorker: false, canNotify: true, notifyStatement: 'x' };
describe('what follows the person\'s answer is an offer, not work that goes on by itself', () => {
  it.each([
    'Tell me your gross pay and your state — then I\'ll run the full calculation and finish the table.',
    'If you want, I\'ll continue with the second file.',
    'Once you send the invoice, I\'ll process it.',
    'I can run the safe cleanup for you right now — each deletion will show an approval card, and I\'ll start with the temp files. Want me to?',
  ])('no correction: %s', (reply) => expect(auditPromises(reply, FACTS)).toBeNull());
  it.each([
    'I can do that. I\'ll start with the temp files now. It takes a while.', 'I\'ll continue working on it.', 'If you close the window, I\'ll continue in the background.', 'Tell me if you mind. I\'ll process the rest now.',
    'If you want to wait, I\'ll retry in a few minutes.',
  ])('still corrected: %s', (reply) => expect(auditPromises(reply, FACTS)).toMatch(/nothing is running in the background/));
});
