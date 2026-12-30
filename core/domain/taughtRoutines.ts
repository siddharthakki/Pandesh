/**
 * Taught routines: "when I say weekly report for X, read X.csv and write ...". The model stores one (memory_remember,
 * memoryType 'procedural', scope user, subject = the trigger phrase with the variable part written as X, value = the
 * steps). This file finds the ones a later request triggers and states them in the turn, so reuse in a new chat does not
 * depend on the model remembering to call memory_recall. Deterministic and cheap: no model, no extra call, nothing for
 * a request that matches no routine. It reads memory the person already approved; it writes nothing.
 */
import type { CoreDatabase } from '../db/connection';
import { recallMemories } from './memory';

const MAX_ROUTINES = 3;
const MAX_STEPS_CHARS = 1_500;
const PLACEHOLDER = /^(?:[a-z]|x|y|z|n|name|thing|item|file|folder|topic|\{[^}]*\}|<[^>]*>|\[[^\]]*\])$/i;
const words = (s: string): string[] => s.toLowerCase().replace(/[{}<>\[\]"'`]/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The fixed words of a trigger phrase and whether it has a variable part. */
export function triggerShape(subject: string): { fixed: string[]; variable: boolean } {
  const raw = subject.replace(/^(?:when i say|if i say|whenever i say|on)\s+/i, '').trim();
  // PLACEHOLDER allows {...}, <...> and [...] with spaces inside ("weekly report for {client name}"); mask such a span
  // before splitting so its words do not become fixed words that no later request can contain.
  const masked = raw.replace(/\{[^}]*\}|<[^>]*>|\[[^\]]*\]/g, ' x ');
  const parts = masked.split(/\s+/).filter(Boolean);
  const fixed: string[] = [];
  let variable = false;
  for (const p of parts) {
    if (PLACEHOLDER.test(p.replace(/[.,:;!?]+$/g, ''))) variable = true;
    else fixed.push(...words(p));
  }
  return { fixed, variable };
}

/** True when the request is the trigger phrase (all its fixed words, in order) plus, if it has a variable part, something more. */
export function requestTriggers(subject: string, request: string): boolean {
  const { fixed, variable } = triggerShape(subject);
  if (fixed.length < 2) return false; // one common word is not a trigger
  const req = words(request);
  let at = 0;
  for (const w of fixed) { const i = req.indexOf(w, at); if (i < 0) return false; at = i + 1; }
  return !variable || req.length > fixed.length;
}

export function taughtRoutinesFact(db: CoreDatabase, request: string): string | null {
  const text = String(request ?? '').trim();
  if (!text || text.length > 600) return null;
  let entries;
  try { entries = recallMemories(db, { scopeType: 'user', limit: 50 }).entries; } catch { return null; }
  const hits = entries
    .filter((e) => e.kind === 'durable_fact' && e.memory.memoryType === 'procedural' && requestTriggers(e.memory.subject, text))
    .slice(0, MAX_ROUTINES);
  if (!hits.length) return null;
  const lines = hits.map((e) => `- "${e.memory.subject}": ${String(e.memory.displayValue).slice(0, MAX_STEPS_CHARS)}`);
  return `ROUTINES THE USER TAUGHT YOU that this request triggers (stored in memory; follow the steps for the part they named instead of asking again, and still do only what the steps and the request cover):\n${lines.join('\n')}`;
}

/**
 * Teaching a routine (owner decision 2026-12-11): when the person explicitly teaches one ("learn this: when I say "weekly
 * report for X": read ..., write ..."), Core itself builds the procedural-memory write; the model's tool-calling is not
 * relied on. The write still goes through memory_remember, so the person approves the exact card and nothing is stored
 * until they do. Deterministic and conservative: the trigger must be quoted, the message must say it is teaching
 * ("learn", "routine", "from now on" ...), and the steps must be a real instruction. Anything else returns null and stays
 * an ordinary request ("when I say stop, stop" teaches nothing).
 */
const TEACHING_TRIGGER = /\b(?:when|whenever|if)\s+i\s+say\s+(["“'`])([^"”'`\n]{4,80})["”'`]/i;
const TEACHING_WORD = /\b(?:learn|remember|routine|workflow|procedure|from\s+now\s+on|going\s+forward|teach|every\s+time)\b/i;
const ACTION_VERB = /\b(?:read|write|create|make|send|list|summari[sz]e|open|check|compute|calculate|sum|add|save|find|search|email|copy|move|run|fetch|pull|compile|generate|produce|update|append|count|export|collect|draft|build)\b/i;
const NOW_TAIL = /(?:^|[.!?]\s+)(?:please\s+)?(?:do|run|apply|try|start)\s+(?:it|this|that|the\s+routine)?\s*(?:now|first|once)\b[^]*$/i;
const LEARN_LEAD = /^(?:here\s+is|here'?s|this\s+is)\s+a\s+(?:routine|workflow|procedure)[^.:]*[.:]\s*/i;

export interface TaughtRoutine { trigger: string; steps: string }

export function extractTaughtRoutine(request: string): TaughtRoutine | null {
  const text = String(request ?? '').trim();
  if (text.length < 40 || text.length > 4_000) return null;
  const m = TEACHING_TRIGGER.exec(text);
  if (!m || !TEACHING_WORD.test(text)) return null;
  const trigger = m[2].trim().replace(/\s+/g, ' ');
  if (triggerShape(trigger).fixed.length < 2) return null;
  let steps = text.slice(m.index + m[0].length).replace(/^[\s:,\-–—]+/, '').replace(/^(?:then|you\s+(?:should|must)|do\s+the\s+following)[:,\s]+/i, '');
  steps = steps.replace(NOW_TAIL, '').replace(/\s*(?:please\s+)?(?:learn|remember)\s+(?:this|it)(?:\s+routine)?[.!]?\s*$/i, '').trim().replace(/[\s,;]+$/, '');
  steps = steps.replace(LEARN_LEAD, '').trim();
  if (steps.length < 25 || steps.length > 1_800 || !ACTION_VERB.test(steps)) return null;
  return { trigger, steps };
}
