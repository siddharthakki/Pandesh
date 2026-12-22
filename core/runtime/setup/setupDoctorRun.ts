/** Runs the Setup Doctor against this PC: readiness probe + tool detection + port check, then the pure diagnosis. Read-only, bounded. */
import * as net from 'node:net';
import { probeSetupReadiness, type ProbeInput, type ProbeDeps } from './firstRunProbe';
import { detectTools, detectToolSync, OLLAMA_SPEC, type DetectDeps } from './toolDetect';
import { resolveExecutable } from '../capabilityInventory';
import { setupDiagnosis, type PortFact, type SetupFinding, type SetupProbe } from './setupDoctor';

export function tcpListening(port: number, ms = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const end = (v: boolean) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });
}

export interface DoctorDeps { probe?: ProbeDeps; detect?: DetectDeps; listening?: (port: number) => Promise<boolean>; winget?: () => string | null }

export async function runSetupDoctor(input: ProbeInput = {}, deps: DoctorDeps = {}): Promise<{ findings: SetupFinding[]; probe: SetupProbe }> {
  const readiness = await probeSetupReadiness(input, deps.probe);
  const listening = deps.listening ?? tcpListening;
  // A port that accepts connections but whose engine did not answer is taken by something else.
  const ports: PortFact[] = await Promise.all(readiness.engines.filter((e) => !e.reachable && !e.timedOut).map(async (e) => {
    let port = 0; try { port = Number(new URL(e.baseUrl).port) || 0; } catch { /* no port */ }
    return { port, label: e.label, listening: port > 0 && await listening(port), expectedOwner: false };
  }));
  // A tool the scan saw (a running ComfyUI, a portable build) is not reported as missing.
  const tools = (await detectTools(deps.detect)).map((t) => (!t.found && readiness.tools.some((x) => x.id === t.id) ? { ...t, found: true } : t));
  const probe: SetupProbe = {
    readiness, tools, ports: ports.filter((p) => p.port > 0),
    ollamaInstalled: detectToolSync(OLLAMA_SPEC, deps.detect).found,
    // winget is an App Execution Alias: existsSync says false for it on every ordinary PC, so the plain tool detection would
    // never offer the install. resolveExecutable knows about aliases and is what the installer itself uses.
    hasWinget: (deps.winget ?? (() => resolveExecutable(['winget'])))() !== null,
  };
  return { findings: setupDiagnosis(probe), probe };
}
