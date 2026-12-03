/**
 * Build 252 (owner, 2026-12-02): a build answered with a stand-in goes to a stronger local model. Scratch: Gemma 26B wrote
 * a Rubik's cube page whose Scramble/Solve only changed a status line, called it a "visual simulation stub", and offered a
 * mission instead of a stronger model trying.
 */
import { describe, expect, it } from 'vitest';
import { builtStandIn } from '../runtime/turnOutcome';
import { LOOKUP_ONLY_TOOL } from '../runtime/piAgentEngine';

const isLookup = (t: string) => LOOKUP_ONLY_TOOL.test(t);
const wrote = { tool: 'write_file', status: 'completed', result: { content: [{ type: 'text', text: 'Wrote rubik_cube.html (5799 bytes)' }] } };

describe('Build 252: a build answered with a stand-in', () => {
  it('the production reply that admits a simulation stub counts as unfinished', () => {
    const reply = 'rubik_cube.html has been created, but the full interactive 3D logic was implemented as a visual simulation stub rather than a 54-sticker state engine.';
    expect(builtStandIn({ reply, calls: [wrote], isLookup })).toBe(true);
  });

  it('a finished build with an honest normal reply is not a stand-in', () => {
    expect(builtStandIn({ reply: 'Created rubik_cube.html with a cubie model; scramble and solve verified.', calls: [wrote], isLookup })).toBe(false);
  });

  it('nothing acted, or something outside the workspace changed: never (no side effect is repeated)', () => {
    expect(builtStandIn({ reply: 'a stub', calls: [{ tool: 'read_file', status: 'completed' }], isLookup })).toBe(false);
    expect(builtStandIn({ reply: 'a placeholder', calls: [wrote, { tool: 'gmail_send', status: 'completed' }], isLookup })).toBe(false);
    expect(builtStandIn({ reply: 'a placeholder', calls: [wrote, { tool: 'run_command', status: 'completed' }], isLookup })).toBe(false);
  });
});
