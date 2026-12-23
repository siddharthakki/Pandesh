import { describe, expect, it } from 'vitest';
import { doingWords, liveLine } from '../renderer-v2/src/liveStatus';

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

  it('says a step in plain words, never a tool name, a command or a full path', () => {
    expect(doingWords({ capability: 'read_file', title: 'Reading D:\\Data\\budget.csv' })).toBe('Reading budget.csv');
    expect(doingWords({ capability: 'write_file', title: 'Editing a file' })).toBe('Working on a file');
    expect(doingWords({ capability: 'operate_act', title: 'Working in Excel' })).toBe('Working in Excel');
    expect(doingWords({ capability: 'run_command', title: 'Running npm run x -- --y' })).toBe('Running a command');
    expect(doingWords({ capability: 'some_new_tool', title: 'some new tool' })).toBe('Working');
    expect(doingWords({ capability: 'operate_act', title: 'Working in an app' }, 'de')).toBe('Arbeitet in einem Programm');
  });

  it('speaks German, and never says step 0 or more steps than there are', () => {
    const plan = (...st: string[]) => st.map((status, i) => ({ content: `Schritt ${i}`, status: status as 'pending' }));
    expect(liveLine({ run: run('waiting', 5 * 60_000), now, lang: 'de' }).text).toBe('Denkt nach · seit 5 Min. nichts Neues');
    expect(liveLine({ run: run('waiting'), plan: plan('pending', 'pending'), now }).progress).toBe('step 1 of 2');
    expect(liveLine({ run: run('writing'), plan: plan('completed', 'completed'), now, lang: 'de' }).progress).toBe('Schritt 2 von 2');
  });
});
