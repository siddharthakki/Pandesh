/**
 * Hand-kept tool-name lists must stay in step with the tools that really exist (tool audit 2026-12-16, "shared causes").
 * A name left in a list after its tool was renamed or removed protects nothing: the replay guard, the consequential
 * judgement, the claim check and the tool groups all match by name, and a typo fails silently.
 *
 * The native tools are defined inline in several runtime files (no single registry object), so the real set is read from
 * the source: every `name: '<tool_id>'` of a tool definition under core/ (tests excluded), plus the governed adapters'
 * own definitions. The consequential-vs-registry agreement is tested in toolReliabilityBatch326.test.ts.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ONCE_PER_TURN_TOOLS, RECONCILABLE_TOOLS } from '../runtime/replayGuard';
import { READ_TOOLS } from '../runtime/readTools';
import { CONSEQUENTIAL_PI_TOOLS, isConsequentialTool } from '../runtime/turnOutcome';
import { isBookkeepingTool, PLAN_RECORD_TOOL_NAMES, SELF_LOOKUP_TOOL_NAMES } from '../runtime/bookkeepingTools';
import { BASE_TOOLS, NATIVE_GROUP } from '../runtime/chatToolSelection';
import { HELPER_TOOLS } from '../runtime/missionRunner';
import { CATEGORIES } from '../runtime/actionClaims';
import { createN8nCapabilityAdapter } from '../runtime/n8nCapability';
import { createBotCapabilityAdapter } from '../runtime/bots/botCapability';
import { createOperatorCapabilityAdapter } from '../runtime/operatorCapability';
import { createComputerUseCapabilityAdapter } from '../runtime/computerUseCapability';

const CORE = path.resolve(__dirname, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'test' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.ts$/.test(entry.name) && !/\.d\.ts$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Every tool id a definition in core/ declares. */
function registeredToolNames(): Set<string> {
  const names = new Set<string>();
  for (const file of sourceFiles(CORE)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bname:\s*['"]([a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z]{3,})['"]/g)) names.add(m[1]);
    // Definitions generated from a list: `(['pdf_merge', 'pdf_annotate'] as const).map((toolName) => ({ name: toolName, ...`.
    for (const m of text.matchAll(/\(\[((?:\s*'[a-z0-9_]+',?)+)\s*\]\s+as const\)\.map\(\(toolName\)/g)) for (const n of m[1].matchAll(/'([a-z0-9_]+)'/g)) names.add(n[1]);
    // Evidence names Core adds to a turn's succeeded list itself (not tools the model calls): `succeeded.push('operate_save_file')`.
    for (const m of text.matchAll(/\bsucceeded\.push\('([a-z0-9_]+)'\)/g)) names.add(m[1]);
  }
  for (const adapter of [
    createN8nCapabilityAdapter(),
    createBotCapabilityAdapter({ db: null as never, dataDir: path.join(os.tmpdir(), 'pandesh-unused') }),
    createOperatorCapabilityAdapter({ driverBin: null, dataDir: path.join(os.tmpdir(), 'pandesh-unused') }),
    createComputerUseCapabilityAdapter({}),
  ]) for (const def of adapter.definitions()) names.add(def.name);
  return names;
}

/** Plain tool ids named by an anchored pattern: `^(?:a|b|c)$` and `^a$` (patterns and prefixes are not names). */
function exactNamesIn(pattern: RegExp): string[] {
  const out = new Set<string>();
  for (const m of pattern.source.matchAll(/\^\(\?:([^()]*)\)\$/g)) for (const part of m[1].split('|')) if (/^[a-z][a-z0-9_]*$/.test(part)) out.add(part);
  for (const m of pattern.source.matchAll(/\^([a-z][a-z0-9_]*)\$/g)) out.add(m[1]);
  return [...out];
}

/** The names that are tools for certain: their definition goes on with a label, a description or a connector tier (check names and events do not). */
function definedToolNames(): Set<string> {
  const names = new Set<string>();
  for (const file of sourceFiles(CORE)) for (const m of fs.readFileSync(file, 'utf8').matchAll(/\bname:\s*'([a-z][a-z0-9]*(?:_[a-z0-9]+)+)',\s*(?:label:\s*'[^']*',\s*)?(?:description|tier):/g)) names.add(m[1]);
  return names;
}

/**
 * Tools that change something, or may, although neither classifyEffect nor CONSEQUENTIAL_PI_TOOLS says so. A new tool goes here or into
 * READ_TOOLS; in doubt here. (Moving a browser is here too: a page can act on being opened.)
 */
const ALSO_CHANGES = new Set<string>([
  'bot_ask', 'browser_back', 'browser_click', 'browser_decline_cookies', 'browser_fill', 'browser_goto', 'browser_open_site', 'browser_scroll', 'browser_stop', 'navigate_to', 'open_in_my_browser', 'open_local_file',
  'desktop_act', 'operate_act', 'phone_act', 'operate_browser_act', 'operate_browser_open', 'operate_browser_search', 'operate_draw', 'operate_open_app', 'office_app_edit',
  'build_3d_model', 'build_scene', 'media_produce_video', 'workshop_edit', 'workshop_export', 'workshop_view', 'forge_spell', 'preview_alternatives', 'prove_figures', 'record_decision',
  'command_stop', 'command_input', 'finish_check', 'plugin_tools', 'disconnect_network_drive', 'pc_install_utility', 'ollama_delete_model', 'ollama_unload_model', 'set_voice_engine', 'household_allow_document_reading', 'run_check',
  'github_comment_on_issue', 'google_tasks_complete', 'google_tasks_create', 'whatsapp_send_message', 'whatsapp_draft_message', 'printer_prepare_job', 'printer_print_document',
  'hermes_invoke_skill', 'mission_start', 'mission_manage', 'dev_stories_stop_all', 'n8n_run_readonly_workflow', 'sandbox_export', 'sandbox_import', 'sandbox_write',
  'scout_research_repo', 'scout_run_all', 'scout_run_watch', 'wish_owner_decision', 'gmail_task_next_batch',
]);

describe('hand-kept tool-name lists name tools that exist', () => {
  const registered = registeredToolNames();
  const missing = (names: Iterable<string>) => [...names].filter((n) => !registered.has(n)).sort();

  it('finds the registry it compares against', () => {
    expect(registered.size).toBeGreaterThan(150);
    for (const known of ['write_file', 'create_reminder', 'gmail_send_draft', 'n8n_run_workflow', 'blender_run']) expect(registered.has(known), known).toBe(true);
  });

  it('ONCE_PER_TURN_TOOLS and RECONCILABLE_TOOLS (replayGuard)', () => {
    expect(missing(ONCE_PER_TURN_TOOLS)).toEqual([]);
    expect(missing(RECONCILABLE_TOOLS)).toEqual([]);
  });

  it('READ_TOOLS (readTools): real tools, none of them known to change something', () => {
    expect(missing(READ_TOOLS)).toEqual([]);
    expect([...READ_TOOLS].filter((n) => isConsequentialTool(n) || ALSO_CHANGES.has(n))).toEqual([]);
  });

  it('every tool is known to read or known to change something (a mission step may run again only after tools that read)', () => {
    const defined = [...definedToolNames()];
    expect(defined.length).toBeGreaterThan(150);
    expect(defined).toEqual(expect.arrayContaining(['write_file', 'operate_act', 'printer_print_document', 'google_tasks_complete', 'pc_install_utility'])); // every way a tool is defined is seen
    expect(defined.filter((n) => !READ_TOOLS.has(n) && !isBookkeepingTool(n) && !isConsequentialTool(n) && !ALSO_CHANGES.has(n)).sort()).toEqual([]);
    expect(missing(ALSO_CHANGES)).toEqual([]);
  });

  it('CONSEQUENTIAL_PI_TOOLS (turnOutcome)', () => {
    expect(missing(CONSEQUENTIAL_PI_TOOLS)).toEqual([]);
  });

  it('the bookkeeping lists and the mission helper list (bookkeepingTools, missionRunner)', () => {
    expect(missing(SELF_LOOKUP_TOOL_NAMES)).toEqual([]);
    // Names of plan-record tools of other agents that a model may call from habit. No Pandesh tool has them; they stay so such a
    // call counts as bookkeeping (verificationBatch326.test.ts relies on todo_write). Any other missing name is drift.
    const HABIT_NAMES = new Set(['todo_write', 'mission_status']);
    expect(missing(PLAN_RECORD_TOOL_NAMES).filter((n) => !HABIT_NAMES.has(n))).toEqual([]);
    expect(missing(HELPER_TOOLS).filter((n) => !HABIT_NAMES.has(n))).toEqual([]);
  });

  it('the chat tool groups: BASE_TOOLS and every NATIVE_GROUP key (chatToolSelection)', () => {
    expect(missing(BASE_TOOLS)).toEqual([]);
    expect(missing(Object.keys(NATIVE_GROUP))).toEqual([]);
  });

  it('the tools an action claim names exactly (actionClaims)', () => {
    const named = new Set<string>();
    for (const category of CATEGORIES) {
      for (const n of exactNamesIn(category.tools)) named.add(n);
      for (const alt of category.toolsFor ?? []) for (const n of exactNamesIn(alt.tools)) named.add(n);
    }
    // The shared send patterns are consts, not inline in a category.
    expect(named.size).toBeGreaterThan(30);
    expect(missing(named)).toEqual([]);
  });
});
