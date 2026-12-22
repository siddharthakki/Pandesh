import React, { useEffect, useRef, useState } from 'react';
import { api, errorText, type AppMetadata, type Snapshot, type UpdateStatus } from './bridge';
import { coreStateLine } from './chatModel';
import { useComposerControls } from './ComposerControls';
import { FullAccessSetting } from './FullAccess';
import { SystemPanel } from './SystemPanel';
import { AUTO_MODEL, PERMISSION_LABELS, cloudAvailability, cloudChoices, localEngineName, modelLabel } from './composerModel';
import {
  CLOUD_BOUNDARY_NOTE, SETTINGS_SECTIONS, capabilityWords, cloudSelectionLabel, updateStatusText, usingCloud, voiceSummary, kokoroVoiceLabel, type SettingsSection, type Tone,
} from './settingsModel';

const TONE: Record<Tone, string> = { ok: 'var(--verified-ink)', warn: 'var(--attention-ink)', danger: 'var(--danger-ink)', plain: 'var(--muted)' };
type Notice = { text: string; error?: boolean } | null;
type GoTarget = 'connections' | 'tools' | 'software';

interface Props {
  snapshot: Snapshot | null;
  refresh: () => void;
  narrow: boolean;
  initialSection?: SettingsSection;
  theme: string;
  setTheme: (t: 'system' | 'light' | 'dark') => void;
  labels: boolean;
  setLabels: (on: boolean) => void;
  onGo: (view: GoTarget) => void;
  /** The shell's Settings tabs choose the section (through initialSection), so the section list is not drawn a second time. */
  hideNav?: boolean;
  /** Opens the first-run wizard again ("Set up Pandesh again"). */
  onOpenSetup?: () => void;
}

/**
 * Settings: the places a person changes how Pandesh behaves, behind one System entry. Every control calls an existing
 * host function (selectModel, setPermissionMode, getDiagnosticsReport, startUpdate, ...) and shows what the host
 * reports afterwards. Secrets are not handled here: provider keys and Google sign-in stay in Connections, which keeps
 * them in write-only password fields backed by encrypted storage.
 */
export function Settings({ snapshot, refresh, narrow, initialSection, theme, setTheme, labels, setLabels, onGo, hideNav, onOpenSetup }: Props) {
  const [section, setSection] = useState<SettingsSection>(initialSection ?? 'models');
  useEffect(() => { if (initialSection) setSection(initialSection); }, [initialSection]);
  const [notice, setNotice] = useState<Notice>(null);
  const controls = useComposerControls({ snapshot, refresh, onNotice: setNotice, disabled: !snapshot || snapshot.coreState !== 'connected' });

  const nav = (
    <nav className="settings-nav" aria-label="Settings sections">
      {SETTINGS_SECTIONS.map((s) => (
        <button key={s.id} type="button" className="menu-item" aria-current={section === s.id ? 'page' : undefined} onClick={() => { setSection(s.id); setNotice(null); }}>
          <span>{s.label}</span>{!narrow && <span className="sub">{s.hint}</span>}
        </button>
      ))}
    </nav>
  );

  return (
    <>
      {!hideNav && <div className="topbar"><span className="title" style={{ color: 'var(--ink)', fontWeight: 600 }}>Settings</span></div>}
      <div className={`settings${narrow ? ' narrow' : ''}`} data-section={section}>
        {!hideNav && nav}
        <div className="settings-body">
          {notice && <div className={`notice${notice.error ? ' error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</div>}
          {section === 'models' && onOpenSetup && (
            <section className="card" aria-label="Set up Pandesh">
              <span className="title" style={{ fontSize: 16 }}>Set up Pandesh</span>
              <p className="settings-note">Look at this PC, find a model engine, choose a model and a workspace folder.</p>
              <div className="settings-row"><button type="button" className="btn" onClick={onOpenSetup}>Set up Pandesh again</button></div>
            </section>
          )}
          {section === 'models' && <ModelsSection snapshot={snapshot} refresh={refresh} modelControl={controls.modelControl} cloudConfirm={controls.cloudConfirm} chooseModel={controls.chooseModel} pendingCloud={controls.pendingCloud} setNotice={setNotice} onGo={onGo} />}
          {section === 'permissions' && (
            <section className="card" aria-label="Permissions">
              <span className="title" style={{ fontSize: 16 }}>What Pandesh may do without asking</span>
              <p className="settings-note">This applies to the conversation you are in (or the next one you start). Core enforces it; nothing here weakens an approval.</p>
              <FullAccessSetting full={controls.fullAccess} />
              <div className="settings-row">{controls.modeControl}</div>
              <ul className="settings-modes">
                <li><strong>{PERMISSION_LABELS.ask}.</strong> Pandesh asks before it changes files, runs commands or goes online.</li>
                <li><strong>{PERMISSION_LABELS.auto}.</strong> Only the things you tick, for 1, 8 or 24 hours, in the chosen folder. Email, purchases, installs, git push and anything destructive still ask.</li>
                <li><strong>{PERMISSION_LABELS.plan}.</strong> Pandesh researches and plans. Nothing is created, changed, sent or run.</li>
              </ul>
              {controls.panel}
              <OperatorKeys />
              <FolderGrants grants={snapshot?.permission?.folderGrants ?? []} refresh={refresh} setNotice={setNotice} />
              <ScopedGrants autoFolders={snapshot?.permission?.autoFolders ?? []} readPc={Boolean(snapshot?.permission?.readPc)} refresh={refresh} setNotice={setNotice} />
            </section>
          )}
          {section === 'voice' && <VoiceSection snapshot={snapshot} refresh={refresh} setNotice={setNotice} />}
          {section === 'diagnostics' && <DiagnosticsSection snapshot={snapshot} refresh={refresh} setNotice={setNotice} onGo={onGo} />}
          {section === 'updates' && <UpdatesSection />}
          {section === 'appearance' && (
            <section className="card" aria-label="Appearance">
              <span className="title" style={{ fontSize: 16 }}>Appearance</span>
              <fieldset className="settings-fieldset">
                <legend>Theme</legend>
                {(['system', 'light', 'dark'] as const).map((t) => (
                  <label key={t}><input type="radio" name="v2-theme" checked={theme === t} onChange={() => setTheme(t)} /> {t === 'system' ? 'Follow Windows' : t === 'light' ? 'Light' : 'Dark'}</label>
                ))}
              </fieldset>
              <label className="settings-check"><input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Show names next to the navigation icons</label>
            </section>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * Build 260: which engine speaks replies (Piper, Pocket TTS, or Voice Studio with a chosen voice, falling back to Piper
 * when it is not answering) and the Jarvis butler persona. The same settings change by voice: "switch your voice to …",
 * "use your normal voice", "turn on Jarvis mode".
 */
function VoiceSection({ snapshot, refresh, setNotice }: { snapshot: Snapshot | null; refresh: () => void; setNotice: (n: Notice) => void }) {
  const v = snapshot?.voiceSettings ?? null;
  const summary = voiceSummary(v);
  const [saving, setSaving] = useState(false);
  const change = async (patch: Parameters<typeof api.setVoiceSettings>[0], done: string) => {
    setSaving(true); setNotice(null);
    try { await api.setVoiceSettings(patch); setNotice({ text: done }); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setSaving(false); refresh(); }
  };
  const act = async (work: () => Promise<unknown>, done: string) => {
    setSaving(true); setNotice(null);
    try { await work(); setNotice({ text: done }); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setSaving(false); refresh(); }
  };
  // Build 291: hear a voice before choosing it. Exactly that engine and voice; if it cannot speak, the reason shows.
  const previewEl = useRef<HTMLAudioElement | null>(null);
  const [previewing, setPreviewing] = useState('');
  const preview = async (engine: NonNullable<typeof v>['engine'], voice?: string) => {
    const key = `${engine}:${voice ?? ''}`;
    previewEl.current?.pause();
    if (previewing === key) { setPreviewing(''); return; }
    setPreviewing(key); setNotice(null);
    try {
      const r = await api.previewVoice({ engine, voice });
      const bytes = Uint8Array.from(atob(r.wavBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
      const el = new Audio(url); previewEl.current = el;
      el.onended = () => { URL.revokeObjectURL(url); setPreviewing((p) => (p === key ? '' : p)); };
      await el.play();
      setNotice({ text: `Preview: ${r.engine}, made in ${(r.synthesizeMs / 1000).toFixed(1)} s.` });
    } catch (err) { setPreviewing(''); setNotice({ text: errorText(err), error: true }); }
  };
  useEffect(() => () => previewEl.current?.pause(), []);
  const svc = v?.voiceStudioService;
  const rate = v?.speechRate ?? 1;
  return (
    <>
      <section className="card" aria-label="Spoken replies">
        <span className="title" style={{ fontSize: 16 }}>Spoken replies</span>
        <dl className="settings-kv">
          <dt>Engine</dt><dd>{summary.engine}</dd>
          <dt>Voice</dt><dd>{summary.voice}</dd>
          <dt>Last reply spoken by</dt><dd>{v?.lastSpokenEngine ?? 'Nothing spoken yet'}</dd>
        </dl>
        <p className="settings-note" role="status" style={{ color: TONE[summary.tone] }}>{summary.status}</p>
        <fieldset className="settings-fieldset" disabled={saving || !v}>
          <legend>Engine</legend>
          {([
            ['kokoro', 'Kokoro (British voices, runs on the processor; recommended)'],
            ['voicestudio', 'Voice Studio (OmniVoice on the graphics card; Kokoro speaks while it starts)'],
            ['piper', 'Piper (American, always available)'],
            ['pocket', 'Pocket TTS (CPU)'],
          ] as const).map(([id, label]) => (
            <label key={id}><input type="radio" name="v2-tts-engine" checked={v?.engine === id} onChange={() => void change({ engine: id }, `Spoken replies now use ${label.split(' (')[0]}.`)} /> {label}</label>
          ))}
        </fieldset>
        {v?.engine === 'kokoro' || v?.kokoroVoices?.length ? (
          <div className="settings-row" aria-label="Kokoro voice">
            <span className="title" style={{ fontSize: 14 }}>Kokoro voice</span>
            {v?.kokoroBlocker ? <p className="settings-note" style={{ color: TONE.warn }}>Kokoro cannot run: {v.kokoroBlocker}</p> : null}
            <ul className="settings-modes">
              {(v?.kokoroVoices ?? []).map((id) => (
                <li key={id}>
                  <label><input type="radio" name="v2-kokoro-voice" disabled={saving || Boolean(v?.kokoroBlocker)} checked={v?.kokoroVoice === id} onChange={() => void change({ kokoroVoice: id, engine: 'kokoro' }, `Kokoro now speaks as ${kokoroVoiceLabel(id)}.`)} /> {kokoroVoiceLabel(id)}</label>{' '}
                  <button type="button" className="btn small" disabled={Boolean(v?.kokoroBlocker)} aria-pressed={previewing === `kokoro:${id}`} onClick={() => void preview('kokoro', id)}>{previewing === `kokoro:${id}` ? 'Stop' : 'Preview'}</button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="settings-row" aria-label="Speaking rate">
          <label className="perm-expiry">Speaking rate{' '}
            <select value={rate} disabled={saving || !v} onChange={(e) => void change({ speechRate: Number(e.target.value) }, `Speaking rate set to ${Math.round(Number(e.target.value) * 100)}%.`)}>
              {[0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15].map((r) => <option key={r} value={r}>{r === 1 ? 'Normal' : `${Math.round(r * 100)}%`}</option>)}
            </select>
          </label>{' '}
          <button type="button" className="btn small" disabled={!v} onClick={() => void preview(v!.engine)}>{previewing === `${v?.engine}:` ? 'Stop' : 'Preview the chosen voice'}</button>
        </div>
        <div className="settings-row" aria-label="Voice Studio service">
          <span className="title" style={{ fontSize: 14 }}>Voice Studio service</span>
          <p className="settings-note">{svc?.registered
            ? `Pandesh may start Voice Studio when speech needs it, and restart it. ${svc.detail}`
            : svc?.home ? `Found at ${svc.home}. Pandesh can start it when speech needs it, after one click.` : 'Voice Studio was not found on this PC. Register it in Software & Services to let Pandesh start it.'}</p>
          {!svc?.registered && svc?.home ? <button type="button" className="btn small" disabled={saving} onClick={() => void act(() => api.setUpVoiceStudio(), 'Pandesh may now start Voice Studio when speech needs it.')}>Let Pandesh start Voice Studio</button> : null}
          {svc?.registered ? <button type="button" className="btn small" disabled={saving} onClick={() => void act(() => api.restartVoiceStudio(), 'Voice Studio restarted.')}>Restart Voice Studio</button> : null}
        </div>
        <p className="settings-note">You can also say “switch your voice to Lewis” (or George, Daniel, Fable), “switch your voice to &lt;Voice Studio voice&gt;”, “restart Voice Studio”, or “use your normal voice”. When the chosen voice cannot speak, another one does and Pandesh says so. Voice Studio’s default OmniVoice weights are licensed for non-commercial use only.</p>
      </section>
      <section className="card" aria-label="Persona">
        <span className="title" style={{ fontSize: 16 }}>Jarvis butler</span>
        <p className="settings-note">A dry, polite butler who calls you “sir”. It changes tone only: facts, numbers and results stay exact. Also “turn on Jarvis mode” / “turn off Jarvis mode”.</p>
        <label className="settings-check"><input type="checkbox" disabled={saving || !v} checked={v?.persona === 'butler'} onChange={(e) => void change({ persona: e.target.checked ? 'butler' : 'standard' }, e.target.checked ? 'Jarvis mode is on.' : 'Jarvis mode is off.')} /> Reply as the Jarvis butler</label>
      </section>
    </>
  );
}

/** Build 262: "Search this PC" (read-only, everywhere except system folders) and the folders set to Auto, each with its switch. */
function ScopedGrants({ autoFolders, readPc, refresh, setNotice }: { autoFolders: Array<{ id: string; folder: string }>; readPc: boolean; refresh: () => void; setNotice: (n: Notice) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setNotice(null);
    try { await work(); setNotice({ text: done }); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setBusy(false); refresh(); }
  };
  return (
    <>
      <div className="settings-row" aria-label="Search this PC">
        <label className="settings-check">
          <input type="checkbox" disabled={busy} checked={readPc} onChange={(e) => void run(() => api.setReadPc(e.target.checked), e.target.checked ? 'Pandesh may now search and read files anywhere on this PC (not Windows, programs, app data or other people\'s folders) without asking.' : 'Pandesh asks again before searching a folder.')} />
          {' '}Search this PC without asking (read only: Windows, program, app-data and other people&apos;s folders are never included, and nothing is changed)
        </label>
      </div>
      <div className="settings-row" aria-label="Auto folders">
        <span className="title" style={{ fontSize: 14 }}>Auto folders</span>
        {autoFolders.length === 0
          ? <p className="settings-note">None. Open the folder button under the message box and choose “Auto: do anything here without asking”.</p>
          : <ul className="settings-modes">{autoFolders.map((g) => (
              <li key={g.id}><span>{g.folder}</span>{' '}
                <button type="button" className="btn small" disabled={busy} onClick={() => void run(() => api.revokeAuthorization(g.id), `Auto is off for ${g.folder}.`)}>Turn off</button></li>
            ))}</ul>}
      </div>
    </>
  );
}

/** Build 247: folders Pandesh reads without asking ("Always allow reading this folder (90 days)" on a folder card), with Revoke. */
function FolderGrants({ grants, refresh, setNotice }: { grants: Array<{ id: string; folder: string; expiresAt: string }>; refresh: () => void; setNotice: (n: Notice) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const revoke = async (id: string, folder: string) => {
    setBusy(id);
    try { await api.revokeAuthorization(id); setNotice({ text: `Pandesh will ask again before reading ${folder}.` }); }
    catch (err) { setNotice({ text: errorText(err), error: true }); }
    finally { setBusy(null); refresh(); }
  };
  return (
    <div className="settings-row" aria-label="Folders Pandesh may read without asking">
      <span className="title" style={{ fontSize: 14 }}>Folders Pandesh may read without asking</span>
      {grants.length === 0
        ? <p className="settings-note">None. On a folder card, "Always allow reading this folder (90 days)" adds one here. Reading only: nothing is changed, and cloud models never get these.</p>
        : <ul className="settings-modes">{grants.map((g) => (
            <li key={g.id}><span>{g.folder} (until {new Date(g.expiresAt).toLocaleDateString()})</span>{' '}
              <button type="button" className="btn small" disabled={busy === g.id} onClick={() => void revoke(g.id, g.folder)}>Revoke</button></li>
          ))}</ul>}
    </div>
  );
}

function ModelsSection({ snapshot, refresh, modelControl, cloudConfirm, chooseModel, pendingCloud, setNotice, onGo }: { snapshot: Snapshot | null; refresh: () => void; modelControl: React.ReactNode; cloudConfirm: React.ReactNode; chooseModel: (value: string) => void; pendingCloud: string | null; setNotice: (n: Notice) => void; onGo: (v: GoTarget) => void }) {
  const [saving, setSaving] = useState(false);
  const cloud = usingCloud(snapshot);
  const choices = cloudChoices(snapshot);
  const running = Boolean(snapshot?.running);
  const pick = async (value: string) => {
    setSaving(true); setNotice(null);
    try {
      await api.selectModel(value);
      setNotice({ text: value === AUTO_MODEL ? 'Back on this PC: Auto picks a local model for each message.' : 'Selected. The next chat runs entirely on that cloud model.' });
    } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setSaving(false); refresh(); }
  };
  const enabled = (snapshot?.cloud?.providers ?? []).filter((p) => p.enabled && p.configured);
  const availability = cloudAvailability(snapshot);
  const [checking, setChecking] = useState(false);
  const checkNow = async () => {
    setChecking(true); setNotice(null);
    try {
      for (const p of enabled) await api.testProviderKey(p.id);
      setNotice({ text: 'Free model lists checked.' });
    } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setChecking(false); refresh(); }
  };
  return (
    <>
      <section className="card" aria-label="Where answers come from">
        <span className="title" style={{ fontSize: 16 }}>Where answers come from</span>
        <dl className="settings-kv">
          <dt>Provider</dt><dd>{cloud ? 'Free cloud' : `This PC · ${localEngineName(snapshot)}`}</dd>
          <dt>Model</dt><dd>{cloud ? cloudSelectionLabel(snapshot) : modelLabel(snapshot)}</dd>
          <dt>Model server</dt><dd>{cloud ? 'Not used while a cloud model is chosen' : snapshot?.modelServerReachable === false ? 'Not answering' : snapshot?.modelServerReachable ? 'Answering' : 'Unknown'}</dd>
          <dt>Context</dt><dd>{snapshot?.contextEnvelope ? `${Math.round(snapshot.contextEnvelope / 1024)}K tokens` : 'Not reported'}</dd>
        </dl>
        {snapshot?.modelNote && <p className="settings-note">{snapshot.modelNote}</p>}
      </section>

      <section className="card" aria-label="Local model">
        <span className="title" style={{ fontSize: 16 }}>This PC</span>
        <p className="settings-note">Auto lets Pandesh pick an installed model for each message. Pick one to always use it.</p>
        <div className="settings-row">{modelControl}</div>
        {cloud && <div><button type="button" className="btn small" disabled={saving || running} onClick={() => void pick(AUTO_MODEL)}>Stop using the cloud model</button></div>}
      </section>

      <section className="card" aria-label="Free cloud models">
        <span className="title" style={{ fontSize: 16 }}>Free cloud models</span>
        <p className="settings-note">Off until you add a provider key. Nothing is sent to a cloud model until you pick one and confirm. {CLOUD_BOUNDARY_NOTE}</p>
        {availability.length > 0 && (
          <ul className="settings-availability" aria-label="Cloud provider availability">
            {availability.map((a) => <li key={a.id} data-state={a.state}><strong>{a.name}</strong>: {a.text}</li>)}
          </ul>
        )}
        <div className="settings-row">
          {enabled.length > 0 && <button type="button" className="btn small" disabled={checking || saving} onClick={() => void checkNow()}>{checking ? 'Checking…' : 'Check free models now'}</button>}
          <button type="button" className="btn small" onClick={() => onGo('connections')}>Open Connections</button>
        </div>
        {cloudConfirm}
        {choices.length === 0 ? (
          <p className="settings-note" role="status">{enabled.length === 0 ? 'No provider is set up yet.' : 'No verified free model is listed yet.'}</p>
        ) : (
          <fieldset className="settings-fieldset" disabled={saving || running}>
            <legend className="sr-only">Free cloud model</legend>
            {choices.map((c) => (
              <label key={c.value} className="settings-choice">
                <input type="radio" name="v2-cloud-model" checked={(pendingCloud ?? snapshot?.cloud?.selectedModel) === c.value} onChange={() => chooseModel(c.value)} />
                <span><strong>{c.label}</strong> · {c.providerName}<br /><span className="settings-sub">{capabilityWords('Vision', c.vision)} · {capabilityWords('Tools', c.tools)}</span></span>
              </label>
            ))}
          </fieldset>
        )}
        {running && <p className="settings-note">A task is running. Change the model when it ends.</p>}
      </section>
    </>
  );
}

function DiagnosticsSection({ snapshot, refresh, setNotice, onGo }: { snapshot: Snapshot | null; refresh: () => void; setNotice: (n: Notice) => void; onGo: (v: GoTarget) => void }) {
  const [meta, setMeta] = useState<AppMetadata | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.getAppMetadata().then(setMeta).catch(() => setMeta(null)); }, []);
  const load = async () => {
    setBusy(true); setNotice(null);
    try { setReport(await api.getDiagnosticsReport()); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setBusy(false); }
  };
  const saveBundle = async () => {
    setBusy(true); setNotice(null);
    try { const r = await api.saveDiagnostics(); if (r.saved) setNotice({ text: `Diagnostics saved to ${r.path}. Nothing was sent anywhere; look through it before you share it.` }); } catch (err) { setNotice({ text: errorText(err), error: true }); } finally { setBusy(false); }
  };
  const copy = async () => {
    if (!report) return;
    try {
      if (typeof api.copyToClipboard !== 'function') throw new Error('This build cannot copy from the window. Select the text and press Ctrl+C.');
      const r = await api.copyToClipboard(report);
      setNotice(r?.copied ? { text: 'Report copied. It contains no passwords or keys.' } : { text: 'Nothing was copied.', error: true });
    } catch (err) { setNotice({ text: errorText(err), error: true }); }
  };
  const core = snapshot?.coreState ?? 'unknown';
  const coreOk = core === 'connected' || core === 'ready';
  return (
    <>
      <section className="card" aria-label="Health">
        <span className="title" style={{ fontSize: 16 }}>Health</span>
        <dl className="settings-kv">
          <dt>Core</dt><dd style={{ color: coreOk ? 'var(--verified-ink)' : 'var(--danger-ink)' }}>{coreOk ? 'Connected' : coreStateLine(core)}{snapshot?.coreDetail ? ` — ${snapshot.coreDetail}` : ''}</dd>
          <dt>Model server</dt><dd>{snapshot?.modelServerReachable === false ? 'Not answering' : snapshot?.modelServerReachable ? 'Answering' : 'Unknown'}</dd>
          <dt>Build</dt><dd>{meta ? `${meta.productName} ${meta.version}${meta.buildNumber ? ` · build b${meta.buildNumber}` : ''} · ${meta.buildKind}${meta.commit ? ` · ${meta.commit.slice(0, 8)}` : ''}` : 'Not reported'}</dd>
          <dt>Core version</dt><dd>{meta?.coreVersion ?? 'Not reported'}{meta?.coreVersionMismatch ? ' — differs from this window' : ''}</dd>
        </dl>
        {!coreOk && <div><button type="button" className="btn small" onClick={() => void api.retryCoreConnection().then(refresh).catch((err) => setNotice({ text: errorText(err), error: true }))}>Reconnect to Core</button></div>}
      </section>
      {/* Build 263: engines, GPU memory and the last 24 hours live here now, not on Home. */}
      <section className="card" aria-label="Engines and recent turns">
        <span className="title" style={{ fontSize: 16 }}>Engines and recent turns</span>
        <SystemPanel snapshot={snapshot} />
      </section>
      <section className="card" aria-label="Diagnostics report">
        <span className="title" style={{ fontSize: 16 }}>Report</span>
        <p className="settings-note">Build, platform and runtime state in one block you can paste into a bug report. The host leaves out passwords and keys.</p>
        <div className="actions">
          <button type="button" className="btn small" disabled={busy} onClick={() => void load()}>{report ? 'Refresh report' : 'Show report'}</button>
          {report && <button type="button" className="btn small" onClick={() => void copy()}>Copy report</button>}
          <button type="button" className="btn small" disabled={busy} onClick={() => void saveBundle()}>Save diagnostics</button>
          <button type="button" className="btn small" onClick={() => onGo('software')}>Ports and installed tools</button>
        </div>
        {report && <pre className="settings-report" tabIndex={0} aria-label="Diagnostics report text">{report}</pre>}
      </section>
    </>
  );
}

function UpdatesSection() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.getUpdateStatus().then(setStatus).catch(() => setStatus(null));
  useEffect(() => { void load(); }, []);
  const start = async () => {
    setBusy(true); setMsg('Checking the update…');
    try {
      void api.acknowledgeUpdateResult?.();
      const r = await api.startUpdate();
      setMsg(r.message);
    } catch (err) { setMsg(`The update did not start: ${errorText(err)}`); } finally { setBusy(false); void load(); }
  };
  const t = updateStatusText(status);
  return (
    <section className="card" aria-label="Updates">
      <span className="title" style={{ fontSize: 16 }}>Updates</span>
      <p className="settings-note" role="status" style={{ color: TONE[t.tone] }}>{t.text}</p>
      <p className="settings-note">Pandesh does not download updates by itself. Choose an update package (.pdupdate) from your PC. It is checked first, Pandesh finishes safe work, installs it and restarts; if the new build does not start, the old one is restored.</p>
      <div className="actions"><button type="button" className="btn primary small" disabled={busy || !status?.available} onClick={() => void start()}>Choose an update package…</button></div>
      {msg && <p className="settings-note" role="status">{msg}</p>}
    </section>
  );
}

/** The user's global keys that stop or pause Pandesh while it operates the PC; says so when a key could not be registered. Read once, no polling. */
function OperatorKeys(): React.ReactElement | null {
  const [keys, setKeys] = useState<Awaited<ReturnType<typeof api.getOperatorHotkeys>>>(null);
  // An older host (or a test double) may not offer the call: then the block simply shows nothing.
  useEffect(() => { if (typeof api.getOperatorHotkeys !== 'function') return; api.getOperatorHotkeys().then(setKeys).catch(() => undefined); }, []);
  if (!keys) return null;
  const rows = [{ what: 'Stop PC operation', ...keys.stop }, { what: 'Pause / resume PC operation', ...keys.pause }];
  return (
    <div className="settings-row" aria-label="PC operation keys">
      <ul className="settings-modes">
        {rows.map((r) => (
          <li key={r.what}><strong>{r.what}: {r.label}.</strong> {r.registered ? 'Works from any app.' : `Not active: ${r.error ?? 'the key could not be registered'}. Use the tray menu instead.`}</li>
        ))}
      </ul>
    </div>
  );
}
