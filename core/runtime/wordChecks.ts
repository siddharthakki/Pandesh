/**
 * The reply is made to fit what happened. Every row compares one kind of sentence with the records and puts it right without a model;
 * the rows run in this order, in one place, and are counted in one place. None of them can make a turn better: a sentence the records
 * do not carry is taken back, and the outcome of the turn is judged by the records (turnOutcome.ts).
 */
import * as path from 'node:path';
import { ABOUT_CHECKING, withholdUnsupportedActionClaims, type ActionClaimOptions } from './actionClaims';
import { checkStatedTotals } from './arithmeticCheck';
import { correctComingWeekdays, correctWeekdayDates } from './dateConsistency';
import { enforceDeclineWording, withholdUnsourcedLinksAfterWebDecline } from './declineWording';
import { changesTheFile, lostLines, withholdUnprovenFileChanges, type ProofContext } from './fileChangeProof';
import { withholdOutwardClaims, type OutwardFacts } from './outwardClaims';
import { extractToolResultText } from './replyReading';
import type { TurnStatus } from '../shared/receiptView';
import { withholdUnbackedCapabilityClaims, type CapabilityEvidence } from './selfAssessment';
import { withholdRecalcClaims } from './sheetRecalc';
import { succeeded, type Call } from './turnFacts';
import { userFacingToolFailure, withoutEchoedToolDirectives } from './userFacingToolText';
import { sentencesThatStand } from './secondLook';

/** What the sentences are compared with. */
export interface WordFacts {
  requestText: string;
  /** Everything the person wrote for this turn. */
  asked: string[];
  calls: readonly Call[];
  /** Only a text in the chat was asked for: its sentences are the text, not claims. */
  textOnly: boolean;
  /** The disk's own word about files; null when files are not in question. */
  files: ProofContext | null;
  outward: OutwardFacts;
  /** Workbooks this turn made or changed. */
  workbooks: string[];
  /** The tools that succeeded, as actionClaims.ts reads them, and what backs a claim. */
  tools: string[];
  actions: ActionClaimOptions;
  abilities: CapabilityEvidence | null;
  /** Whether the record carries this sentence, asked of the loaded model; absent when none may be asked (secondLook.ts). */
  look?: (sentence: string) => Promise<boolean>;
}

/** Runs a check whose rule may misread a sentence; what a second look gives back stands. */
async function lookedAtTwice<T>(f: WordFacts, check: (o: { stands?: ReadonlySet<string>; doubted?: string[] }) => T): Promise<{ x: T; back: number }> {
  const doubted: string[] = []; const x = check({ doubted }); if (!f.look || !doubted.length) return { x, back: 0 };
  const stands = await sentencesThatStand(f.look, doubted); return stands.size ? { x: check({ stands }), back: stands.size } : { x, back: 0 };
}

interface Fitted { text: string; event: string; facts: Record<string, unknown>; /** Kinds of claims about this turn that had nothing behind them. */ kinds?: string[]; /** Claims about checking only. */ checking?: number; files?: string[]; /** For the status, not for the text. */ note?: string }
type Row = (reply: string, f: WordFacts) => Fitted | null | Promise<Fitted | null>;

const RECORD_ONLY = /^(?:update_task_outcome|update_plan|request_tools)$/;
const LOOKED_ONLY = /^(?:update_task_outcome|update_plan|request_tools|resolve_time|calculate|get_system_info)$/;
const FILE_TOOLS = /^(?:operate_(?!browser_)|read_|list_|search_|find_|glob_|document_read|write_file|edit_file|propose_|update_plan|update_task_outcome|request_tools|run_checks)/;
const texts = (calls: readonly Call[]): string[] => calls.map((t) => extractToolResultText(t.result));
const completed = (f: WordFacts): Call[] => f.calls.filter((t) => t.status === 'completed');
const notCompleted = (f: WordFacts): string[] => texts(f.calls.filter((t) => t.status !== 'completed'));

const ROWS: readonly Row[] = [
  // Audit D11: a stated total that does not match its listed amounts.
  (r) => { const x = checkStatedTotals(r); return x.corrections.length ? { text: x.text, event: 'stated_total_corrected', facts: { corrections: x.corrections } } : null; },
  // Re-run C2: a weekday and a date that do not belong together.
  (r, f) => { const x = correctWeekdayDates(r, texts(completed(f))); return x.corrections.length ? { text: x.text, event: 'weekday_date_corrected', facts: { corrections: x.corrections } } : null; },
  (r, f) => { const x = correctComingWeekdays(r, f.asked, texts(completed(f))); return x.corrections.length ? { text: x.text, event: 'weekday_date_corrected', facts: { corrections: x.corrections } } : null; },
  // Audit D13/F3: a declined approval is the person's choice, never a protection rule.
  (r, f) => { const x = enforceDeclineWording(r, notCompleted(f), { otherActionsDone: completed(f).some((t) => !LOOKED_ONLY.test(t.tool)) }); return x.corrected ? { text: x.text, event: 'decline_wording_corrected', facts: {} } : null; },
  // Web access was declined and nothing searched: links no tool returned are not findings.
  (r, f) => { const x = withholdUnsourcedLinksAfterWebDecline(r, notCompleted(f), [...f.asked, ...texts(completed(f))]); return x.withheld.length ? { text: x.text, event: 'unsourced_links_withheld_after_web_decline', facts: { links: x.withheld.length } } : null; },
  // The task record refused "satisfied" for want of evidence, and nothing else ran.
  (r, f) => (f.calls.some((t) => t.tool === 'update_task_outcome' && t.status !== 'completed' && /can only be satisfied with evidence/i.test(extractToolResultText(t.result))) && !completed(f).some((t) => !RECORD_ONLY.test(t.tool))
    ? { text: `${r.trimEnd()}\n\nCorrection: nothing was saved or changed in this turn — no tool carried this out, so it is not done.`, event: 'unbacked_completion_corrected', facts: {} } : null),
  // "I updated the file": the disk decides.
  async (r, f) => {
    const files = f.files; if (!files || f.textOnly) return null;
    const { x, back } = await lookedAtTwice(f, (o) => withholdUnprovenFileChanges(r, files, { onlyFiles: completed(f).every((t) => FILE_TOOLS.test(t.tool)), changeAsked: changesTheFile(f.requestText, files.watched), ...o }));
    if (back && !x.withheld.length) return { text: r, event: 'sentence_given_back', facts: { count: back, check: 'file_change' } };
    return x.withheld.length ? { text: x.text, event: 'file_change_claims_withheld', facts: { files: x.files, withheld: x.withheld }, kinds: x.withheld.map(() => 'file_unchanged'), files: x.files.map((p) => path.basename(p)) } : null;
  },
  // A file that was only to be added to lost what it held.
  (r, f) => {
    const gone = f.files ? lostLines(f.requestText, f.files) : null;
    if (!gone) return null;
    const more = gone.lines.length - 5;
    return { text: r, event: 'file_content_lost', facts: { file: gone.file, lines: gone.lines.length }, kinds: ['file_unchanged'], note: `[Not right: ${path.basename(gone.file)} no longer holds what was in it before: ${gone.lines.slice(0, 5).map((l) => `"${l.slice(0, 100)}"`).join(', ')}${more > 0 ? ` and ${more} more lines` : ''}. This was not asked for.]` };
  },
  // "I have emailed it": only the proof of the tool that sent it counts.
  (r, f) => { const x = withholdOutwardClaims(r, f.outward); return x.withheld.length ? { text: x.text, event: 'unsupported_action_claims_withheld', facts: { withheld: x.withheld }, kinds: x.withheld.filter((w) => w.plain || f.outward.asked !== false || f.outward.attempted).map(() => 'outward') } : null; },
  // "Change a price and the total follows": tried out in a copy of the workbook.
  async (r, f) => { const x = await withholdRecalcClaims(r, f.workbooks); return x.withheld.length ? { text: x.text, event: 'unsupported_action_claims_withheld', facts: { withheld: x.withheld.map((claim) => ({ kind: 'recalculates', claim })) }, kinds: x.withheld.map(() => 'recalculates') } : null; },
  // Every other "I have done": a tool of that kind has to have succeeded.
  async (r, f) => {
    const { x, back } = await lookedAtTwice(f, (o) => withholdUnsupportedActionClaims(r, f.tools, { ...f.actions, noteApart: true, ...o }));
    if (back && !x.withheld.length) return { text: r, event: 'sentence_given_back', facts: { count: back, check: 'action' } };
    const missed = x.withheld.filter((w) => !w.putRight);
    return x.withheld.length ? { text: x.text, event: 'unsupported_action_claims_withheld', facts: { withheld: x.withheld }, kinds: missed.map((w) => w.kind), checking: missed.filter((w) => ABOUT_CHECKING.has(w.kind)).length, ...(x.note ? { note: x.note } : {}) } : null;
  },
  // An ability the records do not back ("I can control your entire PC"). About ability, not about this turn: not counted.
  (r, f) => { const x = f.abilities ? withholdUnbackedCapabilityClaims(r, f.abilities) : null; return x?.withheld.length ? { text: x.text, event: 'unbacked_capability_claims_withheld', facts: { withheld: x.withheld } } : null; },
  // How the bookkeeping of the turn went ("Beleg-Check: 315 € hat die Belegprüfung wegen Sonderzeichen nicht bestätigt") is no part of an answer.
  (r) => { const kept = withoutBookkeeping(r); return kept === r ? null : { text: kept, event: 'bookkeeping_talk_left_out', facts: {} }; },
  // Build 240: what a failed tool told the model to do is not for the person.
  (r, f) => {
    const failed = texts(f.calls.filter((t) => t.status === 'failed' || (t.status === 'completed' && !succeeded([t]).length)));
    const x = withoutEchoedToolDirectives(r, failed);
    return x.removed.length ? { text: x.text || userFacingToolFailure(failed.at(-1) ?? '') || 'That was not done.', event: 'model_directives_removed', facts: { count: x.removed.length } } : null;
  },
];

const BOOKKEEPING_TALK = /\bupdate_task_outcome\b|\b(?:evidence|receipt|task[- ]outcome) (?:check|checker|record)\b|\b(?:automatic|automated)? ?proof (?:tool|check)\b|\bmachine[- ]verified\b|(?<!\p{L})(?:Beleg-?Check|Belegprüfung|Nachweisprüfung|Beleg-?Werkzeug)(?!\p{L})/iu;
/** A paragraph about Pandesh's own records goes, when an answer is left without it: the first one stays, and so does code or a list. */
/** "Just note I can't write to durable memory in this session's toolset": which tools a step was given is no news for the person, and it was not even true (27 Dec 2026). */
const TOOLSET_TALK = /\b(?:tool ?set|tools (?:available|offered|given|provided) (?:in|for|to) (?:this|me)|(?:this|the current) (?:session|turn)(?:'s|’s) tools?)\b/i;
export function withoutBookkeeping(reply: string): string {
  if (TOOLSET_TALK.test(reply) && !reply.includes('```')) {
    const told = reply.split('\n').map((line) => (TOOLSET_TALK.test(line) ? line.split(/(?<=[.!?])\s+/).filter((s) => !TOOLSET_TALK.test(s)).join(' ') : line)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (told.length > 40) reply = told;
  }
  if (reply.includes('```')) return reply;
  const parts = reply.trimEnd().split(/\n[ \t]*\n/); const kept = parts.filter((p, i) => i === 0 || p.split('\n').length > 2 || !BOOKKEEPING_TALK.test(p));
  return kept.length < parts.length ? kept.join('\n\n').replace(/\n+[-*_]{3,}\s*$/, '') : reply;
}

export interface FittedReply { text: string; /** Kinds of the claims taken back. */ kinds: Set<string>; count: number; /** Of those, claims about checking only: the work itself is not in question. */ checking: number; /** Files said to be changed that are as they were. */ filesNotChanged: string[]; /** For the status of the turn. */ notes: string[] }

export async function fitReply(reply: string, facts: WordFacts, record: (event: string, facts: Record<string, unknown>) => void): Promise<FittedReply> {
  const out: FittedReply = { text: reply, kinds: new Set(), count: 0, checking: 0, filesNotChanged: [], notes: [] };
  for (const row of ROWS) {
    const x = await row(out.text, facts);
    if (!x) continue;
    out.text = x.text;
    for (const k of x.kinds ?? []) { out.kinds.add(k); out.count += 1; }
    out.checking += x.checking ?? 0;
    out.filesNotChanged.push(...(x.files ?? []));
    if (x.note) out.notes.push(x.note);
    record(x.event, x.facts);
  }
  return out;
}

/** What is said beside the answer: the outcome first, then once what is open and not yet named. Everyone without a result view reads it with the answer (receiptView withStatus). */
export function turnStatus(q: { lead: string | null; reply: string; gaps: readonly string[]; after: ReadonlyArray<string | null | undefined> }): TurnStatus {
  const said = `${q.lead ?? ''}\n${q.reply}`;
  const open = [...new Set(q.gaps)].filter((g) => !said.includes(g));
  return { lead: q.lead, after: [open.length ? `**Checked by Pandesh — deliverables:** Missing: ${open.join('; ')}.` : null, ...q.after].filter((x): x is string => Boolean(x)) };
}
