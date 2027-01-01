/** 1 January 2027, from the records of one person's week: what made answers wait although the model itself was quick. */
import { afterEach, describe, expect, it } from 'vitest';
import { briefingTools } from '../runtime/chatToolSelection';
import { windowNeeded } from '../runtime/contextBudget';
import { CHAT_NUM_CTX_STEPS } from '../runtime/ollamaChatControls';
import { DEFAULT_KKD_KEEP_ALIVE, PICKED_MODEL_KEEP_ALIVE, keepAliveFor, notePickedModel } from '../runtime/ollamaResidency';

const before = process.env.KARKEDIKHA_OLLAMA_KEEP_ALIVE;
afterEach(() => { notePickedModel(null); if (before === undefined) delete process.env.KARKEDIKHA_OLLAMA_KEEP_ALIVE; else process.env.KARKEDIKHA_OLLAMA_KEEP_ALIVE = before; });

describe('the picked model stays over a break', () => {
  it('only the picked one, and a time set by hand wins', () => {
    delete process.env.KARKEDIKHA_OLLAMA_KEEP_ALIVE;
    expect(keepAliveFor('gemma:26b')).toBe(DEFAULT_KKD_KEEP_ALIVE);
    notePickedModel('gemma:26b');
    expect(keepAliveFor('gemma:26b')).toBe(PICKED_MODEL_KEEP_ALIVE);
    expect(keepAliveFor('other:8b')).toBe(DEFAULT_KKD_KEEP_ALIVE);
    expect(keepAliveFor(undefined)).toBe(DEFAULT_KKD_KEEP_ALIVE);
    process.env.KARKEDIKHA_OLLAMA_KEEP_ALIVE = '10m';
    expect(keepAliveFor('gemma:26b')).toBe('10m');
  });
});

describe('a prompt a little too long for the usual window', () => {
  const step = (tokens: number) => CHAT_NUM_CTX_STEPS.find((s) => s >= windowNeeded(tokens));
  it('takes the next step and not twice the memory', () => {
    expect(step(20_000)).toBe(32_768);
    expect(step(29_784)).toBe(40_960);
    expect(step(33_378)).toBe(40_960);
    expect(step(40_000)).toBe(49_152);
    expect(step(50_000)).toBe(65_536);
  });
  it('grows from one step to the next', () => expect([...CHAT_NUM_CTX_STEPS].sort((a, b) => a - b)).toEqual([...CHAT_NUM_CTX_STEPS]));
});

describe('a scheduled briefing', () => {
  const names = ['get_briefing_data', 'activity_report', 'calendar_list_events', 'calendar_create_event', 'port_list_services', 'port_stop_service', 'gmail_search', 'memory_recall', 'memory_forget', 'read_file', 'delete_file', 'schedule_task', 'system_kill_process', 'operate_send', 'web_research', 'request_tools', 'create_note'];
  const groups = [{ group: 'calendar' }, { group: 'briefing' }];
  it('keeps what looks something up and the way to ask for more', () => {
    expect([...briefingTools(names, groups, true)!]).toEqual(['get_briefing_data', 'activity_report', 'calendar_list_events', 'port_list_services', 'gmail_search', 'memory_recall', 'read_file', 'web_research', 'request_tools']);
  });
  it('leaves every other turn alone', () => {
    expect(briefingTools(names, groups, false)).toBeNull();
    expect(briefingTools(names, [{ group: 'calendar' }], true)).toBeNull();
  });
});
