/** The steps of a learned skill as turn guidance: what to do in what order, and which read-back to re-run after each step. No imports from the skill service (it imports this). */
import * as fs from 'node:fs';
import * as path from 'node:path';

interface GuidanceWorkflow { schema?: number; counters?: { learned?: number }; steps?: Array<{ tool: string; params?: Array<{ name: string }>; checks?: string[] }> }

export function workflowGuidanceFrom(skillDir: string, id: string): string | null {
  let w: GuidanceWorkflow;
  try { w = JSON.parse(fs.readFileSync(path.join(skillDir, 'workflow.json'), 'utf8')) as GuidanceWorkflow; } catch { return null; }
  if (!w || w.schema !== 1 || !Array.isArray(w.steps) || !w.steps.length) return null;
  const lines = w.steps.map((s, i) => `${i + 1}. ${s.tool}${s.params?.length ? ` (${s.params.map((p) => p.name).join(', ')})` : ''}${s.checks?.length ? ` — re-check: ${s.checks.join(', ')}` : ''}`);
  return `Learned steps for "${id}" (checked ${w.counters?.learned ?? 1}x; take names and values from the new request; a step that changes something still asks first):\n${lines.join('\n')}`;
}
