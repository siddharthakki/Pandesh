/**
 * Slips in the plan of a mission or a list that have exactly one right repair.
 *
 * Live 2026-12-23: a local model planned five jobs rightly and gave one of them, a local file to be turned into a table, to an agent that works
 * in no folder. Core refused the whole plan, the model said nothing more, and none of the five jobs ran. Who does a job is Core's knowledge: it
 * knows which agent works in a folder. So Core gives the job to that agent, says so on the start card, and refuses only what it would have to
 * guess, or what would let an agent do more than the plan asked for (a repair never brings in the internet).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileRoleInRequest } from './callVerifiers';
import { usesFile } from './itemNeeds';
import { namedInputs } from './turnReceipt';

/** What a repair needs to know of an agent (an AgentDefinition has it). */
export interface PlanAgent { id: string; name: string; tools: readonly string[]; workspaceRoots: readonly string[]; egress: unknown }
/** A refusal: for the model, and for the person, who chose no agent and wrote no plan. */
export interface PlanProblem { reason: string; person: string; todo: string }
export interface RepairedStep { agent: PlanAgent; /** Set when another agent than the planned one does it: what the plan said, and why not. */ instead?: { planned: string; why: string } }

const SEND_AGAIN = 'and send the list again';
const plain = (s: string) => s.toLowerCase().replace(/\b(?:the|agent|specialist|team)\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, '');

/** The one agent this name can mean: "Operations agent", "operation", "researcher". Null when none or several fit. */
export function agentNamed(name: string, agents: readonly PlanAgent[]): PlanAgent | null {
  const wanted = plain(name);
  if (!wanted) return null;
  const exact = agents.filter((a) => plain(a.id) === wanted || plain(a.name) === wanted);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  if (wanted.length < 5) return null;
  const close = agents.filter((a) => [plain(a.id), plain(a.name)].some((n) => n.length >= 5 && (n.startsWith(wanted) || wanted.startsWith(n))));
  return close.length === 1 ? close[0] : null;
}

const DOCUMENT = /\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|txt|md|rtf|od[tsp]|json|xml|ya?ml|log|html?|jpe?g|png|webp|mp3|wav|mp4|zip|mjs|cjs|tsx?|py|ps1|bat|cmd|sql|ini|toml)$/i; // not .js: "node.js" is no file, and one that is there counts anyway
const IN_A_FOLDER = /\b(?:(?:sub)?folders?|director(?:y|ies)|files in|(?:unter)?ordners?|dateien in)\b/i;
/** Work that a folder agent has no tools for. */
const OTHER_NEED = /\b(?:online|internet|web|web ?sites?|web ?pages?|websuche|webseiten?|google|news|public(?:ly)?|research|recherchier\p{L}*|reminders?|remind|calendar|appointments?|meetings?|e-?mails?|gmail|mail(?:box)?|commitments?|routines?|briefing|erinner\p{L}*|kalender\p{L}*|termine?)\b/iu;
const RULED_OUT = /\b(?:no|not|never|without|don['’]?t|nicht|kein\p{L}*|ohne)\b[^.;,\n]{0,40}/giu;

/** The file or folder an item works on, and whether it makes or changes it. Null: it only finds something out. */
export function fileWorkOf(brief: string, doneWhen: string, folder: string | null): { what: string; makes: boolean } | null {
  const files = namedInputs(`${brief}\n${doneWhen}`);
  const role = (f: string) => fileRoleInRequest(brief, f);
  const made = files.find((f) => role(f) === 'output') ?? namedInputs(doneWhen).find((f) => role(f) !== 'input');
  if (made) return { what: `the file ${made}`, makes: true };
  const read = files.find((f) => DOCUMENT.test(f) || (folder && !path.isAbsolute(f) && fs.existsSync(path.join(folder, f))));
  if (read) return { what: `the file ${read}`, makes: false };
  return IN_A_FOLDER.test(brief) ? { what: 'a folder', makes: false } : null;
}

/** File names and web addresses do not say what kind of work it is ("mail.csv", "news.txt"), nor does what the item rules out. */
function needsMoreThanFiles(brief: string): boolean {
  let words = brief;
  if (/\bhttps?:\/\//i.test(brief)) return true;
  for (const f of namedInputs(brief)) words = words.split(f).join(' ');
  return OTHER_NEED.test(words.replace(RULED_OUT, ' '));
}

const RUNS_CODE = /\b(?:run|execute|debug|compile|scripts?|programs?|source code|unit tests?|tests? (?:pass|fail)\w*|skript\w*|programm\w*)\b|\.(?:[mc]?[jt]sx?|py|ps1|sh|bat|cmd|rb|go|rs|java|cs|cpp)\b/i;
const FILE_TOOLS = ['read_file', 'list_directory', 'search_content', 'find_files', 'write_file', 'move_file', 'copy_file', 'create_office_document', 'export_document_pdf', 'pdf_merge', 'pdf_extract_pages'];

/** The agent for work on files in the list's folder: local only, and with the most tools for it; one that runs programs when the item needs that. */
export function folderAgentFor(brief: string, agents: readonly PlanAgent[]): PlanAgent | null {
  const able = agents.filter((a) => a.id !== 'reviewer' && a.workspaceRoots.length > 0 && a.egress === 'none' && a.tools.includes('read_file') && a.tools.includes('write_file'));
  if (RUNS_CODE.test(brief)) return able.find((a) => a.tools.includes('run_checks')) ?? null;
  const tools = (a: PlanAgent) => FILE_TOOLS.filter((t) => a.tools.includes(t)).length;
  return able.reduce<PlanAgent | null>((best, a) => (!best || tools(a) > tools(best) ? a : best), null);
}

/** Who does this item. `nr` and `title` are for the texts only. */
export function whoDoesIt(input: { planned: string; brief: string; doneWhen: string; title: string; nr: number; folder: string | null; isList: boolean; agents: readonly PlanAgent[] }): RepairedStep | { problem: PlanProblem } {
  const { agents, brief, isList } = input;
  const job = `${isList ? 'job' : 'step'} ${input.nr}${input.title ? ` ("${input.title.slice(0, 80)}")` : ''}`;
  const known = agents.find((a) => a.id === input.planned.trim().toLowerCase()) ?? agentNamed(input.planned, agents);
  if (known && (!isList || known.workspaceRoots.length)) return { agent: known };
  const work = isList ? fileWorkOf(brief, input.doneWhen, input.folder) : null;
  const more = needsMoreThanFiles(brief);
  if (known && (!work || (more && !work.makes))) return { agent: known };
  const other = work && !more ? folderAgentFor(brief, agents) : null;
  if (other) return { agent: other, instead: { planned: known?.name ?? input.planned.slice(0, 40), why: known ? 'works in no folder' : 'is no agent here' } };
  if (known) {
    return { problem: {
      reason: `step ${input.nr} for the ${known.name} agent: it is to make or check ${work!.what}, and this agent works in no folder. Make two items of it: one that finds the facts out, and one after it, for an agent that works with files, that writes them down (with "needs" on the first)`,
      person: `${job} needs files in your folder and something from outside it, and no agent can do both`, todo: `Write it as two jobs, one that finds it out and one that saves it, ${SEND_AGAIN}.`,
    } };
  }
  return { problem: {
    reason: `step ${input.nr} names the agent "${input.planned.slice(0, 60)}", which does not exist or is turned off. Available: ${agents.map((a) => a.id).join(', ')}`,
    person: `I could not tell which agent should do ${job}`, todo: `Say in that job what is to be made or found out, ${SEND_AGAIN}.`,
  } };
}

/**
 * A need that points at the item itself, at a later item or at none says nothing: a list keeps its order, and what an item really uses is read
 * from its words (itemNeeds). It is dropped. Only when the words use a file that a later item makes is the order itself wrong; that stays, and is refused.
 */
export function repairNeeds(items: ReadonlyArray<{ brief: string; doneWhen?: string; dependsOn?: number[] }>, existing = 0): { items: Array<number[]>; dropped: string[] } {
  const dropped: string[] = [];
  const kept = items.map((item, i) => (item.dependsOn ?? []).filter((d) => {
    if (d >= 0 && d < existing + i) return true;
    const later = d > existing + i ? items[d - existing] : undefined;
    if (later) {
      const made = namedInputs(`${later.brief}\n${later.doneWhen ?? ''}`).filter((f) => fileRoleInRequest(later.brief, f) === 'output');
      if (made.some((f) => usesFile(item.brief, f.replace(/\\/g, '/').split('/').pop()!) && fileRoleInRequest(item.brief, f) !== 'output')) return true;
    }
    dropped.push(`item ${existing + i + 1} does not need item ${d + 1}`);
    return false;
  }));
  return { items: kept, dropped };
}

const FILE = String.raw`[\p{L}\d_][\p{L}\d_./\\-]*\.[a-z][a-z0-9]{0,5}(?![\p{L}\d])`;
/** Files the person wrote one after the other: "a.ts, b.ts and c.ts", or one to a line. */
const IN_A_ROW = new RegExp(String.raw`${FILE}(?:\s*(?:[,;]|\n|\band\b|\bund\b)\s*(?:[-*•]\s*|\d+[.)]\s*)?${FILE}){3,}`, 'giu');
const nameOf = (file: string) => file.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
/**
 * The files of the person's own list that no job names. A list of 41 files became 37 jobs; the model saw it a moment later, stopped what it had
 * just started, and nothing ran all night (30 December 2026). Only when most of them are there: then the plan means to do them all.
 */
export function filesLeftOut(request: string, steps: ReadonlyArray<{ title: string; brief: string; doneWhen?: string }>): string[] {
  const wanted = [...new Map([...request.matchAll(IN_A_ROW)].flatMap((run) => [...run[0].matchAll(new RegExp(FILE, 'giu'))].map((m) => [nameOf(m[0]), m[0].replace(/\\/g, '/').split('/').pop()!] as const))).entries()];
  const said = new Set(steps.flatMap((s) => [...`${s.title}\n${s.brief}\n${s.doneWhen ?? ''}`.matchAll(new RegExp(FILE, 'giu'))].map((m) => nameOf(m[0]))));
  const missing = wanted.filter(([key]) => !said.has(key)); return missing.length && missing.length < wanted.length * 0.5 ? missing.map(([, name]) => name) : [];
}

// ---------------------------------------------------------------------------------------------------------------------
// A plan that is refused after all
// ---------------------------------------------------------------------------------------------------------------------

/** How often Core asks for the plan again in one turn. */
export const MAX_PLAN_REASKS = 2;
const PLAN_REFUSED = 'NOT DONE (plan refused by Pandesh Core before anything started): ';
export const planRefusedText = (p: PlanProblem) => `${PLAN_REFUSED}${p.reason}. Nothing was started and nobody was asked. Call mission_start again now with the whole plan and this put right; change nothing else in it.`;

type Call = { tool: string; status: string; result?: unknown };
const said = (c: Call) => String((c.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text ?? '');

export const NOT_COMPLETE = { person: 'the plan I made for it was not complete', todo: 'Send it again; if that does not help, send fewer jobs at a time or pick another model.' };
/** Core's guard against the same failed call again: what stood in the way is still the refusal before it. */
const SAME_CALL_AGAIN = /same arguments|identical/i;

/**
 * The plan Core refused last, when nothing was started and no other tool went on after it. A card the person declined is no such plan.
 * `lastResult`: the last tool result the model got; a call that does not fit the tool's form never becomes a recorded call.
 */
export function refusedPlan(calls: readonly Call[], lastResult = ''): PlanProblem | null {
  if (calls.some((c) => c.tool === 'mission_start' && c.status === 'completed')) return null;
  if (/^Validation failed for tool "mission_start":/.test(lastResult)) return { reason: `the call was not complete: ${lastResult.split('\n').slice(1, 6).map((l) => l.replace(/^[\s-]+/, '')).filter(Boolean).join('; ').slice(0, 400)}`, ...NOT_COMPLETE };
  let at = calls.length - 1;
  while (at >= 0 && (calls[at].tool === 'progress_guard' || (calls[at].tool === 'mission_start' && SAME_CALL_AGAIN.test(said(calls[at])) && !said(calls[at]).startsWith(PLAN_REFUSED)))) at -= 1;
  const last = calls[at];
  if (!last || last.tool !== 'mission_start') return null;
  const text = said(last).trim();
  if (!text.startsWith(PLAN_REFUSED)) return null;
  const problem = (last.result as { details?: { planProblem?: PlanProblem } }).details?.planProblem;
  return problem ?? { reason: text.slice(PLAN_REFUSED.length).split('. Nothing was started')[0], ...NOT_COMPLETE };
}

export const planReask = (p: PlanProblem) => `Pandesh Core: nothing is running yet. Your plan was refused: ${p.reason}. The user still wants the work done and is not asked about this. Do not answer in words. Call mission_start again now with the whole plan (all the same jobs in the same order, every limit the user set) and only this put right.`;

/** The last word to the person, in place of the model's. No status line, no file list: nothing was begun. */
export const planNotStartedReply = (p: PlanProblem, isList: boolean) => `**Nothing was started.** Your ${isList ? 'list' : 'work'} was not begun, because ${p.person}. ${p.todo}`;
