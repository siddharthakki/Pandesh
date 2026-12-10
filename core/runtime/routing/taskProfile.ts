/**
 * Task complexity estimation for measured routing (Build 242).
 *
 * Deterministic and cheap: it reuses the classifiers Core already runs on every turn (Rule J request kind, Rule K needs,
 * the tool groups the request points at, the stepwise-working detector, the sight detector) and reduces them to one
 * task class and a complexity bucket. No model is asked. The result is frozen with the model selection, so escalation
 * and the metrics read the same profile the router used.
 *
 * Classes match the qualification prompt set (`scripts/routing-qualification/prompts.json`); the test checks that every
 * qualification prompt is classified as declared, so the router and the measurements speak about the same tasks.
 */
import type { ResolvedMode } from '../../shared/wireTypes';
import type { TaskClass, TaskComplexity } from '../../shared/modelCapabilities';
import { asksToMakeSomething, classifyRequestKind, isChatTextRequest, needsStepwiseWorking, requestNeeds, withoutPastedData } from '../makeIntent';
import { groupsForText, isPlainKnowledgeQuestion } from '../chatToolSelection';
import { needsSight } from '../escalation';
import { AUTONOMOUS_MISSION_PROFILE } from '../missionLoop';

export interface TaskProfileInput {
  text: string;
  mode: ResolvedMode;
  profile?: string;
  hasImage?: boolean;
  hasWorkspace?: boolean;
  /** Tokens of attached/pasted material beyond the message itself (attachments, carried context), when known. */
  extraContextTokens?: number;
  /** `isMemorySaveIntent(text)`, computed by the caller (it lives in piAgentEngine). */
  memorySave?: boolean;
}

export interface TaskProfile {
  taskClass: TaskClass;
  complexity: TaskComplexity;
  needsTools: boolean;
  needsVision: boolean;
  /** Rough prompt need for the request itself: system prompt + tools are budgeted separately by the engine. */
  contextTokens: number;
  /** Which signals decided it, for the frozen evidence (labels only, never request text). */
  signals: string[];
}

/** Groups whose tools do one everyday thing in one call. */
const EVERYDAY_GROUPS = new Set(['reminders', 'scheduling', 'memory', 'weather']);
/** Groups that read the person's data or the PC and answer from it. */
const LOOKUP_GROUPS = new Set(['email', 'calendar', 'files_more', 'pc', 'web', 'browser', 'personal', 'models', 'household', 'printing', 'phone', 'documents', 'email_manage', 'email_write']);
/** Groups that make something that must exist outside the chat. */
const BUILD_GROUPS = new Set(['coding', 'workshop', 'images', 'dev_stories', 'projects']);
/** Groups that coordinate other work: always several steps. */
const ORCHESTRATION_GROUPS = new Set(['agents', 'bots', 'briefing', 'missions', 'plan', 'wish']);

/** A sentence-ish split that keeps "notes.txt" together; the same idea as makeIntent's requestClauses. */
function clauses(text: string): string[] {
  return withoutPastedData(text).split(/(?<=[.!?])\s+|\n+|;\s*|,?\s+(?:and\s+)?then\s+/i).map((c) => c.trim()).filter(Boolean);
}

/**
 * Groups `groupsForText` adds generously so the model is OFFERED the tools (a false positive costs a few schema tokens).
 * For classification they need their own word: "rain" in a poem is not a weather request, "printer paper" is not printing,
 * "my" is not a second-brain lookup.
 */
const GROUP_NEEDS_OWN_WORD: Record<string, RegExp> = {
  personal: /\b(?:second brain|personal overview|activity report|what (?:have|did) i (?:do|work))\b/i,
  weather: /\b(?:weather|forecast|temperature|wetter)\b/i,
  printing: /\b(?:print(?:er)?s?\s+(?:a|the|my|this|test)|printers?\b(?!\s+paper))/i,
  reminders: /\b(?:remind|reminders?|notes?\s*:|create a note|take a note)\b/i,
};
/** A how-to or explanation question: the answer is the reply, whatever it mentions. */
const HOW_TO = /^\s*(?:(?:so|and|ok(?:ay)?|hi|hey|please)[,\s]+)*(?:how\s+(?:do|can|should|would|could)\s+(?:i|we|you|one)\b|how\s+to\b|explain\b|what(?:'s| is) the difference\b|why\s+(?:do|does|is|are)\b)/i;
/** A self-contained word problem: several numbers and a question about the result. */
const WORD_PROBLEM = /\b(?:how (?:many|much|long|old)|when (?:does|do|will|did)|what time (?:does|will|did))\b[^?]*\?\s*$/i;
const READS_FIRST = /\b(?:read|check|look at|compare|list|find|open|go through)\b/i;

const LONG_REQUEST_WORDS = 400;
/** Above this, 32K-context models are out (system prompt + ~35 tool schemas take p50 13.5K tokens on their own). */
export const LARGE_CONTEXT_TOKENS = 12_000;
const FILE_PATH = /[a-z]:\\|\\\\|[\w-]+\.(?:txt|md|csv|json|html?|py|js|ts|pdf|docx?|xlsx?)\b/i;
const FILE_WRITE = /\b(?:write|save|create|make|export|put)\b[^.?!]{0,80}\b(?:file|folder|\.(?:txt|md|csv|json|html?|py|js|ts|pdf|docx?|xlsx?))\b|\binto\s+\S*[\\/]/i;
const CODE_ARTIFACT = /\b(?:html|css|javascript|python|script|program|app|web ?page|csv|spreadsheet|function)\b/i;
/** A source file named in a request made inside a workspace: code work. A PDF, note or document is not. */
const CODE_FILE = /\b[\w-]+\.(?:py|js|mjs|cjs|ts|tsx|jsx|html?|css|json|sh|ps1|java|go|rs|cs|cpp|c|h)\b/i;

export function estimateTaskProfile(input: TaskProfileInput): TaskProfile {
  const text = String(input.text ?? '');
  const signals: string[] = [];
  const kindOptions = { memorySave: Boolean(input.memorySave) };
  const groups = new Set([...groupsForText(text)].filter((g) => !GROUP_NEEDS_OWN_WORD[g] || GROUP_NEEDS_OWN_WORD[g].test(text)));
  const kind = classifyRequestKind(text, kindOptions);
  const needs = requestNeeds(text, kindOptions);
  const parts = clauses(text);
  const actionClauses = parts.filter((c) => classifyRequestKind(c, kindOptions) === 'action').length;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const contextTokens = Math.ceil(text.length / 4) + Math.max(0, input.extraContextTokens ?? 0);
  const needsVision = Boolean(input.hasImage) || needsSight(text);
  const makes = asksToMakeSomething(text);
  const writesFile = FILE_WRITE.test(text);
  const mentionsFile = FILE_PATH.test(text);
  if (groups.size) signals.push(`groups:${[...groups].sort().join('+')}`);
  signals.push(`kind:${kind}`);
  if (needs.length) signals.push(`needs:${needs.join('+')}`);
  if (actionClauses > 1) signals.push(`action_clauses:${actionClauses}`);
  if (needsVision) signals.push('vision');

  let taskClass: TaskClass;
  let complexity: TaskComplexity;
  const inGroups = (set: Set<string>) => [...groups].some((g) => set.has(g));
  const onlyIn = (set: Set<string>) => groups.size > 0 && [...groups].every((g) => set.has(g));

  if (input.mode === 'karke_dikha' || input.profile === AUTONOMOUS_MISSION_PROFILE) {
    taskClass = 'build'; complexity = 'complex'; signals.push('mode:mutation');
  } else if (needsStepwiseWorking(text) || ((text.match(/\d+(?:[.:,]\d+)?/g) ?? []).length >= 3 && WORD_PROBLEM.test(text))) {
    taskClass = 'reasoning'; complexity = 'standard'; signals.push('stepwise');
  } else if (kind === 'answer' && HOW_TO.test(text) && !mentionsFile) {
    taskClass = 'chat'; complexity = 'simple'; signals.push('how_to');
  } else if (inGroups(ORCHESTRATION_GROUPS)
    || (actionClauses > 1 && (makes || writesFile || needs.length > 0))
    || (parts.length > 1 && kind === 'action' && groups.size > 0)
    || (writesFile && READS_FIRST.test(text))) {
    taskClass = 'multi_step'; complexity = 'complex';
  } else if ((makes || writesFile) && (inGroups(BUILD_GROUPS) || CODE_ARTIFACT.test(text) || (input.hasWorkspace && CODE_FILE.test(text)))) {
    taskClass = 'build'; complexity = 'complex';
  } else if (needs.length > 0 || (groups.size > 0 && onlyIn(EVERYDAY_GROUPS)) || /\b(?:what time|time is it|calculate|convert)\b/i.test(text)) {
    taskClass = 'everyday_action'; complexity = 'simple';
  } else if ((makes || writesFile) && kind === 'action') {
    // Produces something outside the chat (a PDF, a file) without code: several tool steps and a read-back.
    taskClass = 'multi_step'; complexity = 'complex'; signals.push('makes_outside_chat');
  } else if (inGroups(LOOKUP_GROUPS) || mentionsFile) {
    taskClass = 'lookup'; complexity = 'standard';
  } else {
    taskClass = 'chat'; complexity = 'simple';
    if (isPlainKnowledgeQuestion(text)) signals.push('plain_knowledge');
    else if (isChatTextRequest(text)) signals.push('chat_text');
  }

  // Size raises the bar, never lowers it.
  if (words > LONG_REQUEST_WORDS || contextTokens > LARGE_CONTEXT_TOKENS) {
    signals.push(contextTokens > LARGE_CONTEXT_TOKENS ? 'large_context' : 'long_request');
    complexity = complexity === 'simple' ? 'standard' : 'complex';
  }
  const needsTools = taskClass !== 'chat' && taskClass !== 'reasoning';
  return { taskClass, complexity, needsTools, needsVision, contextTokens, signals };
}
