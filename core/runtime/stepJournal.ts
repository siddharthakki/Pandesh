/**
 * What became of each step of the last operator call, step by step. A call that stopped in the middle is sent again by a model with
 * its first steps unchanged; those that are finished are not done a second time, and one whose end is not known is looked at first
 * (2026-12-23: a later step failed, the whole call came again, and the text stood in the file three times).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface JournalStep { action: string; name?: string; role?: string; text?: string; keys?: string[]; key?: string }
export type StepState = 'open' | 'unknown' | 'done' | 'failed';
export interface StepJournal { keys: string[]; state: StepState[]; startedMs: number; /** The window was read since. */ looked: boolean; /** Every step came to its end: nothing is taken over from it. */ closed: boolean }

export const startJournal = (steps: readonly JournalStep[], now = Date.now()): StepJournal => ({ keys: steps.map((s) => JSON.stringify(s)), state: steps.map(() => 'open'), startedMs: now, looked: false, closed: false });

const MENU_BAR = /^(?:file|edit|view|search|insert|format|tools|help|window|home|new|datei|bearbeiten|ansicht|suchen|einfügen|extras|hilfe|fenster|neu)$/i;
/** Steps that only lead somewhere (a menu, a folder, a selection): done again, because what they led to may be gone. */
export function onlyLeads(step: JournalStep): boolean {
  if (/^(?:select|scroll|open_folder|open_file|right_click)$/.test(step.action)) return true;
  if (step.action === 'click') return /^(?:menu(?:item)?|tab(?:item)?|splitbutton)$/i.test(String(step.role ?? '')) || MENU_BAR.test(String(step.name ?? '').trim());
  return step.action === 'hotkey' && /^(?:ctrl|control)\+[afho]$/i.test((step.keys ?? []).join('+'));
}

/** How many leading steps of this call the interrupted one had already got through; 0 when it is another call. */
export function takenOver(before: StepJournal | undefined, keys: readonly string[]): number {
  if (!before || before.closed) return 0;
  let finished = 0; while (finished < before.state.length && (before.state[finished] === 'done' || before.state[finished] === 'unknown')) finished++;
  if (!finished || finished > keys.length) return 0;
  return before.keys.slice(0, finished).every((k, i) => k === keys[i]) ? finished : 0;
}

/** For a step that works on files: whether it has happened, as the disk shows it. Null: the disk cannot tell. */
export function happenedOnDisk(step: JournalStep, folder: string | undefined, sinceMs: number): boolean | null {
  const name = String(step.name ?? '').trim(); const text = String(step.text ?? '').trim();
  const there = (p: string) => fs.existsSync(p);
  if (step.action === 'save_as') { try { return fs.statSync(text).mtimeMs >= sinceMs - 1000; } catch { return false; } }
  if (step.action === 'new_folder') { const full = path.isAbsolute(text || name) ? text || name : folder ? path.join(folder, text || name) : ''; return full ? there(full) : null; }
  if (!folder || !name) return null;
  if (step.action === 'rename') return text ? there(path.join(folder, text)) && !there(path.join(folder, name)) : null;
  if (step.action === 'copy_to') return path.isAbsolute(text) ? there(path.join(text, name)) : null;
  if (step.action === 'move_to') return path.isAbsolute(text) ? there(path.join(text, name)) && !there(path.join(folder, name)) : null;
  return null;
}
