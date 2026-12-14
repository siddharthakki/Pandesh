import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './bridge';
import { useDialogFocus } from './dialogFocus';
import {
  PRIVACY_POINTS, SETUP_HELP_URL, STEPS, canFinish, engineSummaries, hardwareLines, modelOffers, nextStep, noEngineHelp, prevStep,
  readyRows, speedNote, verdictText, type SetupReadiness, type StepId,
} from './firstRunModel';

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
            <p><button type="button" className="btn" disabled={busy} onClick={() => void recheck()}>Check again</button></p>
          </section>
        )}

        <div className="settings-row" style={{ marginTop: 16 }}>
          {idx > 0 && <button type="button" className="btn" onClick={() => setStep(prevStep(step))}>Back</button>}
          <span className="grow" />
          <button type="button" className="btn link" onClick={skip}>Skip for now</button>
          {step !== 'ready'
            ? <button type="button" className="btn primary" disabled={!r} onClick={() => setStep(nextStep(step))}>Next</button>
            : <button type="button" className="btn primary" disabled={!canFinish(r)} onClick={() => void finish()}>Start using Pandesh</button>}
        </div>
      </div>
    </div>
  );
}
