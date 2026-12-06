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

describe('Build 275: OpenCode workers share the model Pandesh keeps loaded', () => {
  const dir = path.join(__dirname, '..', '..', 'scripts', 'kandev');
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'opencode-worker.json'), 'utf8'));
  const recipes = JSON.parse(fs.readFileSync(path.join(dir, 'worker-models.json'), 'utf8')).ollama;

  it('the default worker model is a tag of the approved primary model at Pandesh\'s own 32k context; Qwen stays available', async () => {
    const { AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL } = await import('../shared/approvedModels');
    const tag = String(config.model).replace(/^ollama\//, '');
    expect(config.small_model).toBe(config.model);
    expect(recipes[tag]).toEqual({ from: AUTO_PRIMARY_MODEL, num_ctx: 32768 });
    expect(config.provider.ollama.models[tag].limit.context).toBe(32768);
    expect(Object.keys(config.provider.ollama.models)).toContain(AUTO_RETAINED_MODEL);
  });

  it('creates the tag only when Ollama lacks it, from the local model, and never for other agents', async () => {
    process.env.KARKEDIKHA_KANDEV_SCRIPTS = dir;
    const { ensureLocalWorkerModel } = await import('../runtime/kandev/devStories');
    const tag = String(config.model).replace(/^ollama\//, '');
    const calls: Array<{ url: string; body?: unknown }> = [];
    const fake = (present: boolean) => (async (url: string, init?: { body?: string }) => {
      calls.push({ url, ...(init?.body ? { body: JSON.parse(init.body) } : {}) });
      return { ok: true, status: 200, json: async () => ({ models: present ? [{ name: tag }] : [{ name: 'other:1b' }] }) };
    }) as unknown as typeof fetch;
    expect((await ensureLocalWorkerModel({ agent: 'opencode' }, fake(true))).action).toBe('present');
    expect(calls.map(c => c.url)).toEqual(['http://127.0.0.1:11434/api/tags']);
    calls.length = 0;
    expect((await ensureLocalWorkerModel({ agent: 'opencode' }, fake(false))).action).toBe('created');
    expect(calls[1]).toEqual({ url: 'http://127.0.0.1:11434/api/create', body: { model: tag, from: recipes[tag].from, parameters: { num_ctx: 32768 }, stream: false } });
    calls.length = 0;
    expect((await ensureLocalWorkerModel({ agent: 'claude' }, fake(false))).action).toBe('not_local');
    expect((await ensureLocalWorkerModel({ agent: 'opencode', model: 'ollama/unknown:7b' }, fake(false))).action).toBe('no_recipe');
    expect(calls.filter(c => c.url.endsWith('/api/create'))).toHaveLength(0);
  });
});

describe('Build 276: the approval card says where the work really runs', () => {
  it('a local OpenCode is "this PC" with its model, never "an external cloud provider"; cloud agents still name their provider', async () => {
    process.env.KARKEDIKHA_KANDEV_SCRIPTS = path.join(__dirname, '..', '..', 'scripts', 'kandev');
    const { providerOf } = await import('../runtime/kandev/pandaBridge');
    const local = providerOf('opencode', null);
    expect(local.local).toBe(true);
    expect(local.label).toMatch(/^this PC \(OpenCode runs on your local model "gemma4:26b-a4b-ud-q4kxl-ctx32k"\)$/);
    expect(local.label).not.toMatch(/cloud/i);
    expect(providerOf('opencode', 'openrouter/some-model')).toMatchObject({ local: false });
    expect(providerOf('claude', null)).toEqual({ label: expect.stringMatching(/^Anthropic/), local: false });
  });
});

describe('Build 277: an inspection never stops to ask for a folder listing', () => {
  it('allows read-only listing commands, and anything else still asks', () => {
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'kandev', 'opencode-worker.json'), 'utf8'));
    for (const cmd of ['ls', 'ls *', 'dir', 'dir *', 'Get-ChildItem*', 'pwd']) expect(config.permission.bash[cmd]).toBe('allow');
    expect(config.permission.bash['*']).toBe('ask');
    expect(config.permission.webfetch).toBe('ask');
  });
});
