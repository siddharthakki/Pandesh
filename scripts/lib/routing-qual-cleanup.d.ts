export function planResidencyCleanup(input: {
  before: string[];
  now: string[];
  runModels: string[];
  productionActive: boolean;
  productionModels: string[];
}): { unload: string[]; reload: string[] };

export function isProductionActivityReason(reason: string): boolean;
