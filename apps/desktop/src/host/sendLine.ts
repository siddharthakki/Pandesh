/**
 * The waiting line for messages from several chat windows (owner 2026-12-22: "I might give multiple commands").
 *
 * Pandesh runs one turn at a time. A message sent from another chat meanwhile waits here, in the order it was sent, and goes in
 * when the running turn ends. It is memory only: taking it back, closing its window or a restart drops it, and nothing is ever
 * sent later that the person did not press Send for in this session.
 */
export const SEND_TAKEN_BACK = 'Taken back before it was sent.';
export const SEND_LINE_FULL = 'Too many messages are waiting already. Send this again when one of them has started.';
export const SEND_WAITED_TOO_LONG = 'The other task took more than an hour, so this was not sent. Send it again if you still want it.';
export const MAX_WAITING = 10;
const MAX_WAIT_MS = 60 * 60_000;

interface Waiting { owner: string; since: number; go: (release: () => void) => void; stop: (err: Error) => void }

export class SendLine {
  private line: Waiting[] = [];
  /** A send that has been let in and has not reached its turn yet: nobody else goes in meanwhile. */
  private entering = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: { busy: () => boolean; changed?: () => void; now?: () => number; pollMs?: number }) {}

  /** Resolves when it is this window's turn; the caller must call the returned function once its send went in or failed. */
  enter(owner: string): Promise<() => void> {
    if (this.line.some((w) => w.owner === owner)) return Promise.reject(new Error('This window already has a message waiting.'));
    if (this.line.length >= MAX_WAITING) return Promise.reject(new Error(SEND_LINE_FULL));
    return new Promise((go, stop) => {
      this.line.push({ owner, since: this.now(), go, stop });
      this.poke();
      if (this.waiting(owner)) this.deps.changed?.();
    });
  }

  /** Whether a message would go straight in. */
  open(): boolean { return !this.entering && this.line.length === 0 && !this.deps.busy(); }

  waiting(owner: string): boolean { return this.line.some((w) => w.owner === owner); }

  /** The person took it back, or its window closed. */
  cancel(owner: string): boolean {
    const w = this.line.find((x) => x.owner === owner);
    if (!w) return false;
    this.line = this.line.filter((x) => x !== w);
    w.stop(new Error(SEND_TAKEN_BACK));
    this.deps.changed?.();
    return true;
  }

  /** Lets the first one in when nothing runs. Called on every state change, and by a slow timer while somebody waits. */
  poke(): void {
    const late = this.line.filter((w) => this.now() - w.since > MAX_WAIT_MS);
    if (late.length) {
      this.line = this.line.filter((w) => !late.includes(w));
      for (const w of late) w.stop(new Error(SEND_WAITED_TOO_LONG));
    }
    if (!this.entering && this.line.length && !this.deps.busy()) {
      const next = this.line.shift()!;
      this.entering = true;
      let released = false;
      next.go(() => { if (released) return; released = true; this.entering = false; this.poke(); });
    }
    if (this.line.length && !this.timer) { this.timer = setInterval(() => this.poke(), this.deps.pollMs ?? 700); this.timer.unref?.(); }
    if (!this.line.length && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  private now(): number { return this.deps.now?.() ?? Date.now(); }
}
