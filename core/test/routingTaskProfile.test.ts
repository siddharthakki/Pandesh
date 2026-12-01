import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { estimateTaskProfile, LARGE_CONTEXT_TOKENS } from '../runtime/routing/taskProfile';

const promptsFile = path.resolve(__dirname, '../../scripts/routing-qualification/prompts.json');
const qual = JSON.parse(fs.readFileSync(promptsFile, 'utf8')) as { prompts: Array<{ id: string; class: string; complexity: string; text: string }> };
const SANDBOX = 'D:\\PandeshP0Dev\\routing-qual\\run-x';
// Memory-save is decided by piAgentEngine.isMemorySaveIntent in production; the two memory prompts set it the same way here.
const memorySave = (t: string) => /^(?:remember that|forget that|note\s*:)/i.test(t); // MEMORY_SAVE_LEAD includes "note"

describe('task profile (Build 242)', () => {
  it('classifies every qualification prompt as the prompt set declares it', () => {
    const wrong: string[] = [];
    for (const p of qual.prompts) {
      const text = p.text.replace(/\{SANDBOX\}/g, SANDBOX);
      const got = estimateTaskProfile({ text, mode: 'baat_kar', memorySave: memorySave(text) });
      if (got.taskClass !== p.class || got.complexity !== p.complexity) wrong.push(`${p.id}: expected ${p.class}/${p.complexity}, got ${got.taskClass}/${got.complexity} [${got.signals.join(' ')}]`);
    }
    expect(wrong).toEqual([]);
    expect(qual.prompts.length).toBe(30);
  });

  it('marks a mutation-mode request as complex build work and an image as needing sight', () => {
    expect(estimateTaskProfile({ text: 'tidy up the readme', mode: 'karke_dikha' })).toMatchObject({ taskClass: 'build', complexity: 'complex', needsTools: true });
    expect(estimateTaskProfile({ text: 'What is in this picture?', mode: 'baat_kar', hasImage: true }).needsVision).toBe(true);
    expect(estimateTaskProfile({ text: "what's on my screen right now", mode: 'baat_kar' }).needsVision).toBe(true);
  });

  it('raises complexity for a large request and never lowers it', () => {
    const big = estimateTaskProfile({ text: 'Summarise this.', mode: 'baat_kar', extraContextTokens: LARGE_CONTEXT_TOKENS + 1 });
    expect(big.complexity).toBe('standard');
    expect(big.signals).toContain('large_context');
    expect(big.contextTokens).toBeGreaterThan(LARGE_CONTEXT_TOKENS);
  });

  it('records signal labels only, never the request text', () => {
    const secret = 'Remind me tomorrow at 9 to call Dr Zebulon about the invoice 4711';
    const p = estimateTaskProfile({ text: secret, mode: 'baat_kar' });
    expect(JSON.stringify(p)).not.toMatch(/Zebulon|4711|invoice/);
  });
});
