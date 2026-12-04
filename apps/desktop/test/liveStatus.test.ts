import { describe, expect, it } from 'vitest';
import { liveLine } from '../renderer-v2/src/liveStatus';

const now = 1_000_000;
const run = (phase: string, quietMs = 0) => ({ phase: phase as never, lastSignalAt: now - quietMs });

describe('Build 263: one live line for a running task', () => {
  it('names the plan step in progress with "step k of n"', () => {
    const plan = [
      { content: 'Rename draft.txt to final.txt', status: 'completed' as const },
      { content: 'Copy notes.md to backup', status: 'in_progress' as const },
      { content: 'Write summary.txt', status: 'pending' as const },
    ];
    expect(liveLine({ run: run('tool'), plan, now })).toEqual({ text: 'Copy notes.md to backup', progress: 'step 2 of 3', quietTooLong: false });
  });

  it('uses plain words, never pass counts or engine terms', () => {
    expect(liveLine({ run: run('waiting'), now }).text).toBe('Thinking');
    expect(liveLine({ run: run('loading'), now }).text).toBe('Loading the model');
    expect(liveLine({ run: run('writing'), now }).text).toBe('Writing the reply');
    expect(liveLine({ run: null, hasText: false, now }).text).toBe('Starting');
    expect(liveLine({ run: run('tool'), stepTitle: 'Reading budget.csv', now }).text).toBe('Reading budget.csv');
  });

  it('says when it is waiting on you, and admits a long silence', () => {
    expect(liveLine({ run: run('approval'), awaitingApproval: true, now }).text).toBe('Waiting for your OK');
    const quiet = liveLine({ run: run('waiting', 5 * 60_000), now });
    expect(quiet.quietTooLong).toBe(true);
    expect(quiet.text).toBe('Thinking · no news for 5 min');
  });
});
