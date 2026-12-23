import type { RelayRoutes } from './lib.mjs';
export function startRelay(o: { requests: string; answers: string; models?: string[]; routes?: RelayRoutes; pollMs?: number; log?: (line: string) => void; onRequest?: (request: { path: string; body: string }) => void }): { counts: { passed: number; refused: number; cancelled: number; failed: number }; stop(): void };
