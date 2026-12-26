/**
 * Build 263 "Simple Pandesh", slice 2: one live line for a running task, in plain words.
 *
 * Before, the chat showed a label, a technical sub-line ("pass 1 · no output from the model yet in this pass",
 * "Step reported by Core · …") and the whole plan checklist at once. Now one line says what is happening: the plan step
 * in progress (when there is a plan) with "step 2 of 3", otherwise a plain phase. The technical detail stays in the
 * Activity panel. Pure, so the chat and the tests share it.
 */
import type { PlanStep, RunState } from './runModel';
import { leaf, type Lang } from './resultModel';

export interface LiveLine {
  /** What is happening, in plain words. */
  text: string;
  /** "step 2 of 3" when the task has a plan. */
  progress: string | null;
  /** True when nothing has been heard for a long time: the line says so instead of looking busy. */
  quietTooLong: boolean;
}

const PLAIN: Record<string, string> = {
  starting: 'Starting',
  preparing: 'Getting ready',
  loading: 'Loading the model',
  waiting: 'Thinking',
  reasoning: 'Thinking',
  selecting_tool: 'Working',
  tool: 'Working',
  writing: 'Writing the reply',
  approval: 'Waiting for your OK',
  verifying: 'Checking the result',
  completed: 'Done',
  failed: 'Did not finish',
  cancelled: 'Stopped',
  interrupted: 'Interrupted',
};

const PLAIN_DE: Record<string, string> = {
  starting: 'Es geht los',
  preparing: 'Bereitet sich vor',
  loading: 'Lädt das Modell',
  waiting: 'Denkt nach',
  reasoning: 'Denkt nach',
  selecting_tool: 'Arbeitet',
  tool: 'Arbeitet',
  writing: 'Schreibt die Antwort',
  approval: 'Wartet auf dein OK',
  verifying: 'Prüft das Ergebnis',
  completed: 'Fertig',
  failed: 'Nicht fertig geworden',
  cancelled: 'Angehalten',
  interrupted: 'Unterbrochen',
};
const PHASES: Record<Lang, Record<string, string>> = { en: PLAIN, de: PLAIN_DE };

/** What a step does, by the kind of tool; "{x}" is the file or program the host's title names. The first match wins. */
const DOING: Array<[RegExp, string, string]> = [
  [/^(?:read_file|gmail_read_attachment)/, 'Reading {x}', 'Liest {x}'],
  [/^get_route/, 'Looking up the way', 'Sucht den Weg'],
  [/^(?:write_file|propose_)/, 'Working on {x}', 'Bearbeitet {x}'],
  [/^(?:list_directory|search_files|find_)/, 'Looking through the folder', 'Sieht im Ordner nach'],
  [/^(?:move_file|copy_file|pc_organize)/, 'Putting files in place', 'Ordnet Dateien ein'],
  [/^(?:run_check|run_checks|workspace_validation)$/, 'Checking the result', 'Prüft das Ergebnis'],
  [/^run_command$/, 'Running a command', 'Führt einen Befehl aus'],
  [/^(?:web_|governed_research)/, 'Searching the web', 'Sucht im Internet'],
  [/^(?:browser_|inspect_page|operate_browser)/, 'Working on a web page', 'Arbeitet auf einer Webseite'],
  [/^(?:operate_|desktop_|open_app)/, 'Working in {x}', 'Arbeitet in {x}'],
  [/mail/, 'Working with your email', 'Kümmert sich um deine E-Mails'],
  [/calendar/, 'Looking at your calendar', 'Sieht in deinen Kalender'],
  [/remind|schedule|commitment/, 'Taking care of a reminder', 'Kümmert sich um eine Erinnerung'],
  [/memory|note/, 'Looking at your notes', 'Sieht in deine Notizen'],
  [/image|picture/, 'Working on a picture', 'Arbeitet an einem Bild'],
  [/video/, 'Working on a video', 'Arbeitet an einem Video'],
  [/office|document|pdf/, 'Working on a document', 'Arbeitet an einem Dokument'],
  [/^delegate_/, 'A helper is working on it', 'Ein Helfer arbeitet daran'],
];
const THING: Record<Lang, [string, string]> = { en: ['a file', 'a program'], de: ['eine Datei', 'einem Programm'] };

/** The running step in plain words: never a tool name, a command line or a full path. */
export function doingWords(step: { capability?: string; title?: string }, lang: Lang = 'en'): string {
  const tool = step.capability ?? '';
  const hit = DOING.find(([re]) => re.test(tool));
  if (!hit) return !tool && step.title ? step.title : PHASES[lang].tool;
  const words = lang === 'de' ? hit[2] : hit[1];
  if (!words.includes('{x}')) return words;
  const named = /^(?:Reading|Editing|Opening|Working in|Sending from) (.+)$/.exec(step.title ?? '')?.[1] ?? '';
  const app = / in \{x\}$/.test(words);
  const known = named && !/^(?:a file|an app|the page)$/.test(named);
  return words.replace('{x}', () => (known ? leaf(named) : THING[lang][app ? 1 : 0]));
}

/** How long without any signal before the line admits it is waiting (matches runModel's stall thresholds roughly). */
const QUIET_MS = 120_000;

export function liveLine(input: {
  run: Pick<RunState, 'phase' | 'lastSignalAt'> | null;
  plan?: PlanStep[] | undefined;
  /** A step Core reported by name (activity row title), used when there is no plan. */
  stepTitle?: string | null;
  awaitingApproval?: boolean;
  hasText?: boolean;
  now: number;
  lang?: Lang;
}): LiveLine {
  const lang = input.lang ?? 'en';
  const phases = PHASES[lang];
  const plan = input.plan ?? [];
  const current = plan.find((p) => p.status === 'in_progress');
  const done = plan.filter((p) => p.status === 'completed').length;
  const progress = plan.length > 1 ? (lang === 'de' ? `Schritt ${Math.min(plan.length, done + 1)} von ${plan.length}` : `step ${Math.min(plan.length, done + 1)} of ${plan.length}`) : null;
  const quietTooLong = Boolean(input.run && input.now - input.run.lastSignalAt > QUIET_MS);
  let text: string;
  if (input.awaitingApproval) text = phases.approval;
  else if (current) text = current.content;
  else if (input.stepTitle) text = input.stepTitle;
  else if (input.run) text = phases[input.run.phase] ?? phases.tool;
  else text = input.hasText ? phases.writing : phases.starting;
  if (quietTooLong && !input.awaitingApproval) {
    const min = Math.round((input.now - input.run!.lastSignalAt) / 60_000);
    text = lang === 'de' ? `${text} · seit ${min} Min. nichts Neues` : `${text} · no news for ${min} min`;
  }
  return { text, progress, quietTooLong };
}
