/**
 * The steps of every operate_* tool run here: ask Stop / Pause, then one function of the tool finds the target, acts and looks at
 * the real effect; the result is typed, recorded (toolSteps.ts) and reported in the one form all tools use. The tool decides
 * nothing about order, repeating or wording.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { reportText, StepSheet, type Seen, type StepCall, type StepSpec, type StepStore } from './toolSteps';

export interface StepResult {
  /** 'sent': nobody can see whether it took effect; the next steps still run, and a later one can prove it. 'off': it happened, but the effect is not the expected one. */
  state: 'done' | 'sent' | 'off' | 'failed' | 'stopped';
  /** What really came of it, or why not. */
  note: string;
  /** What the window shows after it. */
  observed?: string;
  /** This step has shown that the ones only 'sent' before it took effect (the saved file holds the text). */
  proves?: boolean;
  /** The result category of the call that ends with this step. */
  category?: string;
}
export const done = (note = '', observed?: string): StepResult => ({ state: 'done', note, observed });
export const sent = (note: string, observed?: string): StepResult => ({ state: 'sent', note, observed });
export const failed = (note: string, observed?: string, category?: string): StepResult => ({ state: 'failed', note, observed, category });

export interface StepRun<S> {
  store: StepStore; call: StepCall; steps: readonly S[];
  spec: (step: S) => StepSpec;
  /** The person's Stop or Pause, before each step. */
  before?: () => Promise<StepResult | null>;
  act: (step: S, index: number, note: (text: string) => void) => Promise<StepResult>;
  /** Filled as the steps go: a Stop in the middle of one reports from here. */
  held: { lines?: string[]; inFlight?: string };
}
export interface StepRunEnd { ok: boolean; results: Array<StepResult | null>; observed: string; category?: string; /** The report, then what was noted on the way. */ text: string }

export async function runOperatorSteps<S>(run: StepRun<S>): Promise<StepRunEnd> {
  const specs = run.steps.map(run.spec);
  const sheet = StepSheet.open(run.store, run.call, specs);
  const notes: string[] = []; const results: Array<StepResult | null> = [];
  const lines = run.held.lines ??= [];
  const open: number[] = [];
  let ok = true; let observed = ''; let category: string | undefined;
  for (let i = 0; i < run.steps.length && ok; i++) {
    const halt = await run.before?.() ?? null;
    if (!halt) {
      const skip = await sheet.skip(i);
      if (skip === 'stop') { ok = false; break; }
      if (skip) { results.push(null); lines.push(`done earlier: ${specs[i].label}`); continue; }
      sheet.began(i); run.held.inFlight = specs[i].label;
    }
    const r = halt ?? await run.act(run.steps[i], i, (text) => notes.push(text));
    results.push(r); run.held.inFlight = undefined;
    ok = r.state === 'done' || r.state === 'sent';
    if (r.state === 'sent') { open.push(i); sheet.ended(i, { ok: false, why: `sent, but NOT confirmed that it arrived${r.note ? `: ${r.note}` : ''}`, next: 'look (operate_read), or save and see what the file holds, before you say it is there', happened: 'unknown' }); }
    else if (ok) { sheet.ended(i, { ok, note: r.note }); if (r.proves) for (const k of open.splice(0)) sheet.ended(k, { ok, note: 'proven by the saved file' }); }
    else sheet.ended(i, { ok, why: r.note, happened: r.state === 'off' ? 'unknown' : 'no' });
    if (ok) lines.push(`${r.state}: ${specs[i].label}${r.note ? ` — ${r.note}` : ''}`);
    if (r.observed !== undefined) observed = r.observed;
    category = r.category;
  }
  return { ok, results, observed, category, text: [reportText(sheet.close()), ...notes.map((n) => `note: ${n}`)].join('\n') };
}

const MENU_BAR = /^(?:file|edit|view|search|insert|format|tools|help|window|home|new|datei|bearbeiten|ansicht|suchen|einfügen|extras|hilfe|fenster|neu)$/i;
/** Steps that only lead somewhere (a menu, a folder, a selection): done again, because what they led to may be gone. */
export function onlyLeads(step: { action: string; name?: string; role?: string; keys?: string[] }): boolean {
  if (/^(?:select|scroll|open_folder|open_file|right_click|navigate|switch_tab)$/.test(step.action)) return true;
  if (step.action === 'click') return /^(?:menu(?:item)?|tab(?:item)?|splitbutton|link)$/i.test(String(step.role ?? '')) || MENU_BAR.test(String(step.name ?? '').trim());
  return step.action === 'hotkey' && /^(?:ctrl|control)\+[afho]$/i.test((step.keys ?? []).join('+'));
}

/** What the disk shows about a step that works on files. */
export function seenOnDisk(step: { action: string; name?: string; text?: string }, here: string | undefined): Seen {
  const [name, text] = [String(step.name ?? '').trim(), String(step.text ?? '').trim()];
  if (/[*?]/.test(name) || !here) return 'unknown';
  const at = (p: string) => (path.isAbsolute(p) ? p : path.join(here, p));
  const there = (p: string) => fs.existsSync(p);
  const seen = (yes: boolean): Seen => (yes ? 'happened' : 'not_happened');
  switch (step.action) {
    case 'new_folder': return text || name ? seen(there(at(text || name))) : 'unknown';
    // A name without its type, or a step that takes a default name: only the record knows.
    case 'rename': return name && path.extname(text) ? seen(there(at(text)) && !there(at(name))) : 'unknown';
    case 'copy_to': return name && text && there(at(name)) ? seen(there(path.join(at(text), path.basename(name)))) : 'unknown';
    case 'move_to': return name && text && path.extname(name) ? seen(there(path.join(at(text), path.basename(name))) && !there(at(name))) : 'unknown';
    case 'zip': return /\.zip$/i.test(text) ? seen(there(at(text))) : 'unknown';
    default: return 'unknown';
  }
}
