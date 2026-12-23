/**
 * Core-owned tool execution (M32 Priority 1b — Saath Kar). The tool *process*
 * lifecycle (spawning, capturing output, killing on cancel) runs inside the
 * Core process, so a Saath Kar attempt's tool work survives the Extension Host
 * going away and its cancellation reaches the real child process.
 *
 * Deliberately Core-safe: node `child_process`/`fs` only, no `vscode`. Tools
 * are intentionally few and bounded — this is a durable execution seam, not a
 * re-implementation of the full Extension-Host tool catalogue.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ModelToolDefinition, ModelToolCall } from './modelBackend';
import {
  createProcessTreeTracker,
  describeTermination,
  terminateProcessTree,
  type ProcessTreeTerminationResult,
} from './processTree';
import { ABSENT_FILE_SHA256, decideMutationOutcome } from '../domain/mutationLedger';
import { recoverRepositoryPath, type RepositoryPathRecoveryResult } from './repositoryPathRecovery';
import { isCredentialFilePath, redactSecrets } from '../platform/credentialStore';
import { buildUnifiedDiff, describeBaseline, missingParentDirectories, readBaselineIdentity, sameBaseline, sha256OfBuffer, type WriteBaselineIdentity } from './writeProposal';
import type { ToolActivity } from '../shared/toolActivity';
import { resolveAnchoredEdit } from './textEditProposal';
import { quotedTextNote } from './forgivingAnchor';
import {
  defaultCommandPolicyEnvelope,
  evaluateGovernedAction,
  type CommandPolicyEnvelope,
} from './commandPolicy';
import { runCommandToolDescription } from './executionEnvironment';
import type { ExecutionGrant } from '../security/types';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';
import { confinedLauncherForUse, launcherFailed, spawnConfined } from './confinedRunner';

/**
 * True when `candidate` really resolves (symlinks included) inside `root`. Both sides go through the OS resolver:
 * the JavaScript `realpathSync` keeps 8.3 short names (C:\Users\RUNNER~1\…) while a path recovered from disk is spelled
 * in full, so an approved write into a new folder was refused as "outside the workspace" (Build 161 audit; the CI-only
 * governedNewFileCreation / m53ReadEvidence failures).
 */
function isInsideWorkspace(root: string, candidate: string): boolean {
  try {
    const rel = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(candidate));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

/** Removes only directories this write created, deepest first, and only while
 * they are still empty — never anything that appeared since. */
function rollbackCreatedDirectories(created: string[]): void {
  for (const dir of [...created].reverse()) {
    try { fs.rmdirSync(dir); } catch { /* not empty or already gone: leave it */ }
  }
}

export interface ToolExecutionContext {
  /** Working directory tool processes run in. */
  cwd: string;
  signal?: AbortSignal;
  /**
   * Frozen task envelope used as the last Core execution fence. Absent means
   * fail-closed defaults (no push/install/network) against `cwd`.
   */
  commandPolicy?: CommandPolicyEnvelope;
  /**
   * M39: the governed-dispatch context an adapter may need to bind durable
   * domain state to the consent and evidence that authorized it. All optional
   * and purely additive — the pre-existing workspace/GitHub/research adapters
   * ignore them entirely, and no adapter may treat them as authority (they
   * are set by `core/domain/capabilityDispatch.ts` alone, never by a caller).
   */
  correlationId?: string;
  attemptId?: string;
  approvalId?: string;
  invocationId?: string;
  /**
   * The pre-image identity this mutation was proposed against, taken from the
   * FROZEN approval (`core/domain/capabilityDispatch.ts`) — never from a
   * caller and never recomputed here. When present, `propose_file_change`
   * re-hashes the real file immediately before writing and refuses the write if the
   * workspace has moved on, so an approval can never be replayed onto bytes
   * the human never saw. Absent means no baseline was captured (an
   * ungoverned local tool call), which behaves exactly as before.
   */
  expectedBaseline?: WriteBaselineIdentity;
  /**
   * The SHA-256 of the content the APPROVED proposal produces, frozen into
   * the approval with the baseline.
   *
   * It is what makes a replayed write idempotent: when the file on disk
   * already hashes to this value, the write landed (maybe before a crash
   * that lost the completion record), so the write is reported as already
   * applied and nothing is written again. When the file hashes to neither
   * the baseline nor this value, the outcome of the earlier attempt is
   * UNKNOWN — and an unknown outcome is never replayed.
   */
  expectedResultSha256?: string;
  /**
   * Draft-bound Gmail send safety: the canonical digest that was frozen into
   * the `gmail_send_draft` approval at proposal time (see
   * `core/domain/connectorDispatch.ts` and
   * `core/runtime/connectors/gmailDraftDigest.ts`). The Gmail adapter re-reads
   * the live draft from Gmail and recomputes this digest immediately before
   * sending, refusing if it no longer matches. Absent means no approved
   * digest exists for this send — the adapter must refuse, never fall back to
   * trusting caller-supplied content.
   */
  gmailDraftExpectedDigest?: string;
  /**
   * M54 Security Kernel: Authoritative ExecutionGrant required for all
   * consequential actions (run_command, propose_file_change, propose_text_edit).
   * Direct execution without a valid grant is rejected as a security circumvention.
   */
  securityGrant?: ExecutionGrant;
  securityKernel?: LocalAutonomySecurityKernel;
  /**
   * Build 334: set by capability dispatch alone, when an automatic approval relied on the confined runner. A run_command with
   * this set runs ONLY through the confined runner (low integrity, held inside this folder); with no launcher it does not run.
   */
  confinedFolder?: string;
  /** Set by capability dispatch alone: this turn reads public pages without a card, so a tab may be read after it moved to another public site. */
  publicWebReads?: boolean;
}

export interface ToolExecutionResult {
  status: 'succeeded' | 'failed';
  exitCode: number | null;
  /** Bounded, human/model-readable output (stdout+stderr or file content). */
  output: string;
  /** Stable category and normalized arguments used by bounded loop detection. */
  resultCategory?: string;
  normalizedArguments?: Record<string, unknown>;
  /** Structured repository-boundary/correction evidence persisted by Core. */
  pathRecovery?: RepositoryPathRecoveryResult;
  /** What the contextual workspace shows for this call (see core/shared/toolActivity.ts). */
  activity?: ToolActivity;
  /** Verified completion: the tool's read-back of what it persisted (same shape as turnOutcome's CallVerification). */
  verification?: { ok: boolean; checks: Array<{ name: string; ok: boolean; detail?: string }>; coversObjective?: boolean; detail?: string; left?: readonly import('./outwardClaims').LeftThisPc[] };
  /**
   * Core-internal structured data from a connector call. `output` stays the
   * model-readable text; this is what a multi-account wrapper must not hide
   * from Core's own readers (brief, follow-ups, obligation scans).
   */
  connectorAccounts?: Array<{
    accountEmail: string;
    accountLabel: string;
    ok: boolean;
    data?: unknown;
    reason?: string;
  }>;
  /** Research tools: every fetched source with its full readable text, persisted by Core (core/domain/researchProvenance.ts). */
  researchProvenance?: {
    query: string;
    retrievedAt: string;
    sources: Array<{ marker?: string | null; searchUrl?: string | null; finalUrl: string; title?: string | null; fullText: string; excerptChars: number }>;
  };
}

export interface ToolRunner {
  /** The tool definitions this runner exposes to the model. */
  definitions(): ModelToolDefinition[];
  run(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult>;
}

const MAX_OUTPUT_CHARS = 8000;
const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

function bound(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…[truncated]` : text;
}

const CODE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|cs|cpp|cc|c|h|hpp|rb|php|swift|css|scss|html?|vue|svelte|json|ya?ml|toml|sh|ps1|sql)$/i;

/** The workspace view of a file this runner read: path and a short excerpt. */
function readActivity(selected: string, text: string): ToolActivity {
  return {
    kind: CODE_EXTENSIONS.test(selected) ? 'code' : 'document',
    title: path.basename(selected),
    path: selected,
    excerpt: redactSecrets(text.slice(0, 1_200)),
  };
}

/** The workspace view of a file this runner changed: path and the real diff. */
function changeActivity(selected: string, before: string, after: string): ToolActivity {
  const split = (value: string) => (value ? value.replace(/\r\n/g, '\n').split('\n') : []);
  return {
    kind: 'code',
    title: path.basename(selected),
    path: selected,
    diff: redactSecrets(buildUnifiedDiff(split(before), split(after), selected).diff),
  };
}

interface LineRange { startLine?: number; endLine?: number }

/** A 1-based inclusive line range from the model's arguments; absent unless one was actually asked for. */
function lineRange(args: Record<string, unknown>): LineRange | undefined {
  const pick = (raw: unknown) => {
    const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : undefined;
  };
  const startLine = pick(args.startLine);
  const endLine = pick(args.endLine);
  if (startLine === undefined && endLine === undefined) return undefined;
  return { ...(startLine !== undefined ? { startLine } : {}), ...(endLine !== undefined ? { endLine } : {}) };
}

/**
 * The requested lines, bounded like a whole-file read. Starts with a
 * `LINES a-b of N` header giving the absolute range actually returned, so a
 * partial read is never mistaken for a whole file and a bounded one says where
 * to continue.
 */
function readLineRange(text: string, range: LineRange): string {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const total = lines.length;
  const from = range.startLine ?? 1;
  const requestedTo = Math.min(range.endLine ?? total, total);
  if (from > requestedTo) return `LINES ${from}-${from - 1} of ${total}\n(no lines in the requested range; the file has ${total} lines)`;
  const picked: string[] = [];
  let chars = 0;
  for (let n = from; n <= requestedTo; n += 1) {
    if (picked.length > 0 && chars + lines[n - 1].length + 1 > MAX_OUTPUT_CHARS) break;
    picked.push(lines[n - 1]);
    chars += lines[n - 1].length + 1;
  }
  const to = from + picked.length - 1;
  const cut = to < requestedTo ? `\n…[truncated at line ${to}; continue with startLine=${to + 1}]` : '';
  return `LINES ${from}-${to} of ${total}\n${bound(picked.join('\n'))}${cut}`;
}

/** Models emit `command` as a string or as an argv array (`["echo","hi"]`). */
function coerceCommand(raw: unknown): string {
  if (Array.isArray(raw)) return raw.map((p) => String(p)).join(' ');
  return raw === undefined || raw === null ? '' : String(raw);
}

/** The default Core tool set: run a command and read a file, both scoped to cwd. */
/** The current text of a file, or null when it cannot be read as text. */
function readFileTextOrNull(absolutePath: string): string | null {
  try {
    const buffer = fs.readFileSync(absolutePath);
    if (buffer.includes(0)) return null;
    return buffer.toString('utf8');
  } catch {
    return null;
  }
}

export class CoreToolRunner implements ToolRunner {
  constructor(private readonly commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS) {}

  definitions(): ModelToolDefinition[] {
    return [
      {
        name: 'run_command',
        description: runCommandToolDescription(),
        parameters: {
          type: 'object',
          properties: { command: { type: 'string', description: 'The command line to execute.' } },
          required: ['command'],
        },
      },
      {
        name: 'read_file',
        description: 'Read a UTF-8 text file relative to the working directory. Output is bounded; for a large file or a compacted result pass startLine/endLine to read just that range.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to the working directory.' },
            startLine: { type: 'integer', description: 'Optional 1-based first line to return.' },
            endLine: { type: 'integer', description: 'Optional 1-based last line to return (inclusive).' },
          },
          required: ['path'],
        },
      },
      {
        name: 'propose_file_change',
        description: 'Propose exact UTF-8 file content for user review. This operation does NOT modify the workspace. KarkeDikha will show the resulting diff and only apply it after explicit user approval. Use this whenever a requested file change is ready for review; prefer it over shell echo/printf when the content must be exact.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to the working directory.' },
            content: { type: 'string', description: 'Exact proposed file content, with no implicit quotes or newline.' },
          },
          required: ['path', 'content'],
        },
      },
      {
        name: 'propose_text_edit',
        description: 'Propose an anchored text edit for an existing UTF-8 file: find must occur exactly once in the current file; replace is what it becomes. Core reads the file, verifies the anchor, and computes the resulting content and diff itself. This operation does NOT modify the workspace. KarkeDikha will show the resulting diff and only apply it after explicit user approval.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path relative to the working directory.' },
            find: { type: 'string', description: 'Exact text that must occur exactly once in the current file.' },
            replace: { type: 'string', description: 'Exact replacement text.' },
          },
          required: ['path', 'find', 'replace'],
        },
      },
    ];
  }

  run(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const kernel = ctx.securityKernel ?? LocalAutonomySecurityKernel.getInstance();

    if (kernel.isSafeModeActive()) {
      return Promise.resolve({
        status: 'failed',
        exitCode: null,
        output: 'SecurityKernel violation: SAFE_MODE / EXECUTION_DISABLED is currently active. All consequential tool execution is halted.',
        resultCategory: 'security_safe_mode_active',
      });
    }

    const isConsequential = call.name === 'run_command'
      || call.name === 'propose_file_change'
      || call.name === 'propose_text_edit';

    if (isConsequential) {
      if (!ctx.securityGrant) {
        kernel.getJournal().record({
          eventType: 'CIRCUMVENTION_SUSPECTED',
          attemptId: ctx.attemptId,
          executor: 'core:tool_runner',
          capability: call.name === 'run_command' ? 'process' : 'filesystem',
          targetResource: call.name === 'run_command' ? ctx.cwd : String(call.arguments.path ?? ''),
          payload: {
            violation: 'direct_consequential_execution_without_grant',
            toolName: call.name,
            arguments: call.arguments,
          },
        });
        return Promise.resolve({
          status: 'failed',
          exitCode: null,
          output: `SecurityKernel violation: consequential action '${call.name}' requires an authoritative ExecutionGrant. Direct execution bypass is rejected.`,
          resultCategory: 'security_kernel_no_grant',
        });
      }

      const command = call.name === 'run_command' ? coerceCommand(call.arguments.command) : null;
      const targetResource = call.name === 'run_command'
        ? ctx.cwd
        : path.resolve(ctx.cwd, String(call.arguments.path ?? ''));
      const verify = kernel.verifyAndConsumeGrant(ctx.securityGrant, {
        attemptId: ctx.attemptId ?? ctx.securityGrant.attemptId,
        executor: ctx.securityGrant.executor,
        capability: call.name === 'run_command' ? 'process' : 'filesystem',
        workspaceRoot: ctx.cwd,
        targetResource,
        command,
        arguments: call.arguments,
        filesystemScope: ctx.securityGrant.filesystemScope,
        networkScope: ctx.securityGrant.networkScope,
      });

      if (!verify.ok) {
        return Promise.resolve({
          status: 'failed',
          exitCode: null,
          output: `SecurityKernel violation: ${verify.reason}`,
          resultCategory: 'security_kernel_grant_invalid',
        });
      }
    }

    const envelope = ctx.commandPolicy ?? defaultCommandPolicyEnvelope(ctx.cwd);
    const policy = evaluateGovernedAction({
      toolName: call.name,
      arguments: call.arguments,
      envelope,
    });
    if (policy.decision === 'deny') {
      return Promise.resolve({
        status: 'failed',
        exitCode: null,
        output: `Core denied this action: ${policy.reason}`,
        resultCategory: 'command_policy_denied',
        normalizedArguments: policy.normalizedArguments,
      });
    }
    if (call.name === 'run_command') return this.runCommand(coerceCommand(call.arguments.command), ctx, kernel);
    if (call.name === 'read_file') return Promise.resolve(this.readFile(String(call.arguments.path ?? ''), ctx, lineRange(call.arguments)));
    if (call.name === 'propose_file_change') return Promise.resolve(this.writeFile(
      String(call.arguments.path ?? ''),
      String(call.arguments.content ?? ''),
      ctx,
    ));
    if (call.name === 'propose_text_edit') return Promise.resolve(this.applyTextEdit(
      String(call.arguments.path ?? ''),
      String(call.arguments.find ?? ''),
      String(call.arguments.replace ?? ''),
      ctx,
    ));
    return Promise.resolve({ status: 'failed', exitCode: null, output: `unknown tool '${call.name}'` });
  }

  private readFile(rel: string, ctx: ToolExecutionContext, range?: LineRange): ToolExecutionResult {
    const recovery = recoverRepositoryPath({ workspaceRoot: ctx.cwd, requestedPath: rel, target: 'read' });
    const normalizedArguments = { path: recovery.selected ?? recovery.normalized, ...(range ?? {}) };
    if (!recovery.resolvedPath || (recovery.status !== 'resolved' && recovery.status !== 'corrected')) {
      const candidates = recovery.candidates.length > 0 ? ` Candidates: ${recovery.candidates.join(', ')}` : '';
      return {
        status: 'failed',
        exitCode: null,
        output: `Repository path blocked: ${recovery.reason}.${candidates}`,
        resultCategory: `path_${recovery.status}`,
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
    if (isCredentialFilePath(recovery.resolvedPath)) {
      return {
        status: 'failed', exitCode: null,
        output: `Refused: "${path.basename(recovery.resolvedPath)}" holds credentials. Credential files are never read into the conversation.`,
        resultCategory: 'credential_file_refused', normalizedArguments, pathRecovery: recovery,
      };
    }
    try {
      const correction = recovery.status === 'corrected'
        ? `PATH_CORRECTION ${JSON.stringify({ original: recovery.original, selected: recovery.selected, confidence: recovery.confidence, reason: recovery.reason, automatic: true })}\n`
        : '';
      const text = fs.readFileSync(recovery.resolvedPath, 'utf8');
      return {
        status: 'succeeded',
        exitCode: 0,
        output: redactSecrets(`${correction}${range ? readLineRange(text, range) : bound(text)}`),
        resultCategory: recovery.status === 'corrected' ? 'path_corrected' : 'read_succeeded',
        normalizedArguments,
        pathRecovery: recovery,
        activity: readActivity(recovery.selected ?? rel, text),
      };
    } catch (err) {
      return {
        status: 'failed', exitCode: null, output: err instanceof Error ? err.message : String(err),
        resultCategory: 'read_failed', normalizedArguments, pathRecovery: recovery,
      };
    }
  }

  private writeFile(rel: string, content: string, ctx: ToolExecutionContext): ToolExecutionResult {
    const recovery = recoverRepositoryPath({ workspaceRoot: ctx.cwd, requestedPath: rel, target: 'write' });
    const normalizedArguments = { path: recovery.selected ?? recovery.normalized, content };
    if (!recovery.resolvedPath || (recovery.status !== 'resolved' && recovery.status !== 'corrected')) {
      const candidates = recovery.candidates.length > 0 ? ` Candidates: ${recovery.candidates.join(', ')}` : '';
      return {
        status: 'failed',
        exitCode: null,
        output: `Repository path blocked: ${recovery.reason}.${candidates}`,
        resultCategory: `path_${recovery.status}`,
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
    // M-benchmark P4: an idempotent write. When the file already holds the
    // exact content this proposal produces, the write is a NO-OP: it is
    // reported as already applied and nothing is written again. This is
    // what makes a replayed edit (a restart that lost the completion
    // record, or the same proposal submitted twice) safe.
    const currentContent = readFileTextOrNull(recovery.resolvedPath);
    if (currentContent !== null && currentContent === content) {
      return {
        status: 'succeeded',
        exitCode: 0,
        output: `This content is already in '${recovery.selected}'; nothing was written again.`,
        resultCategory: 'mutation_already_applied',
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
    if (ctx.expectedBaseline) {
      // Immediately before the mutation — not at proposal time, and not at
      // approval time — so nothing can slip in between this check and the
      // write. Covers both baseline kinds: an existing file whose bytes moved,
      // and a new-file proposal whose path has since been created by someone
      // else (which must never be silently overwritten).
      const current = readBaselineIdentity(recovery.resolvedPath);
      if ('error' in current) {
        return {
          status: 'failed',
          exitCode: null,
          output: `Stale proposal: the write target could not be verified against the approved baseline (${current.error}). Nothing was written; re-propose this change.`,
          resultCategory: 'write_stale_baseline',
          normalizedArguments,
          pathRecovery: recovery,
        };
      }
      // M-benchmark P4: one rule for a repeated write. The file either still
      // holds the pre-image (the write never landed), already holds the
      // result (it landed — a no-op), or holds neither (the outcome is
      // UNKNOWN, and an unknown outcome is never replayed).
      const outcome = decideMutationOutcome({
        baselineSha256: ctx.expectedBaseline.kind === 'absent' ? ABSENT_FILE_SHA256 : ctx.expectedBaseline.sha256,
        resultSha256: ctx.expectedResultSha256 ?? '',
        currentSha256: current.baseline.kind === 'absent' ? ABSENT_FILE_SHA256 : current.baseline.sha256,
      });
      if (outcome === 'already_applied') {
        return {
          status: 'succeeded',
          exitCode: 0,
          output: `This content is already in '${recovery.selected}'; nothing was written again.`,
          resultCategory: 'mutation_already_applied',
          normalizedArguments,
          pathRecovery: recovery,
        };
      }
      if (outcome === 'uncertain') {
        return {
          status: 'failed',
          exitCode: null,
          output: `Stale proposal: '${recovery.selected}' was proposed against ${describeBaseline(ctx.expectedBaseline)} but now has ${describeBaseline(current.baseline)}. `
            + 'The outcome of the earlier attempt at this change is unknown, so it was not repeated — repeating a side effect whose outcome is unknown can duplicate work. '
            + 'Nothing was written; re-read the file and propose the change again against its current content.',
          resultCategory: 'write_stale_baseline',
          normalizedArguments,
          pathRecovery: recovery,
        };
      }
    }
    // Reached only after approval (and the workspace-boundary check in path
    // recovery). Parents are created here, never at proposal time, and only
    // the ones this call created are ever rolled back.
    const created: string[] = [];
    try {
      for (const dir of missingParentDirectories(recovery.resolvedPath)) {
        fs.mkdirSync(dir);
        created.push(dir);
      }
      if (created.length > 0 && !isInsideWorkspace(ctx.cwd, path.dirname(recovery.resolvedPath))) {
        rollbackCreatedDirectories(created);
        return {
          status: 'failed',
          exitCode: null,
          output: `Repository path blocked: the new parent directory resolves outside the workspace. Nothing was written and the created directories were removed.`,
          resultCategory: 'path_outside_workspace',
          normalizedArguments,
          pathRecovery: recovery,
        };
      }
      let before = '';
      try { before = fs.readFileSync(recovery.resolvedPath, 'utf8'); } catch { before = ''; }
      fs.writeFileSync(recovery.resolvedPath, content, 'utf8');
      return {
        status: 'succeeded',
        exitCode: 0,
        output: `Wrote ${Buffer.byteLength(content, 'utf8')} byte(s) to ${recovery.selected}.`,
        resultCategory: recovery.status === 'corrected' ? 'path_corrected' : 'write_succeeded',
        normalizedArguments,
        pathRecovery: recovery,
        activity: changeActivity(recovery.selected ?? rel, before, content),
      };
    } catch (err) {
      rollbackCreatedDirectories(created);
      return {
        status: 'failed',
        exitCode: null,
        output: err instanceof Error ? err.message : String(err),
        resultCategory: 'write_failed',
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
  }

  /**
   * `find`/`replace` are the only content the model ever supplies for this
   * tool; the file is read and the resulting content computed HERE, from the
   * live workspace, immediately before writing — never trusted from a
   * caller. This re-verifies the anchor unambiguously even when it was
   * already verified once at proposal time, and (when `ctx.expectedBaseline`
   * is present) refuses the write if the file moved since that proposal was
   * made, exactly like `writeFile`'s stale-baseline protection.
   */
  private applyTextEdit(rel: string, find: string, replace: string, ctx: ToolExecutionContext): ToolExecutionResult {
    const recovery = recoverRepositoryPath({ workspaceRoot: ctx.cwd, requestedPath: rel, target: 'write' });
    const normalizedArguments = { path: recovery.selected ?? recovery.normalized, find, replace };
    if (!recovery.resolvedPath || (recovery.status !== 'resolved' && recovery.status !== 'corrected')) {
      const candidates = recovery.candidates.length > 0 ? ` Candidates: ${recovery.candidates.join(', ')}` : '';
      return {
        status: 'failed',
        exitCode: null,
        output: `Repository path blocked: ${recovery.reason}.${candidates}`,
        resultCategory: `path_${recovery.status}`,
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(recovery.resolvedPath);
    } catch (err) {
      return {
        status: 'failed',
        exitCode: null,
        output: `Stale proposal: the anchored edit target could not be read (${err instanceof Error ? err.message : String(err)}). Nothing was written; re-propose this change.`,
        resultCategory: 'write_stale_baseline',
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
    if (ctx.expectedBaseline) {
      const current: WriteBaselineIdentity = { kind: 'file', sha256: sha256OfBuffer(buffer) };
      // M-benchmark P4: one rule for a repeated write (see `decideMutationOutcome`).
      const outcome = decideMutationOutcome({
        baselineSha256: ctx.expectedBaseline.kind === 'absent' ? ABSENT_FILE_SHA256 : ctx.expectedBaseline.sha256,
        resultSha256: ctx.expectedResultSha256 ?? '',
        currentSha256: current.sha256,
      });
      if (outcome === 'already_applied') {
        return {
          status: 'succeeded',
          exitCode: 0,
          output: `This change is already present in '${recovery.selected}'; nothing was written again.`,
          resultCategory: 'mutation_already_applied',
          normalizedArguments,
          pathRecovery: recovery,
        };
      }
      if (outcome === 'uncertain') {
        return {
          status: 'failed',
          exitCode: null,
          output: `Stale proposal: '${recovery.selected}' was proposed against ${describeBaseline(ctx.expectedBaseline)} but now has ${describeBaseline(current)}. `
            + 'The outcome of the earlier attempt at this change is unknown, so it was not repeated — repeating a side effect whose outcome is unknown can duplicate work. '
            + 'Nothing was written; re-read the file and propose the change again against its current content.',
          resultCategory: 'write_stale_baseline',
          normalizedArguments,
          pathRecovery: recovery,
        };
      }
      if (!sameBaseline(current, ctx.expectedBaseline)) {
        return {
          status: 'failed',
          exitCode: null,
          output: `Stale proposal: '${recovery.selected}' was proposed against ${describeBaseline(ctx.expectedBaseline)} but now has ${describeBaseline(current)}. Nothing was written — re-read the file and propose the change again against its current content.`,
          resultCategory: 'write_stale_baseline',
          normalizedArguments,
          pathRecovery: recovery,
        };
      }
    }
    const resolved = resolveAnchoredEdit(buffer.toString('utf8'), find, replace, {
      relativePath: recovery.selected ?? rel,
    });
    if (!resolved.ok) {
      const context = resolved.context ? `\n${resolved.context}` : '';
      return {
        status: 'failed',
        exitCode: null,
        output: `Anchored edit refused: ${resolved.reason}. Nothing was written.${context}`,
        resultCategory: resolved.code === 'anchor_ambiguous' ? 'anchor_ambiguous' : 'anchor_unresolved',
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
    try {
      fs.writeFileSync(recovery.resolvedPath, resolved.content, 'utf8');
      return {
        status: 'succeeded',
        exitCode: 0,
        output: `Wrote ${Buffer.byteLength(resolved.content, 'utf8')} byte(s) to ${recovery.selected}.${quotedTextNote(resolved.matched)}`,
        resultCategory: recovery.status === 'corrected' ? 'path_corrected' : 'write_succeeded',
        normalizedArguments,
        pathRecovery: recovery,
        activity: changeActivity(recovery.selected ?? rel, buffer.toString('utf8'), resolved.content),
      };
    } catch (err) {
      return {
        status: 'failed',
        exitCode: null,
        output: err instanceof Error ? err.message : String(err),
        resultCategory: 'write_failed',
        normalizedArguments,
        pathRecovery: recovery,
      };
    }
  }

  private runCommand(command: string, ctx: ToolExecutionContext, kernel?: LocalAutonomySecurityKernel): Promise<ToolExecutionResult> {
    const activeKernel = kernel ?? ctx.securityKernel ?? LocalAutonomySecurityKernel.getInstance();
    return new Promise((resolve) => {
      if (!command.trim()) {
        resolve({ status: 'failed', exitCode: null, output: 'empty command', resultCategory: 'command_invalid', normalizedArguments: { command: '' } });
        return;
      }
      // Build 334: an automatic approval that relied on the confined runner runs only through it; never in a plain shell.
      const launcher = ctx.confinedFolder ? confinedLauncherForUse() : null;
      if (ctx.confinedFolder && !launcher) {
        resolve({ status: 'failed', exitCode: null, output: 'Not run: the confined runner is not available, so this command was not started (it was approved only to run held inside its folder).', resultCategory: 'command_failed', normalizedArguments: { command: command.replace(/\s+/g, ' ').trim(), confined: true } });
        return;
      }
      const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
      const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];
      // Deliberately do NOT pass `signal` to spawn(): Node's built-in signal
      // support only terminates the shell process itself (cmd.exe/sh), not any
      // descendant process that shell launched (e.g. `cmd /c ping ...` spawns
      // ping.exe as a child of cmd.exe) — on Windows that grandchild survives
      // as an orphan. `killTree` below terminates the whole process tree instead.
      let unregisterProc: (() => void) | undefined;
      const spawnedAtMs = Date.now();
      const child = launcher
        ? spawnConfined({ launcherPath: launcher, command, cwd: ctx.cwd, env: createSanitizedChildEnvironment() })
        : spawn(shell, shellArgs, {
          cwd: ctx.cwd,
          env: createSanitizedChildEnvironment(),
          detached: process.platform !== 'win32',
          // Node's default Windows argv quoting escapes quotes inside the single
          // command string, so cmd.exe receives literal backslashes. The
          // command is already one approved shell program; pass it verbatim.
          windowsVerbatimArguments: process.platform === 'win32',
        });
      if (child.pid) {
        unregisterProc = activeKernel.getSafeModeManager().registerChildProcess(
          child.pid,
          () => killTree(),
          `run_command: ${command.slice(0, 100)}`,
          ctx.attemptId,
          // Provenance: Pandesh started this child at this moment, so the
          // SAFE_MODE kill switch can prove the PID still belongs to it.
          { spawnedAtMs },
        );
      }
      let out = '';
      const append = (chunk: Buffer) => {
        if (out.length < MAX_OUTPUT_CHARS * 2) out += chunk.toString('utf8');
      };
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);
      let settled = false;
      let killedByAbort = false;
      let killPromise: Promise<void> | undefined;
      // The tracker remembers the descendants of this shell while it is
      // alive, so a command whose shell exits early (backgrounding a
      // grandchild) still has its grandchildren accounted for at stop time.
      const tree = child.pid ? createProcessTreeTracker(child.pid) : undefined;
      let treeTermination: ProcessTreeTerminationResult | undefined;
      const killTree = (): Promise<void> => {
        if (killPromise) return killPromise;
        killPromise = (async () => {
          if (unregisterProc) { unregisterProc(); unregisterProc = undefined; }
          if (!child.pid) return;
          // Verified termination: the whole owned tree is killed and the
          // survivors are re-read, so a stop is never merely assumed.
          treeTermination = tree
            ? await tree.terminate()
            : await terminateProcessTree(child.pid);
        })();
        return killPromise;
      };
      const onAbort = () => {
        killedByAbort = true;
        void killTree();
      };
      ctx.signal?.addEventListener('abort', onAbort, { once: true });
      const finish = (result: ToolExecutionResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (unregisterProc) { unregisterProc(); unregisterProc = undefined; }
        ctx.signal?.removeEventListener('abort', onAbort);
        resolve({
          ...result,
          resultCategory: result.status === 'succeeded' ? 'command_succeeded' : 'command_failed',
          normalizedArguments: { command: command.replace(/\s+/g, ' ').trim(), ...(launcher ? { confined: true } : {}) },
        });
      };
      // The stop is only reported once the tree has actually been verified
      // dead. A kill that "succeeded" but left a grandchild running is
      // surfaced as an incomplete stop, not as a clean abort.
      const finishAfterTermination = async (result: ToolExecutionResult) => {
        await killPromise;
        if (treeTermination && !treeTermination.terminated) {
          finish({
            ...result,
            status: 'failed',
            output: `${result.output}\n…[${describeTermination(treeTermination)}]`,
          });
          return;
        }
        finish(result);
      };
      const timer = setTimeout(() => {
        void killTree().then(() => {
          finish({
            status: 'failed',
            exitCode: null,
            output: `${bound(out)}\n…[timed out after ${this.commandTimeoutMs}ms]`
              + (treeTermination && !treeTermination.terminated ? `\n…[${describeTermination(treeTermination)}]` : ''),
          });
        });
      }, this.commandTimeoutMs);
      timer.unref?.();
      if (ctx.signal?.aborted) onAbort();
      child.on('error', (err) => finish({ status: 'failed', exitCode: null, output: `${bound(out)}\n${err.message}` }));
      child.on('close', (code) => {
        const result: ToolExecutionResult = {
          status: !killedByAbort && code === 0 ? 'succeeded' : 'failed',
          exitCode: code,
          output: killedByAbort ? `${bound(out)}\n…[aborted]` : launcher && launcherFailed(code, out) ? `${bound(out)}\n…[the command did not run: the confined runner could not start it, so nothing was changed]` : bound(out),
        };
        if (killPromise) { void finishAfterTermination(result); return; }
        finish(result);
      });
    });
  }
}
