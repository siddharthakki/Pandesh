/**
 * Build 240: the texts Core's own tools return on a blocked, declined or unanswered path are written for the model. When
 * they reach the person (Core shows a result as the reply, or the model copies it), only what happened may remain.
 */
import { describe, expect, it } from 'vitest';
import { MEMORY_NOT_SAVED, modelDirectiveSentences, userFacingToolFailure, withoutEchoedToolDirectives, withoutModelDirectives } from '../runtime/userFacingToolText';
import { describeUnansweredApproval, describeUnansweredTurn } from '../runtime/piAgentEngine';

const MODEL_DIRECTIVE = /Do not claim|do not retry|offer to (?:try|ask) again|Tell the user|call web_research|Do not say/i;

// Every blocked/declined/unanswered text the Pi engine's tools return (piAgentEngine.ts runConnectorTool, runMemoryTool,
// dispatchCapabilityTool, describeUnansweredApproval).
const BLOCKED = [
  'The user did not respond to the memory approval in time. NOTHING was written. Do not claim it was remembered; offer to try again.',
  'The user declined this memory change. NOTHING was written. Do not claim it was remembered and do not retry it unless they ask again.',
  'NOT DONE: no answer to the approval request was recorded, so nothing was done. Do not claim it happened; tell the user and offer to ask again.',
  'NOT DONE: the user declined this action, so nothing was done. Do not claim it happened and do not retry it unless they ask again.',
  'NOT VERIFIED: the stored row was not found. Do not say it was remembered.',
  'NOT AVAILABLE: Google is not connected. Tell the user exactly this, and that Google is connected in Settings.',
  describeUnansweredApproval({ outcome: 'rejected' } as never),
  describeUnansweredApproval({ outcome: 'timed_out' } as never),
];

describe('tool text for the person', () => {
  it.each(BLOCKED)('keeps what happened and drops the instructions: %s', (text) => {
    const out = userFacingToolFailure(text);
    expect(out).not.toMatch(MODEL_DIRECTIVE);
    expect(out).not.toMatch(/NOT DONE|NOT VERIFIED|NOT AVAILABLE|NOTHING/);
    expect(out.length).toBeGreaterThan(10);
  });

  it('the memory card outcomes say what to do next', () => {
    expect(userFacingToolFailure(BLOCKED[0])).toBe(MEMORY_NOT_SAVED.unanswered);
    expect(userFacingToolFailure(BLOCKED[1])).toBe(MEMORY_NOT_SAVED.declined);
    expect(userFacingToolFailure('This memory change is still awaiting approval. Nothing was written yet.')).toBe(MEMORY_NOT_SAVED.pending);
    expect(MEMORY_NOT_SAVED.pending).toBe("I haven't saved that yet. It needs your OK: click Allow on the card, or ask me again.");
  });

  it('generic results keep their facts, in the second person', () => {
    expect(withoutModelDirectives(BLOCKED[3])).toBe('You declined this action, so nothing was done.');
    expect(withoutModelDirectives(BLOCKED[5])).toBe('Google is not connected.');
    expect(withoutModelDirectives('NOT DONE (timeout): the printer did not answer.')).toBe('The printer did not answer.');
  });

  it('a plain result is unchanged', () => {
    expect(withoutModelDirectives('Saved the file to D:\\Notes\\a.txt.')).toBe('Saved the file to D:\\Notes\\a.txt.');
  });

  it('finds the directive sentences of a result', () => {
    expect(modelDirectiveSentences(BLOCKED[0])).toEqual(['Do not claim it was remembered; offer to try again.']);
    expect(modelDirectiveSentences(BLOCKED[7])).toEqual(['The request can be made again: call web_research once more and the user will be asked again.']);
  });

  it('removes a directive the model copied into its reply, and nothing else', () => {
    const reply = 'You declined the card, so nothing was saved. Do not claim it was remembered and do not retry it unless they ask again.\n\nAnything else?';
    const r = withoutEchoedToolDirectives(reply, [BLOCKED[1]]);
    expect(r.removed).toHaveLength(1);
    expect(r.text).toBe('You declined the card, so nothing was saved.\n\nAnything else?');
    const untouched = 'Saved. Do not forget your umbrella.';
    expect(withoutEchoedToolDirectives(untouched, [BLOCKED[1]])).toEqual({ text: untouched, removed: [] });
  });

  it('describeUnansweredTurn names the failed step without the model instructions', () => {
    const out = describeUnansweredTurn([{ tool: 'memory_remember', status: 'failed', result: { content: [{ text: BLOCKED[0] }], isError: true } }], false);
    expect(out).not.toMatch(MODEL_DIRECTIVE);
    expect(out).toMatch(/memory remember\) failed: You did not respond to the memory approval in time\./);
  });
});
