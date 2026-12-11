/**
 * Build 321: Gemma behind Google's OpenAI-compatible API puts its reasoning in `<thought> ... </thought>`. Live acceptance
 * on 2026-12-11 showed the whole block in the replies (L07, L10, L22). It is dropped like `<think>`.
 */
import { describe, expect, it } from 'vitest';
import { createReasoningFilter, stripReasoningMarkers } from '../runtime/reasoningMarkers';

describe('<thought> blocks are reasoning, not reply', () => {
  it('stripReasoningMarkers drops the block and keeps the answer', () => {
    expect(stripReasoningMarkers('<thought>The user wants X. I have no tool.</thought>Paris is the capital.').trim()).toBe('Paris is the capital.');
  });

  it('the streaming filter drops it even when the markers are split across chunks', () => {
    const f = createReasoningFilter();
    const out = ['<tho', 'ught>plan the ', 'reply</tho', 'ught>Done: ', 'saved.'].map((c) => f.push(c)).join('') + f.flush();
    expect(out.trim()).toBe('Done: saved.');
  });

  it('a reply with no markers is unchanged', () => {
    const f = createReasoningFilter();
    expect(f.push('Ulm has about 128,000 people.') + f.flush()).toBe('Ulm has about 128,000 people.');
  });
});
