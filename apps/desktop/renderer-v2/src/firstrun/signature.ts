/**
 * The Pandesh signature: a short original motif, made entirely in code with Web Audio (no recording, no download).
 *
 * Four rising bell notes over a warm D major chord, then the answer. Each setup step that really completes plays the
 * next note of the same motif, so by the last step the person has built the tune they heard at the start.
 */
export interface Note { hz: number; at: number; gain: number; ring: number }

const A4 = 440; const D5 = 587.33; const E5 = 659.25; const A5 = 880; const FS5 = 739.99; const D6 = 1174.66;

/** Times in seconds from the start; the answer (the last three) lands as the panda appears (AWAKENING.panda). */
export const SIGNATURE: readonly Note[] = [
  { hz: A4, at: 0.55, gain: 0.16, ring: 1.6 },
  { hz: D5, at: 0.85, gain: 0.17, ring: 1.6 },
  { hz: E5, at: 1.15, gain: 0.18, ring: 1.6 },
  { hz: A5, at: 1.45, gain: 0.2, ring: 2.0 },
  { hz: FS5, at: 1.95, gain: 0.24, ring: 3.4 },
  { hz: D5, at: 1.97, gain: 0.14, ring: 3.4 },
  { hz: D6, at: 2.02, gain: 0.08, ring: 3.0 },
];
export const PAD: readonly number[] = [73.42, 110, 146.83, 185, 277.18];

/** The n-th completed step (0-based) plays the motif up to its own note and holds it there; the last one plays it whole, with its answer. */
export function payoffNotes(n: number, last: boolean): Note[] {
  const upTo = last ? 4 : Math.max(1, Math.min(4, n + 1)); const from = 0.42; const gap = 0.17;
  const climb = SIGNATURE.slice(0, upTo).map((x, i) => ({ ...x, at: from + i * gap, ring: i === upTo - 1 ? 3.2 : 1.2, gain: i === upTo - 1 ? 0.24 : 0.15 }));
  return last ? [...climb, ...SIGNATURE.slice(4).map((x, i) => ({ ...x, at: from + 4 * gap + 0.08 + i * 0.03, ring: 4 }))] : climb;
}

const MUTE_KEY = 'pandesh.setup.muted';
export const readMuted = (): boolean => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } };
export const writeMuted = (on: boolean): void => { try { localStorage.setItem(MUTE_KEY, on ? '1' : '0'); } catch { /* private mode */ } };

export interface SetupSound {
  signature(): void;
  /** A scan row appears. */
  tick(i: number): void;
  /** The wand goes up: the air rises with it and lets go as the light leaves. */
  begin(): void;
  /** A low, breathing chord for as long as something really runs. */
  hold(on: boolean): void;
  /** A real step completed: a swell, a heartbeat, and the motif up to this step. */
  payoff(n: number, last: boolean): void;
  /** Something did not work: two low, soft notes, never an alarm. */
  trouble(): void;
  setMuted(on: boolean): void;
  /** Fades out whatever is sounding (skip, replay). */
  hush(): void;
  dispose(): void;
}

const SILENT: SetupSound = { signature() {}, tick() {}, begin() {}, hold() {}, payoff() {}, trouble() {}, setMuted() {}, hush() {}, dispose() {} };
const LEVEL = 0.6;

/** Never throws: a PC without a sound device gets the same first run, silently. */
export function createSetupSound(muted: boolean, make: () => AudioContext = () => new AudioContext()): SetupSound {
  let ctx: AudioContext;
  try { ctx = make(); } catch { return SILENT; }
  let isMuted = muted;
  const master = ctx.createGain(); master.gain.value = muted ? 0 : LEVEL;
  const glue = ctx.createDynamicsCompressor(); glue.threshold.value = -14; glue.ratio.value = 3;
  master.connect(glue); glue.connect(ctx.destination);
  // A small hall, from decaying noise.
  const hall = ctx.createConvolver();
  const len = Math.floor(ctx.sampleRate * 2.2); const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c += 1) { const d = ir.getChannelData(c); for (let i = 0; i < len; i += 1) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3.2; }
  hall.buffer = ir;
  const wet = ctx.createGain(); wet.gain.value = 0.3; hall.connect(wet); wet.connect(master);
  // Everything of one cue goes through its own bus, so a skip can fade it without touching the next cue.
  let bus: GainNode | null = null;
  const newBus = () => { const g = ctx.createGain(); g.connect(master); g.connect(hall); bus = g; return g; };
  const wake = () => { if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined); };

  const bell = (out: AudioNode, n: Note, t0: number) => {
    // A soft mallet: the note, a quiet octave and a glassy partial that dies quickly.
    for (const [mul, g, ring] of [[1, 1, 1], [2, 0.22, 0.6], [4.07, 0.09, 0.22]] as const) {
      const o = ctx.createOscillator(); const e = ctx.createGain();
      o.frequency.value = n.hz * mul;
      const t = t0 + n.at; const end = t + n.ring * ring;
      e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(n.gain * g, t + 0.008); e.gain.exponentialRampToValueAtTime(0.0001, end);
      o.connect(e); e.connect(out); o.start(t); o.stop(end + 0.05);
    }
  };
  const air = (out: AudioNode, t: number, dur: number, from: number, to: number, gain: number) => {
    const n = Math.floor(ctx.sampleRate * dur); const b = ctx.createBuffer(1, n, ctx.sampleRate); const d = b.getChannelData(0);
    for (let i = 0; i < n; i += 1) d[i] = Math.random() * 2 - 1;
    const s = ctx.createBufferSource(); s.buffer = b;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.4; f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const e = ctx.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(gain, t + dur * 0.7); e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(e); e.connect(out); s.start(t);
  };
  const boom = (out: AudioNode, t: number, gain: number) => { const o = ctx.createOscillator(); const e = ctx.createGain(); o.frequency.setValueAtTime(98, t); o.frequency.exponentialRampToValueAtTime(46, t + 0.35); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(gain, t + 0.02); e.gain.exponentialRampToValueAtTime(0.0001, t + 1); o.connect(e); e.connect(out); o.start(t); o.stop(t + 1.1); };
  const chord = (out: AudioNode, t: number, peakAt: number, end: number, gain: number, bright: number) => {
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.6; f.frequency.setValueAtTime(220, t); f.frequency.exponentialRampToValueAtTime(bright, t + peakAt); f.frequency.exponentialRampToValueAtTime(240, t + end);
    const e = ctx.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(gain, t + peakAt); e.gain.exponentialRampToValueAtTime(0.0001, t + end); f.connect(e); e.connect(out);
    for (const hz of PAD) for (const cents of [-7, 7]) { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz * 2; o.detune.value = cents; o.connect(f); o.start(t); o.stop(t + end + 0.1); }
  };
  let held: { gain: GainNode; stop: Array<{ stop(): void }> } | null = null; let wanted = false;
  const release = () => { if (!held) return; const x = held; held = null; try { const t = ctx.currentTime; x.gain.gain.cancelScheduledValues(t); x.gain.gain.setTargetAtTime(0, t, 0.25); window.setTimeout(() => x.stop.forEach((o) => { try { o.stop(); } catch { /* already over */ } }), 1500); } catch { /* the device went away */ } };
  const sustain = () => {
    if (held || isMuted || !wanted) return;
    try {
      wake(); const t = ctx.currentTime; const gain = ctx.createGain(); gain.gain.setValueAtTime(0, t); gain.gain.setTargetAtTime(0.03, t, 0.9); gain.connect(master);
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420; f.connect(gain);
      const breath = ctx.createOscillator(); breath.frequency.value = 0.22; const depth = ctx.createGain(); depth.gain.value = 190; breath.connect(depth); depth.connect(f.frequency); breath.start(t);
      const stop: Array<{ stop(): void }> = [breath];
      for (const hz of PAD.slice(0, 4)) { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz; o.detune.value = hz % 9; o.connect(f); o.start(t); stop.push(o); }
      held = { gain, stop };
    } catch { held = null; }
  };
  // A muted cue makes no nodes at all, so unmuting never reveals the tail of something started earlier.
  const play = (fn: (out: GainNode, t: number) => void) => { if (isMuted) return; try { wake(); fn(newBus(), ctx.currentTime + 0.02); } catch { /* the device went away */ } };
  const hush = () => { if (!bus) return; const g = bus.gain; const t = ctx.currentTime; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + 0.25); bus = null; };

  return {
    signature: () => play((out, t) => {
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.6;
      f.frequency.setValueAtTime(180, t); f.frequency.exponentialRampToValueAtTime(1500, t + 2); f.frequency.exponentialRampToValueAtTime(240, t + 5.6);
      const e = ctx.createGain(); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(0.075, t + 1.9); e.gain.exponentialRampToValueAtTime(0.0001, t + 5.8);
      f.connect(e); e.connect(out);
      for (const hz of PAD) for (const cents of [-6, 6]) { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz; o.detune.value = cents; o.connect(f); o.start(t); o.stop(t + 5.9); }
      air(out, t + 0.3, 1.65, 400, 5200, 0.05);
      for (const n of SIGNATURE) bell(out, n, t);
      const sub = ctx.createOscillator(); const se = ctx.createGain(); sub.frequency.setValueAtTime(98, t + 1.95); sub.frequency.exponentialRampToValueAtTime(49, t + 2.3);
      se.gain.setValueAtTime(0.0001, t + 1.95); se.gain.exponentialRampToValueAtTime(0.32, t + 1.98); se.gain.exponentialRampToValueAtTime(0.0001, t + 3);
      sub.connect(se); se.connect(out); sub.start(t + 1.95); sub.stop(t + 3.1);
    }),
    tick: (i) => play((out, t) => bell(out, { hz: [D5, E5, FS5, A5, D6][i % 5], at: 0, gain: 0.05, ring: 0.5 }, t)),
    begin: () => play((out, t) => { air(out, t, 1.36, 260, 4800, 0.08); [146.83, 220, 293.66, 369.99, 440].forEach((hz, i) => bell(out, { hz, at: 0.12 + i * 0.22, gain: 0.05 + i * 0.012, ring: 0.9 }, t)); air(out, t + 1.32, 0.42, 6000, 700, 0.12); }),
    hold(on) { wanted = on; if (on) sustain(); else release(); },
    payoff: (n, last) => play((out, t) => { air(out, t, 0.44, 700, 6400, 0.12); chord(out, t + 0.1, last ? 1.5 : 1, last ? 5.4 : 3.8, last ? 0.07 : 0.05, last ? 2400 : 1700); boom(out, t + 0.42, 0.3); if (last) boom(out, t + 1.18, 0.34); for (const x of payoffNotes(n, last)) bell(out, x, t); }),
    trouble: () => play((out, t) => { bell(out, { hz: 220, at: 0, gain: 0.12, ring: 0.7 }, t); bell(out, { hz: 185, at: 0.18, gain: 0.12, ring: 1 }, t); }),
    setMuted(on) { isMuted = on; if (on) { hush(); release(); } else sustain(); master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setTargetAtTime(on ? 0 : LEVEL, ctx.currentTime, 0.04); },
    hush,
    dispose() { wanted = false; hush(); release(); window.setTimeout(() => void ctx.close().catch(() => undefined), 400); },
  };
}
