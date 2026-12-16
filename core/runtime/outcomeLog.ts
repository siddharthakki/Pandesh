/**
 * Build 326: one `core.log` line per finished turn (stage=turn_verdict) and per finished mission (stage=mission_outcome), so
 * reliability can be counted from the log. Counts and enum words ONLY: never request text, reply text, file names, paths,
 * URLs or tool arguments. Every value is passed through `logToken`, so a hostile model name or status (spaces, newlines, `=`)
 * cannot break the `key=value` format.
 */

/** One safe `key=value` value: letters, digits and `._:/#@+-` only, everything else becomes `_`, at most 80 characters. */
export function logToken(value: unknown): string {
  const s = String(value ?? '').replace(/[^A-Za-z0-9._:/#@+-]/g, '_').slice(0, 80);
  return s || '-';
}

function logCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** The existing core.log prefix: `[karkedikha-core <iso>] <body>`. */
export function coreLogLine(iso: string, body: string): string {
  return `[karkedikha-core ${logToken(iso)}] ${body}`;
}

export interface TurnVerdictFacts {
  attemptId: string;
  /** Core's legacy verdict (verified / refused / failed ...). */
  verdict: string;
  /** Core's judged state before the scope dimension. */
  judged: string;
  /** The stored receipt's state (or `none` when no receipt was made). */
  receipt: string;
  kind: string;
  performed: number;
  failed: number;
  refused: number;
  model: string;
  engine: string;
}

export function formatTurnVerdict(f: TurnVerdictFacts): string {
  return `attemptId=${logToken(f.attemptId)} stage=turn_verdict verdict=${logToken(f.verdict)} judged=${logToken(f.judged)} receipt=${logToken(f.receipt)} kind=${logToken(f.kind)} `
    + `performed=${logCount(f.performed)} failed=${logCount(f.failed)} refused=${logCount(f.refused)} model=${logToken(f.model)} engine=${logToken(f.engine)}`;
}

export interface MissionOutcomeFacts {
  missionId: string;
  status: string;
  steps: ReadonlyArray<{ status: string }>;
}

export function formatMissionOutcome(f: MissionOutcomeFacts): string {
  const n = (status: string) => f.steps.filter((s) => s.status === status).length;
  return `missionId=${logToken(f.missionId)} stage=mission_outcome status=${logToken(f.status)} steps=${f.steps.length} succeeded=${n('succeeded')} failed=${n('failed')} unverified=${n('unverified')} skipped=${n('skipped')}`;
}
