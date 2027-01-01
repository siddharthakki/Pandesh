/**
 * What the chat asks the person's phone to do: read its notifications, look at an app's screen, tap in it. The phone is never called; it asks this PC
 * all the time whether there is something (the alerts' line of the Android app), and answers by the same way:
 *
 *   tool -> PhoneAsks -> the desktop host (long poll) -> phone server -> the app -> and back
 *
 * Everything lives in memory and ends after some seconds. A question that nobody fetched is not asked later: a tap that comes a minute late would hit
 * another screen.
 */
import * as crypto from 'node:crypto';

/** What the person has switched on in the app. */
export const PHONE_ABILITIES = ['notes', 'screen'] as const;
export type PhoneAbility = (typeof PHONE_ABILITIES)[number];
export interface PhoneHere { id: string; name: string; can: PhoneAbility[] }
export interface PhoneAsk { id: string; phone: string; what: string; args: Record<string, unknown> }
export type PhoneReply = { ok: true; result: unknown } | { ok: false; error: string };

/** A phone reports with every question of its line (at most a minute apart); after this it counts as gone. */
const HERE_MS = 150_000;
const ASK_MS = 45_000;
const MOST_OPEN = 8;

const day = (at: number) => new Date(at).toLocaleDateString('en-GB', { weekday: 'long' });
interface Open { ask: PhoneAsk; taken: boolean; end(r: PhoneReply): void }

export class PhoneAsks {
  private phones = new Map<string, PhoneHere & { at: number }>();
  private readonly open = new Map<string, Open>();
  private wake: (() => void) | null = null;
  constructor(private readonly now: () => number = Date.now) {}

  /** The phones whose app is on the line, from the host. The list replaces the one before. */
  report(list: readonly PhoneHere[]): void {
    const at = this.now();
    this.phones = new Map(list.filter((p) => p && typeof p.id === 'string').slice(0, 20).map((p) => [p.id, { id: p.id, name: String(p.name ?? 'phone').slice(0, 60), can: PHONE_ABILITIES.filter((a) => Array.isArray(p.can) && p.can.includes(a)), at }]));
    for (const o of this.open.values()) if (!this.phones.has(o.ask.phone)) o.end({ ok: false, error: 'The phone is no longer connected.' });
  }
  here(): PhoneHere[] { const from = this.now() - HERE_MS; return [...this.phones.values()].filter((p) => p.at >= from).map(({ id, name, can }) => ({ id, name, can })); }

  /** Said with a message that may be about the phone: without it the model only knew how to send a file there, and answered "no phone is paired". */
  fact(): string {
    const here = this.here(); const can = (a: PhoneAbility) => here.some((p) => p.can.includes(a));
    if (!here.length) return "THE PERSON'S PHONE: its Pandesh app is not connected right now, so its notifications and apps cannot be reached.";
    return `THE PERSON'S PHONE is connected right now. ${can('notes') ? 'You can read its notifications (phone_notifications) and answer a message in them (phone_reply, with the reply key from there; asked to answer somebody, call it at once: it shows the person the words and asks, so do not ask yourself).' : 'Its notifications are not switched on for you.'} ${can('screen') ? 'phone_apps lists the installed apps. You can use the apps they allowed: phone_act opens one and taps or types, phone_look shows the screen, phone_send does the one tap that sends. Which apps are allowed, the phone says itself: try it.' : 'Its apps are not switched on for you.'} Use these tools for it, now; do not say that you have no access. Today is ${day(this.now())}, tomorrow ${day(this.now() + 86_400_000)}: an alarm or event for other days of the week is not one for tomorrow.`;
  }

  /** Why the phone cannot do this now, in words for the person, or null. */
  missing(ability: PhoneAbility): string | null {
    const here = this.here();
    if (!here.length) return 'No phone with the Pandesh app is connected right now. The app connects when its alerts are on (in the app: the menu, then "Turn on alerts") and the phone is online.';
    if (here.some((p) => p.can.includes(ability))) return null;
    return ability === 'notes' ? 'The phone is connected, but Pandesh may not read its notifications. The person switches that on in the app: the menu, then "What Pandesh may do on this phone".'
      : 'The phone is connected, but Pandesh may not use its apps. The person switches that on in the app and picks the apps: the menu, then "What Pandesh may do on this phone".';
  }

  async ask(ability: PhoneAbility, what: string, args: Record<string, unknown>, signal?: AbortSignal, ms = ASK_MS): Promise<PhoneReply> {
    const no = this.missing(ability); if (no) return { ok: false, error: no };
    if (this.open.size >= MOST_OPEN) return { ok: false, error: 'The phone is still busy with earlier requests.' };
    if (signal?.aborted) return { ok: false, error: 'Stopped.' };
    const phone = this.here().find((p) => p.can.includes(ability))!; const ask: PhoneAsk = { id: crypto.randomUUID(), phone: phone.id, what, args };
    return new Promise<PhoneReply>((done) => {
      const end = (r: PhoneReply) => { if (!this.open.delete(ask.id)) return; clearTimeout(timer); signal?.removeEventListener('abort', stop); done(r); };
      const stop = () => end({ ok: false, error: 'Stopped.' });
      const timer = setTimeout(() => end({ ok: false, error: this.open.get(ask.id)?.taken ? 'The phone did not answer in time. It may have done part of it: look at the screen before doing it again.' : 'The phone did not fetch this in time, so nothing was done on it.' }), ms); timer.unref?.();
      signal?.addEventListener('abort', stop); this.open.set(ask.id, { ask, taken: false, end }); this.wake?.();
    });
  }

  /** For the host: what is to be passed on, each once. With nothing there it waits. */
  async take(waitMs: number): Promise<PhoneAsk[]> {
    const look = () => [...this.open.values()].filter((o) => !o.taken).map((o) => { o.taken = true; return o.ask; });
    const now = look(); if (now.length || waitMs <= 0) return now;
    this.wake?.();
    await new Promise<void>((done) => { const end = () => { clearTimeout(timer); if (this.wake === end) this.wake = null; done(); }; const timer = setTimeout(end, waitMs); timer.unref?.(); this.wake = end; });
    return look();
  }
  /** Only the phone that was asked can answer, and only once. */
  answer(id: string, phone: string, reply: PhoneReply): boolean {
    const o = this.open.get(id); if (!o || o.ask.phone !== phone) return false;
    o.end(reply); return true;
  }
}

/** One for the process: the tools ask, the host's routes pass on. */
export const phoneAsks = new PhoneAsks();
