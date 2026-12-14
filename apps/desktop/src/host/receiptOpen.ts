import * as path from 'node:path';

/**
 * The path a receipt control may open: only one Core recorded for that turn as created or changed (compared resolved and
 * case-insensitively, like the Missions open check), or the folder of one of them. Anything else is refused (null).
 */
export function openablePathFromReceipt(evidence: { filesCreated?: string[]; filesModified?: string[] } | undefined, requested: string): string | null {
  const recorded = [...(evidence?.filesCreated ?? []), ...(evidence?.filesModified ?? [])].map((p) => path.resolve(p));
  if (!recorded.length) return null;
  const wanted = requested ? path.resolve(requested) : recorded[0];
  const w = wanted.toLowerCase();
  if (recorded.some((p) => p.toLowerCase() === w)) return wanted;
  if (recorded.some((p) => path.dirname(p).toLowerCase() === w)) return wanted;
  return null;
}
