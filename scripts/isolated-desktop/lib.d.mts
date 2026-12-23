export const HOME: string;
export const GUEST: { kit: string; in: string; out: string };
export function sandboxConfig(o: { kit: string; input: string; output: string; memoryMb?: number; command: string }): string;
export type RelayRoutes = Record<string, { base: string; routes: string[] }>;
export const RELAY_ROUTES: RelayRoutes;
export function modelOnServer(model: string): string;
export const RELAY_MAX_BODY: number;
export const RELAY_ID: RegExp;
export function relayDecision(request: unknown, o?: { models?: string[]; routes?: RelayRoutes }): { ok: true; url: string } | { ok: false; reason: string };
export const TASK_KINDS: string[];
export interface Check { file?: string; equals?: string; lines?: string[]; contains?: string; exists?: boolean; tree?: string[]; zip?: string; holds?: Record<string, string>; reply?: string }
export interface Wrong { what: string; files?: Record<string, string | null>; zip?: Record<string, Record<string, string>>; reply?: string }
export interface Task { name: string; kind: string; timeLimitS: number; request?: string; script?: unknown[]; model?: string; test?: string; files?: Record<string, string>; check?: Check[]; wrong?: Wrong; [key: string]: unknown }
export function parseTask(text: string): Task;
export function treeOf(root: string): string[];
export function checkResults(checks: Check[] | undefined, root: string, reply?: string): Promise<Array<{ file: string; ok: boolean; found: string }>>;
export function makeWrong(wrong: Wrong, root: string): Promise<void>;
export function fillWorkspace<T>(value: T, workspace: string): T;
export const RUN_NAME: RegExp;
export function runName(task: string, at?: Date): string;
export function oldRuns(names: string[], keep?: number): string[];
