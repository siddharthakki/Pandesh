/**
 * Commands that outlive their time limit. run_checks used to end every one of them after its time and say only "timed out": a server
 * was started and killed again and again, and a long build was lost. A command the person already approved now goes on in the
 * background under an id: the model can look at it and stop it, the next message knows about it, and the same command is not started
 * a second time while it runs.
 *
 * Nothing here starts a process or decides that one may run: runShellCommand (piAgentEngine.ts) hands over the process it started
 * itself, still registered with Stop-all. It ends by itself, by command_stop, by Stop-all, by Stop in the turn that started it, at
 * its last limit, or with the app; always through the same verified stop of exactly that process and its children. The list is in memory only; for
 * an app that is cut off, commandLeftovers.ts keeps the ids, and the next start ends them.
 */
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { killPidTreeSync } from './browserInspection';
import { noteEnded, noteRunning } from './commandLeftovers';

export interface CommandEnd { code: number | null; stopped: boolean }
/** A process its starter keeps hold of. */
export interface RunningProcess {
  pid: number;
  command: string;
  cwd: string;
  startedAt: number;
  /** Everything kept of what it has printed. */
  output(): string;
  stop(): Promise<void>;
  ended: Promise<CommandEnd>;
}

/** The longest a command may run in all, however it was started. */
export const LAST_LIMIT_MS = 30 * 60_000;
const MAX_RUNNING = 4;
const MAX_ENDED_KEPT = 8;
const MAX_WAIT_SECONDS = 120;
/** How long the end of a command that nobody looked at is still mentioned. */
const TELL_END_MS = 30 * 60_000;

interface Entry { id: string; conversationId: string; process: RunningProcess; end?: CommandEnd & { at: number }; stoppedBy?: string; reported?: boolean }
const entries = new Map<string, Entry>();
let exitHook = false;

const live = (conversationId?: string): Entry[] => [...entries.values()].filter((e) => !e.end && (!conversationId || e.conversationId === conversationId));
const short = (command: string): string => { const line = command.replace(/\s+/g, ' ').trim(); return line.length > 160 ? `${line.slice(0, 159)}…` : line; };
const lasted = (ms: number): string => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

/** Takes a process over that has reached its time. Its id, or null when it may not go on (its starter then stops it). */
export function keepRunning(conversationId: string, process_: RunningProcess, lastLimitMs = LAST_LIMIT_MS): string | null {
  const left = process_.startedAt + lastLimitMs - Date.now();
  if (left < 1_000 || live().length >= MAX_RUNNING) return null;
  if (!exitHook) {
    exitHook = true;
    // The last resort when the app ends without its orderly shutdown. The process handles are still held, so the ids are still theirs.
    process.once('exit', () => { for (const e of live()) killPidTreeSync(e.process.pid); });
  }
  const entry: Entry = { id: `cmd_${crypto.randomBytes(3).toString('hex')}`, conversationId, process: process_ };
  entries.set(entry.id, entry);
  void noteRunning(entry.id, process_.pid, process_.command, process_.startedAt);
  const timer = setTimeout(() => { entry.stoppedBy ??= `its last limit of ${lasted(lastLimitMs)}`; void process_.stop(); }, left);
  timer.unref?.();
  void process_.ended.then((end) => {
    clearTimeout(timer);
    void noteEnded(entry.id);
    entry.end = { ...end, at: Date.now() };
    const over = [...entries.values()].filter((e) => e.end);
    for (const e of over.slice(0, Math.max(0, over.length - MAX_ENDED_KEPT))) entries.delete(e.id);
  });
  return entry.id;
}

/** Why the command is not started: the same one still runs in this folder. Null when it does not. */
export function alreadyRunning(conversationId: string, command: string, cwd: string): string | null {
  const same = (c: string, d: string) => `${c.replace(/\s+/g, ' ').trim()}\n${path.resolve(d).toLowerCase()}`;
  const e = live(conversationId).find((x) => same(x.process.command, x.process.cwd) === same(command, cwd));
  const at = e ? serverAddress(e.process.command, e.process.output()) : null;
  if (e && at) return `SERVER RUNNING as ${e.id}, for ${lasted(Date.now() - e.process.startedAt)} already, at ${at}: a second copy was not started and is not needed. After a new build it shows the new files if it serves the build folder; otherwise end it with command_stop {"id":"${e.id}"} and start it again.`;
  return e ? `Not run: this command is already running as ${e.id}, for ${lasted(Date.now() - e.process.startedAt)} now; a second copy was not started. Look at it with command_status {"id":"${e.id}"}, or end it with command_stop {"id":"${e.id}"} before you start it again.` : null;
}

/** The commands of this conversation that run, and those that ended without anyone having looked; '' when there are none. */
export function runningCommandsFact(conversationId: string): string {
  const lines = [...entries.values()].filter((e) => e.conversationId === conversationId && !(e.end && (e.reported || Date.now() - e.end.at > TELL_END_MS)))
    .map((e) => `- ${e.id}: ${short(e.process.command)} (in ${e.process.cwd}), ${e.end ? stateOf(e) : `running for ${lasted(Date.now() - e.process.startedAt)}`}`);
  return lines.length ? `COMMANDS YOU STARTED that went on in the background (as of now):\n${lines.join('\n')}\nDo not start one of them again while it runs: command_status {"id"} shows it, command_stop {"id"} ends it.` : '';
}

/** A command of this conversation runs right now. */
export const runsNow = (conversationId: string): boolean => live(conversationId).length > 0;
export const hasCommands = (conversationId: string): boolean => [...entries.values()].some((e) => e.conversationId === conversationId);

function stateOf(e: Entry): string {
  if (!e.end) return `still running, for ${lasted(Date.now() - e.process.startedAt)}`;
  const after = lasted(e.end.at - e.process.startedAt);
  if (e.end.stopped) return `stopped after ${after}${e.stoppedBy ? ` (${e.stoppedBy})` : ''}`;
  return `ended by itself after ${after} with exit code ${e.end.code ?? 'unknown'}`;
}

/** Ends every command that runs: the app shuts down. */
export async function stopRunningCommands(): Promise<number> {
  const running = live();
  await Promise.all(running.map((e) => { e.stoppedBy ??= 'Pandesh was closed'; return e.process.stop().catch(() => undefined); }));
  return running.length;
}

/** A result that says a server runs: no failure, and no check that passed either. */
export const saysServerRuns = (text: string): boolean => /^SERVER RUNNING\b/.test(text);
/** The folders of a file say nothing about what it does: ".tmp/view-check/runner.mjs" was taken for a check, though it said "READY port=64780" (29 Dec 2026). */
const withoutFolders = (command: string): string => command.replace(/(?:[\w.@~-]*[\\/])+(?=[\w.@-])/g, '').replace(/[a-z]:(?=[\w.@-]+)/gi, '');
const NO_SERVER = /\b(?:tests?|specs?|vitest|jest|playwright|cypress|e2e|build|lint|tsc|check|install)\b/i;
/** The address at which a started server says it can be reached, or null: also when the command is a test or a build, which ends by itself. */
export function serverAddress(command: string, output: string): string | null {
  if (NO_SERVER.test(withoutFolders(command))) return null;
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '');
  const m = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1?\]|0\.0\.0\.0)(?::\d{2,5})?(?:\/[^\s'")]*)?/i.exec(plain) ?? /\bServing HTTP on \S+ port (\d{2,5})\b/i.exec(plain);
  return m ? (m[1] ? `http://127.0.0.1:${m[1]}/` : m[0].replace(/0\.0\.0\.0|\[::\]/, '127.0.0.1')) : null;
}
/** A command that went on in the background and is no test or build: a server in its own words ("ready on 3991"). Neither failed nor a check. */
export const goesOnAsServer = (command: string, text: string): boolean => /^STILL RUNNING\b/.test(text) && !NO_SERVER.test(withoutFolders(command));
/** What is said of a server that is up. */
export function serverRunsText(id: string, address: string, o: { maxSeconds: number }): string {
  return `SERVER RUNNING as ${id}: it says that it can be reached at ${address}. It stays up while you go on (at most ${lasted(Math.min(LAST_LIMIT_MS, o.maxSeconds * 1000))} in all); do not start it again. `
    + `This tells nothing about whether the pages are right: open them. Its output: command_status {"id":"${id}"}. End it when you no longer need it: command_stop {"id":"${id}"}. What it has printed so far:`;
}

const SERVER_NOTE = 'A server or a watcher never ends by itself, whatever time it gets.';

/** What is said of a command that was stopped at its time. */
export function timeLimitText(o: { seconds: number; maxSeconds: number; printed: boolean }): string {
  return `Timed out after ${o.seconds}s: it was still running, so the command and all of its child processes were stopped. `
    + `If it only needs longer, run it again with timeoutSeconds (now ${o.seconds}, at most ${o.maxSeconds}). ${SERVER_NOTE} `
    + (o.printed ? 'What it had printed so far:' : 'It had printed nothing.');
}

/** What is said of a command that goes on. */
export function stillRunningText(id: string, o: { seconds: number; maxSeconds: number; printed: boolean }): string {
  return `STILL RUNNING after ${o.seconds} s, so it goes on in the background as ${id} (at most ${lasted(Math.min(LAST_LIMIT_MS, o.maxSeconds * 1000))} in all). It has not ended: do not say that it passed, and do not start it again. `
    + `Look at it, or wait for its end: command_status {"id":"${id}"}. End it: command_stop {"id":"${id}"}. ${SERVER_NOTE} When its output says that it is ready, it is. `
    + (o.printed ? 'What it has printed so far:' : 'It has printed nothing so far.');
}

/** The two tools. `show` makes output fit for the model (redacted, and cut to the room there is). */
export function commandTools(o: { conversationId: string; show: (output: string) => string; signal?: AbortSignal }): any[] {
  const say = (text: string, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
  const entryFor = (args: any): Entry | string => {
    const own = [...entries.values()].filter((e) => e.conversationId === o.conversationId);
    const id = String(args?.id ?? '').trim();
    const e = id ? own.find((x) => x.id === id) : own.length === 1 ? own[0] : undefined;
    return e ?? `There is no background command ${id ? `"${id}"` : 'without an id'} in this conversation.${own.length ? ` There are: ${own.map((x) => `${x.id} (${short(x.process.command)}, ${stateOf(x)})`).join('; ')}.` : ' None is running.'}`;
  };
  const report = (e: Entry): string => {
    if (e.end) e.reported = true;
    const output = o.show(e.process.output());
    return `${e.id} (${short(e.process.command)}) ${e.end ? `has ${stateOf(e)}` : `is ${stateOf(e)}`}.\n${output.trim() ? `Its output:\n${output}` : 'It has printed nothing.'}`;
  };
  const id = { type: 'string', description: 'The id run_checks gave, e.g. cmd_1a2b3c.' };
  return [
    {
      name: 'command_status', label: 'command_status',
      description: 'Look at a command that went on in the background after run_checks: whether it still runs, how it ended, and its output. Waits a while for its end first.',
      parameters: { type: 'object', properties: { id, waitSeconds: { type: 'number', description: `How long to wait for its end before looking (default 0, at most ${MAX_WAIT_SECONDS}).` } }, required: ['id'] },
      execute: async (_id: string, args: any) => {
        const e = entryFor(args);
        if (typeof e === 'string') return say(e, true);
        const wait = Math.min(MAX_WAIT_SECONDS, Math.max(0, Number(args?.waitSeconds) || 0)) * 1000;
        if (wait && !e.end) await waitFor(e.process.ended, wait, o.signal);
        return say(report(e));
      },
    },
    {
      name: 'command_stop', label: 'command_stop',
      description: 'End a command that went on in the background after run_checks, with the processes it started. Nothing else is touched.',
      parameters: { type: 'object', properties: { id }, required: ['id'] },
      execute: async (_id: string, args: any) => {
        const e = entryFor(args);
        if (typeof e === 'string') return say(e, true);
        if (!e.end) {
          e.stoppedBy ??= 'you stopped it';
          await e.process.stop();
          await waitFor(e.process.ended, 10_000);
        }
        return e.end ? say(report(e)) : say(`${e.id} was told to stop but has not ended yet. Look again with command_status {"id":"${e.id}"}.`, true);
      },
    },
  ];
}

function waitFor(ended: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    if (signal?.aborted) done();
    // One turn of the loop later: the entry has taken the end in by then.
    void ended.then(() => setImmediate(done));
  });
}
