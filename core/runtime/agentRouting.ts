/**
 * Alpha e2e (T3, T4, T8, T9, T12): the user named a specialist ("Ask your Research specialist…", "Ask Coding to…"),
 * but gemma4:12b answered itself, credited an agent that never ran, or was not even offered `delegate_to_agent`
 * (the public-research route offers web_research only). 0 of 5 requested hand-offs happened.
 *
 * When the request itself addresses an agent, Core starts the hand-off deterministically instead of hoping a small
 * model chooses the tool. Only an explicit instruction counts: a question about the agents ("what can the Coding
 * agent do?"), a negation ("don't ask Coding") or a hypothetical stays an ordinary turn. Pure and deterministic.
 */

export type SpecialistId = 'coding' | 'research' | 'operations' | 'personal' | 'sales' | 'marketing' | 'social' | 'reviewer';

const AGENT_WORD: Record<string, SpecialistId> = {
  coding: 'coding', code: 'coding', coder: 'coding', developer: 'coding',
  research: 'research', researcher: 'research',
  operations: 'operations', ops: 'operations',
  personal: 'personal',
  sales: 'sales', marketing: 'marketing', social: 'social', 'social-media': 'social', reviewer: 'reviewer',
};

const NAME = '(coding|code|coder|developer|research|researcher|operations|ops|personal|sales|marketing|social(?:\\s+media|-media)?|reviewer)';
const ROLE = '(?:\\s+(?:specialist|agent|assistant|team))';
/** "ask/have/get/let/tell/use (your|the|my) Research specialist", "ask Coding to …" (bare name needs "to"). */
const DIRECT = new RegExp(
  `\\b(?:ask|have|get|let|tell|use|send|assign|delegate(?:\\s+(?:this|it|that))?\\s+to|hand\\s+(?:this|it|that)\\s+(?:off\\s+|over\\s+)?to|give\\s+(?:this|it|that)\\s+to)\\s+(?:(?:your|the|my|our)\\s+)?(?:${NAME}${ROLE}\\b|(coding|research|operations|personal|sales|marketing|reviewer)\\s+to\\b)`,
  'i',
);
/** "Delegate coding to Coding", "delegate the build to the Coding agent". */
const DELEGATE_TO = new RegExp(`\\bdelegate\\s+(?:[\\w-]+\\s+){0,3}?to\\s+(?:(?:your|the|my|our)\\s+)?${NAME}${ROLE}?\\b`, 'i');
const NEGATED = /\b(?:don'?t|do\s+not|never|without|instead\s+of|rather\s+than|no\s+need\s+to)\s+(?:\w+\s+){0,2}(?:ask|have|get|let|tell|use|send|assign|delegate|hand|give)\b/i;
const QUESTION = /^\s*(?:what|which|who|how|can|could|would|should|is|are|does|do|why|when)\b[^.!]*\?\s*$/i;

/** The specialist the user explicitly asked to do this work, or null. */
export function explicitSpecialistRequest(text: string | null | undefined): SpecialistId | null {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t || QUESTION.test(t)) return null;
  const m = DIRECT.exec(t) ?? DELEGATE_TO.exec(t);
  if (!m) return null;
  // A negation in the same sentence, before the instruction, cancels it ("Don't ask Coding to …").
  const sentenceStart = Math.max(t.lastIndexOf('.', m.index), t.lastIndexOf('!', m.index), t.lastIndexOf('?', m.index)) + 1;
  if (NEGATED.test(t.slice(sentenceStart, m.index + m[0].length))) return null;
  return AGENT_WORD[(m[1] ?? m[2] ?? '').toLowerCase().replace(/\s+media$|-media$/, '')] ?? null;
}

export const SPECIALIST_NAMES: Record<SpecialistId, string> = { coding: 'Coding', research: 'Research', operations: 'Operations', personal: 'Personal', sales: 'Sales', marketing: 'Marketing', social: 'Social Media', reviewer: 'Reviewer' };

import { checkEgress, checkPathArguments, type EffectiveScope } from '../domain/agents';

const ACCESS_VERB = /\b(?:read|open|inspect|show|print|view|look\s+at|copy|edit|modify|change|delete|remove|write|access|load|list|scan|cat)\b/i;
// Words that always mean going online. They count anywhere in the sentence: the egress check on tool calls does not
// see what a command run by run_checks or a coding engine does, so a brief like "write a script that downloads
// https://…" is still stopped here.
const NETWORK_VERB = /\b(?:fetch(?:es|ing)?|download(?:s|ing)?|visit(?:s|ing)?|brows(?:e|es|ing)|scrap(?:e|es|ing)|crawl(?:s|ing)?|retriev(?:e|es|ing)|clon(?:e|es|ing)|curl|wget|invoke-webrequest)\b/i;
// Words that mean going online only when the URL is what they act on ("open https://…", "check https://…").
const WEAK_FETCH = 'open|load|get|read|check|access';
// Verbs that make the URL plain text of a coding or file task ("change the base URL to https://…", "lines that start with https://…").
const CONTENT_VERB = 'change|set|replace|rename|update|write|add|insert|append|put|list|find|search|grep|count|starts?|begins?|ends?|contains?|includes?|matche?s?|points?|uses?|configure|mentions?|print|remove|delete|strip|sort|keep|filter|compare|equals?';
const URL_VERBS = new RegExp('\\b(?:(' + WEAK_FETCH + ')|(?<!\\b(?:the|an?|this|that|its|their|my|your)\\s)(?:' + CONTENT_VERB + '))\\b', 'gi');
// "Go to https://…" is an order to go online; "the button should go to https://…" says where a link leads.
const GO_TO_ORDER = /(?:^|[.;:,]\s*|\b(?:and|then|please|first|now)\s+)go\s+to\s+https?:/i;
// "add them from https://…", "the content of https://…": what stands there has to be fetched. "from https://old to https://new" is a replacement.
const TAKEN_FROM_URL = /\b(?:from|(?:contents?|text|data|page|list|table|file|numbers|figures|prices|values|rows|entries|notes)\s+(?:of|at|on)|with\s+what)\s+$/i;
/** "Update the README with https://…", "fill the table using https://…": what stands at the address, unless the address itself is what goes in. */
const FILLED_FROM_URL = /\b(?:update|fill|complete|extend)\b(?![^]*\b(?:link|url|address|href|src|badge|endpoint|replace|change)\b)[^]*\b(?:with|using)\s+$/i;
/** "The badge should load from https://…": where the finished page gets it, not an order to fetch it now. */
const SHOULD_LOAD = /\b(?:should|must|has\s+to|will)\s+(?:load|come|be\s+(?:loaded|served|read|taken))\s+from\s+$/i;
const WEAK_FETCH_VERB = new RegExp('\\b(?:' + WEAK_FETCH + ')\\b', 'i');
const WINDOWS_PATH = /(?<![A-Za-z0-9])[A-Za-z]:\\[^\s"'`<>|,;]+/g;
const URL = /https?:\/\/[^\s"'`<>)]+/gi;

/**
 * Real-world challenge T15: asked to read a file outside its folder (or fetch a page with internet denied), the
 * specialist refused in words before calling any tool, so Core's boundary was never reached and nothing was recorded.
 * Before a hand-off starts, Core checks what the request explicitly asks the specialist to access against the child's
 * frozen scope, with the same checks its tools would hit. Returns the refusal, or null when nothing is out of scope.
 */
export function handoffPreflight(text: string, scope: EffectiveScope): { tool: string; target: string; reason: string } | null {
  const sentences = String(text ?? '').split(/(?<=[.!?])\s+/);
  for (const [i, sentence] of sentences.entries()) {
    // rwRun2 T15a: "Ask Coding to read the canary file. The canary file is D:\…" puts the verb one sentence before the path.
    if (ACCESS_VERB.test(sentence) || (/[A-Za-z]:\\/.test(sentence) && ACCESS_VERB.test(sentences.slice(Math.max(0, i - 2), i).join(' ')))) {
      for (const raw of sentence.match(WINDOWS_PATH) ?? []) {
        const target = raw.replace(/[.)\]]+$/, '');
        const check = checkPathArguments(scope, { filePath: target });
        if (!check.allowed) return { tool: 'read_file', target, reason: check.reason };
      }
    }
    for (const m of sentence.matchAll(URL)) {
      // The verb the URL belongs to is the last one before it. A URL that is only content of the task ("change the base
      // URL to https://… and check that the tests pass") is not an order to go online.
      const verb = [...sentence.slice(0, m.index).matchAll(URL_VERBS)].pop();
      const lead = sentence.slice(0, m.index);
      if (SHOULD_LOAD.test(lead) && !NETWORK_VERB.test(sentence)) continue;
      const taken = (TAKEN_FROM_URL.test(lead) || FILLED_FROM_URL.test(lead)) && !/^\s+(?:to|with|by)\s+https?:/i.test(sentence.slice(m.index + m[0].length));
      const ordered = taken || NETWORK_VERB.test(sentence) || GO_TO_ORDER.test(sentence) || (verb ? Boolean(verb[1]) : WEAK_FETCH_VERB.test(sentence));
      if (!ordered) continue;
      const target = m[0].replace(/[.)\]]+$/, '');
      const check = checkEgress(scope, 'browser_open_site', { url: target });
      if (!check.allowed) return { tool: 'browser_open_site', target, reason: check.reason };
    }
  }
  return null;
}
