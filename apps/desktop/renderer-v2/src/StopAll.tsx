import React, { useCallback, useEffect, useState } from 'react';
import { api, errorText, type StopStateView } from './bridge';

/**
 * Stop-all (audit B-06). One control that is always on screen: "Stop everything" halts running work and every timed loop in
 * Core and keeps it halted (Core's persisted state) until the owner presses Resume. Core owns the state; this only reads it
 * (every 3 s, and right after each press) and calls the one host route.
 */
export function useStopState(): { state: StopStateView | null; error: string | null; busy: boolean; stop: () => void; resume: () => void } {
  const [state, setState] = useState<StopStateView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => { api.getStopState().then((s) => { setState(s); setError(null); }).catch(() => undefined); }, []);
  useEffect(() => { read(); const t = setInterval(read, 3000); return () => clearInterval(t); }, [read]);
  const press = (call: () => Promise<StopStateView>) => {
    setBusy(true);
    call().then((s) => { setState(s); setError(null); }).catch((e) => setError(errorText(e))).finally(() => setBusy(false));
  };
  return { state, error, busy, stop: () => press(() => api.stopEverything()), resume: () => press(() => api.resumeEverything()) };
}

export function StopAll(): React.ReactElement {
  const { state, error, busy, stop, resume } = useStopState();
  const stopped = state?.active === true;
  return (
    <div className={`stop-all${stopped ? ' stopped' : ''}`} role={stopped ? 'alert' : 'region'} aria-label="Stop everything">
      {stopped ? (
        <>
          <span className="stop-all-text">Stopped: nothing runs until you resume.</span>
          <button type="button" className="btn small" disabled={busy} onClick={resume}>Resume</button>
        </>
      ) : (
        <button type="button" className="btn small stop-all-btn" disabled={busy} onClick={stop} title="Halts running work and every scheduled or background task until you resume">Stop everything</button>
      )}
      {error && <span className="stop-all-error" role="status">{error}</span>}
    </div>
  );
}
