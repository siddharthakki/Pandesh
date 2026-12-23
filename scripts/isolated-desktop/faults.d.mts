import type { Task } from './lib.mjs';
export interface Fault { kind: 'lost' | 'overwritten' | 'twice'; file: string; what: string }
export function faultsOf(task: Pick<Task, 'files' | 'check'>, made: string): Fault[];
