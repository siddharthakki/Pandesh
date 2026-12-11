import { describe, it, expect } from 'vitest';
import { selectRelevantTask, boundConversationContext, isExplicitResumeRequest, MAX_TURN_CHARS, LATEST_REQUEST_AUTHORITATIVE } from '../domain/conversationRelevance';

const gmail = { objective: 'Extract the contracts from my Gmail', status: 'partial' };

describe('selectRelevantTask', () => {
  it('does not offer an open task to an unrelated request', () => {
    for (const text of ['What is the weather in Paris?', 'Discover the connected PC devices', 'Print a test page on the Brother printer', 'What is the capital of France?']) {
      expect(selectRelevantTask([gmail], text)).toBeUndefined();
    }
  });
  it('resumes on a bare resume request or one naming the task', () => {
    for (const text of ['Continue', 'status?', 'Continue where you left off', 'What happened with the contract extraction?', 'any updates on the contracts']) {
      expect(selectRelevantTask([gmail], text)).toBe(gmail);
    }
  });
  it('does not hijack a resume request that is about something else', () => {
    expect(selectRelevantTask([gmail], 'Continue printing the quarterly report')).toBeUndefined();
  });
  it('ignores finished tasks', () => {
    expect(selectRelevantTask([{ ...gmail, status: 'satisfied' }], 'Continue')).toBeUndefined();
  });
  it('prefers the task with the most subject overlap', () => {
    const other = { objective: 'Plan the Berlin trip', status: 'in_progress' };
    expect(selectRelevantTask([other, gmail], 'how are the Gmail contracts going')).toBe(gmail);
  });
});

describe('boundConversationContext', () => {
  const turns = [
    { role: 'user', content: 'Extract contracts from Gmail' },
    { role: 'assistant', content: '| Contract Type | ... big table ...' },
    { role: 'user', content: 'weather in Paris?' },
    { role: 'assistant', content: 'Cloudy.' },
    { role: 'user', content: 'list devices' },
    { role: 'assistant', content: 'Printers: Brother.' },
  ];
  it('keeps the conversation whatever words the new message uses', () => {
    expect(boundConversationContext(turns, 'What is the capital of France?').turns.length).toBe(6);
    expect(boundConversationContext(turns, 'Continue').turns.length).toBe(6);
  });
  it('a short follow-up keeps the topic and the standing instructions (picnic, Hindi only)', () => {
    const picnic = [
      { role: 'user', content: 'I am planning a picnic. What should I consider about dry weather?' },
      { role: 'assistant', content: 'Shade, water, sunscreen.' },
      { role: 'user', content: 'Ab sirf Hindi mein batao.' },
      { role: 'assistant', content: 'छाया, पानी और सनस्क्रीन।' },
      { role: 'user', content: 'Assume rain happens. What would you do?' },
      { role: 'assistant', content: 'Bring a tarp and pick a sheltered spot.' },
    ];
    const b = boundConversationContext(picnic, 'I only have 15 minutes.');
    expect(b.turns).toEqual(picnic);
    expect(b.omitted).toBe(0);
  });
  it('shortens a long earlier answer to its opening and closing, never a user message or the latest answer', () => {
    const table = `| Contract Type | Party |\n${'| lease | landlord |\n'.repeat(400)}DECISION: renew the lease.`;
    const userLong = `Constraints: ${'local only, free, metered. '.repeat(100)}`;
    const latest = 'y'.repeat(3_000);
    const b = boundConversationContext([
      { role: 'user', content: userLong },
      { role: 'assistant', content: table },
      { role: 'user', content: 'weather?' },
      { role: 'assistant', content: latest },
    ], 'What is the capital of France?');
    expect(b.shortened).toBe(1);
    expect(b.turns[1].content.length).toBeLessThan(table.length / 2);
    expect(b.turns[1].content).toContain('| Contract Type |');
    expect(b.turns[1].content).toContain('DECISION: renew the lease.');
    expect(b.turns[0].content).toBe(userLong);
    expect(b.turns[3].content).toBe(latest);
  });
  it('the prompt rule separates this conversation from stored tasks', () => {
    expect(LATEST_REQUEST_AUTHORITATIVE).not.toMatch(/Earlier workflows are not active/);
    expect(LATEST_REQUEST_AUTHORITATIVE).toMatch(/earlier messages are this conversation/i);
    expect(LATEST_REQUEST_AUTHORITATIVE).toMatch(/Never repeat, summarize or re-deliver an earlier answer/);
  });
  it('caps each turn', () => {
    const b = boundConversationContext([{ role: 'assistant', content: 'x'.repeat(MAX_TURN_CHARS * 3) }], 'hello');
    expect(b.turns[0].content.length).toBeLessThan(MAX_TURN_CHARS + 60);
  });
  it('detects resume wording', () => {
    expect(isExplicitResumeRequest('Print a test page')).toBe(false);
    expect(isExplicitResumeRequest('resume')).toBe(true);
  });
});
