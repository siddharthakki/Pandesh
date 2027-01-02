/**
 * The lead's mission tools (see core/domain/missions.ts and missionRunner.ts).
 *
 * `mission_start` is how the lead hands over work that is too long to wait for: it writes the plan, Core checks every
 * step against the same boundaries a direct hand-off meets (the specialist exists and is on, the brief carries no
 * memory the specialist may not read, nothing it names is outside the specialist's scope, internet use has the
 * person's yes), stores the mission and returns at once. `mission_manage` reads progress, cancels or continues.
 *
 * These are plain tool objects for piAgentEngine; everything that needs the engine's own state comes in as a callback.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getAgentDefinition, listAgentDefinitions } from '../domain/agents';
import {
  createMission, findMission, getMission, listMissions, reopenMission, requestMissionCancel, similarFinishedMissions,
  addListItems, canContinueMission, checkMissionPlan, isItemDone, requestMissionPause, MAX_LIST_ITEMS, MAX_MISSION_STEPS, MISSION_FILE_GRANT_HOURS, type Mission, type MissionList, type MissionStepInput,
  personSeenSince,
} from '../domain/missions';
import { confinedRunnerFact, missionGrantFolder, NEW_DOCUMENTS_LINE } from '../domain/permissionModes';
import { cloudProviderLabel } from './attemptModelBackend';
import { leadModelPicked } from './missionModels';
import { filesLeftOut, NOT_COMPLETE, planRefusedText, repairNeeds, whoDoesIt, type PlanProblem, type RepairedStep } from './planRepair';
import { planByFiles } from './perFilePlan';
import { DEFAULT_LIST_WORK_MS, durationWords, isOpen, listSummary, listViewFile, MAX_LIST_WORK_MS } from './missionList';

/**
 * The specialists a mission can use, read from the agent definitions (built-in, overridden or custom): no list is kept
 * here, so a specialist the owner adds or turns off changes what the lead is offered without a code change. A
 * specialist is usable when it is on, has tools of its own, and at least one of them exists in this build.
 */
export interface RosterEntry { id: string; name: string; role: string; online: boolean; ready: boolean; missing: string[]; maxMinutes: number; canRunCommands: boolean }

export function missionRoster(db: CoreDatabase, knownToolNames?: readonly string[]): RosterEntry[] {
  const known = knownToolNames ? new Set(knownToolNames) : null;
  const exists = (pattern: string) => !known || (pattern.endsWith('*') ? [...known].some((n) => n.startsWith(pattern.slice(0, -1))) : known.has(pattern));
  return listAgentDefinitions(db)
    .filter((a) => a.id !== 'chief' && a.enabled && a.availability === 'available' && a.tools.length > 0)
    .map((a) => {
      const missing = a.tools.filter((t) => !exists(t));
      return { id: a.id, name: a.name, role: a.role, online: a.egress !== 'none', ready: missing.length < a.tools.length, missing, maxMinutes: Math.round(a.limits.maxWallSeconds / 60), canRunCommands: a.id !== 'reviewer' && a.tools.includes('run_checks') && exists('run_checks') };
    });
}

/**
 * Found live (2026-11-25): a request to sort the Gmail inbox became a mission whose two steps both went to the Reviewer,
 * which has read-only tools and no Gmail tools; the steps could not run and nothing changed. Sorting the mailbox
 * (gmail_plan_changes, then gmail_apply_plan with its approval card) belongs to the lead's own chat turn, so a step whose
 * brief needs those tools is refused for any specialist that does not hold them. Null = fine.
 */
const MAILBOX_SORT_TOOLS = ['gmail_plan_changes', 'gmail_apply_plan'];
/** "inbox" as a folder on this PC: in a path, next to "folder", or in quotes with files in the same sentence. */
const INBOX_FOLDER = /[\\/]inbox\b|\binbox[\\/]|\binbox\b['"`’”]?\s+(?:sub)?(?:folder|directory|dir)\b|\b(?:folder|directory|dir)\s+(?:called\s+|named\s+)?['"`‘“]?inbox\b|\bfiles?\b[^.\n]{0,40}['"`‘“]inbox['"`’”]/i;
/** "There is no email in this job", "do not use any gmail tool": the plan says that it is not about mail. */
const NOT_ABOUT_MAIL = /\b(?:no|not|never|without|isn't|don't)\b[^.;\n]{0,60}\b(?:gmail|e-?mails?|mailbox|mail)\b[^.;\n]*/gi;
/** A file or an export that has the mailbox in its name: "mailbox.csv", "the Gmail export". Work on it is work on files. */
const MAIL_IN_A_FILE = /\b(?:gmail|inbox|mailbox)(?:\.[a-z0-9]{2,5}\b|(?:['’]s)?[\s_-]+(?:data[\s_-]+)?(?:exports?|backups?|dumps?|takeout|csv|files?|zip)\b)/gi;
const MAILBOX_SORT_INTENT = /\b(?:gmail|inbox|mailbox)\b[^.\n]{0,80}\b(?:sort|organi[sz]e|clean(?:\s?up)?|archive|label|declutter|filter)\w*|\b(?:sort|organi[sz]e|clean(?:\s?up)?|archive|label|declutter)\w*\b[^.\n]{0,80}\b(?:gmail|inbox|mailbox)\b/i;

/**
 * The refusal only saves a specialist from work it has no tools for; it guards nothing (no specialist holds the Gmail tools). So a folder
 * that happens to be called "inbox" must never cause it: on 22 Dec 2026 "sort the 12 files in 'inbox' into subfolders" was refused as
 * Gmail work, and a right plan of the local model went to a bigger one, which was refused twice as well.
 */
export function mailboxSortStepRefusal(brief: string, agentTools: readonly string[], folder?: string | null): string | null {
  const names = MAILBOX_SORT_TOOLS.filter((t) => new RegExp(`\\b${t}\\b`).test(brief));
  const inboxFolder = INBOX_FOLDER.test(brief) || Boolean(folder && isFolder(path.join(folder, 'inbox')));
  const about = brief.replace(NOT_ABOUT_MAIL, ' ').replace(MAIL_IN_A_FILE, ' files ').replace(/\binbox\b/gi, (w) => (inboxFolder ? 'folder' : w));
  const needs = names.length > 0 || MAILBOX_SORT_INTENT.test(about);
  if (!needs) return null;
  const holds = (tool: string) => agentTools.some((p) => (p.endsWith('*') ? tool.startsWith(p.slice(0, -1)) : p === tool));
  if (MAILBOX_SORT_TOOLS.some(holds)) return null;
  return 'sorting the mailbox needs the Gmail preview and apply tools (gmail_plan_changes, gmail_apply_plan), which no specialist has; the lead does it in this chat instead, with the plan shown to the user for approval before anything changes';
}

function isFolder(p: string): boolean { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

function rosterText(roster: RosterEntry[]): string {
  return roster.filter((r) => r.ready).map((r) => `${r.id}: ${r.role}${r.online ? ' [may go online, with the user\'s OK]' : ' [local only]'}${r.id === 'reviewer' ? ' [only checks: it may re-run a project\'s own tests, it makes and changes nothing]' : r.canRunCommands ? ' [can run programs and commands]' : ' [cannot run programs or commands]'}`).join('; ');
}

export interface MissionToolDeps {
  db: CoreDatabase;
  attemptId: string;
  conversationId: string | null;
  clientId: string;
  workspaceRoot: string | null;
  defaults: { selectedProvider?: string | null; selectedModel?: string | null };
  runner: { start(missionId: string): void; cancel(missionId: string): void; listViewFolder?: string };
  /** Core's hand-off checks for one step (memory the agent may not read, targets outside its scope). Null = allowed. */
  checkStep: (agentId: string, brief: string) => string | null;
  /** One approval card; resolves to the approval id, or a refusal text for the model. */
  /** `folder`: the folder whose files the same card allows to change, when it does. */
  askInternet: (card: string, agents: string[], folder?: string) => Promise<{ ok: true; approvalId: string | null } | { ok: false; text: string }>;
  /**
   * Build 333: one card for the mission's file work in its folder. Absent, or fileGrantUseful false (an Auto folder already
   * covers the folder, or the folder is read-only): no card, and the steps ask as they did before.
   */
  askFiles?: (card: string, folder: string) => Promise<{ ok: true; approvalId: string | null } | { ok: false; text: string }>;
  fileGrantUseful?: (folder: string) => boolean;
  /**
   * Build 334: the free cloud model that could be offered right now (key delivered, verified free), or undefined. With none, no cloud
   * choice is shown. askCloud shows ONE separate card, off unless a person approves it; a refusal or no answer only means no cloud.
   */
  cloudOffer?: () => { provider: string; model: string } | undefined;
  askCloud?: (card: string, offer: { provider: string; model: string }) => Promise<{ ok: true; approvalId: string | null } | { ok: false; text: string }>;
  record: (eventType: string, metadata: Record<string, unknown>) => void;
  /** Tool names that exist in this turn's build, for specialist readiness. */
  knownToolNames?: () => string[];
  /** The user asked for an independent check: Core adds the review step whether or not the plan asks for it. */
  forceReview?: boolean;
  /** Test seam: where mission folders are created (default: Documents/Pandesh/Missions, or PANDESH_MISSIONS_DIR). */
  missionsRoot?: string;
}

/**
 * A mission started without a selected folder gets a new, empty folder of its own. Its specialists may read and write
 * there (each write still asks), and a reviewer can open what a maker left. Nothing that already exists on the PC
 * becomes reachable this way: the folder is created here and starts empty.
 */
export function createMissionFolder(objective: string, root?: string): string | null {
  try {
    const base = root ?? process.env.PANDESH_MISSIONS_DIR ?? path.join(os.homedir(), 'Documents', 'Pandesh', 'Missions');
    const slug = objective.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'mission';
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    let dir = path.join(base, `${stamp}-${slug}`);
    for (let i = 2; fs.existsSync(dir) && i < 50; i += 1) dir = path.join(base, `${stamp}-${slug}-${i}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return null;
  }
}

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean; details?: Record<string, unknown> };
const text = (t: string, isError = false, details?: Record<string, unknown>): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}), ...(details ? { details } : {}) });

const STEP_WORD: Record<string, string> = { pending: 'waiting', running: 'RUNNING', succeeded: 'done', unverified: 'done (not verified)', failed: 'FAILED', skipped: 'not started', cancelled: 'cancelled' };

/** A list can be long: finished items are counted, and what is open, running or next is named. */
function describeList(m: Mission, detail: 'line' | 'full'): string {
  const current = m.steps.find((s) => s.status === 'running');
  const head = `List ${m.id.slice(0, 12)} "${m.objective.slice(0, 120)}": ${m.status.replace(/_/g, ' ')} (${listSummary(m)}, started ${m.createdAt.slice(11, 16)} UTC)${current ? `; now: item ${current.idx + 1}, ${current.title}` : ''}`;
  if (detail === 'line') return head;
  const lines = [head];
  for (const s of m.steps.filter(isOpen).slice(0, 20)) lines.push(`  OPEN ${s.idx + 1}. ${s.title}: ${(s.cause?.text ?? s.error ?? 'did not finish').slice(0, 200)}`);
  for (const s of m.steps.filter((x) => isItemDone(x)).slice(-10)) lines.push(`  ${s.idx + 1}. ${s.title}: ${s.status === 'succeeded' ? 'done and checked' : `done, not checked (${(s.open[0] ?? '').slice(0, 120)})`}`);
  const next = m.steps.find((s) => s.status === 'pending');
  if (next) lines.push(`  next: ${next.idx + 1}. ${next.title}`);
  if (m.resultSummary) lines.push(`  Outcome: ${m.resultSummary}`);
  return lines.join('\n');
}

export function describeMission(db: CoreDatabase, m: Mission, detail: 'line' | 'full' = 'full'): string {
  const name = (id: string) => { try { return getAgentDefinition(db, id).name; } catch { return id; } };
  const done = m.steps.filter((s) => s.status === 'succeeded' || s.status === 'unverified').length;
  if (m.list) return describeList(m, detail);
  const head = `Mission ${m.id.slice(0, 12)} "${m.objective.slice(0, 120)}": ${m.status.replace(/_/g, ' ')} (${done}/${m.steps.length} steps done, started ${m.createdAt.slice(11, 16)} UTC)`;
  if (detail === 'line') {
    const current = m.steps.find((s) => s.status === 'running');
    return `${head}${current ? `; now: step ${current.idx + 1}, ${name(current.agentId)} agent, ${current.title}` : ''}`;
  }
  const lines = [head];
  for (const s of m.steps) {
    const tools = s.evidence?.verified.map((v) => v.tool).join(', ');
    lines.push(`  ${s.idx + 1}. ${name(s.agentId)} · ${s.title}: ${STEP_WORD[s.status] ?? s.status}${s.evidence?.seconds ? ` in ${s.evidence.seconds}s` : ''}${tools ? `; tools run: ${tools}` : ''}${s.error ? `; ${s.error.slice(0, 200)}` : ''}`);
  }
  if (m.resultSummary) lines.push(`  Outcome: ${m.resultSummary}`);
  return lines.join('\n');
}

/**
 * The user asked for work to be done while they keep talking ("meanwhile I want to keep talking to you", "do it in the
 * background", "while that runs"). That is a statement about HOW to work, and only a mission gives it: a direct tool
 * call or a hand-off the lead waits for both hold the conversation. Found live: on the same request a 9B lead started
 * a mission once and worked inline the next time. Core therefore decides the mode from the user's words and offers
 * the turn only the mission tools; the model still decides the plan.
 */
export function wantsBackgroundWork(request: string | null | undefined, state: { missionRunning?: boolean } = {}): boolean {
  const text = String(request ?? '').replace(/\s+/g, ' ').trim();
  if (text.length < 40) return false;
  if (/\b(?:don't|do not|no need to|not)\b[^.?!]{0,30}\b(?:background|meanwhile)\b/i.test(text)) return false;
  if (wantsListWork(request)) return true;
  // A long order describes the thing to be made: "a second tap while it runs does nothing" was taken for a wish to work in the background,
  // and one job became eight, each of which read everything anew (29 December 2026). How to work is said at its beginning or its end.
  return saysBackground(text.split(' ').length > LONG_ORDER_WORDS ? endsOf(text) : text, state);
}
const LONG_ORDER_WORDS = 120;
/** The first two and the last two sentences. */
function endsOf(text: string): string { const s = text.match(/[^.?!]+[.?!]*/g) ?? []; return s.length <= 4 ? text : [...s.slice(0, 2), ...s.slice(-2)].join(' '); }
function saysBackground(text: string, state: { missionRunning?: boolean }): boolean {
  if (NAMES_THE_BACKGROUND.test(text)) return true;
  // Words about talking say how to work only when there is work: "let's continue our conversation about the trip" is a conversation, and
  // "the installer is downloading; while it runs, what should I prepare?" a question (both ended in "Nothing was started", 2026-12-22).
  if (!GIVES_WORK.test(text)) return false;
  if (ASKS_TO_KEEP_TALKING.test(text.replace(ONLY_TALK, ' '))) return true;
  // "While that runs: what is the capital of Japan?" points at work that is already running (Build 180 in production:
  // the question started a second, duplicate mission and was never answered). With a mission running, such a phrase
  // alone asks for nothing new; with none running, it describes how the work in this very message should be done.
  return !state.missionRunning && REFERS_TO_RUNNING_WORK.test(text);
}

/**
 * The user gives several numbered jobs and says to work through them, or that they will be away meanwhile. Done in the chat, the first card
 * would wait for a person who is not there (live 2026-12-22: "work through this list ... I will not be here" stopped after a minute at the card
 * for the first of twelve files). A list asks once at its start. At least two numbered jobs, each on its own line: a question that contains
 * the word "list" is none. That the person is away, or wants things "one after another", counts only when there is work: lines that are jobs, or
 * "do these". Otherwise "what does overnight oats need?" with two points lost its answer (review of 2026-12-22).
 */
export function wantsListWork(request: string | null | undefined): boolean {
  const text = String(request ?? '');
  const items = [...text.matchAll(LIST_ITEM)].map((m) => m[1]);
  if (items.length < 2) return false;
  const words = text.replace(/\s+/g, ' ');
  if (/\b(?:don't|do not|not)\b[^.?!]{0,30}\b(?:start|begin|do (?:any|it|them) yet|in the background|as a list)\b/i.test(words)) return false;
  return /\b(?:work|go|get) (?:your way )?through (?:this|these|the|my|the following) (?:\w+ )?(?:list|jobs?|tasks?|items?|points?)\b/i.test(words)
    || ((/\bone after (?:another|the other)\b/i.test(words) || AWAY.test(words)) && givesJobs(text, items));
}
const LIST_ITEM = /^[ \t]*(?:\d{1,2}[.)]|[-*])[ \t]+(\S.{8,})$/gm;
/** The lines are jobs for Pandesh. Not: things to be reminded of, or points of a question ("what should I do when I am back?"). */
function givesJobs(text: string, items: readonly string[]): boolean {
  const before = text.slice(0, text.search(/^[ \t]*(?:\d{1,2}[.)]|[-*])[ \t]+\S/m)).replace(/\s+/g, ' ');
  if (/\bremind me\b/i.test(before) || /(?:^|[.!:,]\s*)(?:what|which|who|why|how|when|where|should|shall)\b[^.!?]*\?/i.test(before)) return false;
  if (/\b(?:do|handle|finish|complete|get through|take care of) (?:all (?:of )?)?(?:this|these|them|those|the following|the jobs|the tasks)\b/i.test(text.replace(LIST_ITEM, ' '))) return true;
  return items.filter((i) => !/\?\s*$/.test(i) && GIVES_WORK.test(i.replace(/^[*_]+/, ''))).length >= 2;
}
const AWAY = /\bI(?: am|'m|’m| will be|'ll be|’ll be)? (?:(?:will not|won't|won’t) be (?:here|there|around|at (?:my|the) (?:pc|computer|desk))|(?:going |gone )?(?:away|to bed|to sleep|asleep|offline)|(?:going |gone )?out(?= (?:tonight|today|tomorrow|now|all|for the|until|till|this|of the (?:office|house))\b|[.,;:!]|$))\b|\bwhile I(?: am|'m|’m)? (?:sleep|asleep|away|out(?! of (?!the (?:office|house)\b))|gone|not here)\b|\b(?:do|run|work|finish|complete|leave|let)\b[^.?!]{0,60}\bovernight\b|(?:^|[.!:] ?)overnight\s*[,:]|\bwhen I(?: am|'m|’m| get| come) back\b/i;

/** A work order: a verb of doing at the start of a sentence or clause, or after "please", "can you", "I want you to". Not "what should I prepare?". */
const GIVES_WORK = new RegExp(`(?:^|[.;:!?,\\n]\\s*|\\b(?:and|then|also|please|(?:can|could|would|will) you|(?:want|need|like) you to|go and)\\s+)(?:(?:and|then|also|please|now|just|first|meanwhile)\\s+){0,3}(?:${[
  'find', 'check', 'research', 'search', 'look (?:for|into|through|up|at)', 'go through', 'work (?:on|through|out)', 'do (?:this|these|that|it|the|all|some)', 'build', 'make', 'create', 'write', 'draft', 'prepare', 'produce', 'generate', 'render', 'design',
  'sort', 'organi[sz]e', 'clean', 'tidy', 'rename', 'move', 'copy', 'back up', 'collect', 'gather', 'extract', 'convert', 'translate', 'transcribe', 'summari[sz]e', 'compare', 'analy[sz]e', 'inspect', 'review', 'audit', 'investigate', 'diagnose', 'measure', 'count', 'calculate',
  'fix', 'repair', 'refactor', 'implement', 'test', 'run', 'scan', 'monitor', 'watch', 'update', 'install', 'download', 'list', 'read', 'plan', 'start', 'finish', 'complete', 'optimi[sz]e', 'put', 'save', 'merge', 'split', 'delete'].join('|')})\\b`, 'i');

/** The user's own words for "work on it apart from this conversation". */
const NAMES_THE_BACKGROUND = /\b(?:in the background|as a (?:background )?mission)\b/i;
const ASKS_TO_KEEP_TALKING = /\b(?:keep (?:talking|chatting|working) (?:to|with) you|keep (?:talking|chatting)\b|continue (?:talking|chatting|our conversation)|carry on (?:talking|chatting))\b|\b(?:meanwhile|in the meantime)\b[^.?!]{0,60}\b(?:talk|chat|ask you|conversation|other things)\b/i;
/** "Let's continue our conversation", "can we keep chatting about": the talk is what is asked for. */
const ONLY_TALK = /(?<!\b(?:meanwhile|in the meantime),? )\b(?:let['’]?s|let us|(?:can|could|shall|may) (?:we|I)|I(?:['’]d| would) (?:like|love) to|please)\s+(?:keep (?:talking|chatting)|continue (?:talking|chatting|our conversation)|carry on (?:talking|chatting))\b/gi;
/** Words that point at work in progress: a request for background work only when nothing is running yet. */
const REFERS_TO_RUNNING_WORK = /\bwhile (?:you|that|it|this) (?:works?|runs?|is running|is working)\b/i;

/** Whether Core is running a mission right now (any conversation: the user's "that" may have been started elsewhere). */
export function aMissionIsRunning(db: CoreDatabase): boolean {
  try { return listMissions(db, { activeOnly: true, limit: 1 }).length > 0; } catch { return false; }
}

/** What a turn that was asked to work in the background did about it, from its recorded tool calls. */
export function missionOutcome(calls: ReadonlyArray<{ tool: string; status: string }>): 'started' | 'managed' | 'refused' | 'none' {
  const starts = calls.filter((c) => c.tool === 'mission_start');
  if (starts.some((c) => c.status === 'completed')) return 'started';
  // Continuing a stopped mission is also real background work.
  if (calls.some((c) => c.tool === 'mission_manage' && c.status === 'completed' && /MISSION CONTINUED/.test(resultText(c)))) return 'started';
  if (starts.length) return 'refused';
  // The turn looked at, stopped or tried to continue an existing mission: that is an answer, not a missing start.
  return calls.some((c) => c.tool === 'mission_manage' && c.status === 'completed') ? 'managed' : 'none';
}

/** The reply only asks the user something back (what exactly, which folder): nothing was claimed, so nothing to correct. */
export function onlyAsksBack(reply: string): boolean {
  const text = reply.trim();
  if (!text.endsWith('?')) return false;
  return !/\b(?:i(?:'ve| have)\s+(?:started|launched|begun|kicked off|initiated|assigned|set up)|is (?:now )?(?:running|under way|underway|in progress)|(?:has|have) been (?:started|launched|assigned)|mission (?:started|is running))\b/i.test(text);
}

function resultText(call: unknown): string {
  const r = (call as { result?: { content?: Array<{ text?: string }> } }).result;
  return String(r?.content?.[0]?.text ?? '');
}

/** Why Core refused the last mission_start of the turn (its own words, one line). */
export function lastMissionRefusal(calls: ReadonlyArray<{ tool: string; status: string }>): string | null {
  const last = [...calls].reverse().find((c) => c.tool === 'mission_start' && c.status !== 'completed');
  const text = last ? resultText(last).replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, 300) : null;
}

/** Core's one request to a model that answered a background-work request in words. */
export const MISSION_START_REASK = 'Pandesh Core: the user asked for this to be done while they keep talking to you, and you have started nothing: this turn contains no mission_start call, so no specialist is working. Do not answer in words. Call mission_start now with the objective and one to three steps (each: agent, title, brief), and review set to true if the user asked for the work to be checked.';

/** The same for a list of jobs. */
export const LIST_START_REASK = 'Pandesh Core: the user gave you a list of jobs to be worked through without them, and you have started nothing: this turn contains no mission_start call. Do not answer in words. Call mission_start now with list=true, the objective with every limit the user set, and one step for each of their jobs, in their order (each: agent, title, brief, done_when; needs when a job uses the result of an earlier one). Leave out no job, also not one that looks impossible.';
export const LIST_TURN_FACT = 'A LIST OF JOBS: the user wants these jobs worked through one after another and may not be here meanwhile. Start it now with mission_start and list=true: one step for each of their jobs, in their order, with done_when, and needs when a job uses the result of an earlier one; put every limit they set into the objective. Your other tools are withheld for this turn: done here in the chat, the work would stop at the first question. Then tell them what you started.';

/**
 * Core's own reply when background work was asked for and no mission exists at the end of the turn. It replaces the
 * model's text: an account of a mission that was never started must not reach the user. (Worded without "in the
 * background", so the promise audit does not add a second correction to a statement that is already Core's.)
 */
export function missionNotStartedReply(model: string, refusal: string | null): string {
  return [
    '**Nothing was started.**',
    refusal
      ? `You asked me to work on this while we keep talking. I planned it, but Pandesh Core refused the plan: ${refusal}`
      : `You asked me to work on this while we keep talking, but the model answering this turn${model ? ` (${model})` : ''} did not hand the work to a specialist, even after Pandesh Core asked it to.`,
    'No specialist is working on it and no report will arrive.',
    refusal ? 'Tell me how to change the request and I will plan it again.' : 'Ask again, or pick another local model in the model menu and repeat the request.',
  ].join(' ');
}

/** What the lead is told about missions at the start of a turn: running ones anywhere, and this conversation's latest. */
export function missionTurnFact(db: CoreDatabase, conversationId: string | null, requestText: string): string | null {
  const parts: string[] = [];
  try {
    const running = listMissions(db, { activeOnly: true, limit: 5 });
    const recent = conversationId ? listMissions(db, { conversationId, limit: 3 }).filter((m) => m.status !== 'running' && Date.now() - Date.parse(m.updatedAt) < 2 * 3600_000) : [];
    if (running.length || recent.length) {
      parts.push('MISSIONS (background work Pandesh Core is running or ran for the user; live records, not memory):');
      for (const m of running) parts.push(`- ${describeMission(db, m, 'line')}${m.conversationId !== conversationId ? ' (started in another conversation)' : ''}`);
      for (const m of recent) parts.push(`- ${describeMission(db, m, 'line')}${m.reportMessageId ? '; its full report is in this conversation' : ''}`);
      parts.push('While a mission runs you stay free: answer the user\'s newest message normally. For "how is it going", "stop it", "continue it" call mission_manage; never guess a mission\'s progress or result.');
    }
    if (requestText.trim().length > 60) {
      const similar = similarFinishedMissions(db, requestText, 1)[0];
      if (similar) parts.push(`A SIMILAR MISSION FINISHED BEFORE (${similar.status.replace(/_/g, ' ')}), with this plan: ${similar.steps.map((s) => `${s.idx + 1}. ${s.agentId}: ${s.title}`).join('; ')}. Reuse the plan if it fits this request.`);
    }
  } catch { return null; }
  return parts.length ? parts.join('\n') : null;
}

/** Why this step cannot be done by this agent, for the model and for the person; null = fine. */
function stepProblem(deps: MissionToolDeps, agent: { id: string; name: string; tools: string[] }, step: { nr: number; title: string; brief: string }, isList: boolean): PlanProblem | null {
  const job = `${isList ? 'job' : 'step'} ${step.nr}${step.title ? ` ("${step.title.slice(0, 80)}")` : ''}`; const again = isList ? 'and send the list again' : 'and ask again';
  const mailbox = mailboxSortStepRefusal(`${step.brief} ${step.title}`, agent.tools, deps.workspaceRoot);
  if (mailbox) return { reason: mailbox, person: `${job} sorts your mailbox, which I can only do here in the chat, with you looking on`, todo: `Send that job on its own as a message, take it out ${again}.` };
  const blocked = deps.checkStep(agent.id, step.brief);
  return blocked ? { reason: blocked, person: `${job} is not allowed as it stands: ${blocked}`, todo: `Change that job or leave it out, ${again}.` } : null;
}

interface ListItemArgs { doneWhen?: string; dependsOn?: number[] }
/**
 * "done_when" and "needs" of one item; items are numbered from 1 for the model. `from` 0: this plan counts from 0.
 * (2026-12-22: Gemma planned five jobs rightly, numbered them from 0, and the approved list was refused.)
 */
function listItemArgs(s: Record<string, unknown>, from: 0 | 1 = 1): ListItemArgs {
  const needs = needNumbers(s).map((n) => n - from);
  return { doneWhen: String(s.done_when ?? '').trim(), ...(needs.length ? { dependsOn: needs } : {}) };
}

const needNumbers = (s: unknown): number[] => {
  const needs = (s as { needs?: unknown } | null)?.needs;
  return (Array.isArray(needs) ? needs : []).map(Number).filter(Number.isInteger);
};
/** A plan that names an item 0 counts from 0, when every "needs" then points to an earlier item. Any other plan counts from 1. */
function countsFrom(items: readonly unknown[]): 0 | 1 {
  const needs = items.map(needNumbers);
  return needs.some((n) => n.includes(0)) && needs.every((n, i) => n.every((d) => d >= 0 && d < i)) ? 0 : 1;
}

/** The person's limits for a list. An end time in the past or an unreadable one is refused, not ignored. */
export function listLimits(args: { hours?: unknown; until?: unknown }, now = Date.now()): MissionList | { problem: string } {
  const hours = args.hours === undefined || args.hours === null || args.hours === '' ? null : Number(args.hours);
  if (hours !== null && !(hours > 0)) return { problem: '"hours" must be a number above 0' };
  let until: string | null = null;
  if (typeof args.until === 'string' && args.until.trim()) {
    const at = /[zZ]$|[+-]\d\d:?\d\d$/.test(args.until.trim()) ? Date.parse(args.until.trim()) : NaN;
    if (!Number.isFinite(at)) return { problem: '"until" must be an ISO date-time with its offset, e.g. 2026-12-23T07:00:00+01:00' };
    if (at <= now) return { problem: `"until" (${args.until.trim()}) is in the past` };
    until = new Date(at).toISOString();
  }
  return { maxWorkMs: Math.min(MAX_LIST_WORK_MS, hours === null ? DEFAULT_LIST_WORK_MS : Math.round(hours * 3_600_000)), until };
}

export function buildMissionTools(deps: MissionToolDeps): Array<{ name: string; label: string; description: string; parameters: Record<string, unknown>; execute: (toolCallId: string, args: any) => Promise<ToolResult> }> {
  const { db } = deps;
  const roster = () => missionRoster(db, deps.knownToolNames?.());
  const available = () => { const ready = new Set(roster().filter((r) => r.ready).map((r) => r.id)); return listAgentDefinitions(db).filter((a) => ready.has(a.id)); };
  const rosterNow = roster();
  // No enum: a name that is only nearly right would fail before Core can put it right (planRepair).
  const agentIds = `One of: ${rosterNow.filter((r) => r.ready).map((r) => r.id).join(', ')}.`;
  /** What the person wrote for this answer; '' when it cannot be read. */
  const theirWords = (): string => { try { return db.get<{ t: string }>('SELECT r.currentMessage AS t FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [deps.attemptId])?.t ?? ''; } catch { return ''; } };
  let askedForLeftOut = false;
  const refused = (p: PlanProblem) => text(planRefusedText(p), true, { planProblem: p });

  const start = {
    name: 'mission_start',
    label: 'mission_start',
    description: `Start a mission: substantial work that runs in the BACKGROUND while you keep talking to the user. Use it when the work takes more than about a minute, has several parts, needs more than one specialist, or should be checked by a second specialist (inspect something then fix it then review it; research then write; produce a video, a report, a build). You write the plan as ordered steps, each for one specialist. Choose by what the work needs; the specialists available now are: ${rosterText(rosterNow)}. Later steps receive the earlier steps\' results. Give every step real work for that specialist\'s own tools, and use as many steps as the work really has, one outcome per step, up to ${MAX_MISSION_STEPS - 1} (a reviewer step may be added): the specialist that gathers the facts also analyses them, so never add a step that only thinks about an earlier step\'s result, and use coding when code has to be read, changed or run, and for any step that must run a program, a script or a command-line tool (live run 2026-12-10: a Blender step went to a specialist that had no way to run commands and nothing was made). Only a specialist marked [can run programs and commands] can do that. Do not add a reviewer step yourself. Set review=true to add an independent Reviewer step at the end that checks the real output; do that for anything the user will rely on. The call returns at once; a report is posted in this conversation when the mission ends. LIST: when the user gives a list of separate jobs to work through ("work through this list", "do these one after another", also for hours), set list=true: each job is one step with done_when, up to ${MAX_LIST_ITEMS} items; one runs at a time, a job that cannot be done is left open with its reason and the next one starts. Keep the user's jobs and their order, add none, and never drop one because it looks impossible. When the order is the same work for every file of a folder, give ONE job that says so: Pandesh makes the items itself, a few files each. For one quick specialist job whose answer the user is waiting for, use delegate_to_agent instead.`,
    parameters: {
      type: 'object',
      properties: {
        objective: { type: 'string', description: 'The outcome the user wants, in one or two sentences, including every limit they set (for example: do not publish, do not delete). At most 2000 characters.' },
        steps: {
          type: 'array', minItems: 1, maxItems: MAX_LIST_ITEMS,
          items: {
            type: 'object',
            properties: {
              agent: { type: 'string', description: agentIds },
              title: { type: 'string', description: 'Three to six words naming the step.' },
              brief: { type: 'string', description: 'For a specialist that has not seen this chat: what to do, the facts it needs, what to return, what done looks like. Your own words only.' },
              parallel: { type: 'boolean', description: 'true: this step does not need the result of the step before it and may run at the same time (independent work only).' },
              done_when: { type: 'string', description: 'list=true, required: what must be true for this job to be done, so that it can be checked (a file with its name and content, a test that passes).' },
              needs: { type: 'array', items: { type: 'number' }, description: 'list=true: the numbers (from 1) of the earlier jobs whose results this one needs. Leave out when it needs none: coming later in the list is no reason, and a job is skipped when one it needs stays open.' },
            },
            required: ['agent', 'title', 'brief'],
          },
        },
        list: { type: 'boolean', description: 'true: the steps are a list of separate jobs, worked through one at a time.' },
        hours: { type: 'number', description: 'list=true: the most hours to work, only when the user named one (default 8).' },
        until: { type: 'string', description: 'list=true: stop at this time, only when the user named one; ISO date-time with offset.' },
        review: { type: 'boolean', description: 'true: an independent Reviewer checks the result at the end.' },
      },
      required: ['objective', 'steps'],
    },
    execute: async (_toolCallId: string, args: any): Promise<ToolResult> => {
      if (!deps.conversationId) return text('NOT DONE: a mission needs a conversation to report into.', true);
      const objective = String(args?.objective ?? '').trim();
      const raw: unknown[] = Array.isArray(args?.steps) ? args.steps : [];
      let limits = args?.list === true ? listLimits(args) : null;
      if (limits && 'problem' in limits) return refused({ reason: limits.problem, person: `its time limit could not be used: ${limits.problem}`, todo: 'Say again until when, or for how many hours, it may work.' });
      const usable = new Map(available().map((a) => [a.id, a]));
      const steps: MissionStepInput[] = [];
      const from = countsFrom(raw);
      const instead: Array<NonNullable<RepairedStep['instead']> & { idx: number; by: string }> = [];
      for (const [i, r] of raw.entries()) {
        const s = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
        const planned = String(s.agent ?? '').trim(); const brief = String(s.brief ?? '').trim(); const title = String(s.title ?? '').trim();
        const does = whoDoesIt({ planned, brief, doneWhen: String(s.done_when ?? ''), title, nr: i + 1, folder: deps.workspaceRoot, isList: Boolean(limits), agents: [...usable.values()] });
        const agent = 'agent' in does ? usable.get(does.agent.id)! : null;
        const wrong = agent ? stepProblem(deps, agent, { nr: i + 1, title, brief }, Boolean(limits)) : null;
        const problem = 'problem' in does ? does.problem : wrong && { ...wrong, reason: `step ${i + 1} for the ${agent!.name} agent: ${wrong.reason}` };
        if (problem) {
          // A fixed rule would meet a stronger model too; a plan written wrongly would not.
          deps.record(wrong ? 'mission_plan_refused' : 'mission_plan_unclear', { step: i + 1, agentId: agent?.id ?? planned.toLowerCase().slice(0, 60), reason: problem.reason.slice(0, 300) });
          return refused(problem);
        }
        if ('instead' in does && does.instead) instead.push({ ...does.instead, idx: i, by: agent!.name });
        steps.push({ agentId: agent!.id, title: title || `${agent!.name} step`, brief, kind: agent!.id === 'reviewer' ? 'review' : 'work', parallel: s.parallel === true, ...(limits ? listItemArgs(s, from) : {}) });
      }
      // An order for every file of a folder is done file by file, whatever phases the plan made of it.
      const perFile = planByFiles(theirWords(), deps.workspaceRoot, steps, (id) => usable.get(id)!.egress === 'none' && usable.get(id)!.tools.includes('write_file'));
      if (perFile) {
        deps.record('mission_plan_repaired', { byFiles: perFile.files, steps: steps.length, items: perFile.steps.length });
        steps.splice(0, steps.length, ...perFile.steps); instead.length = 0;
        if (!limits) { const all = listLimits({}); if (!('problem' in all)) limits = all; }
      }
      const needs = limits ? repairNeeds(steps) : null;
      if (needs?.dropped.length) steps.forEach((s, i) => { if (needs.items[i].length) s.dependsOn = needs.items[i]; else delete s.dependsOn; });
      if (instead.length || needs?.dropped.length) deps.record('mission_plan_repaired', { agents: instead.map((x) => ({ step: x.idx + 1, planned: x.planned, by: x.by })), needsDropped: needs?.dropped ?? [] });
      /** Said on the start card and in the plan: another agent than the planned one does this item. */
      const doneBy = (i: number) => { const x = instead.find((e) => e.idx === i); return x ? ` (done by ${x.by}: ${x.planned || 'the planned agent'} ${x.why})` : ''; };
      // In a list every item is checked on its own; one review of everything at the end would add nothing Core can use.
      if (!limits && (args?.review === true || deps.forceReview === true) && usable.has('reviewer') && steps.length && steps[steps.length - 1].agentId !== 'reviewer') {
        steps.push({
          agentId: 'reviewer', kind: 'review', title: 'Independent review',
          brief: `Independently check the result of this mission against its objective: "${objective.slice(0, 600)}". The mission context lists the files the earlier steps left on disk and their reports. Inspect the real output with your tools (list_directory and read_file for text; media_inspect for a video, audio or image file, with a question naming what must be visible when the content of the pictures matters); do not rely on what the earlier agents say they did. Say which parts you measured, which you looked at, and which you could not check; list anything the objective asked for that is missing or empty. Report the verdict first (ready, fix first, or cannot verify), then each problem with the file it is in, then what you could not check. Change nothing.`,
        });
      }
      const leftOut = limits ? filesLeftOut(theirWords(), steps) : [];
      if (leftOut.length && !askedForLeftOut) {
        askedForLeftOut = true; deps.record('mission_plan_unclear', { reason: 'files of the request without an item', files: leftOut.length });
        return refused({ reason: `the user's list has ${leftOut.length} file${leftOut.length === 1 ? '' : 's'} that no item names: ${leftOut.slice(0, 40).join(', ')}. Give each its item, in the user's order`, person: 'the list I made left out some of your files', todo: 'Send it again; if that does not help, send fewer files at a time.' });
      }
      try { checkMissionPlan(db, { objective, steps, list: limits }); } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        if (/already running/.test(why)) return text(`NOT DONE (mission refused by Core): ${why}. Nothing was started and the user was not asked. Tell the user exactly that.`, true);
        return refused({ reason: why, ...NOT_COMPLETE });
      }
      const online = [...new Set(steps.filter((s) => usable.get(s.agentId)!.egress !== 'none').map((s) => usable.get(s.agentId)!.name))];
      let egressApprovalId: string | null = null;
      const ownFolder = deps.workspaceRoot ? null : createMissionFolder(objective, deps.missionsRoot);
      const dropOwnFolder = () => { if (ownFolder) { try { fs.rmdirSync(ownFolder); } catch { /* not empty or gone */ } } };
      // One approval for the mission instead of one per step: file work inside the mission's own folder. The folder is
      // frozen as its real path; commands, installs and anything outside it keep asking.
      const missionFolder = deps.workspaceRoot ?? ownFolder;
      const grantFolder = missionFolder && path.isAbsolute(missionFolder) ? missionGrantFolder(missionFolder) : null;
      // A whole drive or the whole home folder is not "the mission's folder": no blanket permission there, the steps keep asking.
      const tooBroad = Boolean(grantFolder) && (path.parse(grantFolder!).root.toLowerCase() === grantFolder!.toLowerCase() || grantFolder!.toLowerCase() === os.homedir().toLowerCase());
      const wantsFiles = Boolean(grantFolder && !tooBroad && deps.askFiles && steps.some((s) => s.kind === 'work') && (deps.fileGrantUseful?.(grantFolder) ?? true));
      // Build 334: with the confined runner ready, commands in the folder run without asking too: Windows holds them inside it.
      const filesLine = `${confinedRunnerFact()
        ? `Its agents may create and change files inside ${grantFolder}, and run commands there, without asking for each one, until the mission ends (${MISSION_FILE_GRANT_HOURS} hours at most). Commands run held inside that folder by Windows: they cannot change or delete anything outside it. To let them write there, Pandesh marks the folder with a Low integrity label; if Windows refuses, Pandesh asks for each command instead. Still asked each time: anything outside this folder, installs and network commands, and commands that throw away uncommitted work.`
        : `Its agents may create and change files inside ${grantFolder} without asking for each one, until the mission ends (${MISSION_FILE_GRANT_HOURS} hours at most). Still asked each time: anything outside this folder, running commands and installs.`} ${NEW_DOCUMENTS_LINE}`;
      let fileApprovalId: string | null = null;
      const what = limits ? `Pandesh wants to work through a list of ${steps.length} item${steps.length === 1 ? '' : 's'}: "${objective.slice(0, 200)}".\n${steps.slice(0, 30).map((s, i) => `${i + 1}. ${s.title.slice(0, 80)}${doneBy(i)}`).join('\n')}${steps.length > 30 ? `\n… and ${steps.length - 30} more` : ''}\nIt works for at most ${durationWords(limits.maxWorkMs)}${limits.until ? `, and starts no item after ${limits.until.slice(0, 16).replace('T', ' ')} UTC` : ''}, one item at a time, and gives way when you write.${deps.runner.listViewFolder ? ` Pandesh keeps a readable copy of the list in its own folder ${deps.runner.listViewFolder}; it puts nothing of its own into your folder.` : ''}` : `Pandesh wants to start a background mission: "${objective.slice(0, 200)}".`;
      if (online.length) {
        const asked = await deps.askInternet(`${what} In it, the ${online.join(' and ')} agent${online.length > 1 ? 's' : ''} may use the internet (public searches and public pages; nothing private is sent).${wantsFiles ? `\n${filesLine}` : ''}`, online, wantsFiles ? grantFolder! : undefined);
        if (!asked.ok) { dropOwnFolder(); return text(asked.text, true); }
        egressApprovalId = asked.approvalId;
        if (wantsFiles) fileApprovalId = asked.approvalId;
      } else if (wantsFiles) {
        const asked = await deps.askFiles!(`${what}\n${filesLine}`, grantFolder!);
        if (!asked.ok) { dropOwnFolder(); return text(asked.text, true); }
        fileApprovalId = asked.approvalId;
      }
      // Build 334: a separate, off-by-default choice. Only while a free cloud model is set up right now, it names that model; a decline,
      // no answer or an error means no cloud permission and the mission starts exactly as before.
      let cloudGrant: { approvalId: string; provider: string; model: string } | null = null;
      const cloudOffer = deps.askCloud && !leadModelPicked(db, deps.attemptId) ? deps.cloudOffer?.() : undefined; // a picked model is the only one
      if (cloudOffer && deps.askCloud) {
        try {
          const asked = await deps.askCloud(`Separate choice (it is off unless you approve this card): if the local models cannot finish a step of this mission, Pandesh may run that ONE step on the free cloud model ${cloudOffer.model} (${cloudProviderLabel(cloudOffer.provider)}).\nWhat is sent: only that step's request text and the results of earlier steps, and only if Pandesh finds nothing private in them. Your files, folders, attachments, email, calendar, memory, tasks and reminders are not sent: Pandesh does not give a cloud model the tools that read them. The mission's report says which step ran there. The permission ends with the mission. If you decline, nothing ever goes to a cloud model and the mission runs as before.`, cloudOffer);
          if (asked.ok && asked.approvalId) cloudGrant = { approvalId: asked.approvalId, provider: cloudOffer.provider, model: cloudOffer.model };
        } catch { cloudGrant = null; }
      }
      let mission: Mission;
      try {
        mission = createMission(db, {
          conversationId: deps.conversationId, parentAttemptId: deps.attemptId, clientId: deps.clientId, objective, steps,
          workspaceRoot: deps.workspaceRoot ?? ownFolder, selectedProvider: deps.defaults.selectedProvider ?? null, selectedModel: deps.defaults.selectedModel ?? null, egressApprovalId,
          fileGrant: fileApprovalId && grantFolder ? { approvalId: fileApprovalId, folder: grantFolder } : null,
          cloudGrant, list: limits,
        });
      } catch (err) {
        dropOwnFolder();
        return text(`NOT DONE (mission refused by Core): ${err instanceof Error ? err.message : String(err)}. Tell the user exactly that.`, true);
      }
      deps.record('mission_created', { missionId: mission.id, cloudGrant: mission.cloudGrantApprovalId ? { approvalId: mission.cloudGrantApprovalId, provider: mission.cloudGrantProvider, model: mission.cloudGrantModel } : null, fileGrant: mission.fileGrantApprovalId ? { approvalId: mission.fileGrantApprovalId, folder: mission.fileGrantFolder, expiresAt: mission.fileGrantExpiresAt } : null, steps: mission.steps.map((s) => ({ agent: s.agentId, title: s.title, kind: s.kind })) });
      deps.runner.start(mission.id);
      if (mission.list) {
        const items = mission.steps.map((s) => `${s.idx + 1}. ${s.title}${doneBy(s.idx)}`).join('\n');
        return text(`LIST STARTED in the background (id ${mission.id}): ${mission.steps.length} items, at most ${durationWords(mission.list.maxWorkMs)} of work.\n${items.slice(0, 4_000)}\n${mission.workspaceRoot ? `Folder: ${mission.workspaceRoot}\n` : ''}${deps.runner.listViewFolder ? `The list with its state (a view only): ${listViewFile(deps.runner.listViewFolder, mission.id)}\n` : ''}\n${leftOut.length ? `NOT IN THE LIST, although the user named them: ${leftOut.slice(0, 40).join(', ')}. Add them now with mission_manage (action add), or tell the user.\n` : ''}The items run on their own, one after another, and wait while the user is being answered. Progress shows on the card in this conversation; Core posts the report here when the list ends or stops. Your turn is finished: say in two sentences that you started and how many items there are. Do not describe any result: none exists yet.`, false,
          { missionId: mission.id, activity: { kind: 'tool', title: `List started: ${mission.steps.length} items`, excerpt: items.slice(0, 1_000) } });
      }
      const plan = mission.steps.map((s) => `${s.idx + 1}. ${usable.get(s.agentId)?.name ?? s.agentId}: ${s.title}`).join('\n');
      return text(`MISSION STARTED in the background (id ${mission.id}).\n${plan}\n${mission.workspaceRoot ? `Working folder (files the mission makes go here): ${mission.workspaceRoot}\n` : ''}\nThe steps run on their own now, one after another. Progress shows on the mission card in this conversation, anything that needs the user's OK appears there, and Core posts a full report here when it ends. Your turn is finished: tell the user in two or three sentences what you started and who does what, and that they can keep talking to you meanwhile. Do not wait for it, do not call mission_manage now, and do not describe any result: none exists yet.`, false,
        { missionId: mission.id, activity: { kind: 'tool', title: `Mission started: ${mission.steps.length} steps`, excerpt: plan } });
    },
  };

  const manage = {
    name: 'mission_manage',
    label: 'mission_manage',
    description: 'Look at or control a background mission. action "status": progress of each step, the tools that really ran and any failure (use it whenever the user asks how the work is going; never answer that from memory). "cancel": stop it now; finished steps are kept. "continue": pick up a failed, cancelled, paused or interrupted mission from its first unfinished step. "pause": a list only; it finishes the item it is on and then waits to be continued. "add": put more jobs at the end of a list that is running (items: agent, title, brief, done_when, needs). A list that ended with open items can be continued too: only those run again. Leave "mission" empty for the most recent one.',
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['status', 'cancel', 'pause', 'continue', 'add'] }, items: { type: 'array', description: 'action add only.', items: { type: 'object', properties: { agent: { type: 'string', description: agentIds }, title: { type: 'string' }, brief: { type: 'string' }, done_when: { type: 'string' }, needs: { type: 'array', items: { type: 'number' } } }, required: ['agent', 'title', 'brief', 'done_when'] } }, mission: { type: 'string', description: 'A mission id (msn_…); empty = the most recent one.' } },
      required: ['action'],
    },
    execute: async (_toolCallId: string, args: any): Promise<ToolResult> => {
      const action = String(args?.action ?? 'status');
      const wanted = String(args?.mission ?? '').trim();
      let mission: Mission | null = null;
      if (wanted) {
        mission = findMission(db, wanted) ?? listMissions(db, { limit: 50 }).find((m) => m.id.startsWith(wanted)) ?? null;
        if (!mission) return text(`NOT DONE: there is no mission "${wanted}".`, true);
      } else {
        const here = deps.conversationId ? listMissions(db, { conversationId: deps.conversationId, limit: 5 }) : [];
        const all = listMissions(db, { limit: 20 });
        // Build 326 (audit C2): "continue" and "cancel" without an id act on a mission of THIS conversation only. Another
        // conversation's mission is never resumed or stopped by a guess; the reply names it and asks for its id.
        const changes = (action === 'continue' || action === 'cancel' || action === 'pause' || action === 'add') && Boolean(deps.conversationId);
        if (changes) {
          const qualifies = (m: Mission) => (action === 'continue' ? canContinueMission(m) : (m.status === 'running' || (m.status === 'paused' && action !== 'pause')) && ((action !== 'add' && action !== 'pause') || m.list !== null));
          const elsewhere = all.find((m) => m.conversationId !== deps.conversationId && qualifies(m));
          mission = here.find(qualifies) ?? null;
          if (!mission && elsewhere) {
            return text(`NOT DONE: there is no mission in this conversation to ${action}, but there is one in another conversation (${describeMission(db, elsewhere, 'line')}). Nothing was changed. To ${action} that one, give its mission id (${elsewhere.id}) or open that chat.`, true);
          }
          mission = mission ?? here.find((m) => m.status === 'running') ?? here[0] ?? null;
          if (!mission) return text('There are no missions in this conversation: nothing is running in the background here and none has run.');
        } else {
          mission = (action === 'continue' ? [...here, ...all].find((m) => canContinueMission(m)) : null)
            ?? here.find((m) => m.status === 'running') ?? all.find((m) => m.status === 'running') ?? here[0] ?? all[0] ?? null;
          if (!mission) return text('There are no missions yet: nothing is running in the background and none has run.');
        }
      }
      if (action === 'add') {
        const ready = new Map(available().map((a) => [a.id, a]));
        const items: MissionStepInput[] = [];
        for (const [i, r] of (Array.isArray(args?.items) ? args.items : []).entries()) {
          const s = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
          const nr = mission.steps.length + i + 1; const brief = String(s.brief ?? '').trim(); const title = String(s.title ?? '').trim();
          const does = whoDoesIt({ planned: String(s.agent ?? ''), brief, doneWhen: String(s.done_when ?? ''), title, nr, folder: mission.workspaceRoot, isList: true, agents: [...ready.values()] });
          if ('problem' in does) return text(`NOT DONE (refused by Pandesh Core): new item ${i + 1}: ${does.problem.reason}. Nothing was added.`, true);
          const agent = ready.get(does.agent.id)!;
          // The person's one yes covered the agents they saw: an item that would go online on a list without that yes needs its own list.
          if (agent.egress !== 'none' && !mission.egressApprovalId) return text(`NOT DONE: new item ${i + 1} needs the internet, and this list was allowed without it. Nothing was added; start it as a list of its own.`, true);
          const wrong = stepProblem(deps, agent, { nr, title, brief }, true);
          if (wrong) return text(`NOT DONE (refused by Pandesh Core): new item ${i + 1}: ${wrong.reason}. Nothing was added.`, true);
          if (does.instead) deps.record('mission_plan_repaired', { agents: [{ step: nr, planned: does.instead.planned, by: agent.name }], needsDropped: [] });
          items.push({ agentId: agent.id, title: title || `${agent.name} item`, brief, kind: agent.id === 'reviewer' ? 'review' : 'work', ...listItemArgs(s) });
        }
        repairNeeds(items, mission.steps.length).items.forEach((kept, i) => { if (kept.length) items[i].dependsOn = kept; else delete items[i].dependsOn; });
        try { mission = addListItems(db, mission.id, items); } catch (err) { return text(`NOT DONE: ${err instanceof Error ? err.message : String(err)}. Nothing was added.`, true); }
        deps.record('mission_items_added', { missionId: mission.id, items: items.length });
        return text(`ADDED ${items.length} item${items.length === 1 ? '' : 's'} to the end of the list.\n${describeMission(db, mission, 'line')}`);
      }
      if (action === 'pause') {
        try { mission = requestMissionPause(db, mission.id); } catch (err) { return text(`NOT DONE: ${err instanceof Error ? err.message : String(err)}.`, true); }
        deps.record('mission_pause_requested', { missionId: mission.id });
        return text(`PAUSE REQUESTED: the list finishes the item it is on and then waits. Nothing is lost; "continue" goes on from there.\n${describeMission(db, mission, 'line')}`);
      }
      if (action === 'cancel') {
        // Only the person takes back what they asked for. One started in this very answer is not wrong because an item is missing.
        if (mission.parentAttemptId === deps.attemptId && mission.status === 'running' && !personSeenSince(db, mission.conversationId, mission.createdAt)) {
          return text(`NOT CANCELLED: you started this in this answer and the user did not ask to stop it. It goes on. ${mission.list ? 'If items are missing, add them with action "add". ' : ''}Then tell the user in two sentences what is running.\n${describeMission(db, mission, 'line')}`, true);
        }
        if (mission.status !== 'running' && mission.status !== 'paused') return text(`Nothing to cancel: ${describeMission(db, mission, 'line')}.`);
        requestMissionCancel(db, mission.id);
        deps.runner.cancel(mission.id);
        deps.record('mission_cancel_requested', { missionId: mission.id });
        if (mission.status === 'paused') return text(`STOPPED. ${describeMission(db, getMission(db, mission.id), 'line')}`);
        return text(`CANCEL REQUESTED for mission ${mission.id}. The step that is running is being stopped; steps that already finished are kept. Tell the user it is stopping; Core posts the final state in this conversation.\n${describeMission(db, getMission(db, mission.id))}`);
      }
      if (action === 'continue') {
        if (!canContinueMission(mission)) return text(`NOT DONE: ${describeMission(db, mission, 'line')}. Only a failed, cancelled, paused or interrupted mission, or a list with open items, can be continued.`, true);
        try { mission = reopenMission(db, mission.id); } catch (err) { return text(`NOT DONE: ${err instanceof Error ? err.message : String(err)}`, true); }
        deps.record('mission_continued', { missionId: mission.id });
        deps.runner.start(mission.id);
        const unknown = mission.steps.filter((s) => s.status === 'failed' && s.cause?.kind === 'unknown').map((s) => s.idx + 1);
        return text(`MISSION CONTINUED in the background from its first unfinished step.\n${describeMission(db, mission)}\n${unknown.length ? `Item ${unknown.join(', ')} is NOT done again by this: something it did may have happened. A card asks the user about it; only their yes there repeats it. Say so.\n` : ''}Tell the user it is running again; do not describe results that do not exist yet.`);
      }
      return text(`${describeMission(db, mission)}\n\nThis is the live record. Report it as it is; a step that is not "done" has produced nothing yet.`);
    },
  };

  return [start, manage];
}
