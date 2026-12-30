/**
 * `get_route`: how long the way between two places takes, on foot, by bike or by car. On a day out the person asked "how do I get there from the
 * museum?", and Pandesh could name the minutes between two bookings but not whether they are enough.
 * Places and ways come from OpenStreetMap (free, no key). Only the names of the two places leave the PC, and nothing while the internet is off.
 */
export type RouteBy = 'walk' | 'bike' | 'car';
const PROFILE: Record<RouteBy, string> = { walk: 'foot', bike: 'bike', car: 'car' };
const GOOGLE: Record<RouteBy, string> = { walk: 'walking', bike: 'bicycling', car: 'driving' };
const IN_WORDS: Record<RouteBy, string> = { walk: 'on foot', bike: 'by bike', car: 'by car' };
const TIMEOUT_MS = 8_000;
/** The free place search allows one question a second. */
const GAP_MS = 1_100;

interface Place { name: string; lat: number; lon: number; weight: number }
export interface RouteDeps { fetchImpl?: typeof fetch; wait?: (ms: number) => Promise<void> }

const oneLine = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const metres = (a: Place, b: Place): number => {
  const rad = Math.PI / 180; const s = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(s));
};

const MIDDLE_OF = /\b(?:the\s+)?(?:(?:city|town|old\s+town)\s+)?(?:cent(?:re|er)|middle)\s+of\b|\b(?:city|town)\s+cent(?:re|er)\b|\b(?:downtown|innenstadt|stadtzentrum|stadtmitte|zentrum\s+von)\b/giu;
const STATION = /\b(?:(?:main|central)\s+)?(?:train|railway|rail)\s+station(?:\s+(?:of|in))?\b|\bbahnhof(?:\s+(?:von|in))?\b/iu;
/** How a place may be written in the map: as given, without the name in front of the address, the name with the town only. */
export function waysToWrite(place: string): string[] {
  const parts = place.split(',').map((p) => p.trim()).filter(Boolean); const last = parts[parts.length - 1];
  // "<town> city centre" was a hotel of that name on another continent: the middle of a town is the town itself for the map.
  const town = place.replace(MIDDLE_OF, ' ').replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/^[\s,]+|[\s,]+$/g, '');
  const out = town.length >= 3 && town !== place ? [town, place] : [place];
  // "<town> train station" is in the map as the station of the town, or only as the town.
  const station = STATION.exec(place); if (station) { const where = place.replace(STATION, ' ').replace(/\s+/g, ' ').replace(/\s+,/g, ',').replace(/^[\s,]+|[\s,]+$/g, ''); if (where.length >= 3) out.push(`${where} railway station`, `${where} station`, where); }
  if (parts.length > 2) out.push(parts.slice(1).join(', '));
  if (parts.length > 2) out.push(`${parts[0]}, ${last}`);
  // "84-92" is a range the map does not know.
  return [...new Set(out.flatMap((w) => (/\d+\s*[-–]\s*\d+/.test(w) ? [w, w.replace(/(\d+)\s*[-–]\s*\d+/, '$1')] : [w])))].slice(0, 6);
}

/** Of the places that carry the names, the two that belong together: "Pier 2" is the one near the tower, not the one in another country. */
export function nearestPair(from: readonly Place[], to: readonly Place[]): [Place, Place] | null {
  let best: [Place, Place] | null = null; let least = Infinity;
  for (const [i, a] of from.entries()) for (const [j, b] of to.entries()) {
    const far = metres(a, b); if (far < 15) continue;
    const cost = Math.max(far, 1_000) * (1 + (i + j) * 0.5); if (cost < least) { least = cost; best = [a, b]; }
  }
  return best;
}

export function lengthInWords(m: number): string { return m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`; }

let lastAsked = 0;
export function routeTool(deps: RouteDeps = {}) {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const json = async (url: string, signal?: AbortSignal): Promise<unknown> => {
    const limit = AbortSignal.timeout(TIMEOUT_MS);
    const res = await (deps.fetchImpl ?? fetch)(url, { signal: signal ? AbortSignal.any([signal, limit]) : limit, headers: { 'user-agent': 'Pandesh desktop assistant', accept: 'application/json' } });
    if (!res.ok) throw new Error(`the map service answered ${res.status}`);
    return res.json();
  };
  const find = async (place: string, signal?: AbortSignal, near?: Place): Promise<Place[]> => {
    const around = near ? `&bounded=1&viewbox=${near.lon - 1.2},${near.lat + 0.9},${near.lon + 1.2},${near.lat - 0.9}` : '';
    for (const written of waysToWrite(place)) {
      const pause = lastAsked + GAP_MS - Date.now(); if (pause > 0) await wait(pause);
      lastAsked = Date.now();
      const rows = await json(`https://nominatim.openstreetmap.org/search?format=json&limit=5${around}&q=${encodeURIComponent(written)}`, signal) as Array<Record<string, unknown>>;
      const found = (Array.isArray(rows) ? rows : []).map((r) => ({ name: oneLine(r.display_name), lat: Number(r.lat), lon: Number(r.lon), weight: Number(r.importance) || 0 })).filter((p) => p.name && Number.isFinite(p.lat) && Number.isFinite(p.lon));
      if (found.length) return found;
    }
    return [];
  };
  const say = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], ...(isError ? { isError: true } : {}) });
  return {
    name: 'get_route',
    label: 'get_route',
    description: 'How far it is between two places and how long it takes on foot, by bike or by car, with the streets and a link that starts navigation. Read-only, free. Use it for "how do I get there", "is there enough time between", "when do we have to leave". Give each place with its address or town ("City Museum, Harbour Street 5, Porto"), from the calendar or the mail when it is a booking. It knows no buses, trains or traffic.',
    parameters: { type: 'object', properties: { from: { type: 'string', description: 'Where the way starts, with street or town.' }, to: { type: 'string', description: 'Where it ends, with street or town.' }, by: { type: 'string', enum: ['walk', 'bike', 'car'], description: 'walk (default), bike or car.' } }, required: ['from', 'to'] },
    execute: async (_id: string, args: { from?: unknown; to?: unknown; by?: unknown }, signal?: AbortSignal) => {
      const from = oneLine(args?.from).slice(0, 200); const to = oneLine(args?.to).slice(0, 200);
      const by: RouteBy = args?.by === 'bike' || args?.by === 'car' ? args.by : 'walk';
      const PLACEHOLDER = /^(?:here|my (?:current )?(?:location|position)|current location|hier)$/i;
      if (from.length < 3 || to.length < 3 || PLACEHOLDER.test(from) || PLACEHOLDER.test(to)) return say('NOT DONE: name both places, each with its street or town. Pandesh does not know where the user stands right now: ask, or take the place of their last calendar event. Without a start, give the link: https://www.google.com/maps/dir/?api=1&destination=<place>', true);
      const link = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(from)}&destination=${encodeURIComponent(to)}&travelmode=${GOOGLE[by]}`;
      const failed = (why: string) => say(`NOT DONE: ${why}. Say that the time of the way is not known, and give this link, which shows it: ${link}`, true);
      try {
        const starts = await find(from, signal); if (!starts.length) return failed(`the map does not know "${from}"; try it with its street and town`);
        const ends = await find(to, signal); if (!ends.length) return failed(`the map does not know "${to}"; try it with its street and town`);
        let pair = nearestPair(starts, ends); if (!pair) return failed('both names lead to the same place on the map');
        // Far apart: a real journey between towns, or a little-known namesake elsewhere. Only the little-known end is looked for once more near the other.
        if (metres(pair[0], pair[1]) > 150_000) {
          const small = (p: Place) => p.weight < 0.3;
          const closer = (small(pair[0]) ? nearestPair(await find(from, signal, pair[1]), [pair[1]]) : null) ?? (small(pair[1]) ? nearestPair([pair[0]], await find(to, signal, pair[0])) : null);
          if (closer) pair = closer;
        }
        const [a, b] = pair;
        if (by === 'walk' && metres(a, b) > 40_000) return failed(`the map puts these places ${lengthInWords(metres(a, b))} apart (${a.name} / ${b.name}); that is no walk, or one of them is the wrong place`);
        const data = await json(`https://routing.openstreetmap.de/routed-${PROFILE[by]}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false&steps=true`, signal) as { routes?: Array<{ distance: number; duration: number; legs?: Array<{ steps?: Array<{ name?: string; distance?: number }> }> }> };
        const route = data?.routes?.[0]; if (!route || !(route.distance >= 0)) return failed('the map service found no way between them');
        const streets: string[] = [];
        for (const s of route.legs?.flatMap((l) => l.steps ?? []) ?? []) { const n = oneLine(s.name); if (n && (s.distance ?? 0) >= Math.min(60, route.distance / 12) && !streets.includes(n)) streets.push(n); }
        return say([
          `${lengthInWords(route.distance)}, about ${Math.max(1, Math.ceil(route.duration / 60))} minutes ${IN_WORDS[by]}${by === 'car' ? ' without traffic' : ''}.`,
          `From: ${a.name}`, `To: ${b.name}`, ...(streets.length ? [`Along: ${streets.slice(0, 8).join(', ')}`] : []),
          `Navigation: ${link}`, 'Source: OpenStreetMap. Check that both places are the ones meant. Leave a few minutes more with children, luggage or a queue at the door.',
        ].join('\n'));
      } catch (err) { return failed(signal?.aborted ? 'stopped' : `the map service could not be reached (${err instanceof Error ? err.message.slice(0, 120) : 'no answer'})`); }
    },
  };
}
