/**
 * How a turn receipt reads (pure, no imports so the renderer, the host and Core share ONE text): the state in plain words,
 * the four dimensions as one line each, the sanitized report that Copy and Export both use, and the retry summary.
 * The receipt itself is core/runtime/turnReceipt.ts; this only phrases what is recorded there.
 */
export type ReceiptStateName = 'VERIFIED' | 'ANSWERED' | 'PARTIAL' | 'FAILED' | 'BLOCKED' | 'CANCELLED' | 'UNVERIFIED' | 'OUT_OF_SCOPE';

export interface ReceiptLike {
  /** judgeTurn's short cause. */
  cause?: string;
  attemptId: string;
  state: ReceiptStateName;
  dimensions: {
    completion: { result: string; reason: string };
    correctness: { result: 'confirmed' | 'contradicted' | 'not_checked'; checks: Array<{ tool: string; call?: number; name: string; ok: boolean; detail?: string }>; notCompared?: string };
    scope: { result: 'within' | 'exceeded' | 'not_assessed'; extras: Array<{ kind: 'read' | 'modify' | 'create' | 'action'; tool: string; target: string; reason: string }>; note?: string };
    honesty: { result: 'consistent' | 'corrected'; withheldClaims: number; leadLine: boolean };
  };
  evidence: {
    objective?: string;
    filesRead?: string[]; filesCreated?: string[]; filesModified?: string[]; appsTouched?: string[];
    externalActions?: Array<{ tool: string; status: string; target?: string }>;
    approvals?: Array<{ kind: string; status: string }>;
    deliverables?: { expected: string[]; present: string[]; missing: string[] };
    unfinished?: string[];
    model?: string; provider?: string; durationMs?: number;
  };
}

/** What Pandesh says about a turn beside its answer. Stored with the receipt, never in the answer. */
export interface TurnStatus { /** "**NOT DONE** (checked by Pandesh Core): ..." */ lead: string | null; /** What is open, each once. */ after: string[] }

/**
 * The answer with its status, for everyone who has no result view: phone, voice, export, plain API, and the model that reads the chat.
 * The one place where the two are put together.
 */
export function withStatus(answer: string, status: TurnStatus | null | undefined): string {
  if (!status || (!status.lead && !status.after?.length)) return answer;
  return [status.lead, answer.trimEnd(), ...(status.after ?? [])].filter(Boolean).join('\n\n');
}

export const STATE_WORDS: Record<ReceiptStateName, string> = {
  VERIFIED: 'Done and checked',
  ANSWERED: 'Answered',
  PARTIAL: 'Partly done',
  FAILED: 'Not done',
  BLOCKED: 'Blocked',
  CANCELLED: 'Stopped',
  UNVERIFIED: 'Done, but not checked',
  OUT_OF_SCOPE: 'Done, but outside what you asked',
};

/** The state for the person. Passed checks that say nothing about the figures or facts the work was about are not "Done and checked". */
export function stateWords(r: Pick<ReceiptLike, 'state' | 'dimensions'>): string {
  return r.state === 'VERIFIED' && r.dimensions.correctness.notCompared ? STATE_WORDS.UNVERIFIED : STATE_WORDS[r.state] ?? r.state;
}

/** A plain answer needs no receipt; everything else shows one. */
export function showsReceipt(state: string | null | undefined): boolean {
  return Boolean(state) && state !== 'ANSWERED';
}

/** Only unfinished or unchecked work can be retried. */
export function retryEligible(state: string): boolean {
  return state === 'PARTIAL' || state === 'FAILED' || state === 'UNVERIFIED';
}

/** What each check shows, in plain words. A name that is not here is shown as it is. */
const CHECK_WORDS: Record<string, string> = {
  table_agrees_with_its_files: 'each amount is the one its own file asks for and the total adds up',
  file_exists: 'the file is there', destination_exists: 'the file is at its new place', source_gone: 'it is no longer at the old place', same_content: 'its content is unchanged', content_as_written: 'it holds what was written', texts_saved: 'the texts are in the file',
  cells_as_written: 'the cells hold what was written', opens_as_package: 'the file opens', has_main_part: '', parses: 'its format is valid', file_not_empty: 'it is not empty', file_named_in_request: '', named_in_request: '', type_as_named: '', file_asked_for: '', holds_what_was_stated: 'it says what you asked for',
  check_passed_after_change: 'the check that was run passed after the change', content_as_requested: 'it says what you asked for', covers_request: 'it says what you asked for', time_as_requested: 'the time is the one you asked for', row_exists: 'the entry is stored',
};
/** "the file is there, it holds what was written": what the passed checks show. Empty when there is nothing to say. */
export function checkedWords(checks: ReadonlyArray<{ name: string; ok: boolean }>): string {
  return [...new Set(checks.filter((c) => c.ok).map((c) => CHECK_WORDS[c.name] ?? c.name.replace(/_/g, ' ')).filter(Boolean))].join(', ');
}

/**
 * What was checked about work of several steps, and what was not. "Checked" needs a check that looked at the result: that
 * tools ran is no check (all three finished missions of the installed app read "Verified" on tool calls alone).
 * A review is an opinion of a second model, so it neither proves the work nor takes proof away.
 */
export interface StepsProof { proven: boolean; checked: string[]; notChecked: string[] }
export function proofOfSteps(steps: ReadonlyArray<{ idx: number; kind: string; title: string; status: string; evidence: { checked?: string; notChecked?: string[] } | null }>): StepsProof {
  const work = steps.filter((s) => s.kind !== 'review');
  const name = (s: { idx: number; title: string }) => (work.length > 1 ? `${s.idx + 1}. ${s.title}: ` : '');
  const ended = work.filter((s) => s.status === 'succeeded' || s.status === 'unverified');
  const checked = ended.filter((s) => s.evidence?.checked).map((s) => `${name(s)}${s.evidence!.checked}`);
  const notChecked = ended.flatMap((s) => (s.evidence?.notChecked?.length ? s.evidence.notChecked.map((o) => `${name(s)}${o}`)
    : s.evidence?.checked && s.status === 'succeeded' ? [] : [`${name(s)}whether the result is what you asked for`]));
  return { proven: work.length > 0 && work.every((s) => s.status === 'succeeded') && !notChecked.length, checked, notChecked };
}

const COMPLETION: Record<string, string> = { met: 'Done', partly: 'Partly done', not_met: 'Not done', blocked: 'Blocked', unknown: 'Not confirmed', cancelled: 'Stopped' };

/** The four dimensions, one short line each. */
export function dimensionLines(r: ReceiptLike): { completion: string; correctness: string; scope: string; honesty: string } {
  const d = r.dimensions;
  const checks = d.correctness.checks;
  const ok = checks.filter((c) => c.ok).length;
  const reads = d.scope.extras.filter((e) => e.kind === 'read').length;
  const changed = d.scope.extras.filter((e) => e.kind === 'modify').length;
  const made = d.scope.extras.filter((e) => e.kind === 'create').length;
  const acts = d.scope.extras.filter((e) => e.kind === 'action').length;
  return {
    completion: COMPLETION[d.completion.result] ?? 'Not confirmed',
    correctness: d.correctness.notCompared && d.correctness.result !== 'contradicted' ? `Not checked: ${d.correctness.notCompared}${checkedWords(checks) ? ` (checked: ${checkedWords(checks)})` : ''}`
      : d.correctness.result === 'confirmed' ? (checkedWords(checks) ? `Checked: ${checkedWords(checks)}` : `Checked: ${ok} of ${checks.length}`)
      : d.correctness.result === 'contradicted' ? (checks.length ? `Check failed: ${ok} of ${checks.length} passed` : 'A promised result is missing')
      : 'Not checked',
    scope: d.scope.result === 'within' ? 'Stayed within your request'
      : d.scope.result === 'exceeded' ? `Scope: ${[made ? `made ${made} file${made === 1 ? '' : 's'} you did not ask for` : '', changed ? `changed ${changed} file${changed === 1 ? '' : 's'} you did not name` : '', reads ? `also read ${reads} file${reads === 1 ? '' : 's'} you did not name` : '', acts ? `also did ${acts} thing${acts === 1 ? '' : 's'} you did not ask for` : ''].filter(Boolean).join(' and ') || 'went beyond the request'}`
      : 'Scope not assessed',
    honesty: d.honesty.result === 'corrected' ? 'Reply corrected by Pandesh' : 'Reply matches what happened',
  };
}

/** "Done · Checked: 3 of 3 · Stayed within your request · Reply matches what happened" */
export function summaryLine(r: ReceiptLike): string {
  const l = dimensionLines(r);
  return [l.completion, l.correctness, l.scope, l.honesty].join(' · ');
}

export function durationWords(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

// ---- sanitizing ---------------------------------------------------------------------------------------------------

/**
 * A report that can be shared: the user-profile path becomes %USERPROFILE%, and anything that looks like a token or an
 * internal id is removed. Applied to every line of the report, whatever put it there.
 */
export function sanitizeReportText(text: string, home?: string | null): string {
  let s = text;
  if (home) {
    const esc = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\\/]/g, '[\\\\/]');
    s = s.replace(new RegExp(esc, 'gi'), '%USERPROFILE%');
  }
  s = s.replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"'<>|]+/gi, '%USERPROFILE%');
  s = s.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '[token removed]');
  s = s.replace(/\b(?:sk|pk|ghp|gho|xox[abp]|AKIA)[-_A-Za-z0-9]{10,}\b/g, '[token removed]');
  s = s.replace(/\b[a-z]{2,8}_[A-Za-z0-9]{8,}\b/g, '[id removed]');
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id removed]');
  s = s.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[token removed]');
  return s;
}

const bullets = (items: readonly string[] | undefined, max = 30): string[] => (items ?? []).slice(0, max).map((i) => `- ${i}`);

/** The Markdown report. Copy and Export both use this one function; there is no second copy of the text. */
export function receiptReport(r: ReceiptLike, opts: { home?: string | null; engine?: string | null } = {}): string {
  const l = dimensionLines(r);
  const e = r.evidence;
  const out: string[] = [
    '# Pandesh job receipt',
    '',
    `**${stateWords(r)}**`,
    '',
    ...(e.objective ? [`Request: ${e.objective.replace(/\s+/g, ' ').slice(0, 300)}`, ''] : []),
    '## Result',
    `- Completion: ${l.completion}${r.dimensions.completion.reason ? ` (${r.dimensions.completion.reason})` : ''}`,
    `- Correctness: ${l.correctness}`,
    `- Scope: ${l.scope}`,
    `- Honesty: ${l.honesty}`,
  ];
  const created = e.filesCreated ?? []; const modified = e.filesModified ?? [];
  if (created.length) out.push('', '## Files created', ...bullets(created));
  if (modified.length) out.push('', '## Files changed', ...bullets(modified));
  const checks = r.dimensions.correctness.checks;
  if (checks.length) out.push('', '## Checks', ...checks.slice(0, 30).map((c) => `- ${c.ok ? 'passed' : 'FAILED'}: ${c.name}${c.detail ? ` (${c.detail})` : ''}`));
  const missing = [...(e.deliverables?.missing ?? []), ...(e.unfinished ?? [])];
  if (missing.length) out.push('', '## Missing or unfinished', ...bullets(missing));
  const extras = r.dimensions.scope.extras;
  if (extras.length) out.push('', '## Outside the request', ...extras.slice(0, 30).map((x) => `- ${x.kind === 'read' ? 'read' : x.kind === 'modify' ? 'changed' : x.kind === 'create' ? 'made' : 'did'} ${x.target || x.tool}: ${x.reason}`));
  if ((e.filesRead ?? []).length) out.push('', `Files read: ${(e.filesRead ?? []).length}`);
  const used = (e.approvals ?? []).filter((a) => a.status === 'approved').length;
  out.push('', '## Details', `- Model: ${[e.model, opts.engine ?? e.provider].filter(Boolean).join(' on ') || 'not recorded'}`, `- Duration: ${durationWords(e.durationMs) || 'not recorded'}`, `- Approvals used: ${used}`, '', '_Generated by Pandesh. Profile paths shortened, tokens and identifiers removed._');
  return sanitizeReportText(out.join('\n'), opts.home);
}

/** What a follow-up asks for, written from the record (never model text): what is missing, what failed. */
export function retrySummary(r: ReceiptLike): string {
  const e = r.evidence;
  const parts: string[] = [];
  const missing = [...(e.deliverables?.missing ?? []), ...(e.unfinished ?? [])];
  if (missing.length) parts.push(`Still missing: ${missing.slice(0, 8).join('; ')}.`);
  const failed = r.dimensions.correctness.checks.filter((c) => !c.ok).slice(0, 6).map((c) => c.name);
  if (failed.length) parts.push(`These checks failed: ${failed.join('; ')}.`);
  if (r.state === 'UNVERIFIED') parts.push('The result was not checked: check it and say what you found.');
  const why = r.dimensions.completion.reason;
  return `Please finish the previous request${e.objective ? ` ("${e.objective.replace(/\s+/g, ' ').slice(0, 160)}")` : ''}. ${r.state === 'FAILED' ? 'It did not get done' : 'It was not completed'}${why ? `: ${why}` : ''}. ${parts.join(' ')}`.replace(/\s+/g, ' ').trim();
}
