import type { Task } from './lib.mjs';
export interface PlannedRun { round: number; task: string; kit: 'old' | 'new' }
export interface Fault { kind: 'lost' | 'overwritten' | 'twice'; file: string; what: string }
export interface Tally { runs: number; passes: number; faults: number }
export const PAIR: string;
export const NEEDED: number;
export function drawOrder(tasks: string[], rounds: number, coin?: () => number): PlannedRun[];
export function faultsOf(task: Pick<Task, 'files' | 'check'>, made: string): Fault[];
export function verdict(rows: Array<PlannedRun & { pass: boolean; faults: unknown[] }>, plan: PlannedRun[]): { passed: boolean; why: string[]; new: Tally; old: Tally };
export function kitHash(dir: string): string;
export function commits(ref: string): { old: string; new: string };
export function buildPair(sha: { old: string; new: string }, options?: { log?: (line: string) => void }): Promise<Record<'old' | 'new', { dir: string; commit: string; hash: string }>>;
export function removePair(options?: { tries?: number; wait?: number }): Promise<boolean>;
