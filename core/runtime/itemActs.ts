/**
 * Whether an item of a list acted, or only talked about it. Live 2026-12-23: a job to sort a folder ended with "Would you like me to proceed with
 * these moves?", although the person had allowed the list to change files there; nothing was moved and the list called it done.
 */
import * as fs from 'node:fs';
import type { CoreDatabase } from '../db/connection';
import { commandChangesOrMovesWork, isWorkspaceReadCommand } from '../domain/permissionModes';
import { predecessorChain } from './replayGuard';
import { isConsequentialTool } from './turnOutcome';

const CHANGE = '(?:move|sort|organi[sz]e|rename|copy|delete|remove|repair|fix|update|change|edit|replace|correct|convert|merge|split|zip|unzip|extract|verschieb\\w*|sortier\\w*|benenn\\w*|kopier\\w*|lösch\\w*|reparier\\w*|änder\\w*|aktualisier\\w*|ersetz\\w*|korrigier\\w*)';
/** The order opens a clause; "do not change ..." and "what changed" are none. */
const ORDER = new RegExp(`(?:^|[.;:!\\n]\\s*|,\\s*|\\b(?:and|then|und|dann)\\s+)(?:please\\s+|bitte\\s+|then\\s+|dann\\s+)?${CHANGE}\\b((?:[^.;!?\\n]|\\.(?=\\w))*)`, 'gi');
const FILE_THING = /\b(?:files?|folders?|subfolders?|director(?:y|ies)|scripts?|programs?|code|tests?|documents?|workbooks?|spreadsheets?|sheets?|photos?|pictures?|images?|pdfs?|datei\w*|ordner\w*|skript\w*|dokument\w*|bilder|fotos?)\b|[\w-]\.[a-z0-9]{1,5}\b|[\w-][\\/][\w-]/i;

/** The words order that files are changed or moved. Something to make is judged by the turn itself (classifyRequestKind). */
export function ordersAChange(text: string): boolean {
  return [...text.matchAll(ORDER)].some((m) => FILE_THING.test(m[1]));
}

const GO_ON = "(?:proceed|go ahead|continue|start|begin|do (?:this|it|that|so)\\b|carry (?:this|it|them|that) out|(?:make|apply|perform|execute|carry out) (?:these|those|the|this|that|them)|(?:move|sort|rename|copy|fix|repair|update|change) (?:these|those|them|it|the))";
const ASKS_GO = new RegExp(`\\b(?:(?:would you like|do you want|want) me to|(?:shall|should|may|can|could) i(?: now)?|(?:would you like|do you want) (?:to|us to)|is it (?:ok|okay|all right|alright) (?:if i|to)|(?:ok|okay|ready) to) ${GO_ON}`, 'i');
const ASKS_GO_DE = /\b(?:soll|darf|kann) ich (?:jetzt |nun |so |damit |die |das |es |sie )*(?:[\wäöüß]+ )?(?:fortfahren|weitermachen|beginnen|anfangen|loslegen|verschieben|umbenennen|ändern|ausführen|durchführen)|\bmöchten sie,? dass ich (?:fortfahre|weitermache|beginne)|\bmöchtest du,? dass ich (?:fortfahre|weitermache|beginne)/i;
const WAITS_FOR_YES = new RegExp(`\\b(?:please confirm|(?:please )?let me know|once you (?:confirm|approve|agree)|(?:if|when) you (?:confirm|approve|agree))\\b[^.!?\\n]*\\b(?:i(?:'ll| will| can| should| may)?|to) ${GO_ON}`, 'i');
/** A choice, or something the list was not allowed to do: only the person can answer it. */
const A_CHOICE = /\b(?:or|instead|which|what|where|who|whether|overwrit\w*|replac\w*|delet\w*|remov\w*|another|different|outside|elsewhere|send|e-?mail|pay|buy|install|download|oder|stattdessen|welche\w*|überschreib\w*|ersetz\w*|lösch\w*|außerhalb)\b/i;

/** Questions the agent itself asks; text Core added below the reply ("**Checked by ...") is not looked at. */
function questionsIn(reply: string): string[] {
  const own = reply.split(/\n\s*\n(?=\*\*(?:Checked by Pandesh|Not performed|Plan steps|What you can do))/)[0].replace(/```[\s\S]*?```/g, ' ');
  return own.split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/^[\s>*_#-]+|[\s*_]+$/g, '').trim()).filter((s) => s.endsWith('?') && s.length > 5);
}
const asksGo = (s: string) => (ASKS_GO.test(s) || ASKS_GO_DE.test(s)) && !A_CHOICE.test(s);

/** The reply only waits for a yes to do what was ordered. With one real question in it, it does not. */
export function onlyAsksToGoOn(reply: string): boolean {
  const asked = questionsIn(reply);
  if (asked.length) return asked.every(asksGo);
  return reply.split(/(?<=[.!?])\s+|\n+/).some((s) => WAITS_FOR_YES.test(s) && !A_CHOICE.test(s));
}
/** The question only the person can answer, or null. */
export const realQuestionIn = (reply: string): string | null => questionsIn(reply).filter((s) => !asksGo(s)).pop() ?? null;

export const YES_IS_GIVEN = 'FROM PANDESH CORE: you asked whether to go on. The yes is already given: the person allowed this list to work in its folder before it started, and nobody is there to answer. Do the work of this item now with your tools, inside that folder. Do not describe it and do not ask again. A step that needs its own permission shows its card by itself. Only if the item leaves a choice open that you cannot settle from its words, name that choice and stop.';

/** A command that only looks or tests. Any other may have changed something: nobody can tell from outside. */
const ONLY_CHECKS = /\b(?:test|tests|spec|vitest|jest|pytest|mocha|lint|eslint|tsc|--check|--noEmit)\b/i;

/** Whether anything this try called changes something, by the records. */
export function changedAnything(records: ReadonlyArray<{ toolName: string; status: string; args: string }>, folder: string): boolean {
  return records.some((r) => {
    if (r.status !== 'succeeded' || !isConsequentialTool(r.toolName)) return false;
    if (!/^run_(?:checks|command)$/.test(r.toolName)) return true;
    let command = '';
    try { command = String((JSON.parse(r.args) as { command?: unknown }).command ?? ''); } catch { return true; }
    return commandChangesOrMovesWork(command) !== null || !(ONLY_CHECKS.test(command) || isWorkspaceReadCommand(command, folder));
  });
}

const parse = (s: string | null | undefined): Record<string, unknown> => { try { return (JSON.parse(s ?? '') ?? {}) as Record<string, unknown>; } catch { return {}; } };

/**
 * Files the tries of an item left behind whose content has no source: values that were in nothing the agent read or computed (Core's check when
 * the file was written, repeated at the end of the turn), or a file written although the input was not found. They stay where they are; the person is told.
 */
/** The question of a card of this attempt that ended because nobody answered. */
export function unansweredCard(db: CoreDatabase, attemptId: string): string | null {
  const row = db.get<{ summary: string | null }>("SELECT summary FROM approvals WHERE attemptId = ? AND status = 'expired' ORDER BY requestedAt DESC LIMIT 1", [attemptId]); if (!row) return null;
  const s = parse(row.summary ?? undefined); return String(s.cardText ?? s.toolName ?? 'an action').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Tests that were there before the item and that it made expect something else, for the person to look at. */
export function oldTestsChanged(db: CoreDatabase, attemptId: string): string[] {
  const lines = new Map<string, number>();
  for (const id of [...predecessorChain(db, attemptId)].reverse().concat(attemptId)) for (const e of db.all<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'old_test_changed' ORDER BY sequence", [id])) { const m = parse(e.metadata); if (typeof m.path === 'string') lines.set(m.path, Number(m.lines) || 0); }
  return [...lines].filter(([, n]) => n > 0).map(([p, n]) => `Look at this: it changed what an old test expects (${p.split(/[\\/]/).pop()}, ${n} line${n === 1 ? '' : 's'})`);
}

export function filesWithoutSource(db: CoreDatabase, attemptId: string): string[] {
  const latest = new Map<string, string[]>(); const written = new Set<string>();
  let missing: string | null = null;
  for (const id of [...predecessorChain(db, attemptId)].reverse().concat(attemptId)) {
    for (const e of db.all<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType IN ('output_checked', 'output_values_checked_again') ORDER BY sequence", [id])) {
      const m = parse(e.metadata);
      if (typeof m.path === 'string') { latest.set(m.path, Array.isArray(m.ungrounded) ? m.ungrounded.map(String) : []); written.add(m.path); }
    }
    const judged = parse(db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'final_verification_recorded' ORDER BY sequence DESC LIMIT 1", [id])?.metadata);
    missing = judged.cause === 'input_not_found' ? 'its input was not found' : null;
  }
  const out: string[] = [];
  for (const file of written) {
    let text: string; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const values = (latest.get(file) ?? []).filter((v) => text.includes(v));
    if (values.length) out.push(`${NO_SOURCE} \`${file}\` holds values that were in nothing the agent read or computed: ${values.slice(0, 8).join(', ')}`);
    else if (missing) out.push(`${NO_SOURCE} \`${file}\` was written although ${missing}`);
  }
  return out;
}
export const NO_SOURCE = 'Content without a source:';
