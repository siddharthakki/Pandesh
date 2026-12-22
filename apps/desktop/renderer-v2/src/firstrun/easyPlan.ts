/**
 * "Set everything up for me", as plain functions: what is really missing, the one plan that says it in plain words, what a
 * yes covers, what to do next, and what each failure says. EasySetup.tsx only carries these out, through the same Core
 * calls as the step-by-step wizard (an install card decided by its id, a download naming its model).
 *
 * The words here are for someone who has never heard of an engine or a model: those words appear only in `details`.
 */
import { FIRST_NOTE_FILE, connectableEngines, type DownloadStatus, type SetupReadiness, type StarterModel } from '../firstRunModel';
import type { InstallCard, InstallStatus } from './unboxingModel';

/** What one "Yes, do it" allowed, and how far the run has come with it. Kept so reopening carries on instead of starting over. */
export interface EasyConsent {
  v: 1;
  at: number;
  /** The install card that was on screen (Core's id), or null when nothing was to be installed. */
  cardId: string | null;
  model: string | null;
  connect: string | null;
  folder: boolean;
  decided: boolean;
  downloadStarted: boolean;
  attemptId: string | null;
  /** The setup made the folder itself, so nothing of the person's is in it: the one yes covers the note's card too. */
  newFolder?: boolean;
}

/** A yes is for now, not for next week. */
export const CONSENT_LIFE_MS = 24 * 60 * 60_000;
export function parseConsent(text: string | null, now: number): EasyConsent | null {
  try {
    const c = JSON.parse(String(text)) as EasyConsent;
    return c && c.v === 1 && typeof c.at === 'number' && now - c.at < CONSENT_LIFE_MS ? c : null;
  } catch { return null; }
}

export interface EasyWorld {
  r: SetupReadiness;
  install: InstallStatus | null;
  download: DownloadStatus | null;
  /** Core's starter models for this PC, best first. */
  starters: readonly StarterModel[];
  /** Setup Doctor saw Ollama's program, and it is not answering. */
  installedNotOpen: boolean;
  online: boolean;
}

export interface Needs {
  connect: { id: string; label: string; baseUrl: string; kind?: string } | null;
  program: boolean;
  model: StarterModel | null;
  folder: boolean;
  /** Set when something needed cannot be had as things are. */
  blocked: 'no_space' | 'no_fit' | null;
  needBytes: number;
}

const GB = 1024 ** 3;
export const PROGRAM_BYTES = 1e9;
/** The same margin Core keeps before a download (core/runtime/setup/diskCheck.ts). */
export const withMargin = (bytes: number): number => bytes + Math.max(bytes * 0.1, 2 * GB);

/** Only what is really missing. A usable brain already on the PC is always preferred to a download. */
export function needsOf(w: Pick<EasyWorld, 'r' | 'starters'>, preferred: string | null = null): Needs {
  const { r } = w;
  const usable = r.usableModels.length > 0;
  const found = usable ? undefined : connectableEngines(r).find((e) => e.models > 0);
  const connect = found ? { id: found.id, label: found.label, baseUrl: found.baseUrl, ...(found.kind ? { kind: found.kind } : {}) } : null;
  const up = r.engines.some((e) => e.id === 'ollama' && e.reachable);
  const missing = !usable && !connect;
  const program = missing && !up;
  const folder = !(r.workspace.folder && r.workspace.exists);
  const free = r.hardware.diskFreeBytes;
  const size = (m: StarterModel) => (program ? PROGRAM_BYTES : 0) + withMargin(m.sizeBytes);
  let model: StarterModel | null = null; let blocked: Needs['blocked'] = null; let needBytes = 0;
  if (missing) {
    const fits = w.starters.filter((m) => free === null || size(m) <= free);
    model = fits.find((m) => m.name === preferred) ?? fits[0] ?? null;
    if (!model) { blocked = w.starters.length ? 'no_space' : 'no_fit'; needBytes = w.starters.length ? Math.min(...w.starters.map(size)) : 0; }
    else needBytes = size(model);
  }
  return { connect, program, model, folder, blocked, needBytes };
}

/** Whether what is needed now is still inside what the person said yes to. Less is covered; anything new or different is not. */
export function covers(c: EasyConsent, n: Needs): boolean {
  return (!n.program || c.cardId !== null) && (!n.model || n.model.name === c.model) && (!n.connect || n.connect.baseUrl === c.connect) && (!n.folder || c.folder);
}

/** The card of the setup's own test note, and of nothing else: that file first, in that folder. */
export function isNoteCard(card: { toolName: string; detail: string } | null | undefined, folder: string | null): boolean {
  return Boolean(card && folder && ['authorize_mission', 'write_file'].includes(card.toolName) && card.detail.includes(folder) && card.detail.includes(FIRST_NOTE_FILE));
}

export function consentFor(n: Needs, card: InstallCard | null, now: number, newFolder = false): EasyConsent {
  return { v: 1, at: now, cardId: n.program ? card?.id ?? null : null, model: n.model?.name ?? null, connect: n.connect?.baseUrl ?? null, folder: n.folder, decided: false, downloadStarted: false, attemptId: null, newFolder: n.folder && newFolder };
}

// ---- The plan, in plain words ----

export interface EasyPlan {
  todo: Array<{ id: 'connect' | 'program' | 'brain' | 'folder'; text: string }>;
  have: string[];
  /** Said before the yes, when a program is installed. */
  licence: string | null;
  space: string | null;
  /** Exact names, for the closed "Show the details". */
  details: Array<[string, string]>;
}

export const gbText = (bytes: number): string => `${(bytes / GB).toFixed(1)} GB`;

export function planOf(n: Needs, card: InstallCard | null, r: SetupReadiness): EasyPlan {
  const todo: EasyPlan['todo'] = []; const have: string[] = []; const details: EasyPlan['details'] = [];
  if (n.connect) { todo.push({ id: 'connect', text: `Use the program already on this PC (${n.connect.label})` }); details.push(['Address', n.connect.baseUrl]); }
  if (n.program && card) {
    todo.push({ id: 'program', text: `Install the free program that runs my brain (${card.label}, ${card.size})` });
    details.push(['Command', card.command], ['Package', card.packageId], ['From', card.source]);
  }
  if (!n.program && !n.connect) have.push('The program that runs my brain');
  if (n.model) {
    todo.push({ id: 'brain', text: `Download my brain (${gbText(n.model.sizeBytes)}, picked for this PC)` });
    details.push(['Model', n.model.name]);
  } else if (r.usableModels.length) {
    have.push('My brain: a good one is already on this PC');
    if (!r.model.usable) details.push(['Model', r.usableModels[0].model]);
  }
  if (n.folder) { todo.push({ id: 'folder', text: r.workspace.suggestedExists ? 'Use the Pandesh folder you already have in Documents' : 'Make a Pandesh folder in Documents' }); if (r.workspace.suggested) details.push(['Folder', r.workspace.suggested]); }
  else have.push('A folder for my work');
  const free = r.hardware.diskFreeBytes;
  return {
    todo, have, details,
    licence: n.program && card ? `Saying yes also accepts ${card.label}’s licence terms for you. You can remove it later in Windows Settings.` : null,
    space: n.needBytes ? `This needs about ${gbText(n.needBytes)} of free space.${free === null ? '' : ` You have ${gbText(free)}.`}` : null,
  };
}

export const THEN_NOTE = 'Then I will write a short note in that folder, to check that everything works.';

// ---- Failures: one plain sentence, one obvious next button ----

export type FailureId = 'offline' | 'no_space' | 'no_fit' | 'permission' | 'no_winget' | 'not_open' | 'install' | 'download' | 'reconnect' | 'restart' | 'probe' | 'approval' | 'note_ok' | 'task' | 'other';
/** continue: carry on under the same yes. replan: look again and ask. website: get it by hand. finish: go to the chat. */
export type FailureNext = 'continue' | 'replan' | 'website' | 'finish';
export interface EasyFailure { id: FailureId; sentence: string; button: string; next: FailureNext; detail: string | null }

const FAILURES: Record<FailureId, [string, string, FailureNext]> = {
  offline: ['This PC is not connected to the internet, so I cannot download anything yet.', 'Try again', 'continue'],
  no_space: ['There is not enough free space on this PC: please remove some large files.', 'Check again', 'replan'],
  no_fit: ['I could not find a brain small enough for this PC’s memory.', 'Check again', 'replan'],
  permission: ['Windows asked for your OK and did not get it, so nothing was installed.', 'Try again', 'replan'],
  no_winget: ['I cannot install it for you on this PC, so please get it from the Ollama website, then come back.', 'Get it from the website', 'website'],
  not_open: ['The program that runs my brain (Ollama) is here but not open: open it from the Start menu.', 'Check again', 'continue'],
  install: ['The install did not finish.', 'Try again', 'replan'],
  download: ['My brain did not finish downloading.', 'Continue the download', 'continue'],
  reconnect: ['I could not connect to the program already on this PC: make sure it is open.', 'Try again', 'replan'],
  restart: ['Almost there: close Pandesh and open it again, and I will carry on.', 'Check again', 'continue'],
  probe: ['I could not look at this PC just now.', 'Try again', 'continue'],
  note_ok: ['May I write my test note into your Pandesh folder now?', 'Yes, write it', 'continue'],
  approval: ['I am waiting for your OK in the chat.', 'Open the chat', 'finish'],
  task: ['Everything is set up, but my test note could not be checked.', 'Try the note again', 'continue'],
  other: ['Something did not work.', 'Try again', 'replan'],
};
export function failureOf(id: FailureId, detail: string | null = null, needBytes = 0): EasyFailure {
  const [sentence, button, next] = FAILURES[id];
  return { id, sentence: id === 'no_space' && needBytes ? `There is not enough free space on this PC: I need about ${gbText(needBytes)}.` : sentence, button, next, detail };
}
const installFailure = (i: InstallStatus): EasyFailure => failureOf(i.cause === 'offline' ? 'offline' : i.cause === 'permission' ? 'permission' : i.cause === 'no_winget' ? 'no_winget' : 'install', i.message);

// ---- The next thing to do ----

export type EasyAction =
  | { kind: 'ask_again' }
  | { kind: 'fail'; failure: EasyFailure }
  | { kind: 'connect'; engine: NonNullable<Needs['connect']> }
  | { kind: 'decide'; cardId: string }
  | { kind: 'wait'; what: 'install' | 'program' | 'download' | 'brain' }
  | { kind: 'download'; model: string }
  | { kind: 'select'; ref: string }
  | { kind: 'folder' }
  | { kind: 'first_task' }
  | { kind: 'done' };

/** One action from what is true now and what was agreed. It never repeats an install or a download that already happened. */
export function nextAction(w: EasyWorld, c: EasyConsent): EasyAction {
  const { r, install, download } = w;
  const fail = (failure: EasyFailure): EasyAction => ({ kind: 'fail', failure });
  const mine = Boolean(download && c.model && download.model === c.model);
  if (mine && download?.state === 'running') return { kind: 'wait', what: 'download' };
  if (install?.state === 'running') return c.cardId ? { kind: 'wait', what: 'install' } : { kind: 'ask_again' };

  // Downloaded, and Core has not listed it yet: wait for it, never fetch it again.
  if (mine && c.downloadStarted && download?.state === 'done' && !r.usableModels.length) return { kind: 'wait', what: 'brain' };

  const n = needsOf(w, c.model);
  if (n.connect) return covers(c, n) ? { kind: 'connect', engine: n.connect } : { kind: 'ask_again' };
  if (n.program) {
    const ours = Boolean(c.cardId && install?.card?.id === c.cardId);
    if (ours && install) {
      if (install.state === 'proposed') return w.online ? { kind: 'decide', cardId: c.cardId as string } : fail(failureOf('offline'));
      if (install.state === 'done') return { kind: 'wait', what: 'program' };
      if (install.state === 'failed' || install.state === 'interrupted') return fail(installFailure(install));
    }
    if (install?.state === 'done') return { kind: 'wait', what: 'program' };
    if (w.installedNotOpen) return fail(failureOf('not_open'));
    // The card agreed to is gone (Pandesh restarted, or it was answered): a new card is a new question.
    return { kind: 'ask_again' };
  }
  if (n.blocked) return fail(failureOf(n.blocked, null, n.needBytes));
  if (n.model) {
    if (!covers(c, n)) return { kind: 'ask_again' };
    if (mine && c.downloadStarted && (download?.state === 'failed' || download?.state === 'cancelled')) return fail(failureOf(w.online ? 'download' : 'offline', download.message));
    return w.online ? { kind: 'download', model: n.model.name } : fail(failureOf('offline'));
  }
  if (!r.model.usable) {
    const brain = r.usableModels.find((m) => m.model === c.model) ?? r.usableModels[0];
    return brain ? { kind: 'select', ref: brain.ref } : { kind: 'ask_again' };
  }
  if (n.folder) return c.folder ? { kind: 'folder' } : { kind: 'ask_again' };
  return c.attemptId === 'done' ? { kind: 'done' } : { kind: 'first_task' };
}

/** What is being done, as one line under the stars. A percentage only where Core reports one. */
export function progressText(a: EasyAction, download: DownloadStatus | null): string {
  switch (a.kind) {
    case 'connect': return 'Connecting to the program on this PC…';
    case 'decide': return 'Installing the program that runs my brain. If Windows asks for permission, that is this install.';
    case 'download': return 'Starting the download of my brain…';
    case 'select': return 'Waking up my brain…';
    case 'folder': return 'Making your Pandesh folder…';
    case 'first_task': return 'Writing a short note to check that everything works…';
    case 'wait':
      if (a.what === 'install') return 'Installing the program that runs my brain. Windows does not say how far along it is. If Windows asks for permission, that is this install.';
      if (a.what === 'program') return 'Installed. Waiting for it to open…';
      if (a.what === 'brain') return 'Downloaded. Getting it ready…';
      return `Downloading my brain: ${download?.percent ?? 0}% (${gbText(download?.completedBytes ?? 0)} of ${gbText(download?.totalBytes ?? 0)})`;
    default: return '';
  }
}
