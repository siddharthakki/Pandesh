/**
 * One definition of "a tool that is Pandesh looking at itself or keeping its own records, not work on the person's world"
 * (Build 326, verification audit A4). Four hand-kept lists had drifted: the engine's lookup-only test, the receipt's
 * bookkeeping set, the mission runner's helper set and the skill learner's not-a-step set. A request for action answered
 * with `find_skill` plus advice was therefore "executed, not verified" instead of "advice instead of action".
 *
 * Deliberate differences that stay where they are (each is a different question, not drift):
 *  - missionRunner HELPER_TOOLS also holds memory_remember, propose_skill, hermes_list_skills and pc_capability_inventory:
 *    "never evidence for a mission step by themselves". A memory write is real work on the person's world, so it is NOT
 *    bookkeeping here (the receipt still treats it as an action to scope-check), but it proves nothing about a step.
 *  - piAgentEngine LOOKUP_ONLY_TOOL also holds the read-only tools that look at the person's world (read_file,
 *    list_directory, web_research, ...) and a name-suffix rule: "did anything act", not "is this about Pandesh itself".
 *  - skillLearning NOT_A_STEP = HELPER_TOOLS + the plan-record tools: neither is a step worth learning.
 */

/** Looks something up about Pandesh itself or computes; changes nothing and reads nothing of the person's. */
export const SELF_LOOKUP_TOOL_NAMES: readonly string[] = [
  'find_skill', 'read_skill', 'assess_skill_candidate', 'capability_explain', 'provider_readiness', 'recall_execution', 'recall_conversation',
  'get_system_info', 'calculate', 'resolve_time', 'memory_recall',
];

/** The model's own plan and task record. Never an action on the person's world. */
export const PLAN_RECORD_TOOL_NAMES: readonly string[] = [
  'update_plan', 'update_task_outcome', 'declare_execution_plan', 'execution_plan_status', 'todo_write', 'request_tools', 'mission_status',
];

const BOOKKEEPING = new Set<string>([...SELF_LOOKUP_TOOL_NAMES, ...PLAN_RECORD_TOOL_NAMES]);

/** True for a lookup or bookkeeping tool that is not real work (the shared predicate). */
export function isBookkeepingTool(toolName: string): boolean {
  return BOOKKEEPING.has(toolName);
}
