/**
 * The phone's model control (`GET/POST /api/model`): a thin, pure layer over the same model selection service the PC uses.
 * The route is behind the pairing check like every other /api/ route; this only decides what a phone may ask.
 *
 *   GET  -> { status, selected, loading, auto, choices[] }   (what the model menu shows)
 *   POST { action: 'select', ref }      switch (verified by Core); a cloud model only when the desktop already allows it
 *   POST { action: 'resolve', spoken }  exact | ambiguous | none
 *   POST { action: 'restore' }          back to the previous model
 *   POST { action: 'status' }           the same as GET
 */
export interface PhoneModelPort {
  overview(): Promise<Record<string, unknown>>;
  resolve(spoken: string): Promise<Record<string, unknown>>;
  select(ref: string): Promise<Record<string, unknown>>;
  restore(): Promise<Record<string, unknown>>;
  /** True when the desktop already allows this cloud model (it is the one the owner selected there, after its consent). */
  cloudAllowed(ref: string): boolean;
}

export interface PhoneModelChoice { ref: string; label: string; loaded: boolean; advanced?: true }
/**
 * What the phone's menu lists: every model that can be used now. The uncensored ones are there too, marked and last, as in the PC's menu: a pick on
 * the phone is a pick by hand. They were left out, and the owner missed them (31 December 2026).
 */
export function phoneModelChoices(choices: readonly { ref: string; selectable: boolean; loaded?: boolean; advanced?: true }[], labelOf: (ref: string) => string): PhoneModelChoice[] {
  return choices.filter((c) => c.selectable).sort((a, b) => Number(a.advanced === true) - Number(b.advanced === true))
    .map((c) => ({ ref: c.ref, label: labelOf(c.ref), loaded: c.loaded ?? false, ...(c.advanced ? { advanced: true as const } : {}) }));
}

export interface PhoneModelResult { status: number; body: Record<string, unknown> }

export async function phoneModelGet(port: PhoneModelPort): Promise<PhoneModelResult> {
  try { return { status: 200, body: { ok: true, ...(await port.overview()) } }; } catch (err) { return failure(err); }
}

export async function phoneModelPost(raw: unknown, port: PhoneModelPort): Promise<PhoneModelResult> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const action = typeof body.action === 'string' ? body.action : '';
  try {
    if (action === 'status') return phoneModelGet(port);
    if (action === 'restore') return { status: 200, body: { ok: true, ...(await port.restore()) } };
    if (action === 'resolve') {
      const spoken = typeof body.spoken === 'string' ? body.spoken.trim() : '';
      if (!spoken || spoken.length > 120) return { status: 400, body: { ok: false, error: 'spoken must be 1-120 characters' } };
      return { status: 200, body: { ok: true, ...(await port.resolve(spoken)) } };
    }
    if (action === 'select') {
      const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
      if (!ref || ref.length > 200) return { status: 400, body: { ok: false, error: 'ref must be 1-200 characters' } };
      // A cloud model sends text off this PC: a phone cannot be the first place that is agreed to.
      if (ref.includes('::') && !port.cloudAllowed(ref)) {
        return { status: 403, body: { ok: false, error: 'cloud_not_allowed', message: 'Cloud models are chosen on the PC first. This phone can switch between local models.' } };
      }
      return { status: 200, body: { ok: true, ...(await port.select(ref)) } };
    }
    return { status: 400, body: { ok: false, error: 'action must be select, resolve, restore or status' } };
  } catch (err) { return failure(err); }
}

function failure(err: unknown): PhoneModelResult {
  return { status: 200, body: { ok: false, error: 'model_unavailable', message: err instanceof Error ? err.message : String(err) } };
}
