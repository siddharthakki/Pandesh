/**
 * Phase 2g — voice in v2, reusing the existing local stack: the classic
 * renderer's capture module (`renderer/voiceCapture.js`, loaded before the
 * bundle), the host's local Whisper transcription (`transcribeUtterance`) and
 * local TTS (`speakText` / `stopSpeaking` / `markPlaybackFinished`). No cloud
 * speech, no new dependency.
 */
import { useEffect, useRef, useState } from 'react';
import { api, errorText } from './bridge';
import { speechChunks } from './speechChunks';
import { createBargeDetector } from './bargeIn';

export type VoiceState = 'idle' | 'listening' | 'transcribing' | 'speaking' | 'interrupted' | 'error';
/** What started the turn: the mic button, or the host hearing the wake word (wake.ts). */
export type VoiceSource = 'mic' | 'wake';

interface CaptureSession { done: Promise<Uint8Array | ArrayBuffer | null>; stop: () => Promise<unknown> }
interface CaptureModule { startVadUtteranceCapture(opts?: { onState?: (s: string) => void; onLevel?: (rms: number) => void; bargeGate?: (level: number, now: number) => boolean; onBargeIn?: () => void }): CaptureSession & { cancel?: () => void }; bytesToBase64(b: Uint8Array): string }
interface VoiceApi {
  transcribeUtterance(wavBase64: string, voiceTurnId?: string): Promise<{ transcript: string; engine: string; review?: { required: boolean; reasons: string[] } }>;
  speakText(text: string): Promise<{ wavBase64: string; engine: string; cancelled?: boolean; notice?: string }>;
  stopSpeaking(): Promise<unknown>;
  markPlaybackFinished(): Promise<unknown>;
  setVoiceMode(enabled: boolean): Promise<unknown>;
}

const capture = (): CaptureModule | null => (window as unknown as { jarvisVoiceCapture?: CaptureModule }).jarvisVoiceCapture ?? null;
const vapi = api as unknown as VoiceApi;

/** One id per spoken turn: the host logs it with each voice stage and tells Core the message was spoken. */
export function newVoiceTurnId(): string {
  try { if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID().slice(0, 8); } catch { /* fall through */ }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function useVoice(opts: {
  onTranscript: (text: string, needsReview: boolean, reasons: string[], voiceTurnId: string) => void;
  /** Build 272: listen while speaking and stop when the owner talks over the reply. Asked each time a reply starts. */
  bargeIn?: () => boolean;
  /** Build 272: the owner just talked over the reply (speech already stopped; what they say becomes the next transcript). */
  onBargeIn?: () => void;
}) {
  const [state, setState] = useState<VoiceState>('idle');
  // The desktop panda shows listening and speaking from these reports (the host passes them to its window). Each voice
  // reports under its own id; when it unmounts (a panel closing, a view switching) it says idle, so no state is left behind.
  const voiceId = useRef(Math.random().toString(36).slice(2, 10));
  useEffect(() => { void api.reportVoiceState?.(state, voiceId.current).catch(() => undefined); }, [state]);
  useEffect(() => () => { void api.reportVoiceState?.('idle', voiceId.current).catch(() => undefined); }, []);
  const [detail, setDetail] = useState('');
  const [heard, setHeard] = useState(false);
  const [source, setSource] = useState<VoiceSource | null>(null);
  const session = useRef<CaptureSession | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const generation = useRef(0);
  /** Bumped by Stop listening / Type instead: whatever that capture recorded is discarded, never transcribed or sent. */
  const listenGen = useRef(0);
  /** Build 264: loudness 0..1 for visuals (the Stage orb): the mic while listening, the reply while speaking. */
  const micLevel = useRef(0);
  const playback = useRef<{ ctx: AudioContext; analyser: AnalyserNode; buf: Uint8Array<ArrayBuffer> } | null>(null);
  const level = (): number => {
    if (audio.current && playback.current) {
      const { analyser, buf } = playback.current;
      analyser.getByteTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) { const x = (buf[i] - 128) / 128; sum += x * x; }
      return Math.min(1, Math.sqrt(sum / buf.length) * 4);
    }
    return session.current ? micLevel.current : 0;
  };

  useEffect(() => () => { void session.current?.stop(); audio.current?.pause(); }, []);

  const listen = async (from: VoiceSource = 'mic') => {
    const mod = capture();
    if (!mod) { setState('error'); setDetail('The microphone helper did not load.'); return; }
    stopBargeWatch();
    stopPlayback(false);
    const mine = ++listenGen.current;
    // One id for the whole turn, minted when it starts (as the Classic UI does), so its log lines correlate.
    const turnId = newVoiceTurnId();
    console.info(`[voice] turn=${turnId} stage=mic_started mode=vad source=${from} ui=v2`);
    setSource(from); setHeard(false); setDetail(''); setState('listening');
    try {
      session.current = mod.startVadUtteranceCapture({ onState: (s) => { if (s === 'speech_started') setHeard(true); if (s === 'end_of_speech') setState('transcribing'); }, onLevel: (rms) => { micLevel.current = Math.min(1, rms * 6); } });
      const wav = await session.current.done;
      session.current = null;
      if (mine !== listenGen.current) return; // stopped by the user: discard
      const bytes = wav instanceof Uint8Array ? wav : wav ? new Uint8Array(wav) : null;
      if (!bytes || bytes.length < 44) { setState('idle'); setDetail(from === 'wake' ? 'No question was heard after the wake word.' : 'No speech was captured.'); return; }
      setState('transcribing');
      const r = await vapi.transcribeUtterance(mod.bytesToBase64(bytes), turnId);
      if (mine !== listenGen.current) return;
      setState('idle');
      const text = r.transcript.trim();
      if (!text) { setDetail('Nothing was recognised. Try again or type.'); return; }
      opts.onTranscript(text, Boolean(r.review?.required), r.review?.reasons ?? [], turnId);
    } catch (err) {
      session.current = null;
      if (mine !== listenGen.current) return;
      setState('error'); setDetail(errorText(err));
    }
  };

  const stopListening = async () => { listenGen.current++; const s = session.current; session.current = null; setState('idle'); setDetail('Stopped listening. Nothing was sent.'); if (s) await s.stop().catch(() => undefined); };

  /**
   * Build 291: when the chosen voice could not speak and a backup did, say so once per reply (owner's rule: never switch
   * voices silently). The host words it ("Voice Studio is starting, so Kokoro spoke instead.").
   */
  const noticed = useRef(-1);
  const showNotice = (gen: number, notice: string | undefined) => {
    if (!notice || noticed.current === gen || gen !== generation.current) return;
    noticed.current = gen;
    setDetail(notice);
    console.info(`[voice] stage=engine_fallback notice="${notice}"`);
  };

  /** Plays one WAV; resolves when it ends (true) or fails (false). */
  const play = (wavBase64: string, gen: number) => new Promise<boolean>((resolve) => {
    const bytes = Uint8Array.from(atob(wavBase64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    const el = new Audio(url);
    audio.current = el;
    // Route the reply through an analyser (still to the speakers) so the Stage can follow its loudness.
    try {
      if (!playback.current) { const ctx = new AudioContext(); const analyser = ctx.createAnalyser(); analyser.fftSize = 512; analyser.connect(ctx.destination); playback.current = { ctx, analyser, buf: new Uint8Array(analyser.fftSize) }; }
      playback.current.ctx.createMediaElementSource(el).connect(playback.current.analyser);
    } catch { /* visuals only: playback still works without the analyser */ }
    el.onended = () => { URL.revokeObjectURL(url); if (audio.current === el) audio.current = null; resolve(gen === generation.current); };
    el.onerror = () => { URL.revokeObjectURL(url); if (audio.current === el) audio.current = null; resolve(false); };
    el.play().catch(() => resolve(false));
  });

  /**
   * Build 262: the reply is spoken piece by piece (speechChunks): the first short piece plays as soon as it is made, and
   * the next piece is made while the current one plays, so a long answer no longer waits for one big synthesis.
   */
  const speak = async (text: string) => {
    const gen = ++generation.current;
    const pieces = speechChunks(text);
    if (pieces.length === 0) return;
    const finish = (ok: boolean) => {
      if (gen !== generation.current) return;
      audio.current = null;
      if (ok) setState('idle'); else { setState('error'); setDetail('Could not play the spoken reply.'); }
      // A finished or failed reply must not leave the turn "speaking": that would also keep the wake word paused.
      void vapi.markPlaybackFinished().catch(() => undefined);
    };
    try {
      setState('speaking'); setDetail('');
      let next = vapi.speakText(pieces[0]);
      for (let i = 0; i < pieces.length; i++) {
        const r = await next;
        if (gen !== generation.current || r.cancelled) return;
        showNotice(gen, r.notice);
        if (i + 1 < pieces.length) next = vapi.speakText(pieces[i + 1]);
        const ok = await play(r.wavBase64, gen);
        if (gen !== generation.current) return;
        if (!ok) { finish(false); return; }
      }
      finish(true);
    } catch (err) {
      if (gen === generation.current) { setState('error'); setDetail(`Could not speak: ${errorText(err)}`); void vapi.markPlaybackFinished().catch(() => undefined); }
    }
  };

  /**
   * Build 269: speak while the answer is still being written. `streamStart` opens a spoken reply, `streamMore` adds the
   * sentences finished so far (made into speech one piece ahead of playback), and `streamEnd` closes it once the answer is
   * complete. Interrupting (stopSpeaking, a new speak) ends the stream like any reply.
   */
  const stream = useRef<{ gen: number; queue: string[]; ended: boolean; running: boolean; prefetch: { text: string; p: Promise<{ wavBase64: string; cancelled?: boolean; notice?: string }> } | null } | null>(null);
  const finishStream = (gen: number, ok: boolean) => {
    if (gen !== generation.current) return;
    stream.current = null; audio.current = null;
    if (ok) setState('idle'); else { setState('error'); setDetail('Could not play the spoken reply.'); }
    void vapi.markPlaybackFinished().catch(() => undefined);
  };
  const pump = async () => {
    const s = stream.current;
    if (!s || s.running) return;
    s.running = true;
    try {
      while (s.gen === generation.current && s.queue.length) {
        const piece = s.queue.shift()!;
        const p = s.prefetch && s.prefetch.text === piece ? s.prefetch.p : vapi.speakText(piece);
        s.prefetch = null;
        const r = await p;
        if (s.gen !== generation.current || r.cancelled) return;
        showNotice(s.gen, r.notice);
        if (s.queue.length) s.prefetch = { text: s.queue[0], p: vapi.speakText(s.queue[0]) };
        const ok = await play(r.wavBase64, s.gen);
        if (s.gen !== generation.current) return;
        if (!ok) { finishStream(s.gen, false); return; }
      }
    } catch (err) {
      if (s.gen === generation.current) { setState('error'); setDetail(`Could not speak: ${errorText(err)}`); stream.current = null; void vapi.markPlaybackFinished().catch(() => undefined); }
      return;
    } finally { s.running = false; }
    if (s.gen === generation.current && s.ended && !s.queue.length) finishStream(s.gen, true);
  };
  const streamStart = () => { const gen = ++generation.current; stream.current = { gen, queue: [], ended: false, running: false, prefetch: null }; setState('speaking'); setDetail(''); };
  const streamMore = (text: string) => { const s = stream.current; if (!s || s.gen !== generation.current || !text.trim()) return; s.queue.push(...speechChunks(text)); void pump(); };
  /** True while a live (speak-while-writing) reply is still queued or playing. */
  const streamActive = () => Boolean(stream.current && stream.current.gen === generation.current);
  const streamEnd = (rest = '') => { const s = stream.current; if (!s || s.gen !== generation.current) return; if (rest.trim()) s.queue.push(...speechChunks(rest)); s.ended = true; void pump(); };

  // ---------------------------------------------------------------- Build 272: barge-in
  const barge = useRef<{ gen: number; session: (CaptureSession & { cancel?: () => void }) | null; barged: boolean } | null>(null);
  const bargeGen = useRef(0);
  const stopBargeWatch = () => { const b = barge.current; barge.current = null; bargeGen.current++; if (b && !b.barged) { try { b.session?.cancel?.(); } catch { /* already over */ } } };
  const startBargeWatch = async () => {
    const mod = capture();
    if (!mod || barge.current || !opts.bargeIn?.()) return;
    const gen = ++bargeGen.current;
    const me: { gen: number; session: (CaptureSession & { cancel?: () => void }) | null; barged: boolean } = { gen, session: null, barged: false };
    barge.current = me;
    const turnId = newVoiceTurnId();
    try {
      me.session = mod.startVadUtteranceCapture({
        bargeGate: createBargeDetector(),
        onBargeIn: () => {
          if (gen !== bargeGen.current) return;
          me.barged = true;
          console.info(`[voice] turn=${turnId} stage=barge_in ui=v2`);
          stopPlayback(false);
          listenGen.current++; // nothing else listening now; a later Stop listening discards this capture
          session.current = me.session;
          setSource('mic'); setHeard(true); setDetail(''); setState('listening');
          try { opts.onBargeIn?.(); } catch { /* the capture goes on */ }
        },
        onState: (s) => { if (me.barged && s === 'end_of_speech') setState('transcribing'); },
        onLevel: (rms) => { micLevel.current = Math.min(1, rms * 6); },
      });
      const mine = listenGen.current;
      const wav = await me.session.done;
      if (barge.current === me) barge.current = null;
      if (!me.barged) return; // Pandesh finished (or was stopped) without being interrupted
      if (session.current === me.session) session.current = null;
      if (mine + 1 < listenGen.current) return; // Stop listening was pressed: discard
      const bytes = wav instanceof Uint8Array ? wav : wav ? new Uint8Array(wav) : null;
      if (!bytes || bytes.length < 44) { setState('idle'); setDetail('No speech was captured.'); return; }
      setState('transcribing');
      const r = await vapi.transcribeUtterance(mod.bytesToBase64(bytes), turnId);
      setState('idle');
      const text = r.transcript.trim();
      if (!text) { setDetail('Nothing was recognised. Try again or type.'); return; }
      opts.onTranscript(text, Boolean(r.review?.required), r.review?.reasons ?? [], turnId);
    } catch (err) {
      if (barge.current === me) barge.current = null;
      if (me.barged) { setState('error'); setDetail(errorText(err)); }
    }
  };
  // Watch while a reply plays; stop watching when it ends without an interruption.
  useEffect(() => {
    if (state === 'speaking') void startBargeWatch();
    else if (barge.current && !barge.current.barged) stopBargeWatch();
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => stopBargeWatch(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const stopPlayback = (markInterrupted = true) => {
    const wasSpeaking = state === 'speaking' || Boolean(audio.current);
    generation.current++;
    audio.current?.pause(); audio.current = null;
    if (wasSpeaking) { void vapi.stopSpeaking().catch(() => undefined); void vapi.markPlaybackFinished().catch(() => undefined); }
    if (markInterrupted && wasSpeaking) setState('interrupted');
  };

  return { state, detail, heard, source, level, listen, stopListening, speak, streamStart, streamMore, streamEnd, streamActive, stopSpeaking: () => stopPlayback(true), clear: () => { setState('idle'); setDetail(''); }, setVoiceMode: (on: boolean) => vapi.setVoiceMode(on) };
}
