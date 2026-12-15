/**
 * Voice/typed model commands over the ONE model selection service (Core: core/runtime/modelSelection.ts). The host only
 * speaks for it: it resolves the spoken name across every engine, asks "Do you mean A or B?" when several models fit and
 * takes the next utterance as the answer, and says "loaded" only when Core proved it (a warm-up answered, or the engine
 * reports it loaded); a model that is only selected is called selected (Build 324, independent review). A failure says why and which model is still in use.
 */
import { pickCandidateFromAnswer } from '../../../../core/shared/modelQueryTokens';
import type { ModelResolveWire, ModelSelectionStatusWire } from '../../../../src/core-client/CoreClient';

export type ModelCandidate = { ref: string; label: string; estimateMs?: number };
/** loaded: Core proved the model is in memory (warm-up answered, or the engine lists it as loaded). cloud: nothing loads on this PC. */
export type SwitchOutcome = { ok: true; appliesTo: 'now' | 'next_turn'; label: string; loaded?: boolean; cloud?: boolean } | { ok: false; reason: string };
/** A load slower than this gets one spoken heads-up. */
export const LOADING_NOTICE_MS = 2_000;
export interface ModelFlowPort {
  resolve(spoken: string): Promise<ModelResolveWire>;
  /** Selects through Core and returns its verdict; a refusal comes back as ok:false with the reason (never thrown). */
  select(ref: string): Promise<SwitchOutcome>;
  restore(): Promise<SwitchOutcome>;
  status(): Promise<ModelSelectionStatusWire & { selectedLabel: string; engineLabel?: string }>;
  /** What is in use, for "still using X" after a failure. */
  currentLabel(): Promise<string>;
  /** Speaks/shows a progress line while a switch is still loading (once per switch). */
  say?(line: string): void;
}

const PENDING_MS = 60_000;

/**
 * At start the host asks Core which model is selected (Core's database survives restarts; selected-model.json is only a mirror).
 * Returns the host-side ref to adopt ("__auto__" for Auto), or null when Core has nothing stored or it already matches.
 */
export function adoptedHostSelection(core: { selected: string; scope: string }, host: string | null, autoMarker = '__auto__'): string | null {
  if (core.scope === 'auto') return null;
  const ref = core.selected === 'auto' ? autoMarker : core.selected;
  return ref === host ? null : ref;
}

export class ModelVoiceFlow {
  private pending: { candidates: ModelCandidate[]; at: number } | null = null;
  constructor(private readonly port: ModelFlowPort, private readonly now: () => number = Date.now, private readonly noticeMs: number = LOADING_NOTICE_MS) {}

  hasPending(): boolean { return this.pending !== null && this.now() - this.pending.at < PENDING_MS; }

  /** "switch to Qwen": resolve, then select or ask. */
  async switchTo(spoken: string): Promise<string> {
    const r = await this.port.resolve(spoken);
    if (r.kind === 'exact') return this.finish(r.pick.ref, r.pick.label, r.pick.loadEstimateMs);
    if (r.kind === 'ambiguous') {
      this.pending = { candidates: r.matches.map((m) => ({ ref: m.ref, label: m.label, ...(m.loadEstimateMs ? { estimateMs: m.loadEstimateMs } : {}) })), at: this.now() };
      return `Do you mean ${joinOr(r.matches.map((m) => m.label))}?`;
    }
    const why = r.unavailable?.length ? ` ${r.unavailable.map((u) => `${u.label}: ${u.reason ?? 'not available'}`).join('; ')}.` : '';
    throw new Error(`no model on any engine matches "${spoken}".${why} Still using ${await this.port.currentLabel()}.`);
  }

  clear(): void { this.pending = null; }

  /** What an utterance means for the open question: a candidate, a cancel, or null (not an answer). Writes nothing. */
  private interpret(text: string): ModelCandidate | 'cancel' | null {
    const p = this.pending;
    if (!p || !this.hasPending()) return null;
    const s = text.trim().toLowerCase().replace(/[.!?,]+$/g, '');
    if (/^(?:cancel|never ?mind|forget it|neither|none)(?: of them)?$/.test(s) || (/^(?:no|nope)$/.test(s) && p.candidates.length !== 2)) return 'cancel';
    if (/^(?:yes|yeah|yep|sure|the first(?: one)?)$/.test(s)) return p.candidates[0];
    if (/^(?:no|nope|the other(?: one)?|the second(?: one)?)$/.test(s) && p.candidates.length === 2) return p.candidates[1];
    return pickCandidateFromAnswer(s, p.candidates);
  }

  isAnswer(text: string): boolean { return this.interpret(text) !== null; }

  /** The next utterance after a question: a pick (then it switches), a cancel, or null when it is not an answer. */
  async answer(text: string): Promise<string | null> {
    const a = this.interpret(text);
    this.pending = null;
    if (a === null) return null;
    if (a === 'cancel') return 'Okay, I left the model as it was.';
    return this.finish(a.ref, a.label, a.estimateMs);
  }

  async restorePrevious(): Promise<string> {
    const r = await this.port.restore();
    if (!r.ok) throw new Error(`${r.reason} Still using ${await this.port.currentLabel()}.`);
    return this.loadedSentence(r.label, r.appliesTo, r);
  }

  /** "How much memory is free": GPU and RAM in one short sentence; no GPU is a plain fact, not an error. */
  async describeResources(): Promise<string> {
    const s = await this.port.status();
    const ram = s.ram ? `the PC has ${gb(s.ram.freeMiB)} gigabytes of ${gb(s.ram.totalMiB)} free` : null;
    const gpu = s.gpu === undefined ? null : s.gpu === null ? 'this PC has no NVIDIA GPU, so models run on the processor' : `the graphics card has ${gb(s.gpu.freeMiB)} gigabytes free of ${gb(s.gpu.totalMiB)}`;
    const parts = [gpu, ram].filter((p): p is string => Boolean(p));
    if (!parts.length) throw new Error('I could not read the memory right now');
    const sentence = parts.join(', and ');
    return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
  }

  async describe(): Promise<string> {
    const s = await this.port.status();
    const bits: string[] = [];
    if (s.engineLabel) bits.push(`on ${s.engineLabel}`);
    bits.push(s.available ? (s.loaded.includes(s.selected) ? 'the engine reports it loaded' : s.loading === s.selected ? 'loading now' : 'not loaded yet, it loads on the next message') : `not available: ${s.unavailableReason ?? 'the engine does not answer'}`);
    if (s.effectiveContext) bits.push(`${spokenNumber(s.effectiveContext)} tokens of context${s.contextIsConfigured ? ' (configured)' : ''}`);
    if (s.vision !== undefined) bits.push(s.vision ? 'can see images' : 'cannot see images');
    const using = s.scope === 'auto' ? 'Auto (a model on this PC for each message)' : s.selectedLabel;
    const busy = s.executing.length ? ` A task is running on ${joinOr(s.executing)} and is not changed.` : '';
    return `I'm using ${using}: ${bits.join(', ')}.${busy}`;
  }

  private async finish(ref: string, label: string, estimateMs?: number): Promise<string> {
    // One heads-up, only when the load really takes more than ~2 s; a quick switch says nothing until it is ready.
    let told = false;
    const timer = this.port.say ? setTimeout(() => { told = true; this.port.say!(loadingLine(label, estimateMs)); }, this.noticeMs) : undefined;
    let r: Awaited<ReturnType<ModelFlowPort['select']>>;
    try { r = await this.port.select(ref); } finally { if (timer) clearTimeout(timer); }
    void told;
    if (!r.ok) throw new Error(`I could not switch to ${label}: ${r.reason}. Still using ${await this.port.currentLabel()}.`);
    return this.loadedSentence(r.label || label, r.appliesTo, r);
  }

  private loadedSentence(label: string, appliesTo: 'now' | 'next_turn', r: { loaded?: boolean; cloud?: boolean }): string {
    if (appliesTo === 'next_turn') return `${label} is selected and will answer your next message after the current task finishes.`;
    if (r.loaded) return `${label} is loaded and will answer your next message.`;
    if (r.cloud) return `${label} is selected and will answer your next message.`;
    return `${label} is selected. It is not loaded yet; it loads when it answers your next message.`;
  }
}

/** "Loading Qwen4 on Strata, this takes about 25 seconds": the number only when a load time was measured before. */
export function loadingLine(label: string, estimateMs?: number): string {
  if (!estimateMs) return `Loading ${label}.`;
  const s = Math.max(5, Math.round(estimateMs / 5000) * 5);
  return `Loading ${label}, this takes about ${s} seconds.`;
}

/** 65536 -> "65 thousand"; 1500 -> "1,500": long numbers rounded for speech. */
export function spokenNumber(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000)} thousand`;
  return n.toLocaleString('en-US');
}

function gb(mib: number): string {
  const g = mib / 1024;
  return g >= 10 ? String(Math.round(g)) : String(Math.round(g * 10) / 10);
}

function joinOr(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}
