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
  manager: Pick<PortProcessManager, 'recordOwnership'>;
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
}

/** Records, once per launch, that this Core started `child`. True only when the record was read back as written. */
export function recordStartedChild(child: StartedChild): boolean {
  if (!recorder) return false;
  if (!child.pid) {
    recorder.log(`service launches: ${child.source} not recorded, the started process has no process id`);
    return false;
  }
  try {
    const saved = recorder.manager.recordOwnership({ pid: child.pid, spawnedAtMs: child.spawnedAtMs, executablePath: child.executable, source: child.source, lifetime: 'session' });
    if (!saved) recorder.log(`service launches: ${child.source} (pid ${child.pid}) not recorded, the ownership ledger could not be written`);
    return saved;
  } catch (err) {
    recorder.log(`service launches: ${child.source} (pid ${child.pid}) not recorded: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
