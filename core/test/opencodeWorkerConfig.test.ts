import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Build 274: why OpenCode workers were slow. Measured 2026-12-05 by capturing the request OpenCode sends to Ollama:
 * the system prompt was 70,176 characters, 61,730 of them the descriptions of 110 skills found in the owner's skill
 * folders (~/.claude/skills, ~/.agents/skills, ~/.config/opencode/skills). That made every first step a 22,340-token
 * prompt that the hybrid Qwen model cannot take from its cache (125 s standalone; 287 s and a Kandev "no output"
 * watchdog when the GPU was shared with Voice Studio). With the skill tool denied: 5,886 tokens, 19 s cold.
 */
describe('OpenCode worker configuration', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'kandev', 'opencode-worker.json'), 'utf8'));

  it('does not load the owner\'s skill library into every worker prompt', () => {
    expect(config.permission.skill).toBe('deny');
  });

  it('stays local and minimal: no plugins, no MCP servers, a loopback model', () => {
    expect(config.plugin).toEqual([]);
    expect(config.mcp).toEqual({});
    expect(config.model).toMatch(/^ollama\//);
    expect(config.provider.ollama.options.baseURL).toMatch(/^http:\/\/127\.0\.0\.1:/);
  });
});
