/**
 * Voice/typed model commands over the ONE model selection service (Core: core/runtime/modelSelection.ts). The host only
 * speaks for it: it resolves the spoken name across every engine, asks "Do you mean A or B?" when several models fit and
 * takes the next utterance as the answer, and confirms a switch only after Core says the model is ready (loaded and
 * answered one token), never when only a setting changed. A failure says why and which model is still in use.
 */
import { pickCandidateFromAnswer } from '../../../../core/shared/modelQueryTokens';
import type { ModelResolveWire, ModelSelectionStatusWire } from '../../../../src/core-client/CoreClient';

export type ModelCandidate = { ref: string; label: string };
export interface ModelFlowPort {
  resolve(spoken: string): Promise<ModelResolveWire>;
  /** Selects through Core and returns its verdict; a refusal comes back as ok:false with the reason (never thrown). */
  select(ref: string): Promise<{ ok: true; appliesTo: 'now' | 'next_turn'; label: string } | { ok: false; reason: string }>;
  restore(): Promise<{ ok: true; appliesTo: 'now' | 'next_turn'; label: string } | { ok: false; reason: string }>;
  status(): Promise<ModelSelectionStatusWire & { selectedLabel: string; engineLabel?: string }>;
  /** What is in use, for "still using X" after a failure. */
  currentLabel(): Promise<string>;
}

const PENDING_MS = 60_000;

export class ModelVoiceFlow {
  private pending: { candidates: ModelCandidate[]; at: number } | null = null;
  constructor(private readonly port: ModelFlowPort, private readonly now: () => number = Date.now) {}

  hasPending(): boolean { return this.pending !== null && this.now() - this.pending.at < PENDING_MS; }

  /** "switch to Qwen": resolve, then select or ask. */
  async switchTo(spoken: string): Promise<string> {
    const r = await this.port.resolve(spoken);
    if (r.kind === 'exact') return this.finish(r.pick.ref, r.pick.label);
    if (r.kind === 'ambiguous') {
      this.pending = { candidates: r.matches.map((m) => ({ ref: m.ref, label: m.label })), at: this.now() };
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
    return this.finish(a.ref, a.label);
  }

  async restorePrevious(): Promise<string> {
    const r = await this.port.restore();
    if (!r.ok) throw new Error(`${r.reason} Still using ${await this.port.currentLabel()}.`);
    return this.loadedSentence(r.label, r.appliesTo);
  }

  async describe(): Promise<string> {
    const s = await this.port.status();
    const bits: string[] = [];
    bits.push(s.available ? (s.loaded.includes(s.selected) ? 'loaded' : s.loading === s.selected ? 'loading now' : 'not loaded yet, it loads on the next message') : `not available: ${s.unavailableReason ?? 'the engine does not answer'}`);
    if (s.effectiveContext) bits.push(`${s.effectiveContext.toLocaleString('en-US')} tokens of context`);
    if (s.vision !== undefined) bits.push(s.vision ? 'can see images' : 'cannot see images');
    const using = s.scope === 'auto' ? 'Auto (a model on this PC for each message)' : s.selectedLabel;
    const busy = s.executing.length ? ` A task is running on ${joinOr(s.executing)} and is not changed.` : '';
    return `I'm using ${using}: ${bits.join(', ')}.${busy}`;
  }

  private async finish(ref: string, label: string): Promise<string> {
    const r = await this.port.select(ref);
    if (!r.ok) throw new Error(`I could not switch to ${label}: ${r.reason}. Still using ${await this.port.currentLabel()}.`);
    return this.loadedSentence(r.label || label, r.appliesTo);
  }

  private loadedSentence(label: string, appliesTo: 'now' | 'next_turn'): string {
    return appliesTo === 'next_turn'
      ? `${label} is selected and will answer your next message after the current task finishes.`
      : `${label} is loaded and will answer your next message.`;
  }
}

function joinOr(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}
