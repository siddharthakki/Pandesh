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
  const parts = raw.split(/\s+/).filter(Boolean);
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
