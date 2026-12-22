import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorText } from './bridge';
import { useDialogFocus } from './dialogFocus';
import {
  FIRST_TASK_DONE_STATES, findingRows, type SetupFinding, canDownloadStarter, connectNotice, connectableEngines, downloadActions, downloadText, firstTaskGoal, judgeFirstTask, starterLabel, starterQuery,
  type ConnectResult, type DownloadStatus, type FirstTaskView, type StarterModel,
  PRIVACY_POINTS, SETUP_HELP_URL, STEPS, canFinish, engineSummaries, modelOffers, nextStep, noEngineHelp, prevStep,
  readyRows, verdictText, type SetupReadiness, type StepId,
  DEFERRED_PERMISSIONS_NOTE, micCheckResultText, voiceCheckLine, type MicCheckState,
} from './firstRunModel';
import {
  AWAKENING, CAST_LEAVES_MS, CELEBRATION, CHANNEL_EVERY_MS, HANDOVER_MS, LINES, PAYOFF_MS, quarterOf, questOf, INTRODUCTION, OLLAMA_DOWNLOAD_URL, SCAN_LABELS, actFor, beatAt, engineRoute, farewell, installElapsed, milestones, motionFor, newlyDone, openingAct, reached,
  PLAIN_CELEBRATION, PLAIN_LINES, scanAnnouncement, scanRows, scanVerdict, skipsStarter, stepSatisfied, tooSlow, troublesFor, type Act, type Beat, type InstallReply, type InstallStatus, type Milestone, type MilestoneId, type Motion,
} from './firstrun/unboxingModel';
import { createMagicField, type FieldScene, type MagicField } from './firstrun/magicField';
import { createSetupSound, readMuted, writeMuted, type SetupSound } from './firstrun/signature';
import { createSpellLayer, type Point, type SpellLayer } from './firstrun/spellLayer';
import { SetupPanda, type PandaCue } from './firstrun/SetupPanda';
import { UNBOXING_CSS } from './firstrun/unboxingStyles';
import { micProblem } from './wake';
import { EasyView, clearConsent, readConsent, useEasySetup } from './firstrun/EasySetup';

const MOTION_KEY = 'pandesh.setup.motion';
const savedMotion = (): string | null => { try { return localStorage.getItem(MOTION_KEY); } catch { return null; } };
const systemReduced = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
/** The star of the wand on his picture (fractions of his box). In 3D the engine says where the tip really is, frame by frame. */
const PICTURE_TIP = { x: 0.8, y: 0.24 } as const;

const HEADINGS: Record<StepId, { title: string; lead: string }> = {
  pc: { title: 'Let me look at your PC', lead: 'Only a look. Nothing is changed and nothing leaves this PC.' },
  engine: { title: 'First, something to think with', lead: 'An engine is a small program that runs the AI model here, on this PC.' },
  starter: { title: 'Pick your first model', lead: 'Nothing downloads until you choose one. The engine checks the files as they arrive.' },
  workspace: { title: 'A place for our work', lead: 'I keep the files I make in one folder that you choose.' },
  ready: { title: 'Let’s check everything', lead: 'What works now, and what can wait.' },
  try: { title: 'Our first bit of magic', lead: 'One real task: I create a small note in your folder, then check that it is there.' },
};

/**
 * First-run setup, staged as an unboxing in three acts: the awakening (the panda introduces himself), the discovery (a live
 * scan of this PC) and the magic (each step that really completes is a cast of the wand), then the handover to the chat.
 *
 * There is one onboarding engine: the steps, their order and their checks are firstRunModel.ts over Core's readiness, as
 * before. What an act may show, and when a step counts as done, is decided in firstrun/unboxingModel.ts. An engine install
 * and a model download start only from a button that names what it is and how big.
 */
export function FirstRun({ initial, startStep = 'pc', onClose }: { initial: SetupReadiness | null; startStep?: StepId; onClose: (completed: boolean) => void }) {
  const panel = useRef<HTMLDivElement | null>(null);
  const introButton = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const [step, setStep] = useState<StepId>(startStep);
  // Reopened part-way through the one-button setup: straight back to it, without the film.
  const [act, setAct] = useState<Act>(() => (readConsent() ? 'magic' : openingAct(startStep)));
  const [r, setR] = useState<SetupReadiness | null>(initial);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // ---- The stage: motion, sound, light, panda ----
  const [motion, setMotion] = useState<Motion>(() => motionFor({ reduced: systemReduced(), cores: navigator.hardwareConcurrency, memoryGb: (navigator as { deviceMemory?: number }).deviceMemory, saved: savedMotion() }));
  const chooseMotion = (m: Motion) => { try { localStorage.setItem(MOTION_KEY, m); } catch { /* private mode */ } setMotion(systemReduced() ? 'still' : m); };
  const [muted, setMuted] = useState(readMuted);
  const sound = useRef<SetupSound | null>(null);
  useEffect(() => { const s = createSetupSound(readMuted()); sound.current = s; return () => { s.dispose(); sound.current = null; }; }, []);
  const toggleSound = () => { const next = !muted; setMuted(next); writeMuted(next); sound.current?.setMuted(next); };

  const canvas = useRef<HTMLCanvasElement | null>(null);
  const word = useRef<HTMLSpanElement | null>(null);
  const pandaBox = useRef<HTMLDivElement | null>(null);
  const field = useRef<MagicField | null>(null);
  const scene = useRef<FieldScene>('dark');
  const show = (next: FieldScene) => { scene.current = next; field.current?.scene(next); };
  useEffect(() => {
    if (!canvas.current) return;
    const frames: number[] = []; let judged = motion !== 'full';
    const f = createMagicField(canvas.current, { motion, onFrame: (ms) => {
      if (judged) return;
      frames.push(ms);
      // The first frames pay for the panda's model; judge the ones after them. A slow PC gets the lighter version by itself.
      if (frames.length === 170) { judged = true; if (tooSlow(frames.slice(110))) setMotion('light'); }
    } });
    field.current = f; f?.word(word.current); f?.scene(scene.current);
    const onSize = () => { f?.resize(); f?.word(word.current); };
    window.addEventListener('resize', onSize);
    return () => { window.removeEventListener('resize', onSize); f?.dispose(); field.current = null; };
  }, [motion]);

  // The spells have a canvas of their own, above the glass (firstrun/spellLayer.ts).
  const spellCanvas = useRef<HTMLCanvasElement | null>(null);
  const spells = useRef<SpellLayer | null>(null);
  useEffect(() => {
    if (!spellCanvas.current) return;
    const s = createSpellLayer(spellCanvas.current, motion); spells.current = s;
    const onSize = () => s?.resize(); window.addEventListener('resize', onSize);
    return () => { window.removeEventListener('resize', onSize); s?.dispose(); spells.current = null; };
  }, [motion]);

  const [cue, setCue] = useState<{ name: PandaCue; n: number } | null>(null);
  const perform = (name: PandaCue) => setCue((c) => ({ name, n: (c?.n ?? 0) + 1 }));
  const [realPanda, setRealPanda] = useState(false);
  const later = useRef<number[]>([]);
  const after = (ms: number, fn: () => void) => { later.current.push(window.setTimeout(fn, ms)); };
  useEffect(() => () => later.current.forEach((t) => window.clearTimeout(t)), []);
  const liveTip = useRef<(() => { x: number; y: number } | null) | null>(null);
  /** Where light may leave the wand. Null while his paw is empty: then nothing flies, rather than from somewhere on his face. */
  const wandTip = (): Point | null => {
    const b = pandaBox.current?.getBoundingClientRect(); if (!b || !b.width) return null;
    const tip = realPanda ? liveTip.current?.() ?? null : PICTURE_TIP; if (!tip) return null;
    return { x: b.left + b.width * tip.x, y: b.top + b.height * tip.y };
  };
  const tipRef = useRef(wandTip); tipRef.current = wandTip;
  const middleOf = (selector: string): Point | null => { const b = panel.current?.querySelector(selector)?.getBoundingClientRect(); return b && b.width ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null; };
  const starOf = (id: MilestoneId) => middleOf(`[data-star="${id}"] .ub-star`);
  const spark = (strength: number) => { const p = wandTip(); if (p) field.current?.burst(p.x, p.y, strength); };

  const sparkRef = useRef(spark); sparkRef.current = spark;

  // ---- Act 1: the awakening. It plays once, waits for the person at its end, and can be left at any moment. ----
  const [beat, setBeat] = useState<Beat>('dark');
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (act !== 'awakening') return;
    const timers: number[] = [];
    const begin = () => {
      document.removeEventListener('visibilitychange', onVisible);
      field.current?.word(word.current); show('gather'); sound.current?.signature();
      if (motion === 'still') { setBeat('end'); return; }
      setBeat('dark');
      for (const at of [AWAKENING.word, AWAKENING.panda, AWAKENING.speak, AWAKENING.end]) timers.push(window.setTimeout(() => {
        const b = beatAt(at, motion); setBeat(b);
        if (b === 'panda') { perform('entrance'); const box = pandaBox.current?.getBoundingClientRect(); if (box) field.current?.burst(box.left + box.width / 2, box.top + box.height * 0.5, 0.8); }
        // His cast lands with his first words.
        if (b === 'speak') sparkRef.current(1);
        if (b === 'end') show('drift');
      }, at));
    };
    // Started in the tray or behind another window: wait until someone can see it.
    const onVisible = () => { if (!document.hidden) begin(); };
    if (document.hidden) document.addEventListener('visibilitychange', onVisible); else begin();
    return () => { document.removeEventListener('visibilitychange', onVisible); timers.forEach((t) => window.clearTimeout(t)); };
    // A change of motion while it plays must not start the film again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [act, run]);
  const easyOn = useRef(false);
  const leaveIntro = () => { sound.current?.hush(); setBeat('end'); setAct(easyOn.current ? 'magic' : actFor(step)); };
  const replay = () => { sound.current?.hush(); setNotice(null); setBeat('dark'); setAct('awakening'); setRun((n) => n + 1); };

  // ---- Reading this PC ----
  const [probeError, setProbeError] = useState<string | null>(null);
  const look = useCallback(async (): Promise<SetupReadiness | null> => {
    try { const x = (await api.getSetupReadiness()).readiness; if (alive.current) { setR(x); setProbeError(null); } return x; }
    catch (err) { if (alive.current) setProbeError(errorText(err)); return null; }
  }, []);
  const recheck = useCallback(async () => { setBusy(true); setNotice(null); const x = await look(); if (alive.current) setBusy(false); return x; }, [look]);

  // ---- Act 2: the scan. The probe answers first; only then do its facts appear, one after another. ----
  const [scanning, setScanning] = useState(false);
  const [shown, setShown] = useState(0);
  const [announce, setAnnounce] = useState('');
  const scan = useCallback(async () => {
    setScanning(true); setShown(0); setAnnounce('Scanning this PC.'); perform('begin');
    const x = await look();
    if (!alive.current) return;
    setScanning(false);
    if (!x) return;
    setAnnounce(scanAnnouncement(x)); setShown(1);
  }, [look]);
  useEffect(() => { if (act === 'discovery' && !scanning && shown === 0) void scan(); }, [act]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (act === 'magic' && !r) void recheck(); }, [act]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (act !== 'discovery' || shown === 0) return;
    if (motion === 'still') { if (shown < SCAN_LABELS.length) setShown(SCAN_LABELS.length); return; }
    sound.current?.tick(shown - 1);
    const tip = tipRef.current(); const row = middleOf(`[data-row="${SCAN_LABELS[shown - 1].id}"] .k`);
    if (tip && row) spells.current?.bolt(tip, row, 0.35);
    if (shown >= SCAN_LABELS.length) return;
    const t = window.setTimeout(() => setShown((n) => n + 1), 430);
    return () => window.clearTimeout(t);
  }, [act, shown, motion]);
  useEffect(() => {
    if (act === 'discovery') {
      const b = pandaBox.current?.getBoundingClientRect(); if (b) field.current?.centre(b.left + b.width / 2, b.top + b.height * 0.62);
      show(scanning ? 'orbit' : 'drift');
    } else if (act === 'magic') show('drift');
  }, [act, scanning, motion]);

  // ---- Act 3: the steps ----

  // Every one of them starts with a wave of the wand: light gathers at its tip, then flies to the star of what was asked for.
  const [line, setLine] = useState<string | null>(null);
  const wording = useRef<{ lines: typeof LINES; celebration: typeof CELEBRATION }>({ lines: LINES, celebration: CELEBRATION });
  const [quick, setQuick] = useState<MilestoneId | null>(null);
  const leaves = useRef(0);
  const flight = useRef(0);
  const begin = (id: MilestoneId, say: string = wording.current.lines[id].begin) => {
    perform('begin'); setLine(say); window.clearTimeout(flight.current);
    if (motion === 'still') return;
    leaves.current = Date.now() + CAST_LEAVES_MS + 450;
    spells.current?.charge(() => tipRef.current(), CAST_LEAVES_MS);
    flight.current = window.setTimeout(() => { const a = tipRef.current(); const b = starOf(id); if (a && b) spells.current?.bolt(a, b); field.current?.burst(a?.x ?? 0, a?.y ?? 0, a ? 0.35 : 0); }, CAST_LEAVES_MS);
  };
  const cast = (id: MilestoneId) => { sound.current?.begin(); begin(id); };
  useEffect(() => () => window.clearTimeout(flight.current), []);
  /** `ofDownload`: the last beat of a download that already had its spell, so no second one starts. */
  const useModel = async (ref: string, ofDownload = false) => {
    setBusy(true); setNotice(null); if (!ofDownload) { setQuick('model'); cast('model'); }
    try { await api.selectModel(ref); await look(); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { if (alive.current) { setBusy(false); setQuick(null); } }
  };
  const useDocumentsFolder = async () => {
    if (!r) return;
    setBusy(true); setNotice(null); setQuick('workspace'); cast('workspace');
    try {
      const folder = await api.createDefaultWorkspaceFolder();
      await api.useWorkspace(folder, { read: true, write: true }, 'picker');
      await look();
    } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { if (alive.current) { setBusy(false); setQuick(null); } }
  };
  const pickOther = async () => {
    setBusy(true); setNotice(null);
    try {
      const picked = await api.chooseFolder({ title: 'Choose a folder for Pandesh', purpose: 'workspace' });
      if (picked) { setQuick('workspace'); cast('workspace'); await api.useWorkspace(picked.folder, { read: true, write: true }, 'picker'); await look(); }
    } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { if (alive.current) { setBusy(false); setQuick(null); } }
  };

  // Roadmap R6 — progressive permissions: the microphone prompt happens here, only when the user runs the voice check.
  const [micState, setMicState] = useState<MicCheckState>('idle');
  const [micProblemText, setMicProblemText] = useState<string | undefined>(undefined);
  const testMic = async () => {
    setMicState('testing'); setMicProblemText(undefined);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setMicState('ok');
    } catch (err) { setMicProblemText(micProblem(err)); setMicState('failed'); }
  };

  const connect = async (e: { id: string; label: string; baseUrl: string; kind?: string }) => {
    setBusy(true); setNotice(null); setQuick('engine'); cast('engine');
    try { const res = await api.setupCall('/v1/setup/engines', 'POST', { id: e.id, baseUrl: e.baseUrl, label: e.label, ...(e.kind === 'llama-swap' ? { kind: e.kind } : {}) }) as ConnectResult; setNotice(connectNotice(e.label, res)); await look(); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { if (alive.current) { setBusy(false); setQuick(null); } }
  };

  // Setup Doctor: what is missing and a safe way forward. Null while it looks.
  const [findings, setFindings] = useState<SetupFinding[] | null>(null);
  useEffect(() => {
    if (step !== 'engine' || act !== 'magic') return;
    let on = true;
    void api.setupDiagnosis().then((d) => { if (on) setFindings(d.findings); }).catch(() => { if (on) setFindings([]); });
    return () => { on = false; };
  }, [step, act, r]);
  const copyCommand = async (cmd: string) => {
    try { await api.copyToClipboard?.(cmd); setNotice({ text: 'Copied. Paste it into a terminal, or ask Pandesh in chat to install it and approve the card.' }); } catch (err) { setNotice({ text: errorText(err), error: true }); }
  };
  const openPage = (url: string) => { void api.openExternalUrl(url).catch((err) => setNotice({ text: errorText(err), error: true })); };

  // The recommended engine: a card first, then the person's answer to exactly that card (core/runtime/setup/engineInstall.ts).
  const [install, setInstall] = useState<InstallStatus | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const engineUp = Boolean(r?.engines.some((e) => e.reachable));
  useEffect(() => {
    if (step !== 'engine' || act !== 'magic') return;
    void api.setupCall('/v1/setup/install', 'GET').then((x) => { if (alive.current) setInstall(x as InstallStatus); }).catch(() => undefined);
  }, [step, act]);
  useEffect(() => {
    if (install?.state !== 'running') return;
    const poll = window.setInterval(() => { void api.setupCall('/v1/setup/install', 'GET').then((x) => { if (!alive.current) return; const s = x as InstallStatus; setInstall(s); if (s.state !== 'running') void look(); }).catch(() => undefined); }, 1500);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { window.clearInterval(poll); window.clearInterval(clock); };
  }, [install?.state, look]);
  // Installed is not yet running: look for the engine for a minute, then leave it to "Check again".
  const [waited, setWaited] = useState(0);
  useEffect(() => { if (install?.state !== 'done') setWaited(0); }, [install?.state]);
  useEffect(() => {
    if (install?.state !== 'done' || engineUp || step !== 'engine' || waited >= 20) return;
    const t = window.setTimeout(() => { void look().then(() => { if (alive.current) setWaited((n) => n + 1); }); }, 3000);
    return () => window.clearTimeout(t);
  }, [install?.state, engineUp, step, waited, look]);
  const installCall = async (path: string, body: Record<string, unknown>) => {
    setBusy(true); setNotice(null);
    try { const res = await api.setupCall(path, 'POST', body) as InstallReply; setInstall(res.status); setNow(Date.now()); if (!res.ok && res.status.state !== 'failed' && res.reason) setNotice({ text: res.reason, error: true }); }
    catch (err) { setNotice({ text: errorText(err), error: true }); } finally { if (alive.current) setBusy(false); }
  };
  const answerInstall = (approved: boolean) => { if (approved) cast('engine'); if (install?.card) void installCall('/v1/setup/install/decide', { id: install.card.id, approved }); };
  const stopInstall = async () => { try { setInstall(await api.setupCall('/v1/setup/install/cancel', 'POST') as InstallStatus); } catch (err) { setNotice({ text: errorText(err), error: true }); } };

  const [starters, setStarters] = useState<StarterModel[] | null>(null);
  const [dl, setDl] = useState<DownloadStatus | null>(null);
  useEffect(() => {
    if (step !== 'starter' || !r) return;
    void api.setupCall(starterQuery(r), 'GET').then((x) => setStarters((x as { models: StarterModel[] }).models)).catch(() => setStarters([]));
    void api.setupCall('/v1/setup/download', 'GET').then((x) => setDl(x as DownloadStatus)).catch(() => undefined);
  }, [step, r?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (dl?.state !== 'running') return;
    const t = window.setInterval(() => {
      void api.setupCall('/v1/setup/download', 'GET').then(async (x) => {
        if (!alive.current) return;
        const d = x as DownloadStatus; setDl(d);
        // The one-button setup chooses the model itself, under its own yes.
        if (d.state !== 'done' || easyOn.current) return;
        // The person chose this model to download; with no working model chosen yet, it is the one to use.
        const seen = await look();
        const mine = seen && !seen.model.usable ? seen.usableModels.find((m) => m.model === d.model) : undefined;
        if (mine) await useModel(mine.ref, true);
      }).catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(t);
  }, [dl?.state, look]); // eslint-disable-line react-hooks/exhaustive-deps
  const startDownload = async (model: string) => {
    setNotice(null); cast('model');
    try { const res = await api.setupCall('/v1/setup/download', 'POST', { model, approved: true }) as { started: boolean; reason?: string; status: DownloadStatus }; setDl(res.status); if (!res.started && res.reason && res.status.state !== 'failed') setNotice({ text: res.reason, error: true }); } catch (err) { setNotice({ text: errorText(err), error: true }); }
  };
  const cancelDownload = async () => { try { setDl(await api.setupCall('/v1/setup/download/cancel', 'POST') as DownloadStatus); } catch (err) { setNotice({ text: errorText(err), error: true }); } };

  const [task, setTask] = useState<FirstTaskView | null>(null);
  const tryIt = async () => {
    setTask({ kind: 'running', text: 'Sending the request…' }); cast('first_task');
    try {
      const sent = await api.submitTask(firstTaskGoal(new Date().toISOString().slice(0, 10)));
      for (let i = 0; i < 200; i += 1) {
        await new Promise((res) => setTimeout(res, 1500));
        if (!alive.current) return;
        const j = await api.getAttemptJudgement(sent.attemptId);
        const view = judgeFirstTask(j);
        setTask(view);
        if (view.kind !== 'running' || j.outcome || FIRST_TASK_DONE_STATES.includes(j.status)) return;
      }
      setTask({ kind: 'not_verified', text: 'Pandesh did not finish in time, so nothing is marked as checked.' });
    } catch (err) { setTask({ kind: 'not_verified', text: errorText(err) }); }
  };

  // ---- One button: "Set everything up for me" (firstrun/easyPlan.ts decides, EasySetup.tsx carries it out) ----
  const easy = useEasySetup({ look, setInstall, setDownload: setDl, setTask, cast, settle: () => setQuick(null), trouble: () => fizzle() });
  const easyMode = easy.phase !== 'off';
  easyOn.current = easyMode;
  const plain = easyMode || step === 'pc';
  wording.current = plain ? { lines: PLAIN_LINES, celebration: PLAIN_CELEBRATION } : { lines: LINES, celebration: CELEBRATION };
  const setEverythingUp = () => { sound.current?.hush(); setNotice(null); setAct('magic'); void easy.plan(); };
  const chooseMyself = () => { clearConsent(); easy.leave(); setNotice(null); setStep('engine'); setAct('magic'); };

  // ---- While something really runs, the spell holds: light flows to its star, and he casts again now and then ----
  const quest = questOf({ quick, install, download: dl, task });
  const questId = act === 'magic' ? quest?.id ?? null : null;
  const long = questId !== null && quick === null;
  useEffect(() => {
    if (!long || !questId) return;
    sound.current?.hold(true);
    const flow = window.setTimeout(() => spells.current?.stream({ from: () => tipRef.current(), to: () => starOf(questId) }), motion === 'still' ? 0 : CAST_LEAVES_MS + 300);
    let n = 0; const again = window.setInterval(() => { const say = wording.current.lines[questId].during; begin(questId, say[n % say.length]); n += 1; }, CHANNEL_EVERY_MS);
    return () => { window.clearTimeout(flow); window.clearInterval(again); spells.current?.stream(null); sound.current?.hold(false); };
  }, [long, questId, motion]); // eslint-disable-line react-hooks/exhaustive-deps
  // Each real quarter of a download earns a wave of its own.
  const quarter = long ? quarterOf(quest?.percent ?? null) : 0;
  const lastQuarter = useRef(0);
  useEffect(() => { if (questId && quarter > lastQuarter.current) begin(questId, quarter === 2 ? 'Halfway there…' : quarter === 3 ? 'Nearly…' : 'It’s coming…'); lastQuarter.current = quarter; }, [quarter]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- A payoff for each step that really completed ----
  const marks = useMemo(() => milestones(r, task, plain), [r, task, plain]);
  const seen = useRef<Milestone[] | null>(null);
  const [payoff, setPayoff] = useState<{ title: string; fact: string } | null>(null);
  /** Done, but the light he sent is still on its way: the star waits for it (a second at most). Screen readers are told at once. */
  const [landing, setLanding] = useState<readonly MilestoneId[]>([]);
  useEffect(() => {
    if (!r) return;
    // What the scan finds was here already: it is lit, without applause.
    if (act !== 'magic') { seen.current = marks; return; }
    const done = newlyDone(seen.current, marks); seen.current = marks;
    if (!done.length) return;
    const fact = done.map((id) => wording.current.celebration[id]).join(' '); const id = done[done.length - 1];
    const count = marks.filter((m) => m.done).length; const last = count === marks.length;
    setAnnounce(fact); setLanding(done);
    after(motion === 'still' ? 0 : Math.max(0, leaves.current - Date.now()), () => {
      perform(last ? 'triumph' : 'payoff'); sound.current?.payoff(count - 1, last); setLine(null); setPayoff({ title: wording.current.lines[id].done, fact });
      if (motion === 'still') { setLanding([]); return; }
      after(420, () => { sparkRef.current(1); const star = starOf(id); const tip = tipRef.current(); if (star && tip) spells.current?.bolt(tip, star, 1.3); });
      after(880, () => { setLanding([]); const star = starOf(id); if (star) spells.current?.burst(star, last ? 120 : 60); });
    });
  }, [marks, act]); // eslint-disable-line react-hooks/exhaustive-deps
  // The scene ends by itself, or with the first click or key: it never makes anyone wait.
  useEffect(() => {
    if (!payoff) return;
    const end = () => setPayoff(null); const t = window.setTimeout(end, PAYOFF_MS);
    window.addEventListener('pointerdown', end, true); window.addEventListener('keydown', end, true);
    return () => { window.clearTimeout(t); window.removeEventListener('pointerdown', end, true); window.removeEventListener('keydown', end, true); };
  }, [payoff]);
  useEffect(() => { if (!line || questId) return; const t = window.setTimeout(() => setLine(null), 3200); return () => window.clearTimeout(t); }, [line, questId]);
  /** The spell comes apart: nothing more flies, and he shrugs. */
  const fizzle = () => { window.clearTimeout(flight.current); leaves.current = 0; setLine(null); const p = tipRef.current(); if (p) spells.current?.fizzle(p); sound.current?.trouble(); perform('fail'); };

  // ---- Trouble: said once, with its next step ----
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => { const on = () => setOnline(true); const off = () => setOnline(false); window.addEventListener('online', on); window.addEventListener('offline', off); return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); }; }, []);
  const troubles = !easyMode && (act === 'discovery' || act === 'magic') ? troublesFor({ step, online, probeError, install, download: dl }) : [];
  const troubleIds = troubles.map((t) => t.id).join();
  const lastTrouble = useRef('');
  useEffect(() => {
    if (troubleIds && troubleIds !== lastTrouble.current) fizzle();
    lastTrouble.current = troubleIds;
  }, [troubleIds]);

  useEffect(() => { if (notice?.error || task?.kind === 'not_verified') fizzle(); }, [notice, task?.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Leaving ----
  const skip = () => { clearConsent(); sound.current?.hush(); void api.markSetupComplete(true).catch(() => undefined); onClose(false); };
  const closed = useRef(false);
  const close = () => { if (closed.current) return; closed.current = true; onClose(true); };
  const finish = async () => {
    clearConsent();
    try { await api.markSetupComplete(true); } catch { /* the wizard still closes */ }
    if (!alive.current) return;
    setNotice(null); setAct('handover'); show('leave'); perform('goodbye'); sound.current?.payoff(3, true); setPayoff(null); setLine(null);
    after(motion === 'still' ? 1200 : HANDOVER_MS, close);
  };
  const onEscape = () => {
    if (act === 'awakening') leaveIntro();
    else if (payoff && act === 'magic') setPayoff(null);
    else if (act === 'handover') close();
    else if (easy.phase === 'plan') easy.decline();
    else if (step === 'engine' && install?.state === 'proposed') answerInstall(false);
    else skip();
  };
  useDialogFocus(true, panel, { trap: true, onEscape, initial: act === 'awakening' ? introButton : heading });
  // A new page is read from its heading, by eye and by screen reader.
  const page = `${act}:${step}${easyMode ? `:${easy.phase}` : ''}`;
  const firstPage = useRef(page);
  useEffect(() => { if (firstPage.current === page) return; firstPage.current = ''; (act === 'awakening' ? introButton.current : heading.current)?.focus({ preventScroll: true }); panel.current?.querySelector('.ub-body')?.scrollTo?.(0, 0); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (to: StepId) => { setNotice(null); setStep(to); setAct(actFor(to)); };
  const next = () => { const n = nextStep(step); go(n === 'starter' && skipsStarter(r) ? nextStep(n) : n); };
  const back = () => { const p = prevStep(step); go(p === 'starter' && skipsStarter(r) ? prevStep(p) : p); };

  const idx = STEPS.findIndex((s) => s.id === step);
  const offers = r ? modelOffers(r) : [];
  const help = r ? noEngineHelp(r) : null;
  const route = findings ? engineRoute(findings) : null;
  const rows = findings ? findingRows(findings).filter((f) => (f.severity !== 'info' || f.id === 'model_recommendation') && f.id !== 'no_engine' && f.id !== 'engine_not_running') : [];
  const facts = r && shown > 0 ? scanRows(r) : [];
  const bye = farewell({ ready: canFinish(r), panda: realPanda });
  const working = install?.state === 'running' || dl?.state === 'running' || task?.kind === 'running';
  const introOn = act === 'awakening';

  return (
    <div ref={panel} className={`unbox act-${act} m-${motion}${introOn ? beatClass(beat) : ''}${payoff && act === 'magic' ? ' payoff' : ''}`} data-act={act} data-motion={motion} role="dialog" aria-modal="true" aria-labelledby="firstrun-title">
      <style>{UNBOXING_CSS}</style>
      <div className="ub-sky" aria-hidden="true"><i /><i /><i /></div>
      <canvas ref={canvas} className="ub-field" aria-hidden="true" />
      <p className="sr-only" role="status" aria-live="polite" data-testid="unbox-announce">{announce}</p>

      <div className="ub-word" aria-hidden="true"><span ref={word}>PANDESH</span></div>
      <div ref={pandaBox} className="ub-panda-at">
        <SetupPanda tip={liveTip} motion={motion} cue={cue} onKind={setRealPanda} idle={scanning ? 'look' : working ? 'work' : 'rest'} />
      </div>

      {introOn && (
        <div className="ub-intro">
          <div className="ub-say">
            <h1 id="firstrun-title">{INTRODUCTION.hello}</h1>
            <p>{INTRODUCTION.line}</p>
          </div>
          <button ref={introButton} type="button" className={`ub-btn${reached(beat, 'end') ? ' primary' : ' ghost'}`} onClick={leaveIntro}>{reached(beat, 'end') ? 'Let’s begin' : 'Skip intro'}</button>
        </div>
      )}

      {act === 'handover' && (
        <div className="ub-intro ub-bye">
          <div className="ub-say"><h1 id="firstrun-title" ref={heading} tabIndex={-1}>{bye.title}</h1><p>{bye.text}</p></div>
          <button type="button" className="ub-btn primary" onClick={close}>Open the chat</button>
        </div>
      )}

      {(act === 'discovery' || act === 'magic') && (
        <main className="ub-glass" key={act}>
          <ol className="ub-path" aria-label="What is set up">
            {marks.map((m) => <li key={m.id} data-star={m.id} className={m.done && !landing.includes(m.id) ? 'done' : questId === m.id || landing.includes(m.id) ? 'casting' : ''}>{questId === m.id && <span className={`ub-ring${quest?.percent === null ? ' turns' : ''}`} style={{ '--p': quest?.percent ?? 0 } as React.CSSProperties} aria-hidden="true" />}<span className="ub-star" aria-hidden="true" /><span>{m.label}<span className="sr-only">{m.done ? ': done' : ': not yet'}</span></span></li>)}
          </ol>
          {easyMode ? <EasyView motion={motion} easy={easy} heading={heading} onChoose={chooseMyself} onFinish={() => void finish()} /> : <>
          <div className="ub-body" key={step}>
            {step !== 'pc' && <p className="ub-step">Step {idx + 1} of {STEPS.length}: {STEPS[idx].label}</p>}
            <h1 id="firstrun-title" ref={heading} tabIndex={-1}>{HEADINGS[step].title}</h1>
            <p className="ub-lead">{HEADINGS[step].lead}</p>
            {troubles.map((t) => <div key={t.id} role="alert" className="ub-card warn"><strong>{t.title}</strong><p>{t.next}</p></div>)}
            {notice && <p role={notice.error ? 'alert' : 'status'} className={`ub-note${notice.error ? ' bad' : ''}`}>{notice.text}</p>}

            {step === 'pc' && (
              <section aria-label="This PC">
                <ul className={`ub-scan${scanning ? ' busy' : ''}`} aria-busy={scanning}>
                  {SCAN_LABELS.map((s, i) => {
                    const f = i < shown ? facts[i] : undefined;
                    return (
                      <li key={s.id} className={f ? `in t-${f.tone}` : ''} data-row={s.id}>
                        <span className="k">{s.label}</span>
                        {f ? <><strong>{f.value}</strong><span className="d">{f.detail}</span></> : <span className="d wait">{scanning ? 'Reading…' : shown ? '' : 'Not read'}</span>}
                      </li>
                    );
                  })}
                  <li className="ub-beam" aria-hidden="true" />
                </ul>
                {r && shown >= SCAN_LABELS.length && <p className="ub-verdict">{scanVerdict(r)}</p>}
                <p><button type="button" className="ub-btn link" disabled={scanning} onClick={() => void scan()}>Scan again</button></p>
              </section>
            )}

            {step !== 'pc' && !r && !probeError && <p role="status">Looking at your PC…</p>}

            {r && step === 'engine' && (
              <section aria-label="Model engine">
                {engineSummaries(r).map((e) => <p key={e.text} className={`ub-fact ${e.tone}`}>{e.text}</p>)}
                {offers.length > 0 && (
                  <div role="group" aria-label="Choose a model" className="ub-choices">
                    {offers.map((o) => <button key={o.ref} type="button" className={`ub-choice${r.model.selected === o.ref ? ' on' : ''}`} aria-pressed={r.model.selected === o.ref} disabled={busy} onClick={() => void useModel(o.ref)}><strong>{o.label}</strong>{o.note && <span>{o.note}</span>}</button>)}
                  </div>
                )}
                {connectableEngines(r).map((e) => (
                  <button key={e.id} type="button" className="ub-choice" disabled={busy} onClick={() => void connect(e)}><strong>Use this engine: {e.label}</strong><span>{e.models} model{e.models === 1 ? '' : 's'} found</span></button>
                ))}

                {engineUp && r.usableModels.length === 0 && connectableEngines(r).length === 0 && <div className="ub-card good"><strong>The engine is ready. Now it needs a model.</strong><p>The next step shows the ones that fit this PC.</p></div>}

                {!engineUp && install?.state === 'running' && (
                  <div className="ub-card" role="group" aria-label="Installing">
                    <strong>Installing {install.card?.label ?? 'the engine'}…</strong>
                    <div className="ub-flow" aria-hidden="true"><i /></div>
                    <p>Started {installElapsed(install.startedAt, now)} ago. Windows does not report how far along it is, so I won’t guess. If Windows asks for permission, that is this install.</p>
                    <button type="button" className="ub-btn" onClick={() => void stopInstall()}>Stop</button>
                  </div>
                )}
                {!engineUp && install?.state === 'proposed' && install.card && (
                  <div className="ub-card ask" role="group" aria-label={`Install ${install.card.label}?`}>
                    <strong>Install {install.card.label}?</strong>
                    <dl>
                      <dt>What it is</dt><dd>{install.card.description}</dd>
                      <dt>Size</dt><dd>{install.card.size}</dd>
                      <dt>From</dt><dd>{install.card.source}, package {install.card.packageId}</dd>
                      <dt>What runs</dt><dd><code>{install.card.command}</code></dd>
                    </dl>
                    <p>This also accepts the package’s licence terms for you. You can remove it later in Windows Settings.</p>
                    <div className="ub-row"><button type="button" className="ub-btn primary" disabled={busy} onClick={() => answerInstall(true)}>Install {install.card.label} ({install.card.size})</button><button type="button" className="ub-btn" disabled={busy} onClick={() => answerInstall(false)}>Not now</button></div>
                  </div>
                )}
                {!engineUp && install?.state === 'done' && <div className="ub-card"><strong>{install.message}</strong><p role="status">{waited < 20 ? 'Waiting for it to start…' : 'It has not started by itself. Open Ollama from the Start menu, then choose “Check again”.'}</p></div>}
                {!engineUp && install?.state === 'cancelled' && install.message && <p className="ub-note">{install.message}</p>}

                {!engineUp && !['running', 'proposed', 'done'].includes(install?.state ?? '') && (
                  findings === null ? <p role="status" className="ub-note">Finding the simplest way…</p>
                    : route === 'install' ? (
                      <div className="ub-card">
                        <strong>I didn’t find an engine. I suggest Ollama.</strong>
                        <p>It is free and the simplest way to run models on this PC. You see exactly what happens before anything is installed.</p>
                        <button type="button" className="ub-btn primary" disabled={busy} onClick={() => void installCall('/v1/setup/install', { engine: 'ollama' })}>{install?.state === 'failed' || install?.state === 'interrupted' ? 'Try again…' : 'Set up Ollama…'}</button>
                      </div>
                    ) : route === 'download_page' ? (
                      <div className="ub-card">
                        <strong>I didn’t find an engine. I suggest Ollama.</strong>
                        <p>It is free. I can’t install it for you here, because this PC has no Windows Package Manager. Download it (about 1 GB), open it, then choose “Check again”.</p>
                        <button type="button" className="ub-btn primary" onClick={() => openPage(OLLAMA_DOWNLOAD_URL)}>Open ollama.com</button>
                      </div>
                    ) : route === 'start_it' ? (
                      <div className="ub-card"><strong>Ollama is on this PC, but it is not running.</strong><p>Open it from the Start menu, then choose “Check again”.</p></div>
                    ) : help && <div className="ub-card"><strong>{help.title}</strong>{help.options.map((o) => <p key={o.title}><b>{o.title}.</b> {o.text}</p>)}</div>
                )}
                {(install?.state === 'failed' || install?.state === 'interrupted') && !engineUp && <p><button type="button" className="ub-btn link" onClick={() => openPage(OLLAMA_DOWNLOAD_URL)}>Download it from ollama.com instead</button></p>}

                <div className="ub-row">
                  <button type="button" className="ub-btn" disabled={busy} onClick={() => void recheck()}>Check again</button>
                  {skipsStarter(r) && <button type="button" className="ub-btn link" onClick={() => go('starter')}>Get another model</button>}
                </div>
                <details className="ub-more">
                  <summary>Other engines and extras</summary>
                  <p>If you use LM Studio, llama.cpp, Jan or a similar program, start it, add a chat model to it, then choose “Check again”. <button type="button" className="ub-btn link" onClick={() => openPage(SETUP_HELP_URL)}>Open the help page</button></p>
                  {rows.length > 0 && <ul aria-label="What Setup Doctor found">{rows.map((f) => <li key={f.id}><strong>{f.what}</strong> {f.why}{f.copyCommand ? <> <code>{f.copyCommand}</code> <button type="button" className="ub-btn link" onClick={() => void copyCommand(f.copyCommand as string)}>Copy</button></> : f.fixText && <> {f.fixText}</>}</li>)}</ul>}
                </details>
              </section>
            )}

            {r && step === 'starter' && (
              <section aria-label="Get a starter model">
                {r.usableModels.length > 0 && <p className="ub-fact ok">You already have a model, so this step is optional.</p>}
                {!canDownloadStarter(r).ok ? <div className="ub-card"><strong>This step needs Ollama.</strong><p>{canDownloadStarter(r).why}</p><button type="button" className="ub-btn" onClick={() => go('engine')}>Back to the engine</button></div> : (
                  <div role="group" aria-label="Starter models" className="ub-choices">
                    {starters?.map((m, i) => <button key={m.name} type="button" className="ub-choice" disabled={dl?.state === 'running'} onClick={() => void startDownload(m.name)}><strong>{starterLabel(m)}{i === 0 && <em>Best fit</em>}</strong><span>{m.note}</span></button>)}
                    {starters?.length === 0 && <p className="ub-note">No starter model fits this PC’s memory.</p>}
                  </div>
                )}
                {dl && dl.state !== 'idle' && (
                  <div className={downloadActions(dl).resume && dl.state !== 'cancelled' ? '' : 'ub-card'}>
                    {dl.state !== 'failed' && dl.state !== 'interrupted' && <strong>{downloadText(dl)}</strong>}
                    {dl.state === 'running' && <progress max={100} value={dl.percent ?? 0} aria-label="Download progress" />}
                    <div className="ub-row">
                      {downloadActions(dl).cancel && <button type="button" className="ub-btn" onClick={() => void cancelDownload()}>Cancel</button>}
                      {downloadActions(dl).resume && dl.model && <button type="button" className="ub-btn primary" onClick={() => void startDownload(dl.model as string)}>Continue download</button>}
                    </div>
                  </div>
                )}
                {offers.length > 0 && !r.model.usable && <div role="group" aria-label="Choose a model" className="ub-choices">{offers.map((o) => <button key={o.ref} type="button" className="ub-choice" disabled={busy} onClick={() => void useModel(o.ref)}><strong>{o.label}</strong></button>)}</div>}
                <p><button type="button" className="ub-btn" disabled={busy} onClick={() => void recheck()}>Check again</button></p>
              </section>
            )}

            {r && step === 'workspace' && (
              <section aria-label="Workspace and privacy">
                <p className={`ub-fact${r.workspace.folder && r.workspace.exists ? ' ok' : ''}`}>{r.workspace.folder ? <>Now: <code>{r.workspace.folder}</code>{!r.workspace.exists && ' (this folder is missing)'}</> : 'None is chosen yet.'}</p>
                <div className="ub-row">
                  <button type="button" className={`ub-btn${r.workspace.exists ? '' : ' primary'}`} disabled={busy} onClick={() => void useDocumentsFolder()}>Use Documents\Pandesh</button>
                  <button type="button" className="ub-btn" disabled={busy} onClick={() => void pickOther()}>Choose another folder…</button>
                </div>
                <h2>Your privacy</h2>
                <ul className="ub-list">{PRIVACY_POINTS.map((p) => <li key={p}>{p}</li>)}</ul>
              </section>
            )}

            {r && step === 'ready' && (
              <section aria-label="Ready check">
                <p role="status" className="ub-verdict">{verdictText(r.verdict)}</p>
                <ul className="ub-list">{readyRows(r).map((row) => <li key={row.id} className={row.ok ? 'ok' : row.blocker ? 'need' : ''}><strong>{row.ok ? 'Done: ' : row.blocker ? 'Needed: ' : 'Optional: '}{row.title}.</strong> {row.detail}</li>)}</ul>
                <h2>Voice check</h2>
                <p>{voiceCheckLine(r.voice.state)}</p>
                <div className="ub-row">
                  <button type="button" className="ub-btn" disabled={micState === 'testing'} onClick={() => void testMic()}>{micState === 'testing' ? 'Testing…' : 'Test my microphone'}</button>
                  {micState !== 'idle' && <span role="status" aria-live="polite">{micCheckResultText(micState, micProblemText)}</span>}
                </div>
                <p className="ub-note">{DEFERRED_PERMISSIONS_NOTE}</p>
                <p><button type="button" className="ub-btn" disabled={busy} onClick={() => void recheck()}>Check again</button></p>
              </section>
            )}

            {r && step === 'try' && (
              <section aria-label="Try it">
                {!canFinish(r) && <div className="ub-card warn"><strong>This needs a model first.</strong><p>Choose one in the engine step, or use “Set up later” and come back from Settings.</p><button type="button" className="ub-btn" onClick={() => go('engine')}>Go to the engine</button></div>}
                <p><button type="button" className={`ub-btn${task?.kind === 'verified' ? '' : ' primary'}`} disabled={!canFinish(r) || task?.kind === 'running'} onClick={() => void tryIt()}>{task && task.kind !== 'running' ? 'Try it again' : 'Try it'}</button></p>
                {task && <div role="status" aria-live="polite" className={`ub-card${task.kind === 'verified' ? ' good' : ''}`}><strong>{task.text}</strong></div>}
              </section>
            )}
          </div>

          {step === 'pc' ? (
            <div className="ub-nav ub-big">
              <button type="button" className="ub-btn link" disabled={!r || scanning} onClick={next}>I’ll choose myself</button>
              <span className="grow" />
              <button type="button" className="ub-btn primary" disabled={!r || scanning} onClick={setEverythingUp}>Set everything up for me</button>
            </div>
          ) : (
            <div className="ub-nav">
              {idx > 0 && <button type="button" className="ub-btn" onClick={back}>Back</button>}
              <span className="grow" />
              {step !== 'try'
                ? <button type="button" className={`ub-btn${stepSatisfied(step, r) ? ' primary' : ''}`} disabled={!r} onClick={next}>{stepSatisfied(step, r) || !r ? 'Next' : 'Continue without this'}</button>
                : <button type="button" className="ub-btn primary" disabled={!canFinish(r)} onClick={() => void finish()}>Start using Pandesh</button>}
            </div>
          )}
          </>}
        </main>
      )}
      {line && !payoff && act === 'magic' && <p className="ub-line" key={line} aria-hidden="true">“{line}”</p>}
      {payoff && act === 'magic' && <p className="ub-title" aria-hidden="true"><b>{payoff.title}</b><span>{payoff.fact}</span></p>}
      <canvas ref={spellCanvas} className="ub-spells" aria-hidden="true" />

      {act !== 'handover' && (
        <div className="ub-bar" role="group" aria-label="Setup controls">
          {!introOn && <button type="button" onClick={replay}>Replay intro</button>}
          <button type="button" onClick={toggleSound} aria-pressed={!muted}>{muted ? 'Sound off' : 'Sound on'}</button>
          {!systemReduced() && <label>Effects <select value={motion} onChange={(e) => chooseMotion(e.target.value as Motion)}><option value="full">Full</option><option value="light">Lighter</option><option value="still">None</option></select></label>}
          <button type="button" onClick={skip}>Set up later</button>
        </div>
      )}
    </div>
  );
}

/** The beats passed so far, as classes, so the stylesheet reveals each part and a skip or "no effects" shows them all at once. */
function beatClass(beat: Beat): string { return (['word', 'panda', 'speak', 'end'] as const).filter((b) => reached(beat, b)).map((b) => ` b-${b}`).join(''); }
