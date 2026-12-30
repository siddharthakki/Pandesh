/**
 * The person's own checks before work in a folder counts as finished: "before you say you are done here, always run npm test". Pandesh runs them itself
 * after the last change, so it does not depend on the model thinking of it. One that fails sends the model back to work; one that still fails, or could
 * not run, stays open under the answer.
 *
 * A check is kept for its folder. It gives no permission: running it goes the way of every command, with a card where commands ask. Only the person takes
 * one away again, because a check that can be dropped by whoever fails it checks nothing.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import { getMission } from '../domain/missions';
import { redactSecrets } from '../platform/credentialStore';
import { endedByName } from './endsByName';

const KEY = 'finish_checks'; const FOLDERS = 60; const EACH = 3;
/** How often a failed check sends the model back in one turn. */
export const FINISH_CHECK_ROUNDS = 2;
export interface FinishCheck { command: string; since: string }
type Book = Record<string, FinishCheck[]>;

/** By the name Windows gives the folder, so that a link or a short name finds the same checks. */
const keyOf = (folder: string): string => { try { return fs.realpathSync.native(folder).toLowerCase(); } catch { return path.resolve(folder).toLowerCase(); } };
/** Whether a command that names this folder ran in the folder of the work; one that names none did. */
const inFolder = (at: unknown, root: string | null): boolean => typeof at !== 'string' || !at.trim() || Boolean(root && keyOf(path.resolve(root, at)) === keyOf(root));
const line = (command: unknown): string => String(command ?? '').replace(/\s+/g, ' ').trim();
const book = (db: CoreDatabase): Book => { try { return getMetadata<Book>(db, KEY) ?? {}; } catch { return {}; } };

export const finishChecksOf = (db: CoreDatabase, folder: string | null | undefined): FinishCheck[] => (folder ? book(db)[keyOf(folder)] ?? [] : []);

/** Keeps the check; the reason when it cannot be one. The same check again changes nothing. */
export function addFinishCheck(db: CoreDatabase, folder: string, command: string, now = new Date()): string | null {
  const c = String(command ?? '').trim();
  if (!c || c.length > 300 || /[\r\n]/.test(c)) return 'A check is one command of one line.';
  if (redactSecrets(c) !== c) return 'The command holds a password or a key, and those are not kept.';
  if (endedByName(c).length) return 'The command ends programs by their name; that is no check.';
  const all = book(db); const mine = all[keyOf(folder)] ?? [];
  if (mine.some((f) => line(f.command) === line(c))) return null;
  if (mine.length >= EACH) return `There are ${EACH} checks for this folder already, which is the most: ${mine.map((f) => f.command).join('; ')}.`;
  const rest = Object.entries(all).filter(([k]) => k !== keyOf(folder)).slice(-(FOLDERS - 1));
  setMetadata(db, KEY, Object.fromEntries([...rest, [keyOf(folder), [...mine, { command: c, since: now.toISOString() }]]]));
  return null;
}

export function removeFinishCheck(db: CoreDatabase, folder: string, command: string): boolean {
  const all = book(db); const mine = all[keyOf(folder)] ?? []; const left = mine.filter((f) => line(f.command) !== line(command));
  if (left.length === mine.length) return false;
  if (left.length) all[keyOf(folder)] = left; else delete all[keyOf(folder)];
  setMetadata(db, KEY, all);
  return true;
}

/** "Before you say you are done here, always run npm test" */
export const speaksOfFinishChecks = (text: string): boolean =>
  /\bfinish(?:ing)? checks?\b|\b(?:before|whenever|when|once|each time|every time|always|never)\b[^.!?\n]{0,90}\b(?:finish\w*|done|complete\w*|ready|end|hand(?:ing)? (?:it )?over)\b|\b(?:bevor|immer|jedes ?mal)\b[^.!?\n]{0,90}\b(?:fertig|abschlie\w+|beende\w*)/i.test(text)
  && /\b(?:run|runs|checks?|tests?|build|lint|laufen|prüf\w*|teste\w*)\b/i.test(text);

export const finishChecksFact = (checks: readonly FinishCheck[]): string => (checks.length
  ? `THE PERSON'S CHECKS BEFORE WORK IN THIS FOLDER IS FINISHED: ${checks.map((c) => `\`${c.command}\``).join(', ')}. After your last change to its files Pandesh runs them itself; the work is finished only when they pass. Do not change what they check just to make them pass.` : '');

export const CHECKS_ITEM_TITLE = 'Your checks before finishing';

interface Call { tool: string; args?: unknown; status: string; result?: unknown }
const CHANGES = /^(?:write_file|edit_file|apply_patch|create_office_document|office_app_edit|export_document_pdf|move_file|copy_file|delete_file|delegate_to_opencode|delegate_to_coding_agent|undo_last_change)$|^propose_|file_change/;
const commandOf = (c: Call): string => (c.tool === 'run_checks' ? line((c.args as { command?: unknown } | undefined)?.command) : '');

/** Where the last change of files stands among the calls; -1 when nothing was changed. A command counts when Pandesh saw it change files. */
export function lastFileChange(calls: readonly Call[], textOf: (result: unknown) => string, checks: readonly FinishCheck[] = []): number {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const c = calls[i]!;
    if (c.status === 'completed' && CHANGES.test(c.tool)) return i;
    // What the check itself leaves behind (a report, a build) is no new work.
    if (c.tool === 'run_checks' && !checks.some((f) => line(f.command) === commandOf(c)) && /^Files that (?:were there before and that this command changed|this command removed):/m.test(textOf(c.result))) return i;
  }
  return -1;
}

/** The checks that have not passed since the last change. */
export function checksToRun(checks: readonly FinishCheck[], calls: readonly Call[], root: string, textOf: (result: unknown) => string): FinishCheck[] {
  const from = lastFileChange(calls, textOf, checks);
  const here = (c: Call): boolean => inFolder((c.args as { workspacePath?: unknown } | undefined)?.workspacePath, root);
  return checks.filter((f) => !calls.slice(from + 1).some((c) => c.status === 'completed' && commandOf(c) === line(f.command) && here(c)));
}

/**
 * In a list the checks belong to the end: halfway through, the tests of a program that is being built may well fail. True for work outside a list, and
 * for an item when no other one is left to run.
 */
export function endsTheWork(db: CoreDatabase, attemptId: string): { ends: boolean; /** Core's own last item of the list: the checks run whether it changed something or not. */ closing: boolean } {
  try {
    const row = db.get<{ m: string; s: string }>('SELECT s.missionId AS m, s.id AS s FROM attempts t JOIN attempts c ON c.requestId = t.requestId JOIN mission_steps s ON s.childAttemptId = c.id WHERE t.id = ? LIMIT 1', [attemptId]);
    if (!row) return { ends: true, closing: false };
    const m = getMission(db, row.m);
    return { ends: m.steps.every((s) => s.id === row.s || (s.status !== 'pending' && s.status !== 'running')), closing: m.list?.closing === row.s };
  } catch { return { ends: true, closing: false }; }
}

/**
 * Whether the work of a list ended with a change that no run of these checks followed, by the records of all its items. Who did the last item says nothing:
 * the one that wrote left the checks to the end, and the last one only read (review of 30 December 2026). A run that did not pass counts here; its item is open.
 */
export function leftUnchecked(db: CoreDatabase, m: { workspaceRoot: string | null; steps: ReadonlyArray<{ childAttemptId: string | null }> }, checks: readonly FinishCheck[]): boolean {
  const ids = m.steps.map((s) => s.childAttemptId).filter((x): x is string => Boolean(x)); if (!checks.length || !ids.length) return false;
  const within = `(SELECT t.id FROM attempts t JOIN attempts c ON c.requestId = t.requestId WHERE c.id IN (${ids.map(() => '?').join(',')}))`;
  const calls = db.all<{ n: string; a: string | null; s: string; at: string }>(`SELECT toolName AS n, argsSummary AS a, status AS s, startedAt AS at FROM tool_invocations WHERE attemptId IN ${within} ORDER BY startedAt, rowid`, ids);
  // The same words in another folder check something else.
  const command = (a: string | null): string => { try { const c = JSON.parse(a ?? '') as { command?: unknown; workspacePath?: unknown }; return inFolder(c.workspacePath, m.workspaceRoot) ? line(c.command) : ''; } catch { return ''; } };
  const isCheck = (c: { n: string; a: string | null }): boolean => c.n === 'run_checks' && checks.some((f) => line(f.command) === command(c.a));
  const byCommand = db.all<{ at: string }>(`SELECT createdAt AS at FROM runtime_events WHERE eventType = 'command_changed_files' AND entityId IN ${within}`, ids).map((e) => e.at);
  // A command is on record from its start, what it changed from its end: the call that was at work then made the change.
  const changedAt = [...calls.filter((c) => c.s === 'succeeded' && CHANGES.test(c.n)).map((c) => c.at), ...byCommand.flatMap((at) => { const by = calls.filter((c) => c.n === 'run_checks' && c.at <= at).at(-1); return by && !isCheck(by) ? [by.at] : []; })].sort().at(-1);
  return Boolean(changedAt) && checks.some((f) => !calls.some((c) => c.n === 'run_checks' && c.at >= changedAt! && (c.s === 'succeeded' || c.s === 'failed') && command(c.a) === line(f.command)));
}

export interface CheckRun { command: string; state: 'passed' | 'failed' | 'not_run'; text: string }
const tail = (text: string, lines: number, chars: number): string => text.split(/\r?\n/).slice(-lines).join('\n').trim().slice(-chars);

export const finishCheckMessage = (failed: readonly CheckRun[]): string =>
  `The person set ${failed.length === 1 ? 'a check that has' : 'checks that have'} to pass before work in this folder is finished. Pandesh ran ${failed.length === 1 ? 'it' : 'them'} after your last change, and ${failed.length === 1 ? 'it does' : 'they do'} not pass:\n`
  + failed.map((f) => `\n\`${f.command}\`\n${tail(f.text, 60, 5_000)}`).join('\n')
  + `\n\nFind the cause and repair it. Do not weaken or skip the check, and do not change what a test expects unless the order says so. If it failed before your work too, or it needs something only the person can give, say that plainly. Pandesh runs it again after your next change.`;

/** What stands under the answer. */
export function finishCheckNote(runs: readonly CheckRun[]): string {
  return runs.map((r) => (r.state === 'passed' ? `**Your check before finishing:** \`${r.command}\` → passed`
    : r.state === 'failed' ? `**Your check before finishing:** \`${r.command}\` → **did not pass**, so this work is not finished.\n\n\`\`\`text\n${tail(r.text, 12, 1_500)}\n\`\`\``
      : `**Your check before finishing:** \`${r.command}\` was not run (${r.text.replace(/^Not run:\s*/, '').replace(/\s+/g, ' ').slice(0, 160)}), so it is open whether this work is right.`)).join('\n\n');
}

/** The tool with which the person's wish is kept. `ask` shows a card; true when the person agreed. */
export function finishCheckTool(o: { db: CoreDatabase; folder: string; ask: (cardText: string) => Promise<boolean>; changed: (what: 'added' | 'removed') => void }): any {
  const say = (text: string, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
  const now = () => { const l = finishChecksOf(o.db, o.folder); return l.length ? `Checks before work in this folder is finished: ${l.map((c) => c.command).join('; ')}.` : 'This folder has no check before finishing.'; };
  return {
    name: 'finish_check', label: 'finish_check',
    description: 'Keep, show or take away a command that must pass before work in this folder counts as finished ("before you are done here, always run npm test"). Pandesh then runs it itself after the last change of every job. Only when the person asks for such a rule; to run a command once, use run_checks.',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: ['add', 'show', 'remove'] }, command: { type: 'string', description: 'The exact command, one line, as it is run in this folder.' } }, required: ['action'] },
    execute: async (_id: string, args: any) => {
      const command = String(args?.command ?? '').trim();
      if (args?.action === 'show') return say(now());
      if (args?.action === 'remove') {
        const known = finishChecksOf(o.db, o.folder).find((c) => line(c.command) === line(command));
        if (!known) return say(`There is no such check. ${now()}`, true);
        if (!(await o.ask(`Stop checking work in ${o.folder} with "${known.command}" before it counts as finished?`))) return say(`Not done: the person did not agree. ${now()}`, true);
        removeFinishCheck(o.db, o.folder, command); o.changed('removed');
        return say(`Taken away. ${now()}`);
      }
      const no = addFinishCheck(o.db, o.folder, command);
      if (no) return say(`Not kept. ${no}`, true);
      o.changed('added');
      return say(`Kept. ${now()} Pandesh runs it after the last change of each job here and sends the work back when it does not pass. That is all it takes: no note or memory entry is needed for it. It has not been run now.`);
    },
  };
}
