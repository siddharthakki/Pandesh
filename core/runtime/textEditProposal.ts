/**
 * Anchored text-edit proposal — Core computes the resulting file content
 * itself from an exact find/replace anchor. The model supplies only the
 * anchor (`path`, `find`, `replace`); it never supplies full file content,
 * so there is nothing for it to truncate or silently corrupt.
 *
 * `find` must occur exactly once in the current file — zero or multiple
 * occurrences is ambiguous and refused rather than guessed at. A find that is
 * only quoted differently (line ends, indentation, written escapes) still
 * counts when one place matches: see `forgivingAnchor.ts`. This mirrors
 * (and reuses) the diff/baseline machinery in `writeProposal.ts` so an
 * anchored edit gets the same proposal-time diff, baseline SHA-256 capture,
 * and stale-baseline write-time refusal as a full `propose_file_change`.
 *
 * Core-safe: node `fs`/`crypto` only, no `vscode`.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { recoverRepositoryPath } from './repositoryPathRecovery';
import { buildAnchorContext, type AnchorMissKind } from './anchorContext';
import { wordsLeftAlone } from './documentEdit';
import { forgivingAnchoredEdit, type AnchorMatchKind } from './forgivingAnchor';
import {
  buildUnifiedDiff,
  readBaselineIdentity,
  type WriteBaselineIdentity,
  type WriteProposalPresentation,
} from './writeProposal';

/** From this length on, finding the new text in the file is no accident. */
const TELLING_CHARS = 20;

export type AnchorResolution =
  | { ok: true; content: string; matched: AnchorMatchKind; /** How many places were changed, when all were asked for. */ places?: number; /** Longer words that hold the text and were left alone. */ spared?: string[] }
  | {
      ok: false;
      reason: string;
      /** Stable code so a caller can react without parsing the reason text. */
      code: 'anchor_empty' | 'anchor_not_found' | 'anchor_ambiguous';
      /** Bounded, verbatim context of the current file, when the anchor missed. */
      context?: string;
      /** The old text is gone and the new text is there. */
      alreadyThere?: true;
    };

/**
 * Applies one anchored find/replace against baseline text. `find` must occur
 * exactly once — zero occurrences (missing anchor, after the forgiving tries)
 * or more than one (ambiguous anchor) are both refused without producing any
 * content.
 *
 * When the anchor misses, the failure carries BOUNDED, VERBATIM context of the
 * current file: a model cannot copy an anchor it was never shown, so the
 * next attempt needs to see the region it was aiming at.
 */
export function resolveAnchoredEdit(
  baselineText: string,
  find: string,
  replace: string,
  /** `all`: every place, exact ones only. A place that only looks alike is never changed together with others. */
  options: { relativePath?: string; all?: boolean } = {},
): AnchorResolution {
  if (find === '') return { ok: false, reason: 'find must not be empty', code: 'anchor_empty' };
  let occurrences = baselineText.split(find).length - 1;
  if (options.all && occurrences > 0) {
    // "rice" everywhere, and "price" stays: the longer words are named in the result (documentEdit.ts).
    const spared = wordsLeftAlone(baselineText, find);
    const parts = spared ? baselineText.split(new RegExp(`(?<![\\p{L}\\p{N}_])${find}(?![\\p{L}\\p{N}_])`, 'u')) : baselineText.split(find);
    return { ok: true, content: parts.join(replace), matched: 'exact', places: parts.length - 1, ...(spared ? { spared: spared.inside } : {}) };
  }
  if (occurrences === 0 && !options.all) {
    const forgiven = forgivingAnchoredEdit(baselineText, find, replace);
    if (forgiven.kind === 'found') return { ok: true, content: forgiven.content, matched: forgiven.matched };
    if (forgiven.kind === 'ambiguous') occurrences = forgiven.count;
  }
  if (occurrences === 0) {
    const alreadyThere = replace.trim().length >= TELLING_CHARS && baselineText.includes(replace) && !find.includes(replace);
    return {
      ok: false,
      reason: alreadyThere ? 'find text was not found in the file, but the new text is there: this change seems to be made already' : 'find text was not found in the file',
      ...(alreadyThere ? { alreadyThere } : {}),
      code: 'anchor_not_found',
      ...anchorContextFor('not_found', options.relativePath, baselineText, find),
    };
  }
  if (occurrences > 1) {
    return {
      ok: false,
      reason: `find text occurs ${occurrences} times; it must occur exactly once`,
      code: 'anchor_ambiguous',
      ...anchorContextFor('ambiguous', options.relativePath, baselineText, find),
    };
  }
  return { ok: true, content: baselineText.split(find).join(replace), matched: 'exact' };
}

function anchorContextFor(
  kind: AnchorMissKind,
  relativePath: string | undefined,
  baselineText: string,
  find: string,
): { context?: string } {
  if (!relativePath) return {};
  try {
    return { context: buildAnchorContext({ relativePath, fileText: baselineText, find, kind }) };
  } catch {
    // Context is an aid, never a reason to fail differently.
    return {};
  }
}

export interface TextEditProposal {
  /** Absolute path the proposal resolved to at proposal time. */
  resolvedPath: string;
  /** Workspace-relative path the proposal resolved to. */
  selectedPath: string;
  expectedBaseline: WriteBaselineIdentity;
  /**
   * The SHA-256 of the content this proposal produces.
   *
   * Frozen into the approval with the baseline, so a replay of the same
   * proposal after a restart can be told apart from a first attempt: the
   * file on disk either still hashes to the baseline (the write never
   * landed) or already hashes to this value (it landed).
   */
  resultSha256: string;
  /** The complete resulting content, computed by Core from the current file. */
  content: string;
  /** Whether find was in the file as quoted, or only quoted differently. The diff below shows the real change either way. */
  matched: AnchorMatchKind;
  presentation: WriteProposalPresentation;
}

/**
 * The outcome of building one anchored proposal. A refused proposal carries
 * the reason AND, when the anchor simply missed, the bounded verbatim
 * context the model needs to aim at the right text next time.
 */
export interface TextEditProposalRefusal {
  error: string;
  /** Stable code so a caller can react without parsing the reason text. */
  code?: 'anchor_empty' | 'anchor_not_found' | 'anchor_ambiguous';
  /** Bounded, verbatim context of the current file, when the anchor missed. */
  context?: string;
}

export type TextEditProposalResult = TextEditProposal | TextEditProposalRefusal | undefined;

/** Never read more than this from disk to build a baseline preview — matches
 * the equivalent bound in `writeProposal.ts`. */
const MAX_BASELINE_BYTES = 2 * 1024 * 1024;

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Captures everything needed to approve, render, and later safely execute
 * one `propose_text_edit` call — BEFORE any approval exists. Core reads the
 * file, resolves the anchor, and computes the resulting content itself.
 * Returns an `error` when the path cannot be resolved inside the workspace,
 * no file exists yet at that path (an anchored edit requires an existing
 * baseline to anchor against), the baseline is binary/oversized/unreadable,
 * or the anchor does not resolve unambiguously.
 */
export function buildTextEditProposal(input: {
  workspaceRoot: string;
  requestedPath: string;
  find: string;
  replace: string;
}): TextEditProposalResult {
  const recovery = recoverRepositoryPath({
    workspaceRoot: input.workspaceRoot,
    requestedPath: input.requestedPath,
    target: 'write',
  });
  if (!recovery.resolvedPath || (recovery.status !== 'resolved' && recovery.status !== 'corrected')) return undefined;

  const identity = readBaselineIdentity(recovery.resolvedPath);
  if ('error' in identity) return { error: identity.error };
  if (identity.baseline.kind === 'absent') {
    return { error: 'no file exists at this path to anchor the edit against' };
  }

  const selectedPath = recovery.selected ?? recovery.normalized;
  let baselineText: string;
  try {
    const buffer = fs.readFileSync(recovery.resolvedPath);
    if (buffer.includes(0) || buffer.byteLength > MAX_BASELINE_BYTES) {
      return { error: 'binary or oversized file cannot be anchor-edited' };
    }
    baselineText = buffer.toString('utf8');
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  const resolved = resolveAnchoredEdit(baselineText, input.find, input.replace, { relativePath: selectedPath });
  if (!resolved.ok) {
    return { error: resolved.reason, code: resolved.code, ...(resolved.context ? { context: resolved.context } : {}) };
  }

  const baselineLines = splitLines(baselineText);
  const proposedLines = splitLines(resolved.content);
  const rendered = buildUnifiedDiff(baselineLines, proposedLines, selectedPath);

  return {
    resolvedPath: recovery.resolvedPath,
    selectedPath,
    expectedBaseline: identity.baseline,
    resultSha256: crypto.createHash('sha256').update(resolved.content, 'utf8').digest('hex'),
    content: resolved.content,
    matched: resolved.matched,
    presentation: {
      kind: 'write_file_diff',
      path: selectedPath,
      baseline: identity.baseline.kind,
      diff: rendered.diff,
      truncated: rendered.truncated,
      baselineLines: baselineLines.length,
      proposedLines: proposedLines.length,
    },
  };
}
