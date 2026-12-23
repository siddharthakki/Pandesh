export const HOME: string;
export const GUEST: { kit: string; in: string; out: string };
export function sandboxConfig(o: { kit: string; input: string; output: string; memoryMb?: number; command: string }): string;
export type RelayRoutes = Record<string, { base: string; routes: string[] }>;
export const RELAY_ROUTES: RelayRoutes;
export const RELAY_MAX_BODY: number;
export const RELAY_ID: RegExp;
export function relayDecision(request: unknown, o?: { models?: string[]; routes?: RelayRoutes }): { ok: true; url: string } | { ok: false; reason: string };
export const TASK_KINDS: string[];
export interface Check { file: string; equals?: string; contains?: string; exists?: boolean }
export interface Task { name: string; kind: string; timeLimitS: number; request?: string; script?: unknown[]; model?: string; test?: string; files?: Record<string, string>; check?: Check[]; [key: string]: unknown }
export function parseTask(text: string): Task;
export function checkResults(checks: Check[] | undefined, root: string): Array<{ file: string; ok: boolean; found: string }>;
export function fillWorkspace<T>(value: T, workspace: string): T;
export const RUN_NAME: RegExp;
export function runName(task: string, at?: Date): string;
export function oldRuns(names: string[], keep?: number): string[];
