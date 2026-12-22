import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './bridge';
import { useDialogFocus } from './dialogFocus';
import {
  FIRST_TASK_DONE_STATES, engineInstallOffer, findingRows, modelPullSuggestion, type SetupFinding, canDownloadStarter, connectNotice, connectableEngines, downloadActions, downloadText, firstTaskGoal, judgeFirstTask, starterLabel, starterQuery,
  type ConnectResult, type DownloadStatus, type FirstTaskView, type StarterModel,
  PRIVACY_POINTS, SETUP_HELP_URL, STEPS, canFinish, engineSummaries, hardwareLines, modelOffers, nextStep, noEngineHelp, prevStep,
  readyRows, speedNote, verdictText, type SetupReadiness, type StepId,
  DEFERRED_PERMISSIONS_NOTE, micCheckResultText, voiceCheckLine, type MicCheckState,
} from './firstRunModel';
import { micProblem } from './wake';

/**
 * First-run wizard: This PC, Model engine, Workspace and privacy, Ready check. Reads Core's readiness, picks a model
 * through the existing selectModel call and the workspace through the existing folder calls. It installs nothing.
 */
export function FirstRun({ initial, startStep = 'pc', onClose }: { initial: SetupReadiness | null; startStep?: StepId; onClose: (completed: boolean) => void }) {
  const panel = useRef<HTMLDivElement | null>(null);
  const [step, setStep] = useState<StepId>(startStep);
  const [r, setR] = useState<SetupReadiness | null>(initial);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const skip = () => { void api.markSetupComplete(true).catch(() => undefined); onClose(false); };
  useDialogFocus(true, panel, { trap: true, onEscape: skip });

  const recheck = useCallback(async () => {
    setBusy(true);
    try { setR((await api.getSetupReadiness()).readiness); setNotice(null); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setBusy(false); }
  }, []);
  useEffect(() => { if (!initial) void recheck(); }, [initial, recheck]);

  const useModel = async (ref: string) => {
    setBusy(true); setNotice(null);
    try { await api.selectModel(ref); await recheck(); setNotice({ text: 'Model chosen.' }); } catch (err) { setNotice({ text: errorText(err), error: true }); setBusy(false); }
  };
  const useDocumentsFolder = async () => {
    if (!r) return;
    setBusy(true); setNotice(null);
    try {
      const folder = await api.createDefaultWorkspaceFolder();
      await api.useWorkspace(folder, { read: true, write: true }, 'picker');
      await recheck(); setNotice({ text: `Workspace set to ${folder}.` });
    } catch (err) { setNotice({ text: errorText(err), error: true }); setBusy(false); }
  };
  const pickOther = async () => {
    setBusy(true); setNotice(null);
    try {
      const picked = await api.chooseFolder({ title: 'Choose a folder for Pandesh', purpose: 'workspace' });
      if (picked) { await api.useWorkspace(picked.folder, { read: true, write: true }, 'picker'); await recheck(); }
    } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setBusy(false); }
  };
  const finish = async () => { try { await api.markSetupComplete(true); } catch { /* the wizard still closes */ } onClose(true); };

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

  // Phase 2: connect an engine, starter models, first verified task.
  const connect = async (e: { id: string; label: string; baseUrl: string }) => {
    setBusy(true); setNotice(null);
    try { const res = await api.setupCall('/v1/setup/engines', 'POST', { id: e.id, baseUrl: e.baseUrl, label: e.label }) as ConnectResult; setNotice(connectNotice(e.label, res)); await recheck(); } catch (err) { setNotice({ text: errorText(err), error: true }); setBusy(false); }
  };
  // Setup Doctor: what is missing and a safe fix. Read-only; installs stay behind Pandesh's approval card, so the renderer only shows the command.
  const [findings, setFindings] = useState<SetupFinding[]>([]);
  useEffect(() => {
    if (step !== 'engine') return;
    void api.setupDiagnosis().then((d) => setFindings(d.findings)).catch(() => setFindings([]));
  }, [step, r]);
  const copyCommand = async (cmd: string) => {
    try { await api.copyToClipboard?.(cmd); setNotice({ text: 'Copied. Paste it into a terminal, or ask Pandesh in chat to install it and approve the card.' }); } catch (err) { setNotice({ text: errorText(err), error: true }); }
  };
  const [starters, setStarters] = useState<StarterModel[]>([]);
  const [dl, setDl] = useState<DownloadStatus | null>(null);
  useEffect(() => {
    if (step !== 'starter' || !r) return;
    void api.setupCall(starterQuery(r), 'GET').then((x) => setStarters((x as { models: StarterModel[] }).models)).catch(() => setStarters([]));
    void api.setupCall('/v1/setup/download', 'GET').then((x) => setDl(x as DownloadStatus)).catch(() => undefined);
  }, [step, r?.at]);
  useEffect(() => {
    if (step !== 'starter' || dl?.state !== 'running') return;
    const t = setInterval(() => { void api.setupCall('/v1/setup/download', 'GET').then((x) => { const d = x as DownloadStatus; setDl(d); if (d.state === 'done') void recheck(); }).catch(() => undefined); }, 1500);
    return () => clearInterval(t);
  }, [step, dl?.state, recheck]);
  const startDownload = async (model: string) => {
    setNotice(null);
    try { const res = await api.setupCall('/v1/setup/download', 'POST', { model, approved: true }) as { started: boolean; reason?: string; status: DownloadStatus }; setDl(res.status); if (!res.started && res.reason) setNotice({ text: res.reason, error: true }); } catch (err) { setNotice({ text: errorText(err), error: true }); }
  };
  const cancelDownload = async () => { try { setDl(await api.setupCall('/v1/setup/download/cancel', 'POST') as DownloadStatus); } catch (err) { setNotice({ text: errorText(err), error: true }); } };

  const [task, setTask] = useState<FirstTaskView | null>(null);
  const tryIt = async () => {
    setTask({ kind: 'running', text: 'Sending the request…' });
    try {
      const sent = await api.submitTask(firstTaskGoal(new Date().toISOString().slice(0, 10)));
      for (let i = 0; i < 200; i += 1) {
        await new Promise((res) => setTimeout(res, 1500));
        const j = await api.getAttemptJudgement(sent.attemptId);
        const view = judgeFirstTask(j);
        setTask(view);
        if (view.kind !== 'running' || j.outcome || FIRST_TASK_DONE_STATES.includes(j.status)) return;
      }
      setTask({ kind: 'not_verified', text: 'Pandesh did not finish in time, so nothing is marked as checked.' });
    } catch (err) { setTask({ kind: 'not_verified', text: errorText(err) }); }
  };

  const idx = STEPS.findIndex((s) => s.id === step);
  const offers = r ? modelOffers(r) : [];
  const help = r ? noEngineHelp(r) : null;
  return (
    <div className="scrim">
      <div ref={panel} className="card firstrun" role="dialog" aria-modal="true" aria-labelledby="firstrun-title" style={{ maxWidth: 640, width: '92vw', maxHeight: '90vh', overflow: 'auto', margin: 'auto' }}>
        <h1 id="firstrun-title" className="title" style={{ fontSize: 20 }}>Set up Pandesh</h1>
        <p className="muted" aria-live="polite">Step {idx + 1} of {STEPS.length}: {STEPS[idx].label}</p>
        {!r && <p role="status">Looking at your PC…</p>}
        {notice && <p role="status" className={notice.error ? 'error' : 'muted'}>{notice.text}</p>}

        {r && step === 'pc' && (
          <section aria-label="This PC">
            <ul>{hardwareLines(r).map((l) => <li key={l}>{l}</li>)}</ul>
            <p>{speedNote(r)}</p>
          </section>
        )}

        {r && step === 'engine' && (
          <section aria-label="Model engine">
            <p>Pandesh needs a model engine: a small program on this PC that runs the AI model.</p>
            <ul>{engineSummaries(r).map((e) => <li key={e.text}>{e.text}</li>)}</ul>
            {offers.length > 0 && (
              <div role="group" aria-label="Choose a model" className="settings-row">
                {offers.map((o) => (
                  <button key={o.ref} type="button" className="btn primary" disabled={busy} onClick={() => void useModel(o.ref)} title={o.note}>{o.label}</button>
                ))}
              </div>
            )}
            {connectableEngines(r).map((e) => (
              <p key={e.id}><button type="button" className="btn primary" disabled={busy} onClick={() => void connect(e)}>Use this engine: {e.label}</button> <span className="muted">{e.models} model{e.models === 1 ? '' : 's'} found</span></p>
            ))}
            {(() => {
              const offer = engineInstallOffer(findings); const pull = modelPullSuggestion(findings); const rows = findingRows(findings).filter((f) => f.severity !== 'info');
              return (
                <>
                  {offer && (
                    <div role="group" aria-label="Install Ollama">
                      <p><strong>{offer.label}</strong> <span className="muted">The simplest way to run models on this PC.</span></p>
                      <p><code>{offer.command}</code> <button type="button" className="btn" onClick={() => void copyCommand(offer.command)}>Copy</button></p>
                      <p className="muted">Pandesh does not install anything by itself. Run this yourself, or ask Pandesh in chat to install Ollama and approve the card it shows.</p>
                    </div>
                  )}
                  {pull && <p><strong>{pull.label}</strong> <span className="muted">{pull.why}</span><br /><code>{pull.command}</code> <button type="button" className="btn" onClick={() => void copyCommand(pull.command)}>Copy</button></p>}
                  {rows.length > 0 && (
                    <ul aria-label="What Setup Doctor found">
                      {rows.map((f) => <li key={f.id}><strong>{f.what}</strong> <span className="muted">{f.why}</span>{f.fixText && <> Fix: {f.fixText}</>}</li>)}
                    </ul>
                  )}
                </>
              );
            })()}
            {help && (
              <div>
                <p><strong>{help.title}</strong></p>
                {help.options.map((o) => <p key={o.title}><strong>{o.title}.</strong> {o.text}</p>)}
                <p><button type="button" className="btn link" onClick={() => void api.openExternalUrl(SETUP_HELP_URL)}>Open the help page</button></p>
              </div>
            )}
            <p><button type="button" className="btn" disabled={busy} onClick={() => void recheck()}>Check again</button></p>
          </section>
        )}

        {r && step === 'starter' && (
          <section aria-label="Get a starter model">
            {r.usableModels.length > 0 && <p>You already have a model, so this step is optional.</p>}
            <p>A starter model is a download of a few gigabytes. Nothing downloads until you click. The model engine checks the files as they arrive.</p>
            {!canDownloadStarter(r).ok ? <p>{canDownloadStarter(r).why}</p> : (
              <div role="group" aria-label="Starter models" className="settings-row">
                {starters.map((m) => <button key={m.name} type="button" className="btn" disabled={dl?.state === 'running'} title={m.note} onClick={() => void startDownload(m.name)}>{starterLabel(m)}</button>)}
                {starters.length === 0 && <span className="muted">No starter model fits this PC&apos;s memory.</span>}
              </div>
            )}
            {dl && dl.state !== 'idle' && (
              <div role="status" aria-live="polite">
                <p>{downloadText(dl)}</p>
                {dl.state === 'running' && <progress max={100} value={dl.percent ?? 0} aria-label="Download progress" />}
                <div className="settings-row">
                  {downloadActions(dl).cancel && <button type="button" className="btn" onClick={() => void cancelDownload()}>Cancel</button>}
                  {downloadActions(dl).resume && dl.model && <button type="button" className="btn" onClick={() => void startDownload(dl.model as string)}>Continue download</button>}
                </div>
              </div>
            )}
            <p><button type="button" className="btn" disabled={busy} onClick={() => void recheck()}>Check again</button></p>
          </section>
        )}

        {r && step === 'try' && (
          <section aria-label="Try it">
            <p>One real test: Pandesh will create a small note in your workspace folder and check that it exists.</p>
            <p><button type="button" className="btn primary" disabled={!canFinish(r) || task?.kind === 'running'} onClick={() => void tryIt()}>Try it</button></p>
            {task && <p role="status" aria-live="polite"><strong>{task.text}</strong></p>}
          </section>
        )}

        {r && step === 'workspace' && (
          <section aria-label="Workspace and privacy">
            <p>Pandesh keeps the files it makes in one folder. {r.workspace.folder ? <>Now: <span className="mono">{r.workspace.folder}</span></> : 'None is chosen yet.'}</p>
            <div className="settings-row">
              <button type="button" className="btn primary" disabled={busy} onClick={() => void useDocumentsFolder()}>Use Documents\Pandesh</button>
              <button type="button" className="btn" disabled={busy} onClick={() => void pickOther()}>Choose another folder…</button>
            </div>
            <h2 className="title" style={{ fontSize: 16 }}>Your privacy</h2>
            <ul>{PRIVACY_POINTS.map((p) => <li key={p}>{p}</li>)}</ul>
          </section>
        )}

        {r && step === 'ready' && (
          <section aria-label="Ready check">
            <p role="status"><strong>{verdictText(r.verdict)}</strong></p>
            <ul>{readyRows(r).map((row) => (
              <li key={row.id}><strong>{row.ok ? 'Done: ' : row.blocker ? 'Needed: ' : 'Optional: '}{row.title}.</strong> {row.detail}</li>
            ))}</ul>
            <h2 className="title" style={{ fontSize: 16 }}>Voice check</h2>
            <p className="muted">{voiceCheckLine(r.voice.state)}</p>
            <div className="settings-row">
              <button type="button" className="btn" disabled={micState === 'testing'} onClick={() => void testMic()}>
                {micState === 'testing' ? 'Testing…' : 'Test my microphone'}
              </button>
              {micState !== 'idle' && <span role="status" aria-live="polite">{micCheckResultText(micState, micProblemText)}</span>}
            </div>
            <p className="muted">{DEFERRED_PERMISSIONS_NOTE}</p>
            <p><button type="button" className="btn" disabled={busy} onClick={() => void recheck()}>Check again</button></p>
          </section>
        )}

        <div className="settings-row" style={{ marginTop: 16 }}>
          {idx > 0 && <button type="button" className="btn" onClick={() => setStep(prevStep(step))}>Back</button>}
          <span className="grow" />
          <button type="button" className="btn link" onClick={skip}>Skip for now</button>
          {step !== 'try'
            ? <button type="button" className="btn primary" disabled={!r} onClick={() => setStep(nextStep(step))}>Next</button>
            : <button type="button" className="btn primary" disabled={!canFinish(r)} onClick={() => void finish()}>Start using Pandesh</button>}
        </div>
      </div>
    </div>
  );
}
