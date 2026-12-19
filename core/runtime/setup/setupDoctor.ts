/**
 * Setup Doctor: what is missing on this PC, why it matters, and a safe fix for each.
 *
 * `setupDiagnosis` is pure: it reads a probe (the first-run readiness facts, detected tools, listening ports) and returns
 * findings. Nothing here installs anything. A finding with `needsApproval: true` is only an offer; running its `fix`
 * command goes through the existing approval / consent path (first-run wizard cards, governed pc_install_utility).
 */
import type { SetupReadiness } from './firstRunProbe';
import type { ToolFound, ToolSpec } from './toolDetect';
import { TOOL_SPECS } from './toolDetect';

export type FindingSeverity = 'blocker' | 'advice' | 'info';
export interface SetupFinding {
  id: string;
  severity: FindingSeverity;
  /** What is missing or wrong, in plain words. */
  what: string;
  why: string;
  /** A command to run or an action to take; null when there is nothing to run. */
  fix: { kind: 'command' | 'download' | 'action'; text: string } | null;
  /** True when the fix changes the PC (installs, downloads): it is offered, never run silently. */
  needsApproval: boolean;
}

/** One table: which model class fits which memory. First row whose `minVramMb` the PC meets wins (RAM tier for no/unknown GPU). */
export interface ModelTier { id: string; minVramMb: number; label: string; model: string; pull: string; note: string }
export const MODEL_TIERS: readonly ModelTier[] = [
  // Only model names known to pull on this kind of PC (2026-12-19: gemma4:12b and the Gemma 4 26B QAT GGUF are installed
  // and used here; qwen3:4b is in starterModels.json). Qwen4 35B-A3B, the owner's primary, runs through Strata/llama-swap,
  // which a beginner does not have: it is named as the advanced option, not offered as an Ollama pull.
  { id: 'xl', minVramMb: 20 * 1024, label: 'Gemma 4 26B A4B (QAT)', model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', pull: 'ollama pull hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', note: 'The strongest simple setup for a 20 GB+ graphics card. Advanced: Qwen4 35B-A3B through Strata/llama-swap.' },
  { id: 'l', minVramMb: 12 * 1024, label: 'Gemma 4 26B A4B (QAT)', model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', pull: 'ollama pull hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', note: 'Strong all-rounder that fits a 12 to 20 GB graphics card.' },
  { id: 'm', minVramMb: 8 * 1024, label: 'Gemma 4 12B', model: 'gemma4:12b', pull: 'ollama pull gemma4:12b', note: 'Good everyday model for an 8 to 12 GB graphics card.' },
  { id: 's', minVramMb: 0, label: 'a small 4B model', model: 'qwen3:4b', pull: 'ollama pull qwen3:4b', note: 'Runs on a weak card or on the processor alone; expect it to be slower and simpler.' },
];

export function recommendModel(vramMb: number | null, cpuOnly: boolean): ModelTier {
  const v = cpuOnly ? 0 : (vramMb ?? 0);
  return MODEL_TIERS.find((t) => v >= t.minVramMb) ?? MODEL_TIERS[MODEL_TIERS.length - 1];
}

/** Engines Pandesh can offer to install. The install runs only after the owner approves it; never silently. */
export interface EngineInstaller { id: string; label: string; description: string; command: string; size: string }
export const ENGINE_INSTALLERS: readonly EngineInstaller[] = [
  { id: 'ollama', label: 'Ollama', description: 'The simplest way to run models on this PC. Installed with Windows Package Manager.', command: 'winget install --id Ollama.Ollama -e', size: 'about 1 GB' },
];

export interface PortFact {
  port: number;
  label: string;
  /** Something accepts connections on it. */
  listening: boolean;
  /** The thing listening is the program that owns this port (Pandesh itself, or the engine that should be there). */
  expectedOwner: boolean;
}

export interface SetupProbe {
  readiness: Pick<SetupReadiness, 'hardware' | 'engines' | 'usableModels'>;
  tools: ToolFound[];
  ports: PortFact[];
  /** True when winget is on PATH (the installer's own preflight). */
  hasWinget?: boolean;
  /** Ollama's program was found on this PC (so a stopped engine is "not running", not "not installed"). */
  ollamaInstalled?: boolean;
}

export function setupDiagnosis(probe: SetupProbe, specs: readonly ToolSpec[] = TOOL_SPECS): SetupFinding[] {
  const out: SetupFinding[] = [];
  const { hardware, engines, usableModels } = probe.readiness;
  const running = engines.filter((e) => e.reachable);

  if (running.length === 0 && probe.ollamaInstalled) {
    out.push({ id: 'engine_not_running', severity: 'blocker', what: 'Ollama is installed but not running.', why: 'Pandesh cannot reach a model until the engine is started.', fix: { kind: 'action', text: 'Open the Ollama app (or run `ollama serve`).' }, needsApproval: false });
  } else if (running.length === 0) {
    const inst = ENGINE_INSTALLERS[0];
    out.push({
      id: 'no_engine', severity: 'blocker',
      what: 'No local model engine found (Ollama, llama-swap, LM Studio, llama.cpp).',
      why: 'Pandesh thinks with a model running on this PC through an engine; without one it cannot answer.',
      fix: probe.hasWinget === false
        ? { kind: 'download', text: 'Download Ollama from https://ollama.com/download (winget was not found).' }
        : { kind: 'command', text: `${inst.command} (${inst.size}). Pandesh asks before installing.` },
      needsApproval: true,
    });
  } else if (running.every((e) => !e.registered)) {
    out.push({
      id: 'engine_not_connected', severity: 'blocker',
      what: `${running[0].label} is running but Pandesh is not connected to it.`,
      why: 'The engine is there; Pandesh just has not been pointed at it.',
      fix: { kind: 'action', text: `Use "Use this engine" for ${running[0].label} in the first-run setup.` }, needsApproval: true,
    });
  }
  for (const e of engines.filter((x) => x.timedOut)) {
    out.push({ id: `engine_slow_${e.id}`, severity: 'advice', what: `${e.label} did not answer in time.`, why: 'It may be busy loading a model or hung.', fix: { kind: 'action', text: `Check ${e.label} is open, then retry.` }, needsApproval: false });
  }

  const rec = recommendModel(hardware.gpu.vramMb, hardware.cpuOnly);
  if (running.length > 0 && usableModels.length === 0) {
    out.push({
      id: 'no_model', severity: 'blocker',
      what: 'The engine has no chat model pulled yet.',
      why: 'An engine without a model has nothing to think with.',
      fix: { kind: 'command', text: `${rec.pull} (recommended for this PC: ${rec.label}).` }, needsApproval: true,
    });
  }
  out.push({
    id: 'model_recommendation', severity: 'info',
    what: `Recommended model for this PC: ${rec.label}.`,
    why: hardware.cpuOnly
      ? `No usable graphics memory was found (${Math.round(hardware.ramTotalMb / 1024)} GB RAM), so a model runs on the processor. ${rec.note}`
      : `${Math.round((hardware.gpu.vramMb ?? 0) / 1024)} GB of video memory on ${hardware.gpu.name ?? 'this GPU'}. ${rec.note}`,
    fix: { kind: 'command', text: rec.pull }, needsApproval: true,
  });
  if (!hardware.cpuOnly && hardware.ramTotalMb > 0 && hardware.ramTotalMb < 16 * 1024 && rec.id !== 's') {
    out.push({ id: 'low_ram', severity: 'advice', what: `Only ${Math.round(hardware.ramTotalMb / 1024)} GB of RAM.`, why: 'Big models also need system memory while they load.', fix: null, needsApproval: false });
  }

  for (const p of probe.ports.filter((x) => x.listening && !x.expectedOwner)) {
    out.push({
      id: `port_conflict_${p.port}`, severity: 'advice',
      what: `Port ${p.port} (${p.label}) is already used by another program.`,
      why: 'Pandesh or the engine cannot start on a port that is taken.',
      fix: { kind: 'action', text: `Close whatever uses port ${p.port}, or pick another port in settings.` }, needsApproval: false,
    });
  }

  for (const t of probe.tools.filter((x) => !x.found)) {
    const s = specs.find((x) => x.id === t.id);
    if (!s) continue;
    out.push({
      id: `missing_${t.id}`, severity: 'advice',
      what: `${s.label} was not found (looked on PATH, standard folders and the registry).`,
      why: `Optional: ${s.why}`,
      fix: s.winget && probe.hasWinget !== false ? { kind: 'command', text: `winget install --id ${s.winget} -e` } : { kind: 'download', text: s.url },
      needsApproval: true,
    });
  }
  return out;
}
