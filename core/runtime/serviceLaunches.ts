/**
 * Records the helper processes this Core itself starts outside the workload list, on the existing ownership ledger
 * and port registry. Two kinds:
 *
 *   a private helper (the computer-operation driver, an OpenCode server): only this Core process can talk to it, so
 *   only its launch is recorded. It is not put in the port registry, where a later Core would take it over as if it
 *   could be used again;
 *
 *   a service on a port a later Core can use again (the Hermes gateway, ComfyUI): its launch is recorded, and it is
 *   put in the port registry only when the port is seen to be held by the process that was started, or by one it
 *   started. "It was not answering, it was started, now it answers" does not show that: something else can answer.
 *
 * Recording never decides whether a start succeeded: every function here returns instead of throwing, and does
 * nothing when no recorder was set (tests, tools). A record is evidence of who started a process. It says nothing
 * about whether the process is idle, and nothing here stops anything.
 */
import type { PortProcessManager } from './portManager';
import { inStartedTree } from './projectPorts';
import { listLiveProcesses, type ProcessEntry } from './processTree';
import { collectListeningPorts } from './software/inventory';

export interface ServiceLaunchRecorder {
  manager: Pick<PortProcessManager, 'register' | 'recordOwnership' | 'get' | 'verifyOwned'>;
  /** One line per skipped or failed recording. Names, pids and ports only. */
  log(line: string): void;
  listeners?: () => Promise<Array<{ port: number; pid: number }>>;
  processes?: () => Promise<ProcessEntry[]>;
}

let recorder: ServiceLaunchRecorder | null = null;

/** Set once by the Core at boot, with the port manager it already made. */
export function setServiceLaunchRecorder(next: ServiceLaunchRecorder | null): void {
  recorder = next;
}

export interface StartedChild {
  /** The pid of the process that was spawned directly. A shell or wrapper's pid is not the service: do not pass it. */
  pid: number | undefined;
  executable: string;
  /** Which starter this is, for the ledger. */
  source: string;
  /** Taken immediately before the spawn call. */
  spawnedAtMs: number;
}

/** Records that this Core started `child`. True only when the record was read back from the ledger. */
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

export type PublishOutcome = 'registered' | 'recorded_only' | 'not_recorded';

/**
 * Records the launch, then lists the service in the port registry only when `port` is held by the started process
 * or one it started, and no earlier registration under this name is still valid. Call it once the service answers.
 */
export async function publishStartedService(child: StartedChild, service: { name: string; port: number }): Promise<PublishOutcome> {
  if (!recordStartedChild(child) || !recorder || !child.pid) return 'not_recorded';
  const { manager, log } = recorder;
  const left = (why: string): PublishOutcome => { log(`service launches: ${service.name} (pid ${child.pid}) recorded but not listed on port ${service.port}: ${why}`); return 'recorded_only'; };
  try {
    if (!Number.isInteger(service.port) || service.port <= 0 || service.port > 65535) return left('no usable port number');
    const listeners = await (recorder.listeners ?? collectListeningPorts)();
    const holder = listeners.find((l) => l.port === service.port);
    if (!holder) return left('nothing was seen listening there');
    if (holder.pid !== child.pid && !inStartedTree(child.pid, holder.pid, await (recorder.processes ?? listLiveProcesses)())) {
      return left(`the port is held by pid ${holder.pid}, which is not the started process or one it started`);
    }
    const earlier = manager.get(service.name);
    if (earlier && earlier.pid !== null && earlier.pid !== child.pid && (await manager.verifyOwned(service.name)).verified) {
      return left(`an earlier registration (pid ${earlier.pid}) is still valid`);
    }
    manager.register({ name: service.name, port: service.port, pid: child.pid, ownedByPandesh: true, executable: child.executable });
    return 'registered';
  } catch (err) {
    return left(err instanceof Error ? err.message : String(err));
  }
}
