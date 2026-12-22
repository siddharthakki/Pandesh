/** The steps of a learned skill as turn guidance: what to do in what order, and which read-back to re-run after each step. No imports from the skill service (it imports this). */
import * as fs from 'node:fs';
import * as path from 'node:path';

interface GuidanceWorkflow { schema?: number; provenance?: { origin?: string }; counters?: { learned?: number }; steps?: Array<{ tool: string; params?: Array<{ name: string }>; checks?: string[]; effect?: string; consequential?: boolean }> }

/** The procedure without the look-ups that only confirmed it at the end (Core re-checks every change itself). */
export function procedureSteps<T extends { effect?: string; consequential?: boolean }>(steps: readonly T[]): T[] {
  const changes = (s: T) => Boolean(s.consequential) || (s.effect !== undefined && s.effect !== 'read');
  let last = -1;
  steps.forEach((s, i) => { if (changes(s)) last = i; });
  return last >= 0 ? steps.slice(0, last + 1) : [...steps];
}

export function workflowGuidanceFrom(skillDir: string, id: string): string | null {
  let w: GuidanceWorkflow;
  try { w = JSON.parse(fs.readFileSync(path.join(skillDir, 'workflow.json'), 'utf8')) as GuidanceWorkflow; } catch { return null; }
  if (!w || w.schema !== 1 || !Array.isArray(w.steps) || !w.steps.length) return null;
  // A lesson says its steps in words (SKILL.md, already in the guidance); its tool list only serves the ledger.
  if (w.provenance?.origin === 'practice' || w.provenance?.origin === 'recovery') return null;
  // Build 324 acceptance (skill on/off comparison): "re-check" lines made the model re-read and re-list what Core already
  // verifies after every change, so a guided turn cost MORE model calls than an unguided one. Core's checks are named once.
  const steps = procedureSteps(w.steps);
  const lines = steps.map((s, i) => `${i + 1}. ${s.tool}${s.params?.length ? ` (${s.params.map((p) => p.name).join(', ')})` : ''}`);
  const checks = [...new Set(steps.flatMap((s) => s.checks ?? []))];
  return `Learned steps for "${id}" (worked ${w.counters?.learned ?? 1}x; take names and values from the new request; a step that changes something still asks first):\n${lines.join('\n')}\nFollow the learned procedure directly. Pandesh checks each change itself${checks.length ? ` (${checks.slice(0, 6).join(', ')})` : ''}: do not repeat a check that Pandesh already passed. Check more yourself when evidence is missing, a check failed, the task needs the content to be right (not only present), or a result differs from what you expected.`;
}
