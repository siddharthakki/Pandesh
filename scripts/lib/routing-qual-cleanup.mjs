// What the routing qualification harness may do with Ollama residency when it ends (Build 242).
//
// Normal end: put back exactly the models that were resident at the start (unload the ones the run loaded, reload the
// ones it displaced).
//
// Stopped because production became active (the owner sent a message, or production Core is busy): touch nothing that
// production may be using. Never reload anything (that would load a model while the owner works), and unload only a
// model the run itself loaded that production is not using. Lead review of PR #168.

/**
 * @param {{ before: string[], now: string[], runModels: string[], productionActive: boolean, productionModels: string[] }} input
 * @returns {{ unload: string[], reload: string[] }}
 */
export function planResidencyCleanup({ before, now, runModels, productionActive, productionModels }) {
  const wasThere = new Set(before);
  const loadedByRun = now.filter((m) => !wasThere.has(m));
  if (productionActive) {
    const inProduction = new Set(productionModels);
    const ours = new Set(runModels);
    return { unload: loadedByRun.filter((m) => ours.has(m) && !inProduction.has(m)), reload: [] };
  }
  const present = new Set(now);
  return { unload: loadedByRun, reload: before.filter((m) => !present.has(m)) };
}

/** Guard reasons that mean "production is in use": the run stops and leaves production's GPU state alone. */
export function isProductionActivityReason(reason) {
  return /^production busy|^production readiness unknown|^production activity unknown|owner sent a message/i.test(String(reason));
}
