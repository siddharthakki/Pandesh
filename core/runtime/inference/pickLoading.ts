/**
 * The model a person just picked is being loaded right now (modelSelection.ts). A turn on ANOTHER model waits for that load
 * instead of starting beside it: 2027-01-01, a pick on the phone loaded the 26B next to Qwen4 on one 24 GB card, the turn
 * that had just started wrote nothing for 159 s and the pick timed out after 180 s.
 */
const loading = new Map<symbol, string>();

/** Marks `ref` as loading; call the returned function when the load ended, however it ended. */
export function notePickLoading(ref: string): () => void {
  const key = Symbol(ref);
  loading.set(key, ref);
  return () => { loading.delete(key); };
}

/** A picked model that is loading now and is not `ref`; null when there is none. */
export function otherPickLoading(ref: string): string | null {
  for (const r of loading.values()) if (r !== ref) return r;
  return null;
}
