/**
 * Fusion drag-and-drop, pure parts. Core (core/runtime/fusion.ts createLink) owns every rule: typed columns, required columns,
 * one feeder per destination table, loops, stale ids. This file only decides what a drop means, what the confirmation says and
 * how a Core refusal reads. It never judges compatibility itself.
 */
export interface TableRef { appId: string; appTitle: string; table: string; rows: number }
export interface DropPayload { kind: 'pandesh-table'; appId: string; appTitle: string; table: string; rows: number }

export const FUSION_MIME = 'application/x-pandesh-table';

export const encodeDrag = (t: TableRef): string => JSON.stringify({ kind: 'pandesh-table', ...t } satisfies DropPayload);

export function decodeDrag(raw: string | null | undefined): TableRef | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<DropPayload>;
    if (p.kind !== 'pandesh-table' || typeof p.appId !== 'string' || typeof p.table !== 'string' || !p.appId || !p.table) return null;
    return { appId: p.appId, appTitle: String(p.appTitle ?? p.appId), table: p.table, rows: Number.isFinite(p.rows) ? Number(p.rows) : 0 };
  } catch { return null; }
}

/** A drop of `dragged` onto `target`: the source feeds the target. Same table on itself is no drop; the rest is Core's call. */
export function resolveDrop(dragged: TableRef | null, target: TableRef): { source: TableRef; destination: TableRef } | null {
  if (!dragged) return null;
  if (dragged.appId === target.appId && dragged.table === target.table) return null;
  return { source: dragged, destination: target };
}

/** Column map for the bridge: every destination column that has a same-named source column (Core refuses what does not fit). */
export function autoMap(sourceCols: string[], destCols: Array<{ key: string; compute?: unknown }>): Record<string, string> {
  const have = new Set(sourceCols);
  const map: Record<string, string> = {};
  for (const c of destCols) if (!c.compute && have.has(c.key)) map[c.key] = c.key;
  return map;
}

export function confirmationText(d: { source: TableRef; destination: TableRef }): { title: string; lines: string[] } {
  const { source: s, destination: t } = d;
  const lines = [`${s.appTitle} / ${s.table}  →  ${t.appTitle} / ${t.table}`];
  lines.push(t.rows > 0 ? `${t.rows} current row${t.rows === 1 ? '' : 's'} of ${t.table} will be replaced.` : `${t.table} is empty, nothing is replaced.`);
  lines.push(`${t.table} then stays in step: whenever ${s.table} changes, it is updated by itself (you can unlink it later).`);
  return { title: `Connect ${s.appTitle} to ${t.appTitle}?`, lines };
}

/** Core's refusal, as it sent it (`errors` list on the bridge error), shown unchanged; falls back to the plain message. */
export function refusalText(err: unknown): string {
  const e = err as { message?: string; details?: { errors?: unknown }; errors?: unknown } | null;
  const list = (e?.details?.errors ?? e?.errors) as unknown;
  if (Array.isArray(list) && list.length) return `Not connected: ${list.map(String).join('; ')}`;
  const msg = String(e?.message ?? err ?? 'unknown error');
  const m = /errors: \[(.+)\]/.exec(msg);
  return `Not connected: ${m ? m[1] : msg}`;
}
