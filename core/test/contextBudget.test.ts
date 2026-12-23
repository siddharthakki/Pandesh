import { beforeEach, describe, expect, it } from 'vitest';
import {
  boundToolResultText, charsPerToken, contextExhausted, endsMidSentence, estimatePromptTokens,
  recordPromptCalibration, resetPromptCalibration, TOOL_RESULT_MODEL_CAP_CHARS,
} from '../runtime/contextBudget';
import { isResearchStubReply } from '../runtime/piAgentEngine';
import { formatTurnState, earlierMessagesNotShownFact } from '../runtime/turnState';

describe('context budget', () => {
  beforeEach(() => resetPromptCalibration());

  it('calibrates chars per token from real telemetry (the 2026-11-28 prompt: 101K chars = 32,414 tokens)', () => {
    expect(estimatePromptTokens(101_000, 'm')).toBeGreaterThan(30_000); // default 3.0, not 4
    recordPromptCalibration('m', 101_000, 32_414);
    expect(charsPerToken('m')).toBeCloseTo(3.116, 2);
    expect(estimatePromptTokens(101_000, 'm')).toBeGreaterThanOrEqual(32_000);
    expect(charsPerToken('other')).toBe(3);
  });

  it('ignores tiny or implausible measurements', () => {
    recordPromptCalibration('m', 500, 400);
    expect(charsPerToken('m')).toBe(3);
  });

  it('bounds a big tool result, says it is partial, and leaves small ones alone', () => {
    const small = 'x'.repeat(500);
    expect(boundToolResultText(small)).toEqual({ text: small, omitted: 0 });
    const big = 'a'.repeat(25_000);
    const b = boundToolResultText(big);
    expect(b.text.length).toBeLessThan(TOOL_RESULT_MODEL_CAP_CHARS + 600);
    expect(b.omitted).toBeGreaterThan(12_000);
    expect(b.text).toMatch(/NOT the complete result/);
  });

  it('recognises cut-off replies without a length rule', () => {
    for (const cut of ['The', 'Based on', 'The invoice total is:', '```json\n{"a":1}']) expect(endsMidSentence(cut), cut).toBe(true);
    for (const ok of ['Yes', 'No', '€250', 'Done.', 'Hello! How can I help?', 'The total is 250', 'Paris.', '42']) expect(endsMidSentence(ok), ok).toBe(false);
  });

  it('never accepts "The" as an answer, but accepts short complete ones', () => {
    expect(isResearchStubReply('The', false)).toBe(true);
    expect(isResearchStubReply('Yes', false)).toBe(false);
    expect(isResearchStubReply('€250', false)).toBe(false);
  });

  it('detects a call that used the whole window', () => {
    expect(contextExhausted(32_414, 1, 32_768)).toBe(true);
    expect(contextExhausted(14_000, 700, 32_768)).toBe(false);
  });
});

describe('earlierMessagesNotShownFact', () => {
  it('names the count, and is empty when nothing was left out', () => {
    expect(earlierMessagesNotShownFact(0)).toBe('');
    expect(earlierMessagesNotShownFact(1)).toMatch(/^1 earlier message of this conversation is not shown here/);
    expect(earlierMessagesNotShownFact(12)).toMatch(/^12 earlier messages of this conversation are not shown here/);
    expect(formatTurnState([earlierMessagesNotShownFact(3)])).toContain('3 earlier messages');
  });
});
