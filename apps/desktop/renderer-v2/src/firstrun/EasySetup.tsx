import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from '../bridge';
import { firstTaskGoal, judgeFirstTask, starterQuery, type ConnectResult, type DownloadStatus, type FirstTaskView, type SetupReadiness, type StarterModel } from '../firstRunModel';
import { TugPanda } from './SetupPanda';
import { allDone, clock, lasting, newTelemetry, onAction, onEvent, overall, type TaskEvent, type Telemetry } from './setupTelemetry';
import { engineRoute, OLLAMA_DOWNLOAD_URL, type Motion, type InstallCard, type InstallReply, type InstallStatus, type MilestoneId } from './unboxingModel';
import {
  isNoteCard,
  THEN_NOTE, consentFor, failureOf, needsOf, nextAction, parseConsent, planOf, progressText,
  type EasyConsent, type EasyFailure, type EasyPlan, type EasyWorld, type Needs,
} from './easyPlan';

const CONSENT_KEY = 'pandesh.setup.easy';
export function readConsent(): EasyConsent | null { try { return parseConsent(localStorage.getItem(CONSENT_KEY), Date.now()); } catch { return null; } }
export function clearConsent(): void { try { localStorage.removeItem(CONSENT_KEY); } catch { /* private mode */ } }
const writeConsent = (c: EasyConsent) => { try { localStorage.setItem(CONSENT_KEY, JSON.stringify(c)); } catch { /* private mode: it just will not resume */ } };

export type EasyPhase = 'off' | 'planning' | 'plan' | 'running' | 'failed' | 'stopped' | 'done';
/** How often it looks while something runs, and how long a wait with no progress of its own may last. */
const TICK_MS = 1500;
const WAIT_TICKS = 40;
const TASK_TICKS = 200;
/** The same action over and over means something is not moving: stop and say so. */
const MAX_TRIES = 3;

export interface EasyHost {
  look: () => Promise<SetupReadiness | null>;
  setInstall: (s: InstallStatus) => void;
  setDownload: (s: DownloadStatus) => void;
  setTask: (t: FirstTaskView | null) => void;
  cast: (id: MilestoneId) => void;
  settle: () => void;
  trouble: () => void;
}

interface Offer { needs: Needs; card: InstallCard | null; plan: EasyPlan; newFolder: boolean }

/** Carries out easyPlan.ts's decisions, one action per look, under the one yes it was given. */
export function useEasySetup(host: EasyHost) {
  const h = useRef(host); h.current = host;
  const [phase, setPhase] = useState<EasyPhase>(() => (readConsent() ? 'running' : 'off'));
  const [offer, setOffer] = useState<Offer | null>(null);
  const [failure, setFailure] = useState<EasyFailure | null>(null);
  const [status, setStatus] = useState('');
  const [percent, setPercent] = useState<number | null>(null);
  const [stopped, setStopped] = useState('');
  const consent = useRef<EasyConsent | null>(null);
  const generation = useRef(0);
  /** The person's yes to the note's card, given on this screen; and the card already answered, so it is never answered twice. */
  const noteOk = useRef(false); const answered = useRef<string | null>(null);
  const starters = useRef<StarterModel[] | null>(null);
  const [live, setLive] = useState<Telemetry | null>(null);
  const tell = (f: (t: Telemetry) => Telemetry) => setLive((t) => (t ? f(t) : t));
  // The test note is a real task: its own events say what it does, as it does it.
  useEffect(() => api.onEvent((e) => { const id = consent.current?.attemptId ?? null; if (id && e.attemptId === id) tell((t) => onEvent(t, e as TaskEvent, id, Date.now())); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (patch: Partial<EasyConsent>) => { if (consent.current) { consent.current = { ...consent.current, ...patch }; writeConsent(consent.current); } };

  const fail = (f: EasyFailure) => { generation.current += 1; setFailure(f); setPhase('failed'); h.current.settle(); h.current.trouble(); };

  /** Everything the next decision rests on, read fresh. Null when this PC could not be looked at. */
  const gather = async (): Promise<EasyWorld | null> => {
    const r = await h.current.look();
    if (!r) return null;
    const install = await api.setupCall('/v1/setup/install', 'GET') as InstallStatus;
    const download = await api.setupCall('/v1/setup/download', 'GET') as DownloadStatus;
    h.current.setInstall(install); h.current.setDownload(download);
    if (!starters.current?.length) starters.current = (await api.setupCall(starterQuery(r), 'GET') as { models: StarterModel[] }).models;
    const up = r.engines.some((e) => e.id === 'ollama' && e.reachable);
    // Not asked while an install runs or has just finished: the answer is not used then, and asking takes seconds.
    const installedNotOpen = !up && !r.usableModels.length && install.state !== 'running' && install.state !== 'done' && engineRoute((await api.setupDiagnosis()).findings) === 'start_it';
    return { r, install, download, starters: starters.current ?? [], installedNotOpen, online: navigator.onLine !== false };
  };

  /** Looks, then shows the one plan. Runs nothing: asking Core for the install card only describes it. */
  const plan = useCallback(async () => {
    const mine = ++generation.current;
    clearConsent(); consent.current = null; setFailure(null); setOffer(null); setLive(null); setPhase('planning'); starters.current = null;
    try {
      const w = await gather();
      if (mine !== generation.current) return;
      if (!w) return fail(failureOf('probe'));
      const needs = needsOf(w);
      if (needs.blocked) return fail(failureOf(needs.blocked, null, needs.needBytes));
      let card: InstallCard | null = null;
      if (needs.program && w.install?.state === 'running') card = w.install.card;
      else if (needs.program) {
        if (w.installedNotOpen) return fail(failureOf('not_open'));
        const reply = await api.setupCall('/v1/setup/install', 'POST', { engine: 'ollama' }) as InstallReply;
        if (mine !== generation.current) return;
        h.current.setInstall(reply.status);
        if (!reply.ok || !reply.status.card) return fail(failureOf(reply.installed ? 'not_open' : reply.status.cause === 'no_winget' ? 'no_winget' : 'other', reply.reason ?? null));
        card = reply.status.card;
      }
      setOffer({ needs, card, plan: planOf(needs, card, w.r), newFolder: w.r.workspace.suggestedExists === false }); setPhase('plan');
    } catch (err) { if (mine === generation.current) fail(failureOf('other', errorText(err))); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback(async () => {
    const mine = ++generation.current;
    const stale = () => mine !== generation.current;
    consent.current = consent.current ?? readConsent();
    if (!consent.current) return plan();
    setFailure(null); setPhase('running');
    { const c = consent.current; setLive((t) => t ?? newTelemetry(c, Date.now())); }
    const tries: Record<string, number> = {};
    let waited = 0; let polled = 0;
    try {
      for (;;) {
        const w = await gather();
        if (stale()) return;
        if (!w) return fail(failureOf('probe'));
        const c = consent.current;
        if (!c) return;
        const a = nextAction(w, c);
        setStatus(progressText(a, w.download)); tell((t) => onAction(t, a, w, Date.now()));
        setPercent(a.kind === 'wait' && a.what === 'download' ? w.download?.percent ?? 0 : null);
        if (a.kind !== 'wait') waited = 0;
        if (a.kind === 'connect' || a.kind === 'decide' || a.kind === 'download' || a.kind === 'select' || a.kind === 'folder') {
          tries[a.kind] = (tries[a.kind] ?? 0) + 1;
          if (tries[a.kind] > MAX_TRIES) return fail(failureOf('other', `Tried ${a.kind} ${MAX_TRIES} times.`));
        }
        switch (a.kind) {
          case 'ask_again': return plan();
          case 'fail': return fail(a.failure);
          case 'connect': {
            h.current.cast('engine');
            const res = await api.setupCall('/v1/setup/engines', 'POST', { id: a.engine.id, baseUrl: a.engine.baseUrl, label: a.engine.label, ...(a.engine.kind ? { kind: a.engine.kind } : {}) }) as ConnectResult;
            if (stale()) return;
            if (!res.connected) return fail(failureOf('reconnect', res.reason ?? null));
            if (res.restartNeeded) return fail(failureOf('restart'));
            break;
          }
          case 'decide': {
            save({ decided: true }); h.current.cast('engine');
            const reply = await api.setupCall('/v1/setup/install/decide', 'POST', { id: a.cardId, approved: true }) as InstallReply;
            if (stale()) return;
            h.current.setInstall(reply.status);
            if (!reply.ok && reply.status.state !== 'failed') return plan();
            break;
          }
          case 'download': {
            h.current.cast('model');
            const res = await api.setupCall('/v1/setup/download', 'POST', { model: a.model, approved: true }) as { started: boolean; reason?: string; status: DownloadStatus };
            if (stale()) return;
            save({ downloadStarted: true }); h.current.setDownload(res.status);
            if (!res.started && res.status.state !== 'failed' && res.status.state !== 'running') return fail(failureOf('download', res.reason ?? null));
            break;
          }
          case 'select':
            if (!c.downloadStarted) h.current.cast('model');
            await api.selectModel(a.ref);
            break;
          case 'folder': {
            h.current.cast('workspace');
            const folder = await api.createDefaultWorkspaceFolder();
            await api.useWorkspace(folder, { read: true, write: true }, 'picker');
            break;
          }
          case 'first_task': {
            if (!c.attemptId) {
              h.current.cast('first_task'); h.current.setTask({ kind: 'running', text: 'Sending the request…' });
              const sent = await api.submitTask(firstTaskGoal(new Date().toISOString().slice(0, 10)));
              save({ attemptId: sent.attemptId });
              break;
            }
            const j = await api.getAttemptJudgement(c.attemptId);
            if (stale()) return;
            const view = judgeFirstTask(j);
            h.current.setTask(view);
            if (view.kind === 'verified') { save({ attemptId: 'done' }); break; }
            if (view.kind === 'waiting_approval') {
              const card = (await api.getSnapshot())?.pendingApproval ?? null;
              if (stale()) return;
              if (card && answered.current !== card.approvalId) {
                if (!isNoteCard(card, w.r.workspace.folder)) return fail(failureOf('approval', view.text));
                if (!c.newFolder && !noteOk.current) return fail(failureOf('note_ok', card.detail));
                noteOk.current = false; answered.current = card.approvalId;
                await api.resolveApproval(card.approvalId, 'approved');
              }
              h.current.setTask({ kind: 'running', text: 'Working on it…' });
            }
            polled += 1;
            if (view.kind === 'not_verified' && (j.outcome || ['completed', 'failed', 'cancelled', 'blocked'].includes(j.status))) return fail(failureOf('task', view.text));
            if (polled >= TASK_TICKS) return fail(failureOf('task', 'It did not finish in time.'));
            break;
          }
          case 'done':
            h.current.setTask({ kind: 'verified', text: 'Done and checked. Pandesh created the note and verified it.' });
            tell((t) => allDone(t, Date.now())); h.current.settle();
            await new Promise((res) => setTimeout(res, 1200)); // he pulls the bar over the line first
            if (stale()) return;
            setPhase('done');
            return;
          case 'wait':
            if (a.what === 'program' || a.what === 'brain') {
              waited += 1;
              if (waited > WAIT_TICKS) return fail(failureOf(a.what === 'program' ? 'not_open' : 'other'));
            }
            break;
        }
        h.current.settle();
        await new Promise((res) => setTimeout(res, TICK_MS));
        if (stale()) return;
      }
    } catch (err) { if (!stale()) fail(failureOf(consent.current?.attemptId ? 'task' : 'other', errorText(err))); }
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps

  // Closed and reopened part-way: carry on under the same yes, from what Core says is true now.
  useEffect(() => { if (readConsent()) void run(); return () => { generation.current += 1; }; }, [run]);

  /** The one yes: exactly the plan on screen. */
  const accept = () => {
    if (!offer) return;
    consent.current = consentFor(offer.needs, offer.card, Date.now(), offer.newFolder); writeConsent(consent.current);
    void run();
  };
  const decline = () => {
    generation.current += 1;
    const card = offer?.card;
    if (card) void api.setupCall('/v1/setup/install/decide', 'POST', { id: card.id, approved: false }).catch(() => undefined);
    clearConsent(); consent.current = null; setStopped('Nothing was installed or downloaded.'); setPhase('stopped');
  };
  const stop = () => {
    generation.current += 1;
    clearConsent(); consent.current = null; h.current.settle(); h.current.setTask(null);
    for (const [at, set] of [['/v1/setup/install', h.current.setInstall], ['/v1/setup/download', h.current.setDownload]] as const) {
      void api.setupCall(at, 'GET').then(async (x) => {
        if ((x as { state: string }).state === 'running') (set as (s: unknown) => void)(await api.setupCall(`${at}/cancel`, 'POST'));
      }).catch(() => undefined);
    }
    setStopped('Stopped. I will not do anything else until you ask.'); setPhase('stopped');
  };
  /** The button under a failure. */
  const recover = (finish: () => void) => {
    if (!failure) return;
    if (failure.next === 'finish') return finish();
    if (failure.next === 'website') { void api.openExternalUrl(OLLAMA_DOWNLOAD_URL).catch(() => undefined); return; }
    if (failure.next === 'replan') { void plan(); return; }
    if (failure.id === 'note_ok') noteOk.current = true;
    consent.current = consent.current ?? readConsent();
    // Pressing it is the person asking again for the same thing: the same download may start once more, the note be written again.
    save({ downloadStarted: false, ...(failure.id === 'task' ? { attemptId: null } : {}) });
    void run();
  };
  const leave = () => { generation.current += 1; setPhase('off'); };

  return { phase, offer, failure, status, percent, stopped, live, plan, accept, decline, stop, recover, leave };
}

/** Everything the setup did so far, with the time: for the curious, and for a failure someone has to explain. */
function SetupLog({ t }: { t: Telemetry }) {
  return <details className="ub-more ub-log"><summary>Show everything I did</summary><ol aria-label="Setup log">{t.log.map((l, i) => <li key={i}><time>{clock(l.at)}</time> {l.text}</li>)}</ol></details>;
}

/** The steps with their times, the exact thing being done now, and how far the whole setup is. */
function SetupLive({ t, download, motion }: { t: Telemetry; download: number | null; motion: Motion }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const i = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(i); }, []);
  const percent = overall(t); const done = t.steps.filter((s) => s.state === 'done').length;
  return (
    <>
      <div className="ub-total"><div className="ub-pull"><progress max={100} value={percent} aria-label="Setup progress" /><TugPanda percent={percent} motion={motion} /></div><span>{percent}%</span></div>
      <p className="ub-count">Step {Math.min(done + 1, t.steps.length)} of {t.steps.length} · {lasting(now - t.startedAt)} so far</p>
      <ol className="ub-live" aria-label="Setup steps">
        {t.steps.map((s) => (
          <li key={s.id} data-state={s.state}>
            <i aria-hidden="true" /><span>{s.label}<em>{s.state === 'done' ? ' (done)' : s.state === 'now' ? ' (now)' : ' (not yet)'}</em></span>
            <time>{s.startedAt !== null && lasting((s.endedAt ?? now) - s.startedAt)}</time>
            {s.state === 'now' && s.now && <small>{s.now}</small>}
            {s.state === 'now' && s.id === 'brain' && download !== null && <progress max={100} value={download} aria-label="Download progress" />}
          </li>
        ))}
      </ol>
      <SetupLog t={t} />
    </>
  );
}

const TITLES: Record<Exclude<EasyPhase, 'off'>, string> = {
  planning: 'One moment…', plan: 'Here is my plan', running: 'Setting everything up', failed: 'One thing to sort out', stopped: 'Stopped here', done: 'Everything is ready',
};

export function EasyView({ easy, heading, motion, onChoose, onFinish }: { easy: ReturnType<typeof useEasySetup>; motion: Motion; heading: React.Ref<HTMLHeadingElement>; onChoose: () => void; onFinish: () => void }) {
  const { phase, offer, failure, status, percent, stopped, live } = easy;
  if (phase === 'off') return null;
  const nothing = offer ? offer.plan.todo.length === 0 : false;
  const choose = <button type="button" className="ub-btn link" onClick={onChoose}>I’ll choose myself</button>;
  return (
    <>
      <div className="ub-body ub-easy" key={phase}>
        <h1 id="firstrun-title" ref={heading} tabIndex={-1}>{TITLES[phase]}</h1>

        {phase === 'planning' && <p role="status">Working out what is missing…</p>}

        {phase === 'plan' && offer && (
          <section aria-label="Your plan">
            {nothing ? <p className="ub-lead">Everything I need is already on this PC.</p> : <><p className="ub-lead">This is all I will do:</p><ul className="ub-list ub-todo" aria-label="I will">{offer.plan.todo.map((t) => <li key={t.id}>{t.text}</li>)}</ul></>}
            <p>{THEN_NOTE}</p>
            {offer.plan.have.length > 0 && <><h2>Already here</h2><ul className="ub-list" aria-label="Already here">{offer.plan.have.map((t) => <li key={t} className="ok">{t}</li>)}</ul></>}
            {offer.plan.space && <p>{offer.plan.space}</p>}
            {offer.plan.licence && <p>{offer.plan.licence}</p>}
            <p className="ub-note">Nothing else changes. Cloud, phone, microphone and computer control stay off.</p>
            {offer.plan.details.length > 0 && (
              <details className="ub-more"><summary>Show the details</summary>
                <dl>{offer.plan.details.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd><code>{v}</code></dd></React.Fragment>)}</dl>
              </details>
            )}
          </section>
        )}

        {phase === 'running' && (
          <div className="ub-card">
            <p role="status" aria-live="polite">{status || 'Starting…'}</p>
            {live ? <SetupLive t={live} download={percent} motion={motion} /> : <div className="ub-flow" aria-hidden="true"><i /></div>}
            <p>You can leave this open. If you close it, I carry on from here next time.</p>
          </div>
        )}

        {phase === 'failed' && failure && (
          <>
            <div role="alert" className="ub-card warn"><p>{failure.sentence}</p></div>
            {live && <SetupLog t={live} />}
            {failure.detail && <details className="ub-more"><summary>Show the details</summary><p>{failure.detail}</p></details>}
          </>
        )}

        {phase === 'stopped' && <p role="status">{stopped}</p>}
        {phase === 'done' && <p role="status">I wrote a short note in your Pandesh folder and checked it. Now just tell me what you need.</p>}
      </div>

      <div className="ub-nav ub-big">
        {phase === 'planning' && <><button type="button" className="ub-btn" onClick={easy.stop}>Stop</button><span className="grow" /></>}
        {phase === 'plan' && <>{choose}<span className="grow" /><button type="button" className="ub-btn" onClick={easy.decline}>Not now</button><button type="button" className="ub-btn primary" onClick={easy.accept}>Yes, do it</button></>}
        {phase === 'running' && <><span className="grow" /><button type="button" className="ub-btn" onClick={easy.stop}>Stop</button></>}
        {phase === 'failed' && failure && (
          <>
            {choose}
            {failure.next === 'website' && <button type="button" className="ub-btn link" onClick={() => void easy.plan()}>I did that, check again</button>}
            {failure.id === 'task' && <button type="button" className="ub-btn link" onClick={onFinish}>Open the chat anyway</button>}
            <span className="grow" />
            <button type="button" className="ub-btn" onClick={easy.stop}>Stop</button>
            <button type="button" className="ub-btn primary" onClick={() => easy.recover(onFinish)}>{failure.button}</button>
          </>
        )}
        {phase === 'stopped' && <>{choose}<span className="grow" /><button type="button" className="ub-btn primary" onClick={() => void easy.plan()}>Set everything up for me</button></>}
        {phase === 'done' && <><span className="grow" /><button type="button" className="ub-btn primary" onClick={onFinish}>Start using Pandesh</button></>}
      </div>
    </>
  );
}
