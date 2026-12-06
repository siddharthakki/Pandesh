/**
 * Pure helpers for the v2 Settings screen: the words it shows for updates and the route, decided in one place so the
 * screen and the tests agree. No IPC and no React here.
 */
import type { ModelSnapshot } from './composerModel';
import type { UpdateStatus } from './bridge';

export type SettingsSection = 'models' | 'voice' | 'permissions' | 'diagnostics' | 'updates' | 'appearance';
export const SETTINGS_SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string; hint: string }> = [
  { id: 'models', label: 'Models', hint: 'Which model answers: this PC or a free cloud model' },
  { id: 'voice', label: 'Voice', hint: 'Which voice speaks replies, and the Jarvis butler persona' },
  { id: 'permissions', label: 'Permissions', hint: 'Ask, Auto or Plan only for this conversation' },
  { id: 'diagnostics', label: 'Diagnostics', hint: 'Core, model server and build, with a report you can copy' },
  { id: 'updates', label: 'Updates', hint: 'Install a Pandesh update package' },
  { id: 'appearance', label: 'Appearance', hint: 'Theme, navigation labels, interface' },
];

export type Tone = 'ok' | 'warn' | 'danger' | 'plain';

/** Plain words for the last update attempt, shown until the person acknowledges it. */
export function updateStatusText(s: Pick<UpdateStatus, 'available' | 'installedRevision' | 'lastResult'> | null): { text: string; tone: Tone } {
  if (!s) return { text: 'Update status is not available yet.', tone: 'plain' };
  if (!s.available) return { text: 'This install cannot update itself yet. Run the latest Pandesh installer once to enable updates.', tone: 'warn' };
  const last = s.lastResult;
  if (last && !last.acknowledged) {
    const why = last.reason ? ` ${last.reason}` : '';
    if (last.status === 'success') return { text: `Updated to build b${last.revision}.`, tone: 'ok' };
    if (last.status === 'rolled_back') return { text: `The update to b${last.attemptedRevision} did not start correctly and was undone. You are on b${last.revision}.${why}`, tone: 'warn' };
    if (last.status === 'aborted') return { text: `Update not applied: ${last.reason || 'nothing was changed.'}`, tone: 'warn' };
    return { text: `The update failed and could not be undone automatically. Run the Pandesh installer to recover.${why}`, tone: 'danger' };
  }
  return { text: `Installed build b${s.installedRevision ?? '?'}.`, tone: 'plain' };
}

/** True when a free cloud model is the selection in use (the whole chat then runs there). */
export function usingCloud(s: ModelSnapshot | null): boolean {
  return Boolean(s?.cloud?.selectedModel);
}

export function cloudSelectionLabel(s: ModelSnapshot | null): string | null {
  const sel = s?.cloud?.selectedModel;
  if (!sel) return null;
  const at = sel.indexOf('::');
  const id = at > 0 ? sel.slice(0, at) : 'cloud';
  const provider = (s?.cloud?.providers ?? []).find((p) => p.id === id);
  return `${sel.slice(at + 2)} (${provider?.displayName ?? id})`;
}

export function capabilityWords(label: string, v: boolean | 'unknown'): string {
  return v === true ? `${label}: yes` : v === false ? `${label}: no` : `${label}: not reported`;
}

/** What a cloud model can and cannot reach (from the host's cloud routing and Core's data boundary). */
export const CLOUD_BOUNDARY_NOTE = "A cloud model runs Pandesh's own assistant only. It never reads your images, files, email, calendar or memory, and earlier local turns stay on this PC. Core refuses the send unless the provider key is set and the model is on the verified free list.";

/** Build 260: the voice section's facts (which engine speaks, which voice, whether Voice Studio answers). */
export interface VoiceSummary { engine: string; voice: string; status: string; tone: Tone }
/** Build 291: "bm_lewis" → "Lewis (British male)"; a blend → "Lewis + George". */
export function kokoroVoiceLabel(id: string): string {
  const one = (v: string) => {
    const [kind, name = v] = v.split(':')[0].split('_');
    const who = name.replace(/^./, (c) => c.toUpperCase());
    const what = { bm: 'British male', bf: 'British female', am: 'American male', af: 'American female' }[kind] ?? '';
    return { who, what };
  };
  const parts = id.split(',').filter(Boolean).map(one);
  if (parts.length > 1) return `${parts.map((p) => p.who).join(' + ')} (blend)`;
  return parts[0] ? `${parts[0].who}${parts[0].what ? ` (${parts[0].what})` : ''}` : id;
}

export function voiceSummary(
  v: {
    engine: 'piper' | 'pocket' | 'voicestudio' | 'kokoro'; voiceStudioVoice: string | null; voiceStudioReachable: boolean | null; voiceStudioUrl: string; lastSpokenEngine: string | null;
    kokoroVoice?: string; kokoroBlocker?: string; voiceStudioService?: { state: string; detail: string; registered: boolean; home: string | null };
  } | null | undefined,
): VoiceSummary {
  if (!v) return { engine: 'Not reported', voice: 'Not reported', status: 'Voice settings are not available yet.', tone: 'plain' };
  if (v.engine === 'kokoro') {
    const voice = kokoroVoiceLabel(v.kokoroVoice ?? 'bm_lewis');
    if (v.kokoroBlocker) return { engine: 'Kokoro (chosen) · Piper speaks for now', voice, status: `Kokoro cannot run: ${v.kokoroBlocker}.`, tone: 'warn' };
    return { engine: 'Kokoro (on the processor)', voice, status: 'Kokoro runs on this PC’s processor, so the graphics card stays free for the language model.', tone: 'ok' };
  }
  if (v.engine === 'voicestudio') {
    const voice = v.voiceStudioVoice ?? 'Default voice (British male)';
    const svc = v.voiceStudioService;
    if (svc?.state === 'starting') return { engine: 'Voice Studio · starting', voice, status: `${svc.detail || 'Starting Voice Studio…'} Kokoro or Piper speaks until it is ready.`, tone: 'plain' };
    if (svc?.state === 'not_registered') return { engine: 'Voice Studio (chosen) · a backup speaks for now', voice, status: svc.detail, tone: 'warn' };
    if (svc?.state === 'failed') return { engine: 'Voice Studio (chosen) · a backup speaks for now', voice, status: svc.detail, tone: 'warn' };
    if (v.voiceStudioReachable === false) {
      return { engine: 'Voice Studio (chosen) · a backup speaks for now', voice, status: `Voice Studio is not answering at ${v.voiceStudioUrl}.${svc?.registered ? ' Pandesh starts it when the next reply needs it.' : ''}`, tone: 'warn' };
    }
    return { engine: 'Voice Studio', voice, status: v.voiceStudioReachable ? `Voice Studio answers at ${v.voiceStudioUrl}.${svc?.registered ? ' Pandesh starts it again if it stops.' : ''}` : 'Checking Voice Studio…', tone: v.voiceStudioReachable ? 'ok' : 'plain' };
  }
  if (v.engine === 'pocket') return { engine: 'Pocket TTS (CPU)', voice: 'Pocket default', status: 'Falls back to Piper when Pocket TTS is not set up.', tone: 'plain' };
  return { engine: 'Piper', voice: 'Piper default', status: 'Piper runs on this PC with no extra service.', tone: 'plain' };
}
