/**
 * The rules about tool calls, as one ordered list (step 3 of toolPipeline.ts). Each rule looks at one call and the facts of the
 * turn and says nothing, or: change the arguments, use another tool, already done, refuse. Where Core knows the right call it is
 * made; a rule refuses only where the person's wish, their work or their data stands against it, or where nothing right is known.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { DRIVE_ANSWER_MS, wakeDrives } from './driveAwake';
import { foreignIdsInMessage, type JournalScope } from '../domain/toolJournal';
import { isBatch, isBatchTool, itemsOf } from './fileBatch';
import { asksAReader, NOT_ASKED_REFUSAL } from './continuePush';
import { believedNow, checkCommit, diskState } from './fileCommit';
import { wasFolderBusy } from './folderTurn';
import { keptFilesRule, ruleCovers } from './keptFiles';
import { repeatedCommandRefusal } from './keepGoing';
import { noSuchDocument } from './missingAttachment';
import { changesFile, officeRebuildRefusal, officeReopenRefusal } from './officeCom';
import { officeKindOf } from './officeDocuments';
import { asksOnlyAbout } from './officeLook';
import { blocksToMarkdown, contentToCsv, docxToMarkdown } from './officeMarkdown';
import { namedInstead } from './otherFile';
import { explorerRequestRefusal, operatorBypassRefusal, operatorReopenRefusal, operatorShellBypassRefusal } from './operatorCapability';
import { fillToday, PDF_IN_ONE_CALL, PLACEHOLDER_ONLY, wantsOnlyAPdf } from './placeholderContent';
import { earlierFileResult, fileWriteNotDone, findPriorTwin, ONCE_PER_TURN_TOOLS, predecessorChain, reconcileFileWrite, reconcileOwnAction, RECONCILABLE_TOOLS, replayRefusal, unreadEarlierWrite } from './replayGuard';
import { filesChanged, limitAgainst, namedInCommand, type FileTarget } from './statedLimits';
import type { Args, PipelineCall, Policy, Verdict } from './toolPipeline';
import { isConsequentialTool } from './turnOutcome';

export interface RecordedCall { tool: string; args?: unknown; status: string; result?: unknown; callId?: string }

/** What the rules may look at. */
export interface TurnFacts {
  db: CoreDatabase;
  attemptId: string;
  conversationId: string | null;
  requestText: string;
  /** What the person wrote in this conversation before, oldest first. */
  earlierRequests: () => readonly string[];
  /** Asks the person whether these files may be changed against what they said; null when they say yes, else why not. */
  askAboutLimit: (tool: string, files: readonly string[], sentence: string) => Promise<string | null>;
  workspace: string | null;
  /** The calls of this turn, a finished one with its result. */
  calls: readonly RecordedCall[];
  has: (tool: string) => boolean;
  /** Core asked the model to go on and the person ordered nothing: only this kind of tool may run. */
  onlyLookups: ((tool: string) => boolean) | null;
  missionStarted: boolean;
  scheduledRun: () => boolean;
  journalScope: JournalScope | null;
  memory: CallMemory;
  /** The progress guard's word about this call. */
  guard: (tool: string, args: Args) => { reason: string; terminate: boolean } | null;
  textOf: (result: unknown) => string;
}

const signature = (tool: string, args: unknown): string => `${tool}:${JSON.stringify(args ?? {}, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v))}`;
const shapeOf = (text: string): string => text.replace(/\d{10,}/g, '#').replace(/[a-z]+_[0-9a-f]{8}-[0-9a-f-]{27}/gi, '#').slice(0, 4000);
/** Whether a repeated read brought something new. */
export const resultFingerprint = (text: string): string => `${text.length}:${shapeOf(text)}`;

/** A write that Core held back to read its sources first: the same call is expected again. */
export const heldBack = (text: string): boolean => text.startsWith('NOT WRITTEN YET:');

/** What this turn's calls came to, by tool and arguments: an identical call that failed, or that gave the same thing, teaches nothing. */
export class CallMemory {
  private readonly failedCalls = new Map<string, string>();
  private readonly results = new Map<string, { shape: string; count: number }>();
  /** Commands that did not start because another job was at work in the folder: each may be sent once more. */
  private readonly busy = new Set<string>();
  private refused = 0;

  /** The text of a refusal, and whether the turn ends (the third one); null when the call may run. */
  before(call: PipelineCall): { reason: string; terminate: boolean; event: string } | null {
    const key = signature(call.tool, call.args);
    const same = this.results.get(key);
    const failure = this.failedCalls.get(key);
    if ((!same || same.count < 3) && failure === undefined) return null;
    this.refused += 1;
    const what = same && same.count >= 3
      ? { event: 'repeated_same_result_refused', reason: `Not run: this exact ${call.tool} call already returned the same result ${same.count} times in this turn; running it again changes nothing. Use that result and do the next step with another tool, or stop and tell the user plainly what is blocking you.` }
      : { event: 'repeated_failed_call_refused', reason: `Not run: this exact ${call.tool} call already failed in this turn (${String(failure).slice(0, 300)}). Change the arguments using what that error told you, or stop and tell the user plainly what is blocking you.` };
    return { ...what, terminate: this.refused >= 3 };
  }

  /** Returns true when a change on disk made the earlier failures say nothing any more. */
  after(call: PipelineCall, text: string, outcome: { failed: boolean; stopped: boolean }): boolean {
    const key = signature(call.tool, call.args);
    if (outcome.failed) {
      if (wasFolderBusy(text) && !this.busy.has(key)) { this.busy.add(key); return false; }
      // A write held back for missing evidence may be repeated once that is read; placeholder content sent again is decided on the card.
      if (!outcome.stopped && !heldBack(text) && !text.startsWith(PLACEHOLDER_ONLY)) this.failedCalls.set(key, text || 'it failed');
      return false;
    }
    const shape = shapeOf(text); const before = this.results.get(key);
    this.results.set(key, before?.shape === shape ? { shape, count: before.count + 1 } : { shape, count: 1 });
    // An app that was opened or worked in stands differently now: a step that failed in it before may be right.
    if (/^operate_(?!read)/.test(call.tool)) { for (const k of [...this.failedCalls.keys()]) if (k.startsWith('operate_')) this.failedCalls.delete(k); }
    if (!/^(?:write_file|edit_file|apply_patch|delegate_to_opencode|delegate_to_agent)$|^propose_|file_change/.test(call.tool)) return false;
    // The same test after a real change is a new question, also when it gave the same answer three times before. The write itself still counts.
    for (const k of [...this.results.keys()]) if (k !== key) this.results.delete(k);
    if (!this.failedCalls.size) return false;
    this.failedCalls.clear(); this.results.clear(); this.refused = 0;
    return true;
  }
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const refuse = (reason: string | null, terminate?: boolean): Verdict | null => (reason ? { kind: 'refuse', reason, ...(terminate ? { terminate } : {}) } : null);
const full = (file: string, turn: TurnFacts): string => path.resolve(turn.workspace ?? '.', file);
const base = (file: string): string => path.basename(file.replace(/\\/g, '/'));
const withEnding = (file: string, ending: string): string => file.replace(/\.[A-Za-z0-9]{1,5}$/, '') + ending;
/** The file a call writes or opens. */
const fileOf = (args: Args): string => text(args.filePath) || text(args.path);

/** The content of an Office call as a file of another kind, made with the tool that writes that kind. */
function contentAs(ending: string, call: PipelineCall, output: string, turn: TurnFacts): Verdict | null {
  const markdown = () => blocksToMarkdown(call.args.blocks, call.args.title);
  const overwrite = call.args.overwrite === true ? { overwrite: true } : {};
  if (ending === '.pdf') {
    const content = turn.has('export_document_pdf') ? markdown() : null;
    return content ? { kind: 'use', tool: 'export_document_pdf', args: { markdown: content, output, ...(text(call.args.title) ? { title: call.args.title } : {}), ...overwrite }, note: `the file is a PDF, so ${base(output)} was made with export_document_pdf from the same content` } : null;
  }
  if (!turn.has('write_file')) return null;
  const content = ending === '.csv' ? contentToCsv(call.args) : /^\.(?:md|markdown|txt)$/.test(ending) ? markdown() : null;
  // The Office tool never replaces a file without the order to; write_file would.
  if (content && call.args.overwrite !== true && fs.existsSync(full(output, turn))) return refuse(`NOT DONE: "${base(output)}" already exists and was left unchanged; use another name, or pass overwrite=true only if the person asked to replace it. Nothing was done and no approval was asked.`);
  return content ? { kind: 'use', tool: 'write_file', args: { filePath: output, content }, note: `${base(output)} is no Office file, so the same content was written with write_file` } : null;
}

/** The text editor the person wants the work done in: "In Notepad++, open a.txt ...", "open a.txt with Notepad". */
function editorNamed(request: string): string | null {
  const EDITOR = '(Notepad\\+\\+|Notepad|WordPad|Editor)(?![\\p{L}\\d+])';
  for (const clause of request.split(/(?<=[.!?])\s+|\n+/)) {
    const m = new RegExp(`(?<!\\p{L})(?:in|im|with|using|mit)\\s+(?:the\\s+|dem\\s+)?${EDITOR}`, 'iu').exec(clause);
    if (m && /(?<!\p{L})(?:open|change|replace|add|write|type|insert|edit|save|öffne\p{L}*|änder\p{L}*|ersetz\p{L}*|schreib\p{L}*|füg\p{L}*|speicher\p{L}*|trag\p{L}*)(?!\p{L})/iu.test(clause) && !/\b(?:not|don't|without)\b|(?<!\p{L})(?:nicht|ohne|kein\p{L}*)(?!\p{L})/iu.test(clause.slice(Math.max(0, m.index - 30), m.index + 4))) return /^editor$/i.test(m[1]) ? 'Notepad' : m[1];
  }
  return null;
}

/** The folder a request names by its full path, without the words after it; '' when it names none, null when it is not there. */
function folderNamed(request: string): string | null {
  const m = /(?<![\p{L}\d])[a-z]:[\\/][^"<>|?*\r\n]*/iu.exec(request); if (!m) return '';
  for (let p = m[0].trim(); p.length > 2; p = p.replace(/(?:[\s,;.:)'’”]+|[^\s,;.:)'’”]+)$/u, '')) {
    try { return fs.statSync(p).isDirectory() ? path.resolve(p) : path.dirname(path.resolve(p)); } catch { /* a word shorter */ }
    if (/^[a-z]:[\\/]?$/i.test(p)) break;
  }
  return null;
}

export const TOOL_POLICIES: readonly Policy<TurnFacts>[] = [
  // ---- the disk: woken before any rule or tool asks it something
  { id: 'drive-awake', event: 'drive_did_not_answer', decide: async ({ args }, turn) => {
    const silent = await wakeDrives([args, turn.workspace]);
    return refuse(silent.length ? `NOT DONE: ${silent.join(' and ')} did not answer within ${DRIVE_ANSWER_MS / 1000} seconds. The drive or the device behind it is asleep, switched off or not connected. Nothing was read or changed. Tell the user which one it is; try once more only if they say it is on.` : null);
  } },
  // ---- the turn itself
  { id: 'only-lookups', event: 'unasked_action_refused', decide: ({ tool, args }, turn) => refuse(turn.onlyLookups && !turn.onlyLookups(tool) && !asksAReader(tool, args) ? NOT_ASKED_REFUSAL : null) },
  { id: 'going-in-circles', decide: ({ tool, args }, turn) => { const g = turn.guard(tool, args); return g && { kind: 'refuse', ...g }; } },
  // Found live: after mission_start the lead also called a production tool itself, so the same work was asked for twice.
  { id: 'mission-has-the-work', event: 'tool_after_mission_start_refused', decide: ({ tool }, turn) => refuse(turn.missionStarted && !/^(?:mission_manage|update_task_outcome|update_plan)$/.test(tool)
    ? 'NOT DONE (refused by Pandesh Core): you started a mission in this turn and its specialists are doing this work in the background; doing it here too would do it twice. End your turn now: tell the user what you started, who does what, and that they can keep talking to you.' : null) },

  // ---- the right tool for what was asked
  // A file the app saved in this turn is reopened in the app, which shows it and reads it back.
  { id: 'reopen-in-the-app', once: ({ args }) => ({ about: fileOf(args), doubt: `` }), event: 'operator_reopen_redirected', tools: ['open_local_file'], decide: ({ args }, turn) => {
    const refusal = operatorReopenRefusal(fileOf(args), turn.workspace, [...turn.calls]);
    if (!refusal) return null;
    const app = [...turn.calls].reverse().map((c) => (/^operate_(?:act|send)$/.test(c.tool) && c.status === 'completed' ? text((c.args as Args | undefined)?.app) : '')).find(Boolean);
    return app && turn.has('operate_act') ? { kind: 'use', tool: 'operate_act', args: { app, steps: [{ action: 'open_file', text: full(fileOf(args), turn) }] }, note: 'the file was saved in the app, so it was reopened there and read back' } : refuse(refusal);
  } },
  { id: 'in-the-named-editor', once: ({ args }) => ({ about: fileOf(args), doubt: `${base(fileOf(args))} was changed directly, not in the app you named` }), event: 'operator_bypass_refused', tools: ['write_file', 'edit_file', 'apply_patch'], decide: ({ args }, turn) => {
    const app = editorNamed(turn.requestText);
    if (!app || !turn.has('operate_open_app') || turn.calls.some((c) => /^operate_/.test(c.tool))) return null;
    const file = fileOf(args);
    return refuse(`NOT DONE: the user asked for this in ${app}, so it is done there and not on the file behind it. Nothing was changed. First operate_open_app {app: "${app}"}, then operate_act with {action: "open_file", text: "${file ? full(file, turn) : '<full path>'}"} and the change (replace_text, insert_text or append_text), then {action: "hotkey", keys: ["ctrl","s"]}. If ${app} cannot be opened, change the file directly and say so.`);
  } },
  { id: 'saved-in-the-app-not-by-command', once: ({ args }) => ({ about: '', doubt: `a file was written with a command, not saved in the app you named` }), event: 'operator_bypass_refused', tools: ['run_checks', 'run_command'], decide: ({ args }, turn) => refuse(operatorShellBypassRefusal(String(args.command ?? ''), [...turn.calls], turn.requestText)) },
  { id: 'work-in-file-explorer', once: ({ args }) => ({ about: text(args.from) || fileOf(args) || text(args.name), doubt: `this was done directly, not in a File Explorer window` }), event: 'operator_bypass_refused', tools: ['open_app', 'copy_file', 'move_file'], decide: ({ tool, args }, turn) => {
    const refusal = explorerRequestRefusal(tool, args, turn.requestText, [...turn.calls], turn.has('operate_open_app'));
    const folder = text(args.folder) || text(args.path) || turn.workspace;
    return refusal && tool === 'open_app' && folder ? { kind: 'use', tool: 'operate_open_app', args: { app: 'explorer', folder: full(folder, turn) }, note: 'File Explorer was opened with operate_open_app, so that you can work in the window with operate_act' } : refuse(refusal);
  } },
  // Without a folder File Explorer is not opened; the one that is worked in is known (2026-12-23: the same call, refused, was sent until the turn ended).
  { id: 'explorer-shows-the-folder', event: 'explorer_folder_filled_in', tools: ['operate_open_app'], decide: ({ args }, turn) => {
    if (!/^(?:(?:file|windows|datei)[ -]?)?explorer(?:\.exe)?$/i.test(text(args.app)) || text(args.folder)) return null;
    const inRequest = folderNamed(turn.requestText);
    const named = text(args.path) || text(args.directory) || inRequest;
    if (!named && (!turn.workspace || inRequest === null)) return null;
    const { path: _path, directory: _directory, ...rest } = args; const folder = named ? full(named, turn) : turn.workspace!;
    return { kind: 'args', args: { ...rest, folder }, note: `File Explorer needs a folder to show, so it was opened on ${folder}` };
  } },
  // Opened with open_app, the window counts as the person's own, and Pandesh then refuses to work in it (2026-12-23).
  { id: 'work-in-the-app', event: 'app_opened_to_work_in', tools: ['open_app'], decide: ({ args }, turn) => {
    const app = text(args.name);
    const worksInIt = app && turn.requestText.toLowerCase().includes(app.toLowerCase()) && /\b(?:type|write|save|enter|click|paste|draw|fill|add|change|replace|insert)\b|(?<!\p{L})(?:tipp\p{L}*|schreib\p{L}*|speicher\p{L}*|klick\p{L}*|zeichne\p{L}*|füg\p{L}*|änder\p{L}*|ersetz\p{L}*|trag\p{L}*)(?!\p{L})/iu.test(turn.requestText);
    const triedBefore = turn.calls.some((c) => c.tool === 'operate_open_app');
    return worksInIt && !triedBefore && turn.has('operate_open_app') ? { kind: 'use', tool: 'operate_open_app', args: { app }, note: `${app} was opened with operate_open_app, so that you can work in its window with operate_act` } : null;
  } },
  { id: 'office-file-already-checked', once: ({ args }) => ({ about: text(args.name) || fileOf(args), doubt: `` }), event: 'office_reopen_redirected', tools: ['open_app', 'open_local_file'], decide: ({ tool, args }, turn) => refuse(officeReopenRefusal(tool, args, turn.calls, turn.requestText)) },
  { id: 'a-question-is-read', event: 'office_question_redirected', tools: ['office_app_edit'], decide: ({ args }, turn) => (turn.has('read_file') && asksOnlyAbout(args, turn.requestText)
    ? { kind: 'use', tool: 'read_file', args: { filePath: text(args.source) }, note: 'the user asked a question about the file, so it was read with read_file and not changed' } : null) },
  // "Change costs.xlsx" sent with that file as the output and nothing to start from: the file itself is changed, on the person's card.
  { id: 'change-the-file-itself', event: 'office_source_filled_in', tools: ['office_app_edit'], decide: ({ args }, turn) => {
    const output = text(args.output);
    if (!output || text(args.source) || !/\.xls[xm]$/i.test(output) || !fs.existsSync(full(output, turn)) || !changesFile(turn.requestText, base(output))) return null;
    const { output: _output, overwrite: _overwrite, ...rest } = args;
    return { kind: 'args', args: { ...rest, source: output, replace_source: true }, note: `${base(output)} is already there and is the file to change, so it was given as source with replace_source` };
  } },
  { id: 'only-a-pdf', event: 'office_made_as_pdf', tools: ['create_office_document'], decide: (call, turn) => {
    const output = text(call.args.output);
    if (!output || !turn.has('export_document_pdf') || !wantsOnlyAPdf(turn.requestText)) return null;
    return contentAs('.pdf', call, withEnding(output, '.pdf'), turn) ?? refuse(PDF_IN_ONE_CALL);
  } },
  // The ending says what the file is; the content says which ending a name without one gets.
  { id: 'file-type-by-its-ending', event: 'office_ending_followed', tools: ['create_office_document'], decide: (call, turn) => {
    const output = text(call.args.output);
    if (!output || officeKindOf(output)) return null;
    const ending = path.extname(output).toLowerCase();
    if (ending) return contentAs(ending, call, output, turn);
    const kinds = ([['blocks', '.docx'], ['sheets', '.xlsx'], ['slides', '.pptx']] as const).filter(([k]) => Array.isArray(call.args[k]) && (call.args[k] as unknown[]).length);
    return kinds.length === 1 ? { kind: 'args', args: { ...call.args, output: output + kinds[0][1] }, note: `the file name had no ending; it is ${base(output)}${kinds[0][1]}` } : null;
  } },
  { id: 'pdf-from-word', event: 'pdf_source_converted', tools: ['export_document_pdf'], decide: ({ args }, turn) => {
    const source = text(args.source);
    if (!/\.docx$/i.test(source) || text(args.markdown)) return null;
    const markdown = docxToMarkdown(full(source, turn));
    if (!markdown) return null;
    const { source: _source, ...rest } = args;
    return { kind: 'args', args: { ...rest, markdown, output: text(args.output) || withEnding(source, '.pdf') }, note: `the PDF holds the headings, text, lists and tables of ${base(source)}, not Word's own page layout` };
  } },
  // Hard where a file is there: built from scratch in its place, it would lose what it holds.
  { id: 'existing-file-not-rebuilt', once: ({ args }, turn) => (!text(args.output) || fs.existsSync(full(text(args.output), turn)) ? null : { about: text(args.output), doubt: `${base(text(args.output))} was made from scratch, so something of the file or the picture you named may be missing in it` }), event: 'office_rebuild_refused', tools: ['create_office_document'], decide: ({ args }, turn) => refuse(officeRebuildRefusal(turn.requestText, turn.workspace, text(args.output) || null)) },
  { id: 'saved-in-the-app-not-by-file', once: ({ args }) => ({ about: fileOf(args), doubt: `${base(fileOf(args))} was written directly, not saved in the app you named` }), event: 'operator_bypass_refused', tools: ['write_file'], decide: ({ tool, args }, turn) => refuse(operatorBypassRefusal(tool, fileOf(args), turn.workspace, [...turn.calls], turn.requestText)) },
  // "Leave notes.md as it is, save it as notes-2.md": the write goes to the name the person gave.
  { id: 'kept-file', event: 'kept_file_not_replaced', tools: ['write_file'], decide: ({ args }, turn) => {
    const file = text(args.filePath);
    const rule = keptFilesRule(turn.requestText);
    if (!file || !rule || typeof args.find === 'string') return null;
    // Whether it may be replaced is the commit path's to say; its own refusal stands when no other name was given.
    const at = full(file, turn);
    if (checkCommit({ path: at, believed: believedNow(diskState(at)), intent: 'replace', order: { by: 'approval' }, undo: { conversationId: turn.conversationId }, text: String(args.content ?? '') })?.code !== 'kept') return null;
    const instead = rule.instead.map(base).filter((n) => path.extname(n).toLowerCase() === path.extname(file).toLowerCase());
    const other = instead.length === 1 ? path.join(path.dirname(file), instead[0]) : null;
    return other && !ruleCovers(rule, other) && !fs.existsSync(full(other, turn)) ? { kind: 'args', args: { ...args, filePath: other }, note: `the user said that ${base(file)} stays as it is, so this was saved as ${base(other)}` } : null;
  } },
  // "Do not touch prices.xlsx", "only change a.txt": no card and no change against it. Where the sentence leaves a doubt, the person says.
  { id: 'limit-the-person-stated', event: 'stated_limit', decide: async ({ tool, args }, turn) => {
    const command = tool === 'run_checks' || tool === 'run_command';
    const named = command ? namedInCommand(text(args.command)).map((file) => ({ file, op: 'write' as const })) : filesChanged(tool, args, isBatchTool(tool) && isBatch(args) ? itemsOf(tool, args) : null);
    if (!named.length) return null;
    const said = [...turn.earlierRequests(), turn.requestText]; const doubts = new Map<string, string[]>();
    for (const t of named) {
      const target: FileTarget = { file: full(t.file, turn), op: t.op, exists: fs.existsSync(full(t.file, turn)) };
      // A command is read by its words only: whether it changes the file or reads it is the person's to say, and "only" is not asked for it.
      if (command && !target.exists) continue;
      const hit = limitAgainst(said, target, turn.workspace, fs.existsSync, { onlyToo: !command });
      if (hit?.sure && !command) return { kind: 'refuse', meta: { sure: true }, reason: `NOT DONE: the person said: "${hit.sentence}" So ${base(t.file)} is not ${t.op === 'delete' ? 'deleted' : t.op === 'move' ? 'moved or renamed' : 'written'}. Nothing was done and no approval was asked. Go on with the rest without it, and not by another tool. If the work needs this change, tell the person and quote their sentence.` };
      if (hit) doubts.set(hit.sentence, [...(doubts.get(hit.sentence) ?? []), target.file]);
    }
    for (const [sentence, files] of doubts) {
      const no = await turn.askAboutLimit(tool, files, sentence);
      if (no) return { kind: 'refuse', meta: { asked: true }, reason: `NOT DONE: the person said: "${sentence}" and ${no} for ${files.map(base).join(', ')}. Nothing was done. Go on with the rest without it, and tell the person.` };
    }
    return null;
  } },
  // "Move budget-2023.txt": it is not there, and budget-2024.txt is not what was asked for.
  { id: 'another-file-than-named', event: 'another_file_refused', tools: ['move_file', 'copy_file', 'delete_file', 'write_file', 'edit_file'], decide: ({ tool, args }, turn) => {
    const items = isBatchTool(tool) ? (isBatch(args) ? itemsOf(tool, args) : [args]) : [args];
    const at = (i: Args): string => text(i.from) || fileOf(i);
    const asked = new Set(items.map((i) => base(at(i)).toLowerCase()));
    const worked = JSON.stringify(turn.calls.filter((c) => c.status === 'succeeded' && isConsequentialTool(c.tool)).map((c) => c.args ?? null)).toLowerCase();
    const wrong = items.flatMap((i) => {
      const file = at(i); if (!file || !fs.existsSync(full(file, turn))) return [];
      const known = (name: string): boolean => asked.has(name.toLowerCase()) || worked.includes(name.toLowerCase()) || fs.existsSync(full(name, turn)) || fs.existsSync(path.join(path.dirname(full(file, turn)), name));
      const said = namedInstead(turn.requestText, file, text(i.to) || null, known);
      return said ? [{ file: base(file), said }] : [];
    });
    return refuse(wrong.length ? `NOT DONE: ${wrong.map((w) => `the person named ${w.said}, which is not there. ${w.file} is another file and was not named, so it stays as it is`).join('; ')}. Nothing of this call was done and no approval was asked. ${items.length > wrong.length ? 'Send the call again without it' : 'Do the rest of the request'}, and tell the person that ${wrong[0].said} was not found and that ${wrong[0].file} exists, so that they can decide.` : null);
  } },
  { id: 'attachment-from-the-mail', event: 'mail_address_refused', tools: ['download_file'], decide: ({ args }) => refuse(/^https?:\/\/(?:[\w-]+\.)*(?:gmail\.com|mail\.google\.com|mail-attachment\.googleusercontent\.com)(?:[/:?#]|$)|^gmail:/i.test(text(args.url))
    ? 'NOT DONE, and no approval was asked: an attachment of a mail has no web address that can be downloaded. Call gmail_save_attachment with the message id and the attachment handle from gmail_search (includeAttachments: true).' : null) },
  { id: 'no-such-document', event: 'no_such_document', tools: ['document_read', 'document_ocr'], decide: ({ args }, turn) => refuse(noSuchDocument(args, turn.workspace)) },

  // ---- a schedule is not now
  // A scheduled run IS the routine (live run: it created a duplicate schedule instead of writing the file).
  { id: 'scheduled-run-does-the-work', event: 'schedule_from_scheduled_run_refused', tools: ['schedule_task'], decide: (_call, turn) => refuse(turn.scheduledRun()
    ? 'NOT DONE (refused by Pandesh Core): this is a scheduled run. Do the task itself now with the file and other tools; creating or changing schedules is not part of a scheduled run, and the schedule already exists.' : null) },
  // Pandesh knows what day it is: a letter is not saved with "[current date]" in it.
  { id: 'todays-date', event: 'date_filled_in', tools: ['create_office_document', 'export_document_pdf', 'create_note'], decide: ({ args }, turn) => {
    const filled = fillToday(args, turn.requestText);
    return filled && { kind: 'args', args: filled.args, note: `the place for today's date was filled with ${filled.date}` };
  } },
  // Matched on the file name: the model rewords the instruction, so the exact path is rarely in it.
  { id: 'scheduled-work-not-now', event: 'scheduled_work_done_now_refused', tools: ['write_file', 'edit_file'], decide: ({ args }, turn) => {
    const name = base(fileOf(args)).toLowerCase();
    const mentions = (v: unknown) => name.length > 0 && String(v ?? '').replace(/\\/g, '/').toLowerCase().includes(name);
    const named = turn.calls.some((t) => t.tool === 'schedule_task' && t.status === 'completed' && (mentions((t.args as Args | undefined)?.instruction) || mentions(turn.requestText)));
    return refuse(named && !/\b(?:and also now|also now|starting now|right away|straight away|immediately|as well as now|now and)\b/i.test(turn.requestText)
      ? 'NOT DONE (refused by Pandesh Core): the user asked for this to happen on a schedule, and the schedule is now set up; the scheduled run will do it at its time. Do not do it now. Tell the user the schedule is set, with its next run time.' : null);
  } },

  // ---- done before, or begun and never finished
  { id: 'command-of-an-earlier-round', event: 'replay_prevented', tools: ['run_checks'], decide: ({ args }, turn) => {
    const repeated = repeatedCommandRefusal(turn.db, turn.attemptId, args);
    if (!repeated) return null;
    if (repeated.kind === 'again') return { kind: 'args', args, note: '', event: 'interrupted_command_repeated', meta: { reason: repeated.reason } };
    if (repeated.kind === 'done') return { kind: 'done', reason: repeated.reason, record: { replayedFrom: 'earlier_round' }, meta: { kind: 'done' } };
    return { kind: 'refuse', reason: repeated.reason, meta: { kind: repeated.kind, command: String(args.command ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) } };
  } },
  { id: 'done-by-the-world', event: 'replay_prevented', decide: (call, turn) => (isConsequentialTool(call.tool) && call.tool !== 'run_checks' ? alreadyDone(call, turn) : null) },
  { id: 'same-call-same-answer', decide: (call, turn) => { const r = turn.memory.before(call); return r && { kind: 'refuse', reason: r.reason, terminate: r.terminate, event: r.event }; } },

  // ---- what belongs to another conversation
  { id: 'foreign-record', event: 'journal_foreign_reference_refused', decide: ({ tool, args }, turn) => {
    if (!turn.journalScope || tool === 'recall_execution') return null;
    let foreign: string[];
    try {
      const seen = turn.calls.map((t) => turn.textOf(t.result)).join(' ');
      foreign = foreignIdsInMessage(turn.db, JSON.stringify(args), turn.journalScope).filter((id) => !seen.includes(id)
        // What is remembered belongs to the person, not to the chat it was said in.
        && !(tool.startsWith('memory_') && id.startsWith('mem_')));
    } catch { return null; } // best effort: the tool's own authorization still applies
    return refuse(foreign.length ? `NOT DONE (refused by Pandesh Core): ${foreign.join(', ')} belongs to another conversation or agent and is not accessible here. Nothing was changed. Tell the user exactly that.` : null);
  } },
];

/**
 * A resumed attempt never repeats a consequential call that the interrupted one already made. The world decides where Core can
 * look at it (the file on disk, its own records); what cannot be looked at (a mail, a calendar) is not repeated.
 */
function alreadyDone({ tool, args }: PipelineCall, turn: TurnFacts): Verdict | null {
  const { db, attemptId, workspace } = turn;
  // A list of files is judged file by file while it runs (fileBatch.ts): the disk says what is done.
  if (isBatchTool(tool) && isBatch(args)) return null;
  const resumed = predecessorChain(db, attemptId).length > 0;
  let twin = findPriorTwin(db, attemptId, tool, args, workspace, ONCE_PER_TURN_TOOLS.has(tool));
  if (resumed && RECONCILABLE_TOOLS.has(tool)) {
    const state = reconcileFileWrite(args, workspace);
    if (state === 'in_place') return { kind: 'done', reason: `Already in place: ${fileOf(args) || 'the file'} already holds exactly this content, so it was NOT written again. Continue with what is still missing.`, record: { replayedFrom: twin?.invocationId || 'in_place' }, meta: { kind: 'done', inPlace: true } };
    // Not there: nothing can be repeated or lost. The anchored old text still there: it did not happen. Any other content may be
    // the person's own edit after the stop, and stays.
    if (state === 'missing' || (fileWriteNotDone(state) && twin?.kind === 'unknown')) twin = null;
  }
  if (resumed && twin) {
    const onDisk = earlierFileResult(db, attemptId, tool, args, twin, workspace);
    if (onDisk === null) twin = null;
    else if (onDisk !== 'done') return { kind: 'refuse', reason: onDisk.refusal, meta: { kind: 'read_first' } };
  }
  if (resumed && twin?.kind === 'unknown') {
    const own = reconcileOwnAction(db, tool, args, twin.at);
    if (own.state === 'happened') twin = { ...twin, kind: 'done', resultExcerpt: `a matching record already exists (id ${own.id})` };
    else if (own.state === 'not_happened') twin = null;
  }
  if (!twin) {
    const unread = resumed && tool === 'write_file' ? unreadEarlierWrite(db, attemptId, args, workspace) : null;
    return unread ? { kind: 'refuse', reason: unread, meta: { kind: 'read_first' } } : null;
  }
  const reason = replayRefusal(twin, tool);
  const meta = { kind: twin.kind, earlierAttemptId: twin.attemptId, earlierInvocationId: twin.invocationId };
  return twin.kind === 'done' ? { kind: 'done', reason, record: { replayedFrom: twin.invocationId || 'in_place' }, meta } : { kind: 'refuse', reason, meta };
}
