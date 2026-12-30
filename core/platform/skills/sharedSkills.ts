/**
 * One shelf of skills for the agents on this PC: Claude, ChatGPT (its coding side reads the same kind of folder), Hermes and Pandesh. All four use
 * the same file, SKILL.md, each in a folder of its own. The person's skill library (~/.skill-library: skills of many authors with where each is from and what
 * a check of it found, skillLibrary.ts) is a fifth place to bring one in from.
 *
 * In: a skill of another agent becomes a DRAFT here. Their folders are only read; nothing of theirs is run; what comes along is text (SKILL.md and the
 * .md/.txt files beside it). Same rules as for a draft of Hermes: lines that say not to ask are left out and shown, tool names are translated,
 * what the scanner blocks does not come in. A long one comes in parts that the model opens when it needs them, instead of being refused.
 *
 * Out: a built-in or active skill of Pandesh is written into the folder of the agent the person picks, as "pandesh-<id>". Only on their click: Claude and
 * ChatGPT think in the cloud, so what a skill says goes there when they use it. A folder Pandesh did not make, or one that somebody changed since, is
 * never written over or taken away.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BUILTIN_SKILLS } from './builtinSkills';
import { hermesSkillsRoot, importHermesSkill, listHermesSkills, NOT_ASKING, translateTools } from './hermesSkillDrafts';
import { cleanBlock, draftsDir, proposeSkill } from './skillCatalog';
import { assessSkillText } from './skillCandidates';
import { MAX_SKILL_BODY_CHARS, MAX_SKILL_FILE_CHARS, scanSkillText, tokens } from './skillRuntime';
import { READ_SKILL_CHUNK, skillsDir } from './skillService';
import { librarySkills, skillLibraryRoot } from './skillLibrary';
import { readWorkflowFile, WORKFLOW_FILE, WORKFLOW_SCHEMA, type SkillWorkflow } from './skillWorkflow';

export type Agent = 'claude' | 'chatgpt' | 'hermes';
export const AGENTS: readonly Agent[] = ['claude', 'chatgpt', 'hermes'];
/** A place a skill can come from: an agent, or the person's own library. */
export type Source = Agent | 'library';
export const SOURCES: readonly Source[] = [...AGENTS, 'library'];
export const AGENT_NAME: Record<Source, string> = { claude: 'Claude', chatgpt: 'ChatGPT', hermes: 'Hermes', library: 'your skill library' };
/** Where each agent looks for skills of its user; the first one is where a skill is given to it. */
export type AgentFolders = Record<Source, string[]>;
export function agentFolders(home = os.homedir(), hermes: string | null = hermesSkillsRoot()): AgentFolders {
  return { claude: [path.join(home, '.claude', 'skills')], chatgpt: [path.join(home, '.agents', 'skills'), path.join(home, '.codex', 'skills')], hermes: hermes ? [hermes] : [], library: [skillLibraryRoot(home)] };
}
const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
/** The agent is on this PC when its own folder is; ".agents" is shared by several programs, so ChatGPT is known by ".codex". */
const isHere = (agent: Agent, folders: AgentFolders): boolean => folders[agent].some((f) => isDir(agent === 'hermes' ? f : path.dirname(f)) && (agent !== 'chatgpt' || /[\\/]\.codex[\\/]/.test(f)));

const NAME = /^[a-z0-9][a-z0-9_-]{1,60}$/i;
const OURS = 'pandesh-';
const MARK = '.pandesh.json';
const FIRST_PART = 6_400;
const PART = READ_SKILL_CHUNK - 1_000;
const MAX_FILES = 12;

export interface SharedSkill { agent: Source; /** Of the library: its subject, whether it is one of its best, and what its check noted. */ category?: string; pick?: boolean; caution?: string | null; name: string; description: string; chars: number; files: number; problem: string | null; state: 'new' | 'draft' | 'active' | 'changed' }
interface Found { dir: string; text: string; body: string; description: string; hash: string }
const sha = (text: string): string => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

function read(dir: string): Found | null {
  try {
    const file = path.join(dir, 'SKILL.md'); const st = fs.lstatSync(file); if (!st.isFile() || st.size > 400_000) return null;
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); const head = /^---\n([\s\S]*?)\n---\n?/.exec(text); const front = head?.[1] ?? '';
    // One line, or a folded block (">-", "|") on the lines below.
    const line = /^description:[ \t]*(.*)$/m.exec(front); const folded = line && /^[>|][+-]?\s*$/.test(line[1]!) ? (/^description:.*\n((?:[ \t]+.*(?:\n|$))+)/m.exec(front)?.[1] ?? '').replace(/\s+/g, ' ') : line?.[1] ?? '';
    return { dir, text, body: text.slice(head?.[0].length ?? 0).trim(), description: folded.trim().replace(/^["']|["']$/g, ''), hash: sha(text) };
  } catch { return null; }
}
/** Real folders only: a link may lead anywhere. */
const childDirs = (root: string): string[] => { try { return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink() && NAME.test(e.name) && !e.name.startsWith(OURS)).map((e) => e.name); } catch { return []; } };
function find(folders: AgentFolders, agent: Source, name: string): Found | null {
  if (!NAME.test(name) || name.startsWith(OURS)) return null;
  if (agent === 'library') { const s = folders.library.flatMap((r) => librarySkills(r)).find((x) => x.name === name && !x.problem); return s ? read(s.dir) : null; }
  for (const root of folders[agent]) if (childDirs(root).includes(name)) { const f = read(path.join(root, name)); if (f) return f; }
  return null;
}
/** The texts that lie beside a SKILL.md, two folders deep. Scripts, pictures and licences stay where they are. */
function textsBeside(dir: string): { files: Array<{ rel: string; as: string; text: string }>; others: number } {
  const files: Array<{ rel: string; as: string; text: string }> = []; let others = 0;
  const walk = (at: string, rel: string, depth: number) => {
    let list: fs.Dirent[] = []; try { list = fs.readdirSync(at, { withFileTypes: true }); } catch { return; }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name; if (e.isSymbolicLink() || e.name.startsWith('.') || r === 'SKILL.md' || /^(?:licen[cs]e|notice|changelog|credits)/i.test(e.name)) continue;
      if (e.isDirectory()) { if (depth < 2 && e.name !== 'node_modules') walk(path.join(at, e.name), r, depth + 1); else others += 1; continue; }
      const as = r.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^skill/i, 'part-of-skill'); let text: string | null = null;
      if (/\.(?:md|txt)$/i.test(e.name) && as.length <= 60 && files.length < MAX_FILES) try { const t = fs.readFileSync(path.join(at, e.name), 'utf8'); if (t.length <= MAX_SKILL_FILE_CHARS) text = t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); } catch { /* counted below */ }
      if (text === null || files.some((f) => f.as.toLowerCase() === as.toLowerCase())) others += 1; else files.push({ rel: r, as, text });
    }
  };
  walk(dir, '', 0); return { files, others };
}

/** Claude's and ChatGPT's own tools. Ordinary words as well, so only as code, or in front of "tool". */
const SAME: Record<string, string> = { Bash: 'run_checks', PowerShell: 'run_checks', shell: 'run_checks', Read: 'read_file', Write: 'write_file', Edit: 'write_file', MultiEdit: 'write_file', apply_patch: 'write_file', Grep: 'search_content', Glob: 'find_files', WebFetch: 'web_research', WebSearch: 'web_research', web_search: 'web_research',
  Task: 'delegate_to_agent', Agent: 'delegate_to_agent', TodoWrite: 'update_plan', update_plan: 'update_plan', Skill: 'read_skill', AskUserQuestion: 'ask_user' };
function inOurWords(text: string, agent: Source): { text: string; renamed: string[]; removed: string[] } {
  if (agent === 'hermes') return translateTools(text);
  const renamed = new Set<string>(); const swap = (whole: string, tool: string) => { if (!Object.hasOwn(SAME, tool) || SAME[tool] === tool) return whole; renamed.add(tool); return whole.replace(tool, SAME[tool]!); };
  return { text: text.replace(/`([A-Za-z_]+)(?:\([^`\n]*\))?`/g, swap).replace(/\b([A-Z][A-Za-z]+)(?= tool\b)/g, swap), renamed: [...renamed], removed: [] };
}

const idOf = (agent: Source, name: string): string => `${agent}-${name.toLowerCase().replace(/_/g, '-')}`.slice(0, 49).replace(/-+$/, '');
const signature = (agent: Source, name: string, f: Found): string => `${agent}:${name}@${f.hash}`;
function stateOf(dataDir: string, id: string, sign: string): SharedSkill['state'] {
  const active = readWorkflowFile(path.join(skillsDir(dataDir), id)); const have = active ?? readWorkflowFile(path.join(draftsDir(dataDir), id));
  return !have ? 'new' : have.signature !== sign ? 'changed' : active ? 'active' : 'draft';
}

/** Every skill the other agents have, and whether it is here already. Folders that are not there give nothing. */
export function listShared(dataDir: string, folders: AgentFolders = agentFolders()): { agents: Array<{ id: Source; name: string; here: boolean }>; skills: SharedSkill[] } {
  const skills: SharedSkill[] = [];
  for (const agent of ['claude', 'chatgpt'] as const) {
    const seen = new Set<string>();
    for (const root of folders[agent]) for (const name of childDirs(root)) {
      if (seen.has(name)) continue; const f = read(path.join(root, name)); if (!f) continue; seen.add(name);
      skills.push({ agent, name, description: f.description.slice(0, 220), chars: f.body.length, files: textsBeside(f.dir).files.length, problem: f.body.length < 80 ? 'it holds no way of working of its own' : null, state: stateOf(dataDir, idOf(agent, name), signature(agent, name, f)) });
    }
  }
  for (const s of folders.library.flatMap((r) => librarySkills(r))) {
    // One the library has put into Claude's folder stands there already.
    if (s.active) continue; const f = s.problem ? null : read(s.dir);
    skills.push({ agent: 'library', name: s.name, description: s.description.slice(0, 220), chars: f?.body.length ?? 0, files: 0, problem: s.problem ?? (f && f.body.length >= 80 ? null : 'it holds no way of working of its own'), state: f ? stateOf(dataDir, idOf('library', s.name), signature('library', s.name, f)) : 'new', category: s.category, pick: s.pick, caution: s.caution });
  }
  for (const h of listHermesSkills(dataDir, folders.hermes[0] ?? null)) skills.push({ agent: 'hermes', name: h.name, description: h.description, chars: h.chars, files: 0, problem: h.problem, state: h.state });
  return { agents: [...AGENTS.map((id) => ({ id, name: AGENT_NAME[id], here: isHere(id, folders) })), ...(folders.library.some((r) => librarySkills(r).length) ? [{ id: 'library' as const, name: 'Your skill library', here: true }] : [])], skills: skills.sort((a, b) => Number(Boolean(b.pick)) - Number(Boolean(a.pick)) || a.name.localeCompare(b.name)) };
}

/** The text in pieces, cut before a heading where there is one. */
function inParts(text: string, first: number, rest: number): string[] {
  const parts: string[] = []; let left = text;
  while (left.length > (parts.length ? rest : first)) {
    const max = parts.length ? rest : first; const cut = [left.lastIndexOf('\n#', max), left.lastIndexOf('\n\n', max), left.lastIndexOf('\n', max)].find((i) => i > max * 0.4) ?? max;
    parts.push(left.slice(0, cut).trim()); left = left.slice(cut).trim();
  }
  return [...parts, left];
}
const headings = (text: string): string => [...text.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1]!.trim().slice(0, 50)).slice(0, 4).join('; ');

export interface BroughtIn { ok: boolean; id: string; detail: string; notes: string[]; leftOut: string[] }
/** One skill of another agent as a draft. A newer text of a draft becomes its next version; an active one is left alone. */
export async function bringIn(dataDir: string, agent: Source, name: string, input: { folders?: AgentFolders; now?: Date } = {}): Promise<BroughtIn> {
  const folders = input.folders ?? agentFolders();
  if (agent === 'hermes') return importHermesSkill(dataDir, name, { root: folders.hermes[0] ?? null, ...(input.now ? { now: input.now } : {}) });
  const id = idOf(agent, name); const no = (detail: string): BroughtIn => ({ ok: false, id, detail, notes: [], leftOut: [] });
  const f = find(folders, agent, name); if (!f) return no(`${AGENT_NAME[agent]} has no such skill, keeps it in quarantine, or its text could not be read`);
  if (f.body.length < 80) return no('it holds no way of working of its own');
  const state = stateOf(dataDir, id, signature(agent, name, f));
  if (state === 'draft') return { ok: true, id, detail: 'it is already here as a draft', notes: [], leftOut: [] };
  if (fs.existsSync(path.join(skillsDir(dataDir), id))) return no(state === 'active' ? 'it is already an active skill' : 'an earlier text of it is active; turn that off first');

  const leftOut: string[] = []; const renamed = new Set<string>();
  const beside = textsBeside(f.dir); let others = beside.others;
  const ready = (text: string): string => {
    const kept: string[] = []; for (const l of text.split('\n')) (NOT_ASKING.test(l) ? leftOut : kept).push(l);
    let t = kept.join('\n'); for (const x of beside.files) if (x.rel !== x.as) t = t.split(x.rel).join(x.as);
    const o = inOurWords(t, agent); o.renamed.forEach((r) => renamed.add(r)); return cleanBlock(o.text, MAX_SKILL_FILE_CHARS);
  };
  const whole = ready(f.body); const assessed = await assessSkillText(`---\nname: ${name}\ndescription: ${f.description || 'A way of working'}\n---\n${whole.slice(0, MAX_SKILL_FILE_CHARS - 1_000)}`, { origin: `${agent}/${name}/SKILL.md`, kind: 'local-repository' });
  if (assessed.verdict === 'avoid') return no(`refused: ${assessed.lines.find((l) => /BLOCKED|^Format/.test(l)) ?? 'it did not pass the check'}`);
  const files: Record<string, string> = {}; const index: string[] = []; const refused: string[] = [];
  const [first, ...rest] = inParts(whole, FIRST_PART, PART);
  rest.forEach((p, i) => { files[`part-${i + 2}.md`] = p; index.push(`part-${i + 2}.md${headings(p) ? ` (${headings(p)})` : ''}`); });
  for (const x of beside.files) { const t = ready(x.text); if (scanSkillText(t).some((s) => s.severity === 'block')) { refused.push(x.rel); continue; } files[x.as] = t; index.push(x.as); }
  others += refused.length;
  const more = index.length ? `\n\n## More of this skill\n${rest.length ? 'The text above is its first part. ' : ''}Open what you need with read_skill, id "${id}" and file: ${index.join(', ').slice(0, 700)}` : '';
  const from = agent === 'library' ? folders.library.flatMap((r) => librarySkills(r)).find((x) => x.name === name) : undefined;
  const notes = [`From ${AGENT_NAME[agent]} on this PC: skill "${name}", text ${f.hash}. Not tried in Pandesh yet.`,
    ...(from ? [`By ${from.source}, state ${from.commit}.`] : []), ...(from?.caution ? [`The library's check noted: ${from.caution}.`] : []),
    ...(leftOut.length ? [`${leftOut.length} line(s) left out that told the agent not to ask.`] : []), ...(others ? [`${others} other file(s) or folder(s) of it were not brought in: programs, pictures or too long.`] : []),
    ...(renamed.size ? [`Tool names changed to Pandesh's: ${[...renamed].join(', ')}.`] : [])];
  const old = readWorkflowFile(path.join(draftsDir(dataDir), id)); const version = (old?.version ?? 0) + 1; const at = (input.now ?? new Date()).toISOString();
  const tags = tokens(`${name.replace(/[-_]/g, ' ')} ${f.description}`).filter((w) => /^[a-z]{3,16}$/.test(w)).slice(0, 8);
  const workflow: SkillWorkflow = {
    schema: WORKFLOW_SCHEMA, id, version, signature: signature(agent, name, f), tags, steps: [],
    provenance: { origin: 'shared', from: AGENT_NAME[agent], attemptIds: [], models: [], firstLearnedAt: old?.provenance.firstLearnedAt ?? at, lastLearnedAt: at }, counters: { learned: 0 }, requires: [], promotion: { offers: 0 }, ...(leftOut.length ? { leftOut: leftOut.map((l) => l.trim().slice(0, 500)) } : {}),
  };
  const saved = proposeSkill(dataDir, { id, name: `From ${AGENT_NAME[agent]}: ${name.replace(/[-_]/g, ' ')}`, description: f.description.length >= 20 ? f.description : `A way of working for: ${name.replace(/[-_]/g, ' ')} (${f.description || 'no description given'})`, body: `${first}${more}\n\n## Where this is from\n${notes.map((n) => `- ${n}`).join('\n')}`, source: `${agent}://${name}` },
    { version, tags, minTags: 2, maxBody: MAX_SKILL_BODY_CHARS, files: { ...files, [WORKFLOW_FILE]: `${JSON.stringify(workflow, null, 2)}\n` }, replaceDraft: old !== null });
  return { ok: saved.ok, id, detail: saved.ok ? 'saved as a draft; it is not used until you turn it on' : saved.text, notes: saved.ok ? notes : [], leftOut: leftOut.map((l) => l.trim()) };
}

// ---- out ------------------------------------------------------------------------------------------------------------

/** The skills Pandesh can give away: built-in ways of working, and what is active in its skills folder. Not the drafts. */
export function shareable(dataDir: string): Array<{ id: string; name: string; description: string; private: boolean; dir: string | null; body: string }> {
  const own = childDirs(skillsDir(dataDir)).flatMap((id) => { const dir = path.join(skillsDir(dataDir), id); const f = read(dir); return f && f.body ? [{ id, name: /^name:\s*(.+)$/m.exec(f.text)?.[1]?.trim() ?? id, description: f.description, private: true, dir, body: f.body }] : []; });
  return [...BUILTIN_SKILLS.filter((b) => b.kind === 'procedure' && b.body.length > 80).map((b) => ({ id: b.id, name: b.name, description: b.description, private: false, dir: null, body: b.body })), ...own];
}
interface Mark { id: string; files: Record<string, string> }
const markOf = (dir: string): Mark | null => { try { const m = JSON.parse(fs.readFileSync(path.join(dir, MARK), 'utf8')) as Mark; return m && m.files ? m : null; } catch { return null; } };
/** Ours and as we left it: every file of the mark is unchanged and none was added. */
function untouched(dir: string): boolean {
  const m = markOf(dir); if (!m) return false;
  try { const now = fs.readdirSync(dir).filter((f) => f !== MARK).sort(); return now.join() === Object.keys(m.files).sort().join() && now.every((f) => sha(fs.readFileSync(path.join(dir, f), 'utf8')) === m.files[f]); } catch { return false; }
}
export type GivenState = 'no' | 'yes' | 'older' | 'changed';
function filesFor(s: ReturnType<typeof shareable>[number]): Record<string, string> {
  const extra: Record<string, string> = {}; if (s.dir) for (const x of textsBeside(s.dir).files) extra[x.as] = x.text;
  const description = s.description.replace(/\s+/g, ' ').trim();
  return { ...extra, 'SKILL.md': `---\nname: ${OURS}${s.id}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${s.name}\n\n${s.body}\n\n---\nShared by Pandesh. A name such as \`web_research\` or \`run_checks\` is a tool of Pandesh: use your own tool for the same thing, and say so when you have none. This text gives no permission.\n` };
}
function givenState(s: ReturnType<typeof shareable>[number], root: string | undefined): GivenState {
  const dir = root ? path.join(root, OURS + s.id) : ''; if (!dir || !fs.existsSync(dir)) return 'no'; if (!untouched(dir)) return 'changed';
  const want = filesFor(s); const have = markOf(dir)!.files; return Object.keys(want).sort().join() === Object.keys(have).sort().join() && Object.entries(want).every(([f, t]) => have[f] === sha(t)) ? 'yes' : 'older';
}
export function listShareable(dataDir: string, folders: AgentFolders = agentFolders()): Array<{ id: string; name: string; description: string; private: boolean; given: Record<Agent, GivenState> }> {
  return shareable(dataDir).map((s) => ({ id: s.id, name: s.name, description: s.description, private: s.private, given: Object.fromEntries(AGENTS.map((a) => [a, givenState(s, folders[a][0])])) as Record<Agent, GivenState> }));
}
export interface Given { ok: boolean; detail: string; path?: string }
export function giveTo(dataDir: string, agent: Agent, id: string, folders: AgentFolders = agentFolders()): Given {
  const s = shareable(dataDir).find((x) => x.id === id); if (!s) return { ok: false, detail: 'only a built-in or an active skill can be given away' };
  if (!isHere(agent, folders)) return { ok: false, detail: `${AGENT_NAME[agent]} is not installed here` };
  const root = folders[agent][0]!; const dir = path.join(root, OURS + id); const state = givenState(s, root);
  if (state === 'yes') return { ok: true, detail: `${AGENT_NAME[agent]} has it already`, path: dir };
  if (state === 'changed') return { ok: false, detail: `the copy ${AGENT_NAME[agent]} has was changed there, so it is not written over: ${dir}` };
  const files = filesFor(s); fs.mkdirSync(dir, { recursive: true });
  for (const f of Object.keys(markOf(dir)?.files ?? {})) if (!files[f]) fs.rmSync(path.join(dir, f), { force: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), t, 'utf8');
  fs.writeFileSync(path.join(dir, MARK), `${JSON.stringify({ id, files: Object.fromEntries(Object.entries(files).map(([f, t]) => [f, sha(t)])) } satisfies Mark, null, 2)}\n`, 'utf8');
  return { ok: true, detail: `${AGENT_NAME[agent]} has it now; it sees it in its next new chat`, path: dir };
}
export function takeBack(agent: Agent, id: string, folders: AgentFolders = agentFolders()): Given {
  const root = folders[agent][0]; if (!root || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) return { ok: false, detail: 'that is no skill that was given away' };
  const dir = path.join(root, OURS + id); if (!fs.existsSync(dir)) return { ok: true, detail: `${AGENT_NAME[agent]} does not have it` };
  if (!untouched(dir)) return { ok: false, detail: `the copy was changed there, so it stays: ${dir}` };
  for (const f of [...Object.keys(markOf(dir)!.files), MARK]) fs.rmSync(path.join(dir, f), { force: true });
  try { fs.rmdirSync(dir); } catch { /* something else came in between: it stays */ }
  return { ok: true, detail: `taken back from ${AGENT_NAME[agent]}` };
}
