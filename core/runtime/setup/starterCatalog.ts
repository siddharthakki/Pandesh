import catalog from './starterModels.json';

export interface StarterModel { name: string; engine: 'ollama'; sizeBytes: number; minVramMb: number; minRamMb: number; tier: 'cpu' | 'small_gpu' | 'large_gpu'; note: string }
export const STARTER_MODELS: readonly StarterModel[] = catalog.models as StarterModel[];

export interface HardwareTier { vramMb: number | null; ramTotalMb: number; cpuOnly: boolean }

/**
 * The models that fit this PC, best first (at most `limit`). CPU-only PCs get only the processor-friendly tier, and only
 * models whose memory need fits their RAM; a GPU PC gets the largest models its video memory holds, then smaller ones.
 */
export function pickStarterModels(hw: HardwareTier, limit = 3): StarterModel[] {
  if (hw.cpuOnly || !hw.vramMb) {
    return STARTER_MODELS.filter((m) => m.tier === 'cpu' && m.minRamMb <= hw.ramTotalMb).sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, limit);
  }
  const vram = hw.vramMb;
  return STARTER_MODELS.filter((m) => m.tier !== 'cpu' && m.minVramMb <= vram && m.minRamMb <= hw.ramTotalMb).sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, limit);
}

export function findStarterModel(name: string): StarterModel | null { return STARTER_MODELS.find((m) => m.name === name) ?? null; }
