/**
 * Every chat tool Pandesh registers natively must be classified on purpose: read (Plan Only may run it) or mutating
 * (it needs the mode's approval). `classifyChatToolCall` fails closed (an unknown tool is a mutation), so a new read-only
 * tool that nobody classified silently costs a card in Plan Only. This test makes the choice explicit: a tool that is in
 * neither list below fails here, and a tool can never be in both.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_BOOKKEEPING_TOOLS, CHAT_READ_TOOLS, classifyChatToolCall } from '../domain/permissionModes';

/** Native tools that change something (a file, a record, a setting, a message, a process) or whose reach is wider than a lookup. */
const MUTATING_NATIVE_TOOLS: readonly string[] = [
  'add_task', 'advance_wish', 'build_wish_deliverable', 'cancel_scheduled_task', 'cast_spell', 'commit_alternative',
  'command_stop', 'command_input', 'finish_check', 'connect_apps', 'copy_file', 'create_commitment', 'create_note', 'create_personal_app', 'create_project', 'create_reminder', 'create_wish_goal',
  'gmail_save_attachment', 'delegate_to_agent', 'delegate_to_coding_agent', 'delete_file', 'dev_stories_dispatch', 'dev_stories_plan', 'dev_stories_stop_all', 'dev_story_approve_review',
  'dev_story_reassign', 'dev_story_retry', 'dismiss_reminder', 'forge_spell', 'move_file', 'open_app', 'open_local_file', 'practice_account', 'preview_alternatives',
  'preview_spell', 'print_test_page', 'print_file', 'propose_skill', 'prove_figures', 'record_decision', 'record_wish_money', 'rollback_alternative', 'run_checks',
  'schedule_task', 'send_to_phone', 'set_voice_engine', 'undo_last_change', 'update_commitment', 'update_task', 'update_wish_goal', 'wish_order',
  'wish_owner_decision', 'write_file',
];

/** Native tool names as the engine and its own modules define them (name + label/description). */
function registeredNativeTools(): string[] {
  const src = ['piAgentEngine.ts', 'skillTurn.ts', 'longCommand.ts', 'finishChecks.ts', 'chatSearch.ts', 'findAnywhere.ts', 'moneyTool.ts', 'practiceAccountTool.ts', 'routeTool.ts'].map((f) => fs.readFileSync(path.join(__dirname, '..', 'runtime', f), 'utf8')).join('\n');
  const names = new Set<string>();
  const re = /\n\s*name: '([a-z][a-z0-9_]*)',\s*(?:label: [^\n]*\n\s*)?description:/g;
  for (let m = re.exec(src); m; m = re.exec(src)) names.add(m[1]);
  return [...names].sort();
}

describe('chat tool classification (Plan Only read vs mutating)', () => {
  const registered = registeredNativeTools();

  it('finds the native tool definitions (guards the extraction itself)', () => {
    expect(registered.length).toBeGreaterThan(80);
    expect(registered).toContain('read_file');
    expect(registered).toContain('write_file');
  });

  it('classifies every registered native tool explicitly as read or mutating', () => {
    const explicitRead = new Set([...CHAT_READ_TOOLS, ...CHAT_BOOKKEEPING_TOOLS]);
    const explicitMutating = new Set(MUTATING_NATIVE_TOOLS);
    const unclassified = registered.filter((n) => !explicitRead.has(n) && !explicitMutating.has(n));
    expect(unclassified, `classify these tools in permissionModes.ts (CHAT_READ_TOOLS) or in MUTATING_NATIVE_TOOLS here: ${unclassified.join(', ')}`).toEqual([]);
  });

  it('never lists one tool as both read and mutating', () => {
    const both = MUTATING_NATIVE_TOOLS.filter((n) => CHAT_READ_TOOLS.has(n) || CHAT_BOOKKEEPING_TOOLS.has(n));
    expect(both).toEqual([]);
  });

  it('classifyChatToolCall agrees with the explicit lists', () => {
    for (const n of registered) {
      if (n === 'run_checks') continue; // read or mutating by its command
      const expected = MUTATING_NATIVE_TOOLS.includes(n) ? 'mutating' : 'read';
      expect(classifyChatToolCall(n, {}, new Set(), null), n).toBe(expected);
    }
  });

  it('read-classified names are real tools or known bridge/legacy names, so the set does not drift', () => {
    const stale = [...CHAT_READ_TOOLS].filter((n) => !registered.includes(n));
    // Bridge tools (connectors) are read-classified by the registry itself; none of those belong in this native list.
    expect(stale, `names in CHAT_READ_TOOLS that are not native tools: ${stale.join(', ')}`).toEqual([]);
  });
});
