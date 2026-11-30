// Yozib olingan sessiyani qayta o'ynatish: { events: [{ t, ev }] } faylidan hodisalarni
// vaqt oralig'i bilan handleEvent'ga beradi. Oxirida biroz kutib, boshidan boshlaydi.
import { useOffice } from './store.js';
import { handleEvent } from './live.js';

let token = 0;

export function replayUrl() {
  try {
    return new URLSearchParams(location.search).get('replay') || window.__AO_REPLAY || null;
  } catch {
    return window.__AO_REPLAY || null;
  }
}

// `source` is a URL of a recorded file, or the recording itself ({ title, recordedAt, events }).
// once: play it a single time (Pandesh playback), then call onDone.
export async function startReplay(source, { once = false, onDone } = {}) {
  const my = ++token;
  const S = useOffice.getState;
  S().setConn('connecting');
  let data;
  try {
    data = typeof source === 'string' ? await (await fetch(source)).json() : await source;
  } catch {
    S().setConn('error');
    return;
  }
  const events = data.events ?? data;
  useOffice.setState({ replayInfo: { title: data.title, recordedAt: data.recordedAt, total: events.length, at: 0 } });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  for (let round = 0; my === token && (!once || round < 1); round++) {
    S().setMode('live');
    S().setConn('replay');
    if (data.project) useOffice.setState({ project: data.project });
    await wait(800);
    let prev = 0;
    for (let i = 0; i < events.length && my === token; i++) {
      const { t, ev } = events[i];
      // haqiqiy oraliqlar juda qisqa — agentlar yurib ulgurishi uchun cho'zamiz
      const gap = Math.min(3200, Math.max(450, (t - prev) * 1.6));
      prev = t;
      await wait(gap);
      if (my !== token) return;
      handleEvent(ev);
      useOffice.setState({ replayInfo: { ...S().replayInfo, at: i + 1 } });
    }
    if (!once) await wait(9000);
  }
  if (once && my === token) onDone?.();
}

export function stopReplay() {
  token++;
  useOffice.setState({ replayInfo: null });
}
