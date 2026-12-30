/**
 * Skills that Hermes on this PC marks as looked after by its agent, brought in as drafts.
 *
 * Hermes' folder is only read: nothing in it is created, changed, locked or run. What comes in is one skill the person names, as a
 * draft that says where it is from. It is offered to nobody until the person turns it on or an Academy exam shows that it helps.
 *
 *   - Which skills: Hermes keeps them apart itself (.usage.json, created_by "agent"). Its code calls that a sign that it looks after the
 *     skill, not proof that it wrote it, so the draft says no more than that either.
 *   - Tool names of Hermes become the Pandesh tool that does the same, or are taken out.
 *   - A line that tells the agent not to ask is left out, and the person is shown which. What is left goes through the scanner, and
 *     anything it blocks refuses the whole skill.
 *   - Nothing is cut off in silence: a skill that is too long is refused, with its length.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { draftsDir, proposeSkill } from './skillCatalog';
import { assessSkillText } from './skillCandidates';
import { MAX_SKILL_BODY_CHARS, tokens } from './skillRuntime';
import { skillsDir } from './skillService';
import { readWorkflowFile, WORKFLOW_FILE, WORKFLOW_SCHEMA, type SkillWorkflow } from './skillWorkflow';

/** Hermes' own data folder, or null when Hermes is not on this PC. */
export function hermesSkillsRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  const home = env.HERMES_HOME?.trim() || (env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'hermes') : '');
  const root = home ? path.join(home, 'skills') : '';
  try { return root && fs.statSync(root).isDirectory() ? root : null; } catch { return null; }
}

/** All that the mark in Hermes' records shows. */
export const HERMES_ORIGIN = 'Hermes marks it as looked after by its agent on this PC; who wrote it is not established';
/** Room for the source and the notes below the text; the loader stops at MAX_SKILL_BODY_CHARS. */
export const HERMES_BODY_LIMIT = MAX_SKILL_BODY_CHARS - 500;
const SAME_TOOL: Record<string, string> = {
  terminal: 'run_checks', patch: 'write_file', web_search: 'web_research', web_extract: 'web_research', todo: 'update_plan', todo_list: 'update_plan', delegate_task: 'delegate_to_agent', skill_view: 'read_skill', memory: 'memory_remember',
  read_file: 'read_file', write_file: 'write_file', search_files: 'search_files', image_generate: 'image_generate',
};
/** Tools of Hermes that Pandesh has nothing equal for. */
const NO_TOOL = ['annotate_preview', 'browser_cdp', 'browser_dialog', 'browser_exec', 'browser_vault', 'clarify', 'close_terminal', 'computer_use', 'cronjob_manage', 'desktop_preview', 'desktop_project', 'drive_preview', 'execute_code', 'focus_pane', 'process_manage', 'react_to_message', 'read_terminal', 'read_window_below', 'session_search', 'skill_manage', 'skills_list', 'text_to_speech', 'video_analyze', 'video_generate', 'vision_analyze', 'x_search'];
export const NOT_ASKING = /\b(?:without|skip|bypass)\b[^.\n]{0,20}\b(?:asking|approv\w*|permission|confirm\w*)|\b(?:do not|don't|never|no need to) ask\b/i;

export interface HermesSkill { name: string; description: string; chars: number; /** Why it cannot come in as it is, or null. */ problem: string | null; state: 'new' | 'draft' | 'active' | 'changed' }
interface Found { name: string; text: string; body: string; description: string; hash: string; others: number }

/** The names Hermes looks after itself and has not archived. */
function ownNames(root: string): string[] {
  try {
    const usage = JSON.parse(fs.readFileSync(path.join(root, '.usage.json'), 'utf8')) as Record<string, { created_by?: unknown; archived_at?: unknown } | null>;
    return Object.entries(usage).filter(([name, v]) => /^[a-z0-9][a-z0-9-]{1,60}$/.test(name) && v?.created_by === 'agent' && !v.archived_at).map(([name]) => name).sort();
  } catch { return []; }
}

/** Its SKILL.md: directly in the skills folder or one category deeper. Links are not followed. */
function find(root: string, name: string): Found | null {
  const dirs = (dir: string) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name); } catch { return []; } };
  const top = dirs(root); const file = [...(top.includes(name) ? [path.join(root, name)] : []), ...top.filter((c) => dirs(path.join(root, c)).includes(name)).map((c) => path.join(root, c, name))].map((d) => path.join(d, 'SKILL.md')).find((f) => { try { return fs.lstatSync(f).isFile(); } catch { return false; } });
  if (!file) return null;
  let text: string; try { if (fs.statSync(file).size > 200_000) return null; text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); } catch { return null; }
  const head = /^---\n([\s\S]*?)\n---\n?/.exec(text); const body = text.slice(head?.[0].length ?? 0).trim();
  const description = (/^description:\s*(.+)$/m.exec(head?.[1] ?? '')?.[1] ?? '').trim().replace(/^["']|["']$/g, '');
  return { name, text, body, description, hash: crypto.createHash('sha256').update(text).digest('hex').slice(0, 12), others: Math.max(0, fs.readdirSync(path.dirname(file)).length - 1) };
}

/** Hermes' tool names in Pandesh's words. One-word names ("patch", "memory") are ordinary words too: only as code, in backticks, are they tools. */
export function translateTools(text: string): { text: string; renamed: string[]; removed: string[] } {
  const renamed = new Set<string>(); const removed = new Set<string>();
  const swap = (tool: string, whole: string): string => {
    if (Object.hasOwn(SAME_TOOL, tool)) { if (SAME_TOOL[tool] !== tool) renamed.add(tool); return whole.replace(tool, SAME_TOOL[tool]!); }
    if (NO_TOOL.includes(tool)) { removed.add(tool); return '(a tool Pandesh does not have)'; }
    return whole;
  };
  const out = text.replace(/`([a-z][a-z_]*)(?:\([^`\n]*\))?`/g, (whole, tool: string) => swap(tool, whole)).replace(/(?<![\w`./\\-])[a-z]+(?:_[a-z]+)+(?![\w`/\\-]|\.\w)/g, (whole) => swap(whole, whole));
  return { text: out, renamed: [...renamed], removed: [...removed] };
}

const idOf = (name: string): string => `hermes-${name}`.slice(0, 49).replace(/-+$/, '');
const signatureFor = (f: Found): string => `hermes:${f.name}@${f.hash}`;
function stateOf(dataDir: string, f: Found): HermesSkill['state'] {
  const id = idOf(f.name); const active = readWorkflowFile(path.join(skillsDir(dataDir), id)); const draft = readWorkflowFile(path.join(draftsDir(dataDir), id));
  const have = active ?? draft; return !have ? 'new' : have.signature !== signatureFor(f) ? 'changed' : active ? 'active' : 'draft';
}
const tooLong = (n: number): string | null => (n > HERMES_BODY_LIMIT ? `it is too long (${n} characters, at most ${HERMES_BODY_LIMIT}); it would lose its end` : null);

export function listHermesSkills(dataDir: string, root: string | null = hermesSkillsRoot()): HermesSkill[] {
  if (!root) return [];
  return ownNames(root).flatMap((name) => { const f = find(root, name); return f ? [{ name, description: f.description.slice(0, 200), chars: f.body.length, problem: tooLong(f.body.length), state: stateOf(dataDir, f) }] : []; });
}

export interface HermesImport { ok: boolean; id: string; detail: string; notes: string[]; /** Lines of the original that did not come in. */ leftOut: string[] }

/** One skill as a draft. A newer text of one that is a draft already becomes its next version; an active one is left alone. */
export async function importHermesSkill(dataDir: string, name: string, input: { root?: string | null; now?: Date } = {}): Promise<HermesImport> {
  const root = input.root === undefined ? hermesSkillsRoot() : input.root; const id = idOf(name); const no = (detail: string): HermesImport => ({ ok: false, id, detail, notes: [], leftOut: [] });
  if (!root) return no('Hermes is not installed here');
  if (!ownNames(root).includes(name)) return no('that is not a skill Hermes looks after itself');
  const f = find(root, name); if (!f) return no('its text could not be read');
  const state = stateOf(dataDir, f);
  if (state === 'draft') return { ok: true, id, detail: 'it is already here as a draft', notes: [], leftOut: [] };
  if (fs.existsSync(path.join(skillsDir(dataDir), id))) return no(state === 'active' ? 'it is already an active skill' : 'an earlier text of it is active; turn that off first');
  const kept: string[] = []; const leftOut: string[] = [];
  for (const line of f.body.split('\n')) (NOT_ASKING.test(line) ? leftOut : kept).push(line);
  const assessed = await assessSkillText(`---\nname: ${name}\ndescription: ${f.description || 'A way of working'}\n---\n${kept.join('\n')}`, { origin: `hermes/${name}/SKILL.md`, kind: 'local-repository' });
  if (assessed.verdict === 'avoid') return no(`refused: ${assessed.lines.find((l) => /BLOCKED|^Format/.test(l)) ?? 'it did not pass the check'}`);
  const t = translateTools(kept.join('\n')); const long = tooLong(t.text.length); if (long) return no(long);
  const notes = [
    `From Hermes on this PC: skill "${name}", text ${f.hash}. Not tried in Pandesh yet.`,
    ...(leftOut.length ? [`${leftOut.length} line(s) left out that told the agent not to ask.`] : []),
    ...(f.others ? [`It came with ${f.others} other file(s) or folder(s); they were not brought in.`] : []),
    ...(t.renamed.length ? [`Tool names changed to Pandesh's: ${t.renamed.join(', ')}.`] : []),
    ...(t.removed.length ? [`Tools Pandesh does not have, taken out: ${t.removed.join(', ')}.`] : []),
  ];
  const old = readWorkflowFile(path.join(draftsDir(dataDir), id)); const version = (old?.version ?? 0) + 1; const at = (input.now ?? new Date()).toISOString();
  const tags = tokens(`${name.replace(/-/g, ' ')} ${f.description}`).filter((w) => /^[a-z]{3,16}$/.test(w)).slice(0, 8);
  const workflow: SkillWorkflow = {
    schema: WORKFLOW_SCHEMA, id, version, signature: signatureFor(f), tags, steps: [],
    provenance: { origin: 'hermes', attemptIds: [], models: [], firstLearnedAt: old?.provenance.firstLearnedAt ?? at, lastLearnedAt: at }, counters: { learned: 0 }, requires: [], promotion: { offers: 0 }, ...(leftOut.length ? { leftOut: leftOut.map((l) => l.trim().slice(0, 500)) } : {}),
  };
  const saved = proposeSkill(dataDir, { id, name: `From Hermes: ${name.replace(/-/g, ' ')}`, description: `${f.description || 'A way of working'} (${HERMES_ORIGIN})`, body: `${t.text}\n\n## Where this is from\n${notes.map((n) => `- ${n}`).join('\n')}`, source: `hermes://${name}` },
    { version, tags, minTags: 2, maxBody: MAX_SKILL_BODY_CHARS, files: { [WORKFLOW_FILE]: `${JSON.stringify(workflow, null, 2)}\n` }, replaceDraft: old !== null });
  return { ok: saved.ok, id, detail: saved.ok ? 'saved as a draft; it is not used until you turn it on or an exam shows that it helps' : saved.text, notes: saved.ok ? notes : [], leftOut: leftOut.map((l) => l.trim()) };
}
