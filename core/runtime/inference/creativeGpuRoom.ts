/**
 * DR-1: making room on the GPU for a creative job (ComfyUI, video). Pandesh frees only what is its own:
 *  - models Pandesh itself selected or loaded (engineHandover's ownership rule), one per key through each engine's own
 *    unload; never llama-swap's unload-everything, never another client's Ollama model;
 *  - nothing while another Pandesh task is running (its model is in use);
 *  - then free VRAM is read (async, never spawnSync) until it settles: two consecutive readings that grow by < 128 MiB.
 * The note says what Pandesh freed and what is still held by other programs.
 */
import type { EngineAdapter } from './engineAdapters';
import { freePandeshModelsOnOtherEngines } from './engineHandover';
import { waitForVramSettle, type GpuInfo } from '../hardwareCapacity';

export const ROOM_MARGIN_MIB = 512;

export async function makeRoomForCreative(input: {
  needMiB: number;
  mem: { freeMiB: number; totalMiB: number } | null;
  engine: (id: string) => EngineAdapter | undefined;
  otherAttemptsRunning: boolean;
  ownRefs: readonly string[];
  probe?: () => Promise<GpuInfo | null>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ note: string; unloaded: string[]; failed: string[]; freeMiB: number | null }> {
  const { mem, needMiB } = input;
  if (!mem || mem.freeMiB >= needMiB + ROOM_MARGIN_MIB) return { note: '', unloaded: [], failed: [], freeMiB: mem?.freeMiB ?? null };
  const freed = await freePandeshModelsOnOtherEngines({ targetEngine: '__creative__', engine: input.engine, otherAttemptsRunning: input.otherAttemptsRunning, ownRefs: input.ownRefs }).catch(() => undefined);
  const unloaded = freed?.unloaded ?? [];
  const failed = freed?.failed ?? [];
  const after = unloaded.length ? await waitForVramSettle({ probe: input.probe, sleep: input.sleep }).catch(() => null) : null;
  const free = after ? after.freeVramMb : mem.freeMiB;
  const held = Math.max(0, mem.totalMiB - free);
  const parts: string[] = [];
  if (unloaded.length) parts.push(`To make room, Pandesh unloaded its own idle model(s) ${unloaded.join(', ')} (they load again on their next use); ${free} MiB free now`);
  else if (input.otherAttemptsRunning) parts.push('Pandesh left its models loaded because another Pandesh task is using one');
  else if (!failed.length) parts.push('Pandesh has no idle model of its own to unload');
  if (failed.length) parts.push(`Pandesh could not unload ${failed.join(', ')}`);
  if (free < needMiB + ROOM_MARGIN_MIB) parts.push(`about ${held} MiB of the ${mem.totalMiB} MiB is still held by other programs or models Pandesh does not own, which Pandesh never touches (this job needs about ${needMiB} MiB)`);
  return { note: parts.length ? `${parts.join('; ')}.` : '', unloaded, failed, freeMiB: free };
}
