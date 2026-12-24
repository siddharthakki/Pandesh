import * as crypto from 'node:crypto';

/** M45: an approval summary is presentation plus a digest binding. Bulk
 * argument fields are projected to `{ $bytes, $sha256 }` in the bounded summary
 * while the canonical full arguments are stored apart and bound by
 * `argumentsDigest`. Policy, mission authorization and execution always read
 * the full arguments, never the projected summary text. */

export const APPROVAL_INLINE_ARGUMENT_MAX_BYTES = 512;
/** All arguments of a call together in the summary (its whole is held under 8 KiB, with the names, the policy and the digest beside them). */
export const APPROVAL_INLINE_TOTAL_MAX_BYTES = 5 * 1024;
export const MAX_APPROVAL_ACTION_ARGUMENTS_BYTES = 3 * 1024 * 1024;
export const BULK_ARGUMENT_FIELDS = {
  propose_file_change: ['content'],
  propose_text_edit: ['find', 'replace'],
  // A table of 200 rows is far over the summary's 8 KiB: without this the call failed before a card was shown (2026-12-22).
  create_office_document: ['blocks', 'sheets', 'slides'],
  office_app_edit: ['operations'],
} as const;

export interface ProjectedBulkValue {
  $bytes: number;
  $sha256: string;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function isProjectedBulkValue(value: unknown): value is ProjectedBulkValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 2
    && typeof record.$bytes === 'number'
    && typeof record.$sha256 === 'string';
}

/** SHA-256 hex of the canonical JSON of the full arguments. */
export function canonicalArgumentsDigest(args: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(canonicalJson(args), 'utf8').digest('hex');
}

function bulkFieldsFor(toolName: string): readonly string[] {
  return (BULK_ARGUMENT_FIELDS as Record<string, readonly string[]>)[toolName] ?? [];
}

/** Idempotent: a bulk field (text, or a list by its canonical JSON) over the inline limit becomes a projected
 * value; an already-projected value passes through; every other field is
 * untouched (`path` and `command` are read by policy). */
export function projectApprovalArguments(
  toolName: string,
  args: Record<string, unknown>,
): { projected: Record<string, unknown>; projectedAny: boolean } {
  const fields = bulkFieldsFor(toolName);
  let projected: Record<string, unknown> | undefined;
  for (const field of fields) {
    const raw = args[field];
    if (typeof raw !== 'string' && !Array.isArray(raw)) continue;
    const value = typeof raw === 'string' ? raw : canonicalJson(raw);
    const bytes = Buffer.byteLength(value, 'utf8');
    if (bytes <= APPROVAL_INLINE_ARGUMENT_MAX_BYTES) continue;
    projected ??= { ...args };
    projected[field] = {
      $bytes: bytes,
      $sha256: crypto.createHash('sha256').update(value, 'utf8').digest('hex'),
    } satisfies ProjectedBulkValue;
  }
  // Any tool can be given a long list or text (24 December 2026: 79 parts of a Blender scene in one call, refused with "approval summary
  // exceeds 8192 bytes" before a card was shown). The longest go first, until the rest fits.
  while (Buffer.byteLength(JSON.stringify(projected ?? args) ?? '', 'utf8') > APPROVAL_INLINE_TOTAL_MAX_BYTES) {
    const sizes = Object.entries(projected ?? args).filter(([, v]) => v !== undefined && !isProjectedBulkValue(v)).map(([k, v]) => ({ k, value: typeof v === 'string' ? v : canonicalJson(v) }))
      .map((x) => ({ ...x, bytes: Buffer.byteLength(x.value, 'utf8') })).filter((x) => x.bytes > APPROVAL_INLINE_ARGUMENT_MAX_BYTES).sort((a, b) => b.bytes - a.bytes);
    if (!sizes.length) break;
    projected ??= { ...args };
    projected[sizes[0].k] = { $bytes: sizes[0].bytes, $sha256: crypto.createHash('sha256').update(sizes[0].value, 'utf8').digest('hex') } satisfies ProjectedBulkValue;
  }
  return projected
    ? { projected, projectedAny: true }
    : { projected: args, projectedAny: false };
}

/** True when any field already holds a projected value. */
export function hasProjectedBulkValue(_toolName: string, args: Record<string, unknown>): boolean {
  return Object.values(args).some(isProjectedBulkValue);
}
