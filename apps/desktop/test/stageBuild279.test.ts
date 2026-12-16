import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { latestReply, needsAnswerPanel } from '../renderer-v2/src/stage/live/liveModel';

describe('Build 280: the panel follows the reply that replaced the first one', () => {
  it('skips Core\'s retry note and returns the stronger model\'s reply for the current turn', () => {
    const msgs = [
      { id: 'u1', role: 'user', content: 'check my expenses sheet bro' },
      { id: 'a1', role: 'assistant', content: 'I found several files…' },
      { id: 'u2', role: 'user', content: 'yes open it' },
      { id: 'a2', role: 'assistant', content: 'I cannot open the Google Sheets link directly…' },
      { id: 'n1', role: 'assistant', content: '**gemma4:12b did not finish this:** the reply says the task could not be done. Continuing with **gemma4:26b-a4b-it-qat**.' },
      { id: 'a3', role: 'assistant', content: 'Here is your November spending…' },
    ];
    expect(latestReply(msgs)).toEqual({ id: 'a3', text: 'Here is your November spending…' });
    expect(latestReply(msgs.slice(0, 3))).toBeNull(); // nothing answered the last message yet
  });
});

describe('Build 279: one full, readable answer on the Stage', () => {
  it('opens the answer panel when the caption could not show the reply whole', () => {
    expect(needsAnswerPanel('Done.')).toBe(false);
    expect(needsAnswerPanel('It is 21 degrees and sunny in Berlin right now.')).toBe(false);
    // The production reply of 2026-12-05 (search result with a list): before, a cut-off heading and a 4-line card.
    expect(needsAnswerPanel("I've searched your Google Drive for \"expenses sheet.\"\n\nI found several files:\n*   `German Tax return Info 2024.xlsx`\n*   `German Tax return Info 2021.xlsx`")).toBe(true);
    expect(needsAnswerPanel('| Month | Spent |\n|---|---|\n| Nov | 1,240 € |')).toBe(true);
    expect(needsAnswerPanel('x'.repeat(181))).toBe(true);
    expect(needsAnswerPanel('   ')).toBe(false);
  });

  it('the answer is no longer squeezed into a clipped card with a cut-off first-sentence title', () => {
    const live = fs.readFileSync(path.join(__dirname, '../renderer-v2/src/stage/live/LiveStage.tsx'), 'utf8');
    expect(live).not.toMatch(/id: `answer:\$\{attemptId\}`/);
    expect(live).toMatch(/answerAfterTurn\(attemptId, text\)/);
    const stage = fs.readFileSync(path.join(__dirname, '../renderer-v2/src/stage/Stage.tsx'), 'utf8');
    // While the panel shows the answer, the caption does not repeat it.
    expect(stage).toMatch(/state\.said && !showAnswer/);
  });
});
