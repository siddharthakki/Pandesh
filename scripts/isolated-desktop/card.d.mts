export const CARD: { startAt: number; startWaitMs: number; pauseAt: number; resumeAt: number };
interface Deps { read?: () => number | null; wait?: (ms: number) => Promise<void>; now?: () => number; rules?: typeof CARD; log?: (line: string) => void }
export function temperature(): number | null;
export function otherModelLoaded(model: string, get?: (url: string) => Promise<any>): Promise<string | null>;
export function coolDown(o?: Deps & { stopped?: () => boolean }): Promise<number | null>;
export function createGate(o?: Deps): { stats: { pauses: number; pausedMs: number; highest: number }; pass(stopped?: () => boolean): Promise<void> };
export function unload(model: string, base?: string): Promise<boolean>;
