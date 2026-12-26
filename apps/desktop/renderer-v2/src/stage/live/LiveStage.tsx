/**
 * Build 264: the Stage driven by the real Pandesh. While it is open it owns the voice: it listens (wake word, Talk
 * button, Space, and once more after each reply), sends what was heard as a spoken turn, shows the reply as it
 * streams, speaks it, and shows the run's real steps, approvals and workers.
 *
 * Honesty: a star lights up only when a tool of that family really runs; cards are real approvals and real answers.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { VOICE_LABELS, VoiceToggle, keepListeningLabel } from '../../composer';
import { api, errorText, onDesktopEvent, type Snapshot } from '../../bridge';
import { pendingDecision } from '../../Chat';
import { modelLabel, shortModelName } from '../../composerModel';
import { runFor, useRuns } from '../../runStore';
import { useVoice } from '../../voice';
import type { Overview } from '../../Board';
import { Stage } from '../Stage';
import { createStageController, KIND_COLORS } from '../stageModel';
import type { StageCard, StageGraph } from '../stageTypes';
import { approvalLine, decideAgentApproval } from '../../agentApprovals';
import { Markdown } from '../../markdown';
import { activeRows, finishedSince, matrixNodes, plannedLine, roomFocusId, runningMatrix, stageTargetOf, trackerCards, type StageTarget, type AutomationInput, type MatrixRow, type MissionInput, type RevenueTrackInput, type WorkerItemInput } from './liveModel';
import { buildLiveGraph, failedSources, finishLine, mayUseLastReply, answerAfterTurn, galaxyCounts, type GalaxyInput, familyOf, historyItems, isFiller, handsFor, latestReply, mergeGraph, needsAnswerPanel, needsCards, resultGraph, type ResultRef, newSentences, satellitesOf, sourceChipTitle, toolItemCards, skillNodeId, speakable, stepsToTasks, toolCard, voiceCommand, type BrainGraphInput, type MailInput } from './liveModel';
import { maskSecrets } from '../../../../../../core/shared/secretMask';

export interface LiveStageProps {
  snapshot: Snapshot | null;
  refresh: () => void;
  overview: Overview;
  /** Bumped by App when the wake word is heard while the Stage is open. */
  wakeTurn: { id: number } | null;
  /** Build 265: the Stage is Pandesh's home. Its menu leaves for the typed chat, Work or Settings. */
  onGo: (where: 'chat' | 'work' | 'settings') => void;
  /** Room #395: open the item a card or a "Running" row is about. */
  onOpen?: (target: StageTarget) => void;
  /** Things waiting on the owner (shown on the Work button). */
  needs?: number;
  /** Build 266: the glass panel open over the Stage, if any (its button is marked and closes it). */
  current?: 'chat' | 'work' | 'settings' | null;
  /** Listening or speaking: the wake word pauses meanwhile (as it does for the chat). */
  onVoiceBusy?: (busy: boolean) => void;
}

/** Quiet time between the end of a reply and the follow-up listen. */
const FOLLOW_UP_DELAY_MS = 700;


export function LiveStage({ snapshot, refresh, overview, wakeTurn, onGo, onOpen, needs = 0, current = null, onVoiceBusy }: LiveStageProps) {
  const controller = useMemo(() => createStageController(), []);
  const d = controller.dispatch;
  const [graph, setGraph] = useState<StageGraph>(() => buildLiveGraph({}));
  const [galaxySources, setGalaxySources] = useState<NonNullable<GalaxyInput['sources']>>([]);
  /** Roadmap R7: base graph inputs kept so a failed-source chip can re-read the galaxy. */
  const baseRef = useRef<Parameters<typeof buildLiveGraph>[0] | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [litAll, setLitAll] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState('');
  /** Build 279: the answer shown in full on the Stage (the latest reply, or an earlier one opened from the history). */
  const [answer, setAnswer] = useState<{ id: string; text: string; earlier?: boolean } | null>(null);
  const attempt = useRef<string | null>(null);
  const streamed = useRef('');
  const spokenFor = useRef<string | null>(null);
  /** Listen again after each reply. Off by default: an open mic after speaking can catch the room or the speakers. */
  const followUp = useRef(false);
  /** The current capture was the automatic follow-up (not the Talk button or the wake word). */
  const fromFollowUp = useRef(false);
  const litSteps = useRef(new Set<string>());
  useRuns(); // re-render on run changes
  // Follow any turn Pandesh is running (started here, in the chat or from the phone), else the last one started here.
  const followed = snapshot?.running && snapshot.attemptId ? snapshot.attemptId : attempt.current;
  if (followed && followed !== attempt.current) { attempt.current = followed; streamed.current = ''; litSteps.current.clear(); }
  const run = runFor(attempt.current);

  // ---------------------------------------------------------------- the brain (real data, loaded once on open)
  useEffect(() => {
    let live = true;
    const call = async <T,>(action: string, args?: Record<string, unknown>): Promise<T | null> => { try { return (await api.household(action, args)) as T; } catch { return null; } };
    void (async () => {
      const [brain, mail] = await Promise.all([
        call<BrainGraphInput>('brainGraph'),
        call<{ rows: MailInput[] }>('mailMessages', { limit: 80 }),
      ]);
      if (!live) return;
      const tasks = (overview.data?.tasks ?? []).slice(0, 40).map((t) => ({ attemptId: t.attemptId, title: t.title, status: t.status, activity: t.activity, createdAt: t.createdAt }));
      const base = { brain: brain && Array.isArray(brain.nodes) ? brain : null, mail: mail?.rows ?? [], tasks };
      baseRef.current = base;
      setGraph(buildLiveGraph(base));
      // Build 285: the galaxy of real things takes a few seconds (Google lists per account); the stars join when it lands.
      // Core may still be starting when the Stage opens with the app: try again a few times (bounded).
      let g: GalaxyInput | null = null;
      for (let i = 0; i < 4 && live; i++) {
        g = await call<GalaxyInput>('stageGalaxy');
        if (g && Array.isArray(g.items)) break;
        await new Promise((r) => setTimeout(r, 5000));
      }
      if (!live || !g || !Array.isArray(g.items)) return;
      setGalaxySources(g.sources ?? []);
      setGraph(buildLiveGraph({ ...base, galaxy: g }));
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Roadmap R7: re-read the galaxy after a source failed, so the chip can actually do something. */
  const retryGalaxy = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      let g: GalaxyInput | null = null;
      for (let i = 0; i < 2; i++) {
        try { g = (await api.household('stageGalaxy', { refresh: true })) as GalaxyInput | null; } catch { g = null; }
        if (g && Array.isArray(g.items)) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (g && Array.isArray(g.items)) {
        setGalaxySources(g.sources ?? []);
        if (baseRef.current) setGraph(buildLiveGraph({ ...baseRef.current, galaxy: g }));
      }
    } finally { setRetrying(false); }
  };

  // ---------------------------------------------------------------- voice
  const voice = useVoice({
    // Build 272: in Talk mode, talking over Pandesh stops its voice and what you say becomes your next turn.
    bargeIn: () => bargeOn.current && controller.getState().mode === 'talk',
    onBargeIn: () => { barged.current = true; d({ type: 'mood', mood: 'listening' }); },
    onTranscript: (text, needsReview, reasons, voiceTurnId) => {
      const followed = fromFollowUp.current; fromFollowUp.current = false;
      const wasBarge = barged.current; barged.current = false;
      d({ type: 'heard', text });
      // Build 269: "yes" / "no" answers the decision on the Stage; "stop" stops speech and the running task. Never sent as a request.
      const cmd = voiceCommand(text, Boolean(latest.current.decision));
      if (cmd) { void onVoiceCommand(cmd); return; }
      // A lone "yeah" / "ok" / "thanks" in the follow-up window is not a request: never send it.
      if ((followed || wasBarge) && isFiller(text)) { d({ type: 'mood', mood: 'idle' }); return; }
      // Build 307 (live acceptance, 2026-12-08): talk in the room over a spoken reply cancelled the running task and sent what
      // was heard as a new request. Talking over Pandesh now stops its voice only; the task keeps running and what was heard
      // waits behind it (the host queues it). "Stop" still stops the task (voiceCommand above).
      if (wasBarge && latest.current.running && !needsReview) { void queueBehindRunning(text, voiceTurnId); return; }
      if (needsReview) {
        d({ type: 'card', card: { id: 'review', kind: 'decision', meta: 'Check what I heard', title: `“${text}”`, body: reasons.length ? `Not sure about: ${reasons.join(', ')}` : undefined,
          actions: [{ id: `send:${voiceTurnId}`, label: 'Send', primary: true }, { id: 'drop', label: 'Drop it' }] } });
        pendingReview.current = { text, voiceTurnId };
        return;
      }
      void submit(text, voiceTurnId);
    },
  });
  const pendingReview = useRef<{ text: string; voiceTurnId: string } | null>(null);
  /** Build 272: barge-in on/off (top bar), and whether the transcript coming next came from talking over Pandesh. */
  const [bargeOnState, setBargeOn] = useState<boolean>(() => { try { return localStorage.getItem('pandesh.stage.bargeIn') !== '0'; } catch { return true; } });
  const bargeOn = useRef(bargeOnState); bargeOn.current = bargeOnState;
  const barged = useRef(false);
  /** Build 307: what was said over a reply while a task runs goes in the queue behind that task; the task is not cancelled. */
  const queueBehindRunning = async (text: string, voiceTurnId: string) => {
    d({ type: 'say', text: `Heard “${text}”. I will do that after the current task. Say “stop” to stop it now.` });
    d({ type: 'mood', mood: 'idle' });
    try { await api.submitTask(text, undefined, voiceTurnId); refresh(); }
    catch (err) { d({ type: 'say', text: `I could not queue that: ${errorText(err)}` }); }
  };
  /** Build 269: what the once-created voice handlers must see from the latest render. */
  const latest = useRef<{ decision: ReturnType<typeof pendingDecision>; running: string | null; onAction: (c: string, a: string) => Promise<void> }>({ decision: null, running: null, onAction: async () => undefined });
  /** Speaking while writing: the attempt being spoken live and how far its answer has been spoken. */
  const live = useRef<{ attemptId: string; upTo: number } | null>(null);
  const streamPass = useRef(0);
  const sayAndSpeak = (line: string) => { d({ type: 'say', text: line }); if (controller.getState().mode !== 'away') void voice.speak(line).then(() => d({ type: 'mood', mood: 'idle' })); else d({ type: 'mood', mood: 'idle' }); };
  const onVoiceCommand = async (cmd: 'stop' | 'stop_all' | 'approve' | 'deny') => {
    const dec = latest.current.decision;
    if (cmd === 'stop_all') {
      voice.stopSpeaking(); live.current = null;
      try { await api.stopEverything(); sayAndSpeak('Everything is stopped. Nothing runs until you press Resume.'); }
      catch (err) { sayAndSpeak(`I could not stop everything: ${errorText(err)}`); }
      return;
    }
    if ((cmd === 'approve' || cmd === 'deny') && dec) {
      await latest.current.onAction(`approval:${dec.approvalId}`, cmd === 'approve' ? 'approved' : 'rejected');
      sayAndSpeak(cmd === 'approve' ? `Allowed: ${dec.title}.` : `Declined. ${dec.title} did not run.`);
      return;
    }
    voice.stopSpeaking(); live.current = null;
    const running = latest.current.running;
    if (running) {
      try { const r = await api.cancelTask(running); sayAndSpeak(r.requested ? 'Stopping that task.' : 'That task can no longer be stopped.'); }
      catch (err) { sayAndSpeak(`I could not stop it: ${errorText(err)}`); }
    } else { d({ type: 'say', text: 'Okay.' }); d({ type: 'mood', mood: 'idle' }); }
  };
  /** The current voice state for handlers created on an earlier render (keys, the end of a reply). */
  const vstate = useRef(voice.state); vstate.current = voice.state;

  /** Turns that were typed on the Stage: their answer is shown, not read aloud. */
  const typedTurns = useRef(new Set<string>());
  /** Build 284: what was asked, by attempt id: the request's star is labelled with it. */
  const askText = useRef(new Map<string, string>());
  const [typed, setTyped] = useState('');
  const submit = async (text: string, voiceTurnId?: string) => {
    d({ type: 'say', text: '' }); d({ type: 'mood', mood: 'thinking' });
    setAnswer(null); // the new reply replaces the old answer (it stays in the history)
    const asked = text;
    for (const c of controller.getState().cards) if (c.kind !== 'decision') d({ type: 'uncard', id: c.id });
    streamed.current = ''; litSteps.current.clear();
    try {
      const r = await api.submitTask(text, undefined, voiceTurnId);
      if (!voiceTurnId) typedTurns.current.add(r.attemptId);
      attempt.current = r.attemptId; spokenFor.current = null; askText.current.set(r.attemptId, asked);
      refresh();
    } catch (err) { d({ type: 'mood', mood: 'idle' }); d({ type: 'say', text: `I could not send that: ${errorText(err)}` }); }
  };

  const listen = (from: 'mic' | 'wake' = 'mic') => {
    if (vstate.current === 'listening' || vstate.current === 'transcribing') return;
    if (snapshot?.localSpeech && snapshot.localSpeech.capability !== 'available') { setNotice('Local speech recognition is not available, so I cannot listen right now.'); return; }
    setNotice('');
    void voice.listen(from);
  };

  // Wake word while the Stage is open.
  useEffect(() => { if (wakeTurn) { d({ type: 'wake' }); listen('wake'); } }, [wakeTurn?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { onVoiceBusy?.(voice.state === 'listening' || voice.state === 'transcribing' || voice.state === 'speaking'); }, [voice.state]); // eslint-disable-line react-hooks/exhaustive-deps
  // Voice state → mood, and the voice loudness → the orb.
  useEffect(() => {
    if (voice.state === 'listening') { d({ type: 'mood', mood: 'listening' }); d({ type: 'heard', text: voice.heard ? '…' : '' }); }
    else if (voice.state === 'transcribing') d({ type: 'mood', mood: 'thinking' });
    else if (voice.state === 'speaking') d({ type: 'mood', mood: 'speaking' });
    else if (voice.state === 'error' && voice.detail) setNotice(voice.detail);
  }, [voice.state, voice.heard]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let raf = 0;
    const tick = () => { if (voice.state === 'listening' || voice.state === 'speaking') d({ type: 'level', value: voice.level() }); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [voice.state]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- the reply, as it streams
  useEffect(() => onDesktopEvent((e) => {
    if (!attempt.current || e.attemptId !== attempt.current) return;
    if (e.kind === 'token' && e.text) {
      // Build 269: each model pass is a fresh answer. When Core makes the model redo a reply (it claimed something before doing
      // it), only the redone text is shown and kept, never both glued together.
      const pass = runFor(attempt.current)?.pass ?? 0;
      if (pass !== streamPass.current) { streamPass.current = pass; streamed.current = ''; if (live.current) live.current.upTo = 0; }
      streamed.current += e.text; d({ type: 'say', text: speakable(streamed.current, 4000) });
      // Speak while writing: voice turns in Talk mode start speaking at the first finished sentence.
      const id = attempt.current!;
      if (controller.getState().mode === 'talk' && !typedTurns.current.has(id) && vstate.current !== 'listening' && vstate.current !== 'transcribing') {
        if (!live.current || live.current.attemptId !== id) { live.current = { attemptId: id, upTo: 0 }; voice.streamStart(); }
        const n = newSentences(streamed.current, live.current.upTo);
        if (n.chunk) { live.current.upTo = n.upTo; voice.streamMore(n.chunk); }
      }
    }
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Run steps → tasks, lit skills and hands; the end of the run → speak the answer.
  useEffect(() => {
    if (!run) return;
    for (const t of stepsToTasks(run.steps)) d({ type: 'task', task: t });
    for (const s of run.steps) {
      if (s.kind !== 'tool' || litSteps.current.has(s.id)) continue;
      litSteps.current.add(s.id);
      const f = familyOf(s.toolName); if (f) d({ type: 'read', nodeIds: [skillNodeId(f.id)] });
    }
    const open = [...run.steps].reverse().find((s) => s.kind === 'tool' && s.state === 'running');
    const hands = open ? handsFor(open.toolName, open.label) : null;
    if (hands !== controller.getState().hands) d({ type: 'hands', target: hands });
    if (!run.outcome) { if (voice.state !== 'speaking') d({ type: 'mood', mood: open ? 'working' : 'thinking' }); return; }
    if (spokenFor.current === run.attemptId) return;
    spokenFor.current = run.attemptId;
    d({ type: 'hands', target: null });
    void finish(run.attemptId, run.outcome);
  }, [run, run?.steps.length, run?.outcome]); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = async (attemptId: string, outcome: string) => {
    let text = streamed.current;
    if (mayUseLastReply(text, outcome) && snapshot?.activeConversationId) {
      try {
        const conv = await api.openConversation(snapshot.activeConversationId, false);
        text = [...conv.messages].reverse().find((m) => m.role === 'assistant')?.content ?? '';
      } catch { /* captions stay empty */ }
    }
    if (attempt.current !== attemptId) return;
    const said = finishLine(text, outcome);
    d({ type: 'say', text: said });
    // Build 279: an answer longer than the caption shows opens in full in the answer panel (one canonical answer, no clipped card).
    const next = answerAfterTurn(attemptId, text);
    setAnswer(next ? { id: next.id, text: maskSecrets(next.text).text } : null);
    const spokeLive = live.current?.attemptId === attemptId ? live.current : null;
    live.current = null;
    if (controller.getState().mode === 'away' || typedTurns.current.has(attemptId)) { if (spokeLive) voice.stopSpeaking(); d({ type: 'mood', mood: 'idle' }); return; }
    if (spokeLive) {
      // The beginning was already spoken while it was written: say the rest, then wait for the voice to finish.
      voice.streamEnd(speakable(text).slice(spokeLive.upTo));
      for (let i = 0; i < 1500 && voice.streamActive(); i++) await new Promise((r) => setTimeout(r, 200)); // at most 5 min
    } else await voice.speak(said);
    d({ type: 'mood', mood: 'idle' });
    // Keep the conversation going: listen once more after a reply (Talk mode only).
    if (followUp.current && controller.getState().mode === 'talk') {
      await new Promise((r) => setTimeout(r, FOLLOW_UP_DELAY_MS)); // let the speakers go quiet first
      if (vstate.current !== 'idle' || attempt.current !== attemptId) return;
      fromFollowUp.current = true; listen('mic');
    }
  };

  // ---------------------------------------------------------------- approvals → decision cards
  const decision = pendingDecision(snapshot);
  useEffect(() => {
    for (const c of controller.getState().cards) if (c.id.startsWith('approval:') && c.id !== `approval:${decision?.approvalId}`) d({ type: 'uncard', id: c.id });
    if (!decision || dismissed.has(`approval:${decision.approvalId}`)) return;
    d({ type: 'card', card: {
      id: `approval:${decision.approvalId}`, kind: 'decision', meta: 'Needs you', title: decision.title,
      body: decision.detail || decision.rows.filter(([k]) => k !== 'Action' && k !== 'Tool').map(([k, v]) => `${k}: ${v}`).join(' · '),
      sourceNodeId: decision.toolName ? (familyOf(decision.toolName) ? skillNodeId(familyOf(decision.toolName)!.id) : undefined) : undefined,
      actions: [{ id: 'approved', label: decision.allowLabel, primary: true }, { id: 'rejected', label: 'No' }],
    } });
    d({ type: 'mood', mood: 'listening' });
  }, [decision?.approvalId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- Build 268: what each tool really returned, as cards
  /** Tool steps already turned into a card (by invocation id), and what their Open button opens. */
  const carded = useRef(new Set<string>());
  const opens = useRef(new Map<string, { url?: string; artifactId?: string; galaxyId?: string }>());
  /** Build 284: stars the requests added (kept for this session), and what each such star really is. */
  const [extra, setExtra] = useState<{ nodes: StageGraph['nodes']; edges: StageGraph['edges'] }>({ nodes: [], edges: [] });
  /** Build 286: routines, missions and workers running on their own (see the matrix section below). */
  const [matrix, setMatrix] = useState<MatrixRow[]>([]);
  const nodeRefs = useRef(new Map<string, ResultRef>());
  const shownGraph = useMemo(() => mergeGraph(graph, { nodes: [...extra.nodes, ...matrixNodes(matrix)], edges: extra.edges }), [graph, extra, matrix]);
  const openNode = (node: StageGraph['nodes'][number]) => {
    // Build 285: a galaxy star (not found by a request yet) carries its own Google link.
    const prefix = node.id.split(':')[0];
    const fromGalaxy: ResultRef | undefined = node.link && (prefix === 'drive' || prefix === 'thread' || prefix === 'gevent')
      ? { nodeId: node.id, kind: prefix === 'drive' ? 'drive' : prefix === 'thread' ? 'mail' : 'event', title: node.label, meta: [node.summary, node.when].filter(Boolean).join(' · '), link: node.link } as ResultRef
      : undefined;
    const r = nodeRefs.current.get(node.id) ?? fromGalaxy;
    // Build 287: a folder or app on this PC opens through the host (by id; Core knows the path).
    if (!r && (prefix === 'dir' || prefix === 'app')) {
      const id = `open:${node.id}`;
      opens.current.set(id, { galaxyId: node.id });
      d({ type: 'card', card: { id, kind: prefix === 'app' ? 'app' : 'file', sourceNodeId: node.id, title: node.label, meta: [prefix === 'app' ? 'Application' : 'Folder on this PC', node.when].filter(Boolean).join(' · '),
        ...(prefix === 'dir' && node.summary ? { body: node.summary } : {}), actions: [{ id: 'open', label: prefix === 'app' ? 'Open app' : 'Open folder', primary: true }] } });
      return;
    }
    if (!r) { d({ type: 'card', card: { id: `open:${node.id}`, kind: node.kind === 'mail' ? 'mail' : node.kind === 'file' ? 'file' : node.kind === 'task' ? 'task' : 'text', meta: `${node.summary ?? node.kind}${node.when ? ` · ${node.when}` : ''}`, title: node.label, sourceNodeId: node.id } }); return; }
    const id = `open:${node.id}`;
    if (r.link) opens.current.set(id, { url: r.link });
    const where = r.kind === 'drive' ? 'Google Drive' : r.kind === 'mail' ? 'Gmail' : 'Calendar';
    d({ type: 'card', card: {
      id, kind: r.kind === 'drive' ? 'file' : r.kind === 'mail' ? 'mail' : 'calendar', sourceNodeId: node.id, title: r.title, meta: [where, r.meta].filter(Boolean).join(' · '),
      actions: [...(r.kind === 'drive' && r.link ? [{ id: 'read', label: 'Read it', primary: true }] : []), ...(r.link ? [{ id: 'open', label: `Open in ${where}` }] : [])],
    } });
  };
  useEffect(() => {
    if (!run) return;
    const acts = new Map((snapshot?.workspaceActivities ?? []).map((a) => [a.id, a]));
    for (const s of run.steps) {
      if (s.kind !== 'tool' || !s.invocationId || carded.current.has(s.invocationId)) continue;
      const a = acts.get(s.invocationId);
      if (!a || a.state === 'running') continue; // not finished yet: the next snapshot brings it
      carded.current.add(s.invocationId);
      const at = new Date(s.endedAt ?? Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const card = toolCard(a, s.toolName, (x) => maskSecrets(x).text, at);
      if (!card) continue;
      const { artifactId, ...shown } = card;
      opens.current.set(shown.id, { url: a.preview?.url, artifactId });
      d({ type: 'card', card: shown });
      // Build 271: the important mails / next events it listed fly out as cards of their own.
      for (const item of toolItemCards(a, s.toolName, (x) => maskSecrets(x).text)) d({ type: 'card', card: item });
      // Build 284: the request and the real things this tool returned join the graph as linked stars, and light up.
      const rg = resultGraph(run.attemptId, askText.current.get(run.attemptId) ?? '', [{ toolName: s.toolName, activity: a }], (x) => maskSecrets(x).text);
      if (rg.nodes.length) {
        for (const r of rg.refs) nodeRefs.current.set(r.nodeId, r);
        setExtra((x) => ({ nodes: [...x.nodes, ...rg.nodes.filter((n) => !x.nodes.some((m) => m.id === n.id))], edges: [...x.edges, ...rg.edges] }));
        setTimeout(() => d({ type: 'read', nodeIds: rg.lit }), 400); // after the engine has the new stars
        setLitAll((x) => new Set([...x, ...rg.lit]));
      }
      // The picture itself, through the host's verified preview (it checks the file before returning the bytes).
      if (artifactId) void api.loadArtifactPreview(artifactId).then((p) => {
        if (p.artifact.kind === 'image' && controller.getState().cards.some((c) => c.id === shown.id)) d({ type: 'card', card: { ...shown, imageUrl: p.dataUrl } });
      }).catch(() => undefined);
    }
  }, [run?.steps.length, snapshot?.workspaceActivities]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- Build 286: the running matrix and the trackers
  // Read-only looks at what Core already lists (routines, missions, deals, the Room), every 30 s while the Stage is open.
  const [needsNotes, setNeedsNotes] = useState<Record<string, string>>({});
  /** Build 271: cards the owner closed. Closing never decides anything: an approval still waits in Work. */
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const lastMatrix = useRef<MatrixRow[] | null>(null);
  const [revenue, setRevenue] = useState<RevenueTrackInput[]>([]);
  const [roomToday, setRoomToday] = useState<{ today: number; forYou: number; newest?: string } | null>(null);
  const roomFocus = useRef<string | null>(null);
  const missionsSeen = useRef<Array<{ id: string; conversationId?: string | null }>>([]);
  const [planned, setPlanned] = useState<ReturnType<typeof plannedLine>>(null);
  /** Closed here a moment ago: gone at once, before Core's list is read again. */
  const [justClosed, setJustClosed] = useState<ReadonlySet<string>>(() => new Set());
  const closeRows = async (rows: MatrixRow[]) => {
    const ids = rows.map((r) => r.closeId).filter((x): x is string => Boolean(x));
    if (!ids.length) return;
    try {
      const r = await api.household('itemsClose', { ids }) as { closed: string[]; refused: Array<{ reason: string }> };
      setJustClosed((s) => new Set([...s, ...r.closed]));
      if (r.refused.length) setNotice(r.refused[0]!.reason);
      overview.refresh();
    } catch (err) { setNotice(`Not closed: ${errorText(err)}`); }
  };
  useEffect(() => {
    let live = true;
    const call = async <T,>(action: string, args?: Record<string, unknown>): Promise<T | null> => { try { return (await api.household(action, args)) as T; } catch { return null; } };
    const look = async () => {
      const [autos, missions, rev, room, open] = await Promise.all([
        call<{ automations: AutomationInput[] }>('automations'),
        call<{ missions: MissionInput[] }>('missions'),
        call<{ tracks: RevenueTrackInput[] }>('revenue'),
        call<{ messages?: Array<{ id: string; author: { kind: string }; mentions?: string[]; body: string; createdAt: string }> }>('room', { after: 0 }),
        call<{ away?: string[] }>('openItems'),
      ]);
      if (!live) return;
      setMatrix(runningMatrix({ automations: autos?.automations ?? [], missions: missions?.missions ?? [], workers: (overviewRef.current?.workerTasks ?? []) as WorkerItemInput[], away: open?.away ?? [] }));
      setPlanned(plannedLine(autos?.automations ?? []));
      if (rev?.tracks) setRevenue(rev.tracks);
      if (missions?.missions) missionsSeen.current = missions.missions as Array<{ id: string; conversationId?: string | null }>;
      if (room?.messages) {
        const since = new Date(); since.setHours(0, 0, 0, 0);
        const today = room.messages.filter((m) => Date.parse(m.createdAt) >= since.getTime());
        const newest = today[today.length - 1];
        roomFocus.current = roomFocusId(today);
        setRoomToday({ today: today.length, forYou: today.filter((m) => m.author.kind !== 'owner' && (m.mentions ?? []).includes('owner')).length, ...(newest ? { newest: newest.body.replace(/\s+/g, ' ').slice(0, 90) } : {}) });
      }
    };
    void look();
    const t = setInterval(() => void look(), 30_000);
    return () => { live = false; clearInterval(t); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const overviewRef = useRef(overview.data);
  overviewRef.current = overview.data;
  // A routine that ran again, or a mission/worker that just finished: a card out of its star (never on the first look).
  useEffect(() => {
    for (const c of finishedSince(lastMatrix.current, matrix)) d({ type: 'card', card: c });
    lastMatrix.current = matrix;
  }, [matrix]); // eslint-disable-line react-hooks/exhaustive-deps
  // Standing tracker cards: updated only when their content changes; one the owner closed stays closed this session.
  useEffect(() => {
    const want = trackerCards({ graph: shownGraph, revenue, room: roomToday }).filter((c) => !dismissed.has(c.id));
    const have = controller.getState().cards.filter((c) => c.id.startsWith('tracker:'));
    for (const c of want) {
      const old = have.find((h) => h.id === c.id);
      if (!old || JSON.stringify(old) !== JSON.stringify(c)) d({ type: 'card', card: c });
    }
  }, [shownGraph, revenue, roomToday, dismissed]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- Build 267: everything waiting on the owner, as cards
  useEffect(() => {
    const want = needsCards({
      tasks: overview.data?.tasks ?? [], workers: overview.data?.workers ?? [], now: Date.now(),
      decisionShown: Boolean(decision), shownAttemptId: snapshot?.attemptId ?? null, dismissed,
      approvals: (overview.data?.approvals ?? []).map((a) => ({
        requestId: a.requestId, agentLabel: a.agentLabel, line: approvalLine(a), expiresAt: a.expiresAt, confidential: a.sensitivity === 'confidential',
        task: (a.instruction.match(/^Room task: (.+)$/m)?.[1] ?? a.instruction.split('\n')[0]).slice(0, 90),
      })),
    }).map((c) => (needsNotes[c.id] ? { ...c, body: needsNotes[c.id] } : c));
    const have = controller.getState().cards.filter((c) => c.id.startsWith('needs:'));
    for (const c of have) if (!want.some((w) => w.id === c.id)) d({ type: 'uncard', id: c.id });
    for (const c of want) {
      const old = have.find((h) => h.id === c.id);
      if (!old || JSON.stringify(old) !== JSON.stringify(c)) d({ type: 'card', card: c }); // only when something changed
    }
  }, [overview.data, decision?.approvalId, snapshot?.attemptId, needsNotes, dismissed]); // eslint-disable-line react-hooks/exhaustive-deps

  const onNeeds = async (cardId: string, actionId: string) => {
    const note = (text: string) => setNeedsNotes((n) => ({ ...n, [cardId]: text }));
    if (actionId === 'work') { onGo('work'); return; }
    const [, kind, id] = cardId.split(':');
    if (kind === 'approval') {
      const a = (overview.data?.approvals ?? []).find((x) => x.requestId === id);
      if (!a) { note('This card is no longer waiting.'); overview.refresh(); return; }
      note(actionId === 'allow' ? 'Allowing…' : 'Declining…');
      const r = await decideAgentApproval(a, actionId === 'allow' ? 'approve' : 'refuse');
      note(r.text);
      return;
    }
    if (kind === 'task' && actionId === 'cancel') {
      // Core decides: it either records the stop request or says the task can no longer be stopped.
      try { const r = await api.cancelTask(id); note(r.requested ? 'Cancel requested. Waiting for Core to confirm.' : 'Core says this task can no longer be cancelled.'); }
      catch (err) { note(`Cancel was refused: ${errorText(err)}`); }
      overview.refresh();
      return;
    }
    if (kind === 'task') {
      const t = (overview.data?.tasks ?? []).find((x) => x.attemptId === id);
      if (!t?.conversationId) { onGo('work'); return; }
      // Open its conversation here: Core's own approval card (Allow / No) then comes up on the Stage.
      await api.openConversation(t.conversationId, true); refresh(); overview.refresh();
      if (actionId === 'chat') onGo('chat'); else note('Opened. Its approval is on the Stage now.');
      return;
    }
    if (kind === 'worker') {
      const w = (overview.data?.workers ?? []).find((x) => x.storyId === id);
      if (!w) { overview.refresh(); return; }
      if (actionId === 'chat' && w.conversationId) { await api.openConversation(w.conversationId, true); refresh(); onGo('chat'); return; }
      if (actionId === 'close') {
        try { const r = await api.household('devStoryClose', { storyId: w.storyId }) as { detail?: string } | null; note(r?.detail ?? 'Closed.'); }
        catch (err) { note(`Not closed: ${errorText(err)}`); }
        overview.refresh();
        return;
      }
      if (actionId === 'retry') {
        note('Retry requested…');
        // Core says what really happened: started, recorded but not started yet, or nothing changed.
        try { const r = await api.household('devStoryRetry', { storyId: w.storyId }) as { detail?: string } | null; note(r?.detail ?? 'Retry requested.'); }
        catch (err) { note(`Retry was refused: ${errorText(err)}`); }
        overview.refresh();
      }
    }
  };

  const onAction = async (cardId: string, actionId: string) => {
    try {
      if (cardId.startsWith('needs:')) { await onNeeds(cardId, actionId); return; }
      // Build 284: a star's card. "Read it" asks Pandesh to read that file (by its link: the same path as a pasted link).
      if (cardId.startsWith('open:') && actionId === 'read') {
        const r = nodeRefs.current.get(cardId.slice(5));
        if (r?.link) { d({ type: 'uncard', id: cardId }); await submit(`Read this file and summarise it: ${r.link}`); }
        return;
      }
      if ((cardId.startsWith('tool:') || cardId.startsWith('open:')) && actionId === 'open') {
        const o = opens.current.get(cardId);
        const r = o?.galaxyId ? await api.openGalaxyItem(o.galaxyId) : o?.artifactId ? await api.openArtifactFile(o.artifactId) : o?.url ? await api.openExternalUrl(o.url) : { opened: false };
        if (!r.opened) setNotice('That could not be opened.');
        return;
      }
      if (cardId === 'review') {
        const held = pendingReview.current; pendingReview.current = null; d({ type: 'uncard', id: 'review' });
        if (held && actionId.startsWith('send:')) await submit(held.text, held.voiceTurnId);
        return;
      }
      if (cardId.startsWith('approval:') && decision && cardId === `approval:${decision.approvalId}`) {
        const res = actionId === 'approved' ? 'approved' : 'rejected';
        d({ type: 'uncard', id: cardId });
        if (decision.kind === 'tool') await api.resolveApproval(decision.approvalId, res);
        else if (decision.kind === 'image') await api.resolveImageApproval(decision.approvalId, res);
        else await api.resolveWeatherApproval(decision.approvalId, res);
        refresh();
      }
    } catch (err) { setNotice(errorText(err)); }
  };

  // Room #395: a card or a roster row opens what it is about. Only real ids; a gone item is reported by the page it opens.
  const targetOf = (id: string) => stageTargetOf(id, { missions: missionsSeen.current, workers: (overview.data?.workerTasks ?? []) as Array<{ id: string; state: string }>, roomMessageId: roomFocus.current });
  const canOpen = (card: StageCard) => Boolean(onOpen) && !card.actions?.length && targetOf(card.id) !== null;
  const openTarget = async (id: string) => {
    const t = targetOf(id);
    if (!t || !onOpen) return;
    if (t.kind === 'chat') { try { await api.openConversation(t.conversationId, true); refresh(); } catch (err) { setNotice(`That conversation could not be opened: ${errorText(err)}`); return; } }
    onOpen(t);
  };

  const onDismiss = (cardId: string) => {
    d({ type: 'uncard', id: cardId });
    if (cardId === 'review') { pendingReview.current = null; return; } // what was heard is dropped, never sent
    if (cardId.startsWith('tracker:')) { setDismissed((s) => new Set(s).add(cardId)); return; } // Build 286: stays closed this session
    if (cardId.startsWith('approval:') || cardId.startsWith('needs:')) {
      setDismissed((s) => new Set(s).add(cardId));
      if (cardId.startsWith('approval:')) setNotice('Hidden. It still waits for your OK: Work shows it.');
    }
  };
  const stopRun = async () => {
    const running = latest.current.running;
    if (!running) return;
    voice.stopSpeaking();
    try { const r = await api.cancelTask(running); setNotice(r.requested ? 'Stop requested. Waiting for Core to confirm.' : 'Core says that task can no longer be stopped.'); }
    catch (err) { setNotice(errorText(err)); }
  };

  latest.current = { decision, running: snapshot?.running && snapshot.attemptId ? snapshot.attemptId : null, onAction };

  // ---------------------------------------------------------------- Build 270: tasks in orbit, the conversation so far, and the model
  const satellites = satellitesOf(overview.data?.tasks ?? []);
  const stopSatellite = async (attemptId: string) => {
    try { const r = await api.cancelTask(attemptId); setNotice(r.requested ? 'Stop requested. Waiting for Core to confirm.' : 'Core says that task can no longer be stopped.'); }
    catch (err) { setNotice(errorText(err)); }
    overview.refresh();
  };
  const openSatellite = async (attemptId: string) => {
    const cid = (overview.data?.tasks ?? []).find((x) => x.attemptId === attemptId)?.conversationId;
    if (cid) { await api.openConversation(cid, true).catch(() => undefined); refresh(); onGo('chat'); } else onGo('work');
  };
  const [showHistory, setShowHistory] = useState<boolean>(() => { try { return localStorage.getItem('pandesh.stage.history') !== '0'; } catch { return true; } });
  const [history, setHistory] = useState<Array<{ id: string; who: 'you' | 'pandesh'; text: string }>>([]);
  /** The full text of each earlier Pandesh reply, so a history line opens the whole answer. */
  const historyFull = useRef(new Map<string, string>());
  const historyFor = snapshot?.selectedConversationId ?? null;
  const loadHistory = () => {
    if (!historyFor) { setHistory([]); return; }
    void api.openConversation(historyFor, false).then((c) => {
      historyFull.current = new Map(c.messages.filter((m) => m.role === 'assistant').map((m) => [m.id, m.content]));
      setHistory(historyItems(c.messages, Boolean(controller.getState().said)));
      // Build 280: a reply retried on a stronger model lands after the first one (production 21:15Z: the panel kept the 12B reply
      // that the 26B retry replaced). The panel follows the conversation's latest real reply for the current turn.
      setAnswer((a) => {
        if (!a || a.earlier) return a;
        const latest = latestReply(c.messages);
        return latest && latest.text !== a.text && needsAnswerPanel(latest.text) ? { id: `${a.id}:${latest.id}`, text: maskSecrets(latest.text).text } : a;
      });
    }).catch(() => setHistory([]));
  };
  useEffect(loadHistory, [historyFor, run?.outcome, snapshot?.running]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { d({ type: 'model', label: snapshot?.model && !snapshot.modelIsAuto ? shortModelName(snapshot.model) : modelLabel(snapshot) }); }, [snapshot?.model, snapshot?.provider]); // eslint-disable-line react-hooks/exhaustive-deps

  // Open: awake. Space to talk; Esc closes (Stage). Leaving stops speech and listening.
  useEffect(() => {
    d({ type: 'wake' }); d({ type: 'mood', mood: 'idle' }); // awake, resting until spoken to
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || (e.target as HTMLElement | null)?.closest?.('input,textarea,button,select')) return;
      if (document.body.classList.contains('stage-panel')) return; // a glass panel is open: Space belongs to it
      e.preventDefault();
      if (vstate.current === 'speaking') voice.stopSpeaking(); else listen('mic');
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); voice.stopSpeaking(); void voice.stopListening(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const listening = voice.state === 'listening' || voice.state === 'transcribing';
  return (
    <Stage
      controller={controller}
      graph={shownGraph}
      menu={<nav className="pstage-menu" aria-label="Pandesh">
        <button type="button" aria-current={current === 'chat' ? 'page' : undefined} onClick={() => onGo('chat')} title="Type to Pandesh and see your chats">Chat</button>
        <button type="button" aria-current={current === 'work' ? 'page' : undefined} onClick={() => onGo('work')} title={needs ? `Work — ${needs} need you` : 'Work — everything Pandesh is doing'}>
          Work{needs ? <span className="pstage-badge" aria-label={`${needs} need you`}>{needs}</span> : null}
        </button>
        <button type="button" aria-current={current === 'settings' ? 'page' : undefined} onClick={() => onGo('settings')} title="Settings — connections, models, tools, permissions">Settings</button>
      </nav>}
      composer={<form className="pstage-type" onSubmit={(e) => {
        e.preventDefault();
        const text = typed.trim(); if (!text) return;
        setTyped(''); d({ type: 'wake' }); d({ type: 'heard', text }); void submit(text);
      }}>
        <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type to Pandesh… (or press Space to talk)" aria-label="Type to Pandesh" />
        <button type="submit" disabled={!typed.trim()}>Send</button>
      </form>}
      onAction={(c, a) => void onAction(c, a)}
      canOpen={canOpen}
      onOpenCard={(id) => void openTarget(id)}
      onOpenNode={openNode}
      wakePhrase={snapshot?.wakeWord?.phrase}
      legend={<GalaxyLegend graph={shownGraph} lit={litAll} sources={galaxySources} onRetry={retryGalaxy} retrying={retrying} />}
      matrix={<MatrixPanel rows={activeRows(matrix).filter((r) => !r.closeId || !justClosed.has(r.closeId))} planned={planned?.text ?? null} onPlanned={() => { if (planned) void openTarget(`routine:${planned.nextId}`); }} onClose={(rows) => void closeRows(rows)} onOpen={(r) => { d({ type: 'read', nodeIds: [r.nodeId] }); void openTarget(r.id); }} />}
      history={showHistory ? history : undefined}
      answer={answer ? { id: answer.id, meta: answer.earlier ? 'Earlier answer' : 'Answer', body: <Markdown text={answer.text} /> } : null}
      onCloseAnswer={() => setAnswer(null)}
      onOpenHistory={(id) => { const full = historyFull.current.get(id); if (full) setAnswer({ id: `history:${id}`, text: maskSecrets(full).text, earlier: true }); }}
      onDismiss={onDismiss}
      onStopRun={snapshot?.running ? () => void stopRun() : undefined}
      satellites={satellites}
      onStopSatellite={(id) => void stopSatellite(id)}
      onOpenSatellite={(id) => void openSatellite(id)}
      toolbar={<>
        {notice ? <span className="pstage-notice" role="status">{notice}</span> : null}
        <button type="button" className={listening ? 'on' : ''} onClick={() => (listening ? void voice.stopListening() : voice.state === 'speaking' ? voice.stopSpeaking() : listen('mic'))} title="Talk (Space)">
          {voice.state === 'listening' ? 'Listening…' : voice.state === 'transcribing' ? 'Hearing…' : voice.state === 'speaking' ? 'Stop talking' : VOICE_LABELS.talk}
        </button>
        <VoiceToggle on={bargeOnState} title="Talk over Pandesh to interrupt it (Talk mode). Turn off if your speakers make it stop by itself." onToggle={() => { const next = !bargeOnState; setBargeOn(next); try { localStorage.setItem('pandesh.stage.bargeIn', next ? '1' : '0'); } catch { /* ignore */ } }}>{VOICE_LABELS.talkOver}</VoiceToggle>
        <button type="button" className={showHistory ? 'on' : ''} onClick={() => { const next = !showHistory; setShowHistory(next); try { localStorage.setItem('pandesh.stage.history', next ? '1' : '0'); } catch { /* ignore */ } }} title="Show earlier messages of this conversation above the captions">History</button>
        <VoiceToggle on={followUp.current} title="Listen again after each reply" onToggle={() => { followUp.current = !followUp.current; setNotice(followUp.current ? 'I will listen again after each reply.' : 'I will wait for Talk or the wake word.'); }}>
          {keepListeningLabel(followUp.current)}
        </VoiceToggle>
      </>}
    />
  );
}

const KIND_PLURAL: Record<StageGraph['nodes'][number]['kind'], string> = { person: 'people', mail: 'mails', file: 'files', task: 'tasks', note: 'notes', skill: 'skills', event: 'events', folder: 'folders', app: 'apps' };

/** Build 285: what the stars are. Every count is a real thing Pandesh knows; "found" = lit by a request this session. */
function GalaxyLegend({ graph, lit, sources, onRetry, retrying }: { graph: StageGraph; lit: ReadonlySet<string>; sources: NonNullable<GalaxyInput['sources']>; onRetry?: () => void; retrying?: boolean }) {
  const c = galaxyCounts(graph, lit);
  if (!c.known) return null;
  const failed = failedSources(sources);
  return (
    <>
      <span className="lg-total">Knows {c.known}</span>
      {c.byKind.map((k) => <span key={k.kind} className="lg-k" role="img" title={`${k.n} ${KIND_PLURAL[k.kind]}`} aria-label={`${k.n} ${KIND_PLURAL[k.kind]}`}><span className="lg-dot" style={{ background: KIND_COLORS[k.kind], color: KIND_COLORS[k.kind] }} /></span>)}
      {c.found ? <span className="lg-found">· found {c.found} for you</span> : null}
      {failed.length ? (
        <button type="button" className="lg-chip" disabled={retrying} title={failed.map(sourceChipTitle).join('\n')} onClick={() => onRetry?.()}>{retrying ? 'Reading again…' : `${failed.length === 1 ? failed[0]!.source : `${failed.length} sources`} not read · try again`}</button>
      ) : null}
      {sources.length ? (
        <details>
          <summary>sources</summary>
          <ul className="lg-src">{sources.map((s) => <li key={s.source} className={s.ok ? '' : 'bad'} title={s.detail}>{s.ok ? `${s.source}: ${s.count}` : `${s.source}: not read`}</li>)}</ul>
        </details>
      ) : null}
    </>
  );
}
const STATE_WORD: Record<MatrixRow['state'], string> = { running: 'running', waiting: 'waits for you', scheduled: 'scheduled', paused: 'paused', failed: 'failed', done: 'done' };

/**
 * What runs on its own now, waits for the person or just ended (routines, missions, workers). A row lights its star and opens the
 * item (Room #395); what is over has a × and all of it "Clear". Planned jobs are one line, not a list of things that do not run.
 */
function MatrixPanel({ rows, planned, onOpen, onClose, onPlanned }: { rows: MatrixRow[]; planned: string | null; onOpen: (r: MatrixRow) => void; onClose: (rows: MatrixRow[]) => void; onPlanned: () => void }) {
  const [open, setOpen] = useState(false);
  const running = rows.filter((r) => r.state === 'running').length;
  const over = rows.filter((r) => r.closeId);
  return (
    <div className={`mx${open ? ' open' : ''}`}>
      <h3><button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>Running · {running}</button>{over.length > 1 ? <button type="button" className="m-clear" title="Take everything that is over off this list. Chats and results stay." onClick={() => onClose(over)}>Clear</button> : null}</h3>
      {rows.length ? (
        <ol>
          {rows.map((r) => (
            <li key={r.id} data-state={r.state} className={r.closeId ? 'can-close' : undefined}>
              <button type="button" className="m-row" title={`Open: ${r.label} · ${STATE_WORD[r.state]}${r.detail ? ` · ${r.detail}` : ''}`} onClick={() => onOpen(r)}>
                <span className="m-dot" aria-hidden="true" />
                <span><span className="m-label">{r.label}</span><span className="m-detail">{STATE_WORD[r.state]}{r.detail ? ` · ${r.detail}` : ''}</span></span>
              </button>
              {r.closeId ? <button type="button" className="m-close" aria-label={`Close: ${r.label}`} title="Close" onClick={() => onClose([r])}>×</button> : null}
            </li>
          ))}
        </ol>
      ) : <ol><li className="m-empty">Nothing is running.</li></ol>}
      {planned ? <button type="button" className="m-planned" title="Show the planned jobs" onClick={onPlanned}>{planned}</button> : null}
    </div>
  );
}