/**
 * Records the helper processes this Core itself starts outside the workload list (the Hermes gateway, the ComfyUI
 * started for a narrated video, the computer-operation driver, an OpenCode server) on the existing ownership ledger.
 *
 * Only the launch is recorded: which process this Core spawned, from which executable, when, and by which starter.
 * None of them is put in the port registry. A registered service can be stopped by name and is taken over by a later
 * Core; the driver and OpenCode can only be used by the Core that started them, and Hermes and ComfyUI serve other
 * clients too. A launch record is evidence of who started a process. It says nothing about who holds a port or
 * whether the process is idle, and nothing here stops anything.
 *
 * Recording never decides whether a start succeeded: it returns instead of throwing, and does nothing when no
 * recorder was set (tests, tools).
 */
import type { PortProcessManager } from './portManager';

export interface ServiceLaunchRecorder {
  manager: Pick<PortProcessManager, 'recordOwnership'> & Partial<Pick<PortProcessManager, 'stopLaunched'>>;
  /** One line per skipped or failed recording. Starter names and pids only. */
  log(line: string): void;
}

let recorder: ServiceLaunchRecorder | null = null;

/** Set once by the Core at boot, with the port manager it already made. */
export function setServiceLaunchRecorder(next: ServiceLaunchRecorder | null): void {
  recorder = next;
}

export interface StartedChild {
  /** The pid of the process that was spawned directly. A shell's pid is not the service: do not pass it. */
  pid: number | undefined;
  /** The executable given to spawn. When it is a shim, the record is of the shim, which is what was started. */
  executable: string;
  /** Which starter this is, for the ledger. */
  source: string;
  /** Taken immediately before the spawn call. */
  spawnedAtMs: number;
  /** The process's own creation time, when it was read from the OS (a process started indirectly, whose spawn time is only a lower bound). */
  creationTimeMs?: number | null;
}

/** Records, once per launch, that this Core started `child`. True only when the record was read back as written. */
export function recordStartedChild(child: StartedChild): boolean {
  if (!recorder) return false;
  if (!child.pid) {
    recorder.log(`service launches: ${child.source} not recorded, the started process has no process id`);
    return false;
  }
  try {
    const saved = recorder.manager.recordOwnership({ pid: child.pid, spawnedAtMs: child.spawnedAtMs, creationTimeMs: child.creationTimeMs ?? null, executablePath: child.executable, source: child.source, lifetime: 'session' });
    if (!saved) recorder.log(`service launches: ${child.source} (pid ${child.pid}) not recorded, the ownership ledger could not be written`);
    return saved;
  } catch (err) {
    recorder.log(`service launches: ${child.source} (pid ${child.pid}) not recorded: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * Ends a process this Core started and recorded with `recordStartedChild`, whole tree, after the ownership boundary has
 * verified its identity again. Never throws; says why when nothing was stopped (no recorder, refused, already gone).
 */
export async function stopStartedChild(pid: number): Promise<{ stopped: boolean; reason: string }> {
  if (!recorder?.manager.stopLaunched) return { stopped: false, reason: 'no launch recorder is set' };
  try {
    return await recorder.manager.stopLaunched(pid);
  } catch (err) {
    return { stopped: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
