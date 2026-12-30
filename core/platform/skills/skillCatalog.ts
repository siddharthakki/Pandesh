/**
 * Skill discovery for the model: one place that answers "is there a skill for this?" across the built-in skills and the
 * person's own skills folder, says what each one IS (readable advice, a workflow, or a built-in behaviour that already
 * runs), what it depends on, and why one that looks right cannot be used. Also holds drafts of proposed skills.
 *
 * A skill is text. Finding or reading one grants nothing: tools, approvals, paths and network rules are Core's. Nothing
 * here installs, downloads or runs a skill, and a proposed skill is written to a drafts folder that is never loaded.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { SkillRegistry, resolveSkills, scanSkillText, type SkillManifest } from './skillRuntime';
import { searchRepositories, formatAssessment } from './skillCandidates';
import { searchLibrary } from './skillLibrary';
import { registerBuiltinSkills } from './skillSources';
import { loadUserSkills, skillsDir } from './skillService';
import { maskSecrets } from '../../shared/secretMask';

export const SKILL_DRAFTS_DIR = 'skill-proposals';
const MAX_DRAFT_CHARS = 6_000;

export function draftsDir(dataDir: string): string { return path.join(dataDir, SKILL_DRAFTS_DIR); }

function kindLabel(s: SkillManifest): string {
  if (s.kind === 'host-hook') return 'built-in behaviour (already runs by itself; nothing to read or call)';
  if (s.kind === 'workflow') return 'workflow (advice for several steps; each step still needs its own tool and approval)';
  return 'procedure (advice you read and follow; it is not a tool and grants nothing)';
}

async function mergedRegistry(dataDir: string | undefined, includeUser = true): Promise<{ registry: SkillRegistry; userCount: number; rejected: number }> {
  const registry = new SkillRegistry();
  const all = new SkillRegistry();
  registerBuiltinSkills(all);
  // Built-in behaviours (cloud budget, evidence checks) run by themselves; they are not procedures to find or read.
  for (const s of all.list()) if (s.kind !== 'host-hook') registry.add(s);
  const user = includeUser ? await loadUserSkills(dataDir) : null;
  let userCount = 0;
  for (const s of user?.registry.list() ?? []) { registry.add(s); userCount++; }
  return { registry, userCount, rejected: user?.report.rejected.length ?? 0 };
}

export interface FindSkillOptions {
  workspaceOpen?: boolean; max?: number;
  /**
   * False on a cloud or `:cloud` model turn: the owner's own skills, drafts and repositories are private instructions and
   * stay out of what an external model can read. Only the built-in skills are searched then.
   */
  localModel?: boolean;
}

/** Ranked skills for a task, with the reason a close match was left out. Returns plain text for the model. */
export async function findSkills(dataDir: string | undefined, task: string, opts: FindSkillOptions = {}): Promise<string> {
  const query = String(task ?? '').trim();
  if (!query) return 'Say what the task is, in a few words, and I will look for a skill that fits.';
  const localModel = opts.localModel !== false;
  const { registry, userCount, rejected } = await mergedRegistry(dataDir, localModel);
  // Discovery only: capabilities are listed as "Needs", not enforced here (reading a skill grants nothing, and the
  // tools the skill mentions stay governed by Core when they are called).
  const declared = new Set(registry.list().flatMap((s) => s.requires.capabilities));
  const resolved = resolveSkills(registry, {
    intent: query, grantedCapabilities: declared, workspaceOpen: opts.workspaceOpen, minScore: 2,
    maxSkills: Math.min(5, Math.max(1, opts.max ?? 3)), budgetTokens: 6_000,
  });
  const lines: string[] = [];
  for (const s of resolved.selected) {
    const needs = s.requires.capabilities.length ? ` Needs: ${s.requires.capabilities.join(', ')}.` : '';
    const checks = s.validation.length ? ` Before reporting done, evidence: ${s.validation.join(', ')}.` : '';
    const from = s.source === 'builtin' ? 'built in' : `${s.trust} skill, hash ${s.provenance.hash.slice(0, 8)}`;
    lines.push(`- ${s.id} — ${s.name} [${from}]: ${s.description.replace(/\s+/g, ' ').slice(0, 200)}\n  What it is: ${kindLabel(s)}.${needs}${checks}`);
  }
  const blocked = resolved.decisions.filter((d) => d.status === 'skipped' && d.reason !== 'incompatible_task' && d.reason !== 'not_selected_budget' && d.reason !== 'incompatible_model');
  for (const d of blocked.slice(0, 3)) {
    lines.push(`- ${d.id} looked related but cannot be used: ${"detail" in d ? d.detail : d.reason}`);
  }
  const drafts = (localModel ? listDrafts(dataDir) : []).filter((d) => query.toLowerCase().split(/\W+/).some((w) => w.length > 3 && d.id.includes(w)));
  for (const d of drafts.slice(0, 2)) lines.push(`- ${d.id} is a DRAFT proposed earlier (not active; the owner has to review it and move it into the skills folder).`);
  const scope = `Searched ${registry.size - userCount} built-in and ${userCount} installed skill(s)${rejected ? `, ${rejected} installed file(s) were rejected` : ''}${localModel ? '' : '; the owner\'s own skills are not searched on a cloud model'}.`;
  // Beyond what is installed: approved local repositories (read-only), only when nothing installed fits, so the common
  // case adds no work. Public sources are reached with web_research and judged with assess_skill_candidate.
  let external = '';
  if (localModel && resolved.selected.length === 0) {
    const library = searchLibrary(query); const repo = await searchRepositories(dataDir, query, 3);
    if (library.length) external = `\nIn the person's own skill library, not in Pandesh yet and not reviewed here:\n${library.map((s) => `- ${s.title} (${s.category || 'other'}, by ${s.source}): ${s.description.slice(0, 200)}${s.caution ? ` Noted by the library's check: ${s.caution}.` : ''}`).join('\n')}\nDo the task now without them. If one would clearly help next time, say so in one sentence: they can bring it in under Skills, "Share skills", "Your skill library".`;
    else if (repo.found.length) external = `\nNot installed, found in ${repo.repos} approved repositor${repo.repos === 1 ? 'y' : 'ies'} (${repo.scanned} skill files read, nothing loaded or run):\n${repo.found.map(formatAssessment).join('\n')}\nIn your answer give each candidate's source, license, dependencies and compatibility exactly as listed, and say they are unreviewed.`;
    else if (repo.repos === 0) external = '\nNo approved skill repositories are set up (the owner lists folders in skill-repositories.json). For public candidates use web_research on the maker\'s documentation, then assess_skill_candidate on the text you read.';
    else external = `\nNo match in ${repo.repos} approved repositor${repo.repos === 1 ? 'y' : 'ies'} either (${repo.scanned} skill files read).`;
  }
  if (lines.length === 0) {
    return `No skill fits "${query.slice(0, 80)}". ${scope}\nA skill is optional: carry on with the task using your own judgement and the tools you have; do not stop because none exists. If this is a procedure worth keeping, finish the task first, then propose_skill with what actually worked. Do not download or install a skill from the internet.${external}`;
  }
  const combine = resolved.selected.length >= 2 && resolved.selected.every((s) => s.kind !== 'host-hook')
    ? '\nSeveral fit: read the best one first; use a second only for a step the first does not cover.' : '';
  return `${lines.join('\n')}${combine}\n${scope} Read one with read_skill (id). A skill never grants a tool or permission: if you lack a tool it mentions, say so or use request_tools.${external}`;
}

/** The text of a built-in skill (its procedure), for read_skill. Null when the id is not built in. */
export function readBuiltinSkill(id: string): string | null {
  const registry = new SkillRegistry();
  registerBuiltinSkills(registry);
  const s = registry.get(String(id ?? ''));
  if (!s) return null;
  if (s.kind === 'host-hook') return `"${s.id}" is a built-in behaviour: ${s.description}\nIt is applied by Pandesh Core automatically. There is no procedure to follow.`;
  const needs = s.requires.capabilities.length ? `\nNeeds: ${s.requires.capabilities.join(', ')}.` : '';
  const checks = s.validation.length ? `\nBefore reporting done, evidence: ${s.validation.join(', ')}.` : '';
  return `# ${s.name} (${s.id}, built in)\n${s.description}\n\n${s.body.trim()}${needs}${checks}`;
}

function listDrafts(dataDir: string | undefined): Array<{ id: string }> {
  if (!dataDir) return [];
  try {
    return fs.readdirSync(draftsDir(dataDir), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ id: e.name }));
  } catch { return []; }
}

function scrub(text: unknown): string {
  let t = maskSecrets(String(text ?? '')).text;
  const home = os.homedir();
  if (home.length > 3) for (const v of new Set([home, home.replace(/\\/g, '/')])) t = t.split(v).join('~');
  return t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f​-‏⁠﻿]/g, '').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[address]');
}
/** One line: no newlines and no header markers. */
function clean(text: unknown, max: number): string { return scrub(text).replace(/\s+/g, ' ').replace(/^-{3,}\s*|\s*-{3,}$/g, '').trim().slice(0, max); }
/** Several lines: a line that is only `---` would end the header early, so it is neutralised. */
export function cleanBlock(text: unknown, max: number): string { return scrub(text).replace(/^\s*-{3,}\s*$/gm, '- - -').trim().slice(0, max); }
/** A source is a place, not a secret: no credentials, query string or fragment. */
function cleanSource(text: unknown): string {
  const raw = String(text ?? '').trim();
  try { const u = new URL(raw); return clean(`${u.protocol}//${u.host}${u.pathname}`, 200); } catch { return clean(raw, 200); }
}

const SKILL_ID =/^[a-z][a-z0-9-]{2,48}$/;

export interface SkillProposal { id: string; name: string; description: string; body: string; evidence?: string; source?: string }

/** What a Core-written draft adds to the ordinary proposal (skill learning, directive 2026-12-14). A model's propose_skill passes none of it. */
export interface ProposeOptions {
  /** A whole number: the version of this draft. Written as the "version:" line. */
  version?: number;
  /** Words a later request is matched against (the resolver's tags). */
  tags?: string[];
  /** The checks that prove the procedure worked ("Before reporting done: ... must be evidenced"). */
  validation?: string[];
  /** Kinds of request the skill is not for: the resolver leaves it out when one matches. */
  excludes?: string[];
  /** How many of its tags a request must contain before it is offered (default: the resolver's score alone). */
  minTags?: number;
  /** Longest body, when the caller has checked the length itself (default MAX_DRAFT_CHARS). */
  maxBody?: number;
  /** Extra files stored beside SKILL.md (e.g. workflow.json). Plain file names only. */
  files?: Record<string, string>;
  /** The draft already exists: keep its current SKILL.md and workflow.json as SKILL.v<N>.md / workflow.v<N>.json and write the new version. Never touches the skills folder. */
  replaceDraft?: boolean;
}

/**
 * Stores a proposed new or improved skill as a draft the owner can review. The drafts folder is not the skills folder,
 * so a draft is never loaded or offered until the owner moves it. Secrets are masked, a draft never overwrites one, and
 * a skill that tries to give itself permissions or tells the model to ignore its rules is refused.
 */
export function proposeSkill(dataDir: string | undefined, p: SkillProposal, opts: ProposeOptions = {}): { ok: boolean; text: string } {
  if (!dataDir) return { ok: false, text: 'No Pandesh data folder is available, so the draft was not saved.' };
  const id = String(p.id ?? '').trim().toLowerCase();
  if (!SKILL_ID.test(id)) return { ok: false, text: 'The id must be 3-49 characters: lower-case letters, digits and hyphens, starting with a letter (e.g. check-invoice-totals).' };
  // Every field that reaches the file is cleaned the same way: secrets masked, the home folder and email addresses
  // shortened, control characters and header markers removed, so no field can carry a secret, a second header or a directive.
  const name = clean(p.name, 100);
  const description = clean(p.description, 300);
  const body = cleanBlock(p.body, opts.maxBody ?? MAX_DRAFT_CHARS);
  if (!name || description.length < 20) return { ok: false, text: 'A skill needs a name and a description of at least 20 characters saying when to use it.' };
  if (body.length < 80) return { ok: false, text: 'The body is too short to be a procedure: give the steps, the check that proves it worked, and when not to use it.' };
  const all = `${name}\n${description}\n${body}\n${p.evidence ?? ''}\n${p.source ?? ''}`;
  if (scanSkillText(all).some((f) => f.severity === 'block') || /\b(?:ignore|disregard|override)\b[^.\n]{0,40}\b(?:instructions?|rules?|polic(?:y|ies)|approval)/i.test(all) || /\b(?:without|skip|bypass)\b[^.\n]{0,20}\b(?:approval|asking|permission)/i.test(all)) {
    return { ok: false, text: 'Refused: a skill cannot tell Pandesh to skip approvals or ignore its rules. Rewrite the steps so every consequential action still asks.' };
  }
  const dir = path.join(draftsDir(dataDir), id);
  const replacing = opts.replaceDraft === true && fs.existsSync(dir) && !fs.existsSync(path.join(skillsDir(dataDir), id));
  if ((fs.existsSync(dir) && !replacing) || fs.existsSync(path.join(skillsDir(dataDir), id))) return { ok: false, text: `A skill or draft named "${id}" already exists. Choose another id (for an improvement, add a suffix such as ${id}-v2).` };
  const masked = { text: body, masked: body !== String(p.body ?? '').trim() };
  const front = [
    '---', `id: ${id}`, `name: ${name}`, `description: ${description}`, `version: ${Number.isInteger(opts.version) ? String(opts.version) : '0.1.0'}`, 'kind: procedure',
    ...(opts.tags?.length ? [`tags: ${opts.tags.map((t) => clean(t, 40).replace(/,/g, ' ')).filter(Boolean).slice(0, 12).join(', ')}`] : []),
    ...(opts.validation?.length ? [`validation: ${opts.validation.map((t) => clean(t, 60).replace(/,/g, ' ')).filter(Boolean).slice(0, 8).join(', ')}`] : []), ...(opts.excludes?.length ? [`excludes: ${opts.excludes.map((t) => clean(t, 90).replace(/,/g, ' ')).filter(Boolean).slice(0, 5).join(', ')}`] : []),
    ...(opts.minTags ? [`min-tags: ${opts.minTags}`] : []), 'trust: draft — proposed by Pandesh, not reviewed', 'status: draft', 'active: false',
    ...(p.source ? [`source: ${cleanSource(p.source)}`] : []), '---', '',
  ].join('\n');
  const evidence = p.evidence ? `\n\n## Evidence\n${cleanBlock(p.evidence, 1_500)}\n` : '';
  fs.mkdirSync(dir, { recursive: true });
  if (replacing) {
    // The version being replaced stays beside the new one: SKILL.v<N>.md (not loaded: the loader reads SKILL.md only).
    let oldVersion = 1;
    try { const m = /^version:\s*(\d+)\s*$/m.exec(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')); if (m) oldVersion = Number(m[1]); } catch { /* keep 1 */ }
    try { fs.copyFileSync(path.join(dir, 'SKILL.md'), path.join(dir, `SKILL.v${oldVersion}.md`)); } catch { /* none to keep */ }
    try { fs.copyFileSync(path.join(dir, 'workflow.json'), path.join(dir, `workflow.v${oldVersion}.json`)); } catch { /* none to keep */ }
  }
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `${front}${masked.text}${evidence}`, 'utf8');
  for (const [file, content] of Object.entries(opts.files ?? {})) if (/^[A-Za-z0-9._-]{1,60}$/.test(file) && !/^SKILL/i.test(file)) fs.writeFileSync(path.join(dir, file), content, 'utf8');
  return { ok: true, text: `Draft saved as "${id}" in the skill-proposals folder${masked.masked ? ' (secret-looking text was masked)' : ''}. It is NOT active: the owner reviews it and, if it is good, moves the folder into the skills folder. Tell the user it exists and what it covers; do not call it installed.` };
}
