/**
 * The chat's questions on their way to the app on a phone, and the answers back. The app says with every question of its own line what it may do
 * (can=notes,screen); while at least one may do something, Core is asked what the chat wants from a phone.
 */
export interface PhoneAskOut { id: string; what: string; args: Record<string, unknown> }
interface Ask extends PhoneAskOut { phone: string }
export interface PhoneHandsDeps {
  report(phones: Array<{ id: string; name: string; can: string[] }>): Promise<void>;
  take(waitMs: number): Promise<Ask[]>;
  answer(a: { id: string; phone: string; ok: boolean; result?: unknown; error?: string }): Promise<boolean>;
  /** There is something for this phone: its open question is answered now. */
  wake(): void;
  now(): number; log?(m: string): void;
}
const CAN = ['notes', 'screen'];
/** The app asks at least once a minute; a phone that is silent longer is gone. */
const GONE_MS = 100_000;
const AGAIN_MS = 45_000;
const TAKE_MS = 20_000;

export class PhoneHands {
  private readonly phones = new Map<string, { name: string; can: string[]; at: number }>();
  private readonly waiting = new Map<string, PhoneAskOut[]>();
  private said = ''; private saidAt = 0; private running = false; private stopped = false;
  constructor(private readonly deps: PhoneHandsDeps) {}

  /** The app is on the line and may do this; an older app, or one without any of it, names nothing. */
  here(id: string, name: string, can: readonly string[]): void {
    this.stopped = false; const may = CAN.filter((c) => can.includes(c));
    if (may.length) this.phones.set(id, { name, can: may, at: this.deps.now() }); else if (!this.phones.delete(id)) return;
    this.report(); if (this.phones.size) void this.carry();
  }
  gone(ids: readonly string[]): void { let any = false; for (const id of ids) { any = this.phones.delete(id) || any; this.waiting.delete(id); } if (any) this.report(); }
  /** What waits for this phone, each once. */
  forPhone(id: string): PhoneAskOut[] { const list = this.waiting.get(id) ?? []; this.waiting.delete(id); return list; }
  waits(id: string): boolean { return Boolean(this.waiting.get(id)?.length); }
  answer(phone: string, a: { id: string; ok: boolean; result?: unknown; error?: string }): Promise<boolean> { return this.deps.answer({ ...a, phone }); }
  stop(): void { this.stopped = true; this.phones.clear(); this.waiting.clear(); }

  private present() { const from = this.deps.now() - GONE_MS; for (const [id, p] of this.phones) if (p.at < from) { this.phones.delete(id); this.waiting.delete(id); } return [...this.phones].map(([id, p]) => ({ id, name: p.name, can: p.can })); }
  private report(): void {
    const list = this.present(); const now = this.deps.now(); const key = JSON.stringify(list);
    if (key === this.said && now - this.saidAt < AGAIN_MS) return;
    this.said = key; this.saidAt = now;
    this.deps.report(list).catch((err) => { this.said = ''; this.deps.log?.(`[MOBILE] phones not reported: ${err instanceof Error ? err.message : String(err)}`); });
  }
  private async carry(): Promise<void> {
    if (this.running) return; this.running = true;
    try {
      while (!this.stopped && this.present().length) {
        let asks: Ask[];
        try { asks = await this.deps.take(TAKE_MS); } catch { await new Promise((r) => { setTimeout(r, 3_000).unref?.(); }); continue; } // Core starts again: later
        for (const { id, phone, what, args } of asks) { this.waiting.set(phone, [...(this.waiting.get(phone) ?? []), { id, what, args }]); }
        if (asks.length) this.deps.wake();
        this.report();
      }
      this.report();
    } finally { this.running = false; }
  }
}
