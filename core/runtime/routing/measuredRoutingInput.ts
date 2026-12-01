/**
 * Builds the measured-routing input for one Auto submission (Build 242), outside the submit transaction: reading the
 * GPU view may take up to SNAPSHOT_BUDGET_MS. Returns undefined when the mode is 'off', so routeModel stays the static
 * chain exactly as before.
 */
import type { CoreDatabase } from '../../db/connection';
import type { MeasuredRoutingInput } from '../../domain/modelRouting';
import { resolveRoutingMode } from './measuredRouting';
import { buildRoutingSnapshot, getRoutingFitOracle, type FitOracle } from './routingSnapshot';

/** The context Pi runs local models at (piAgentEngine PI_CONTEXT_WINDOW). */
const ROUTING_NUM_CTX = 32_768;

export async function measuredRoutingInputFor(input: {
  db: Pick<CoreDatabase, 'all'>;
  text: string;
  hasWorkspace: boolean;
  attachmentIds?: readonly string[];
  memorySave: boolean;
  candidates: readonly string[];
  mode?: string;
  oracle?: FitOracle;
}): Promise<MeasuredRoutingInput | undefined> {
  const mode = resolveRoutingMode(input.mode);
  if (mode === 'off') return undefined;
  const ids = (input.attachmentIds ?? []).filter((id) => typeof id === 'string' && id.length > 0);
  let hasImage = false;
  try {
    hasImage = ids.length > 0
      && input.db.all<{ kind: string }>(`SELECT kind FROM attachments WHERE id IN (${ids.map(() => '?').join(',')})`, [...ids]).some((a) => a.kind === 'image');
  } catch { /* fail soft: routing inputs never stop a submit */ }
  const snapshot = await buildRoutingSnapshot(input.oracle ?? getRoutingFitOracle(), input.candidates, { numCtx: ROUTING_NUM_CTX }).catch(() => undefined);
  return {
    mode,
    task: { text: input.text, hasWorkspace: input.hasWorkspace, hasImage, memorySave: input.memorySave },
    ...(snapshot ? { snapshot } : {}),
  };
}
