import { describe, expect, it } from 'vitest';
import { nearestPair, routeTool, waysToWrite } from '../runtime/routeTool';

const place = (name: string, lat: number, lon: number) => ({ display_name: name, lat: String(lat), lon: String(lon), importance: 0.3 });
/** The town "Harbour" has a tower and a pier; another country has a "Pier 2" as well, and the map names that one first. */
const MAP: Record<string, unknown[]> = {
  'Star Tower, Harbour': [place('Star Tower, Harbour', 10, 20)],
  'Pier 2': [place('Pier 2, Elsewhere', 50, -70), place('Pier 2, Harbour', 10.005, 20.005)],
};
function net(route: unknown = { routes: [{ distance: 912, duration: 700, legs: [{ steps: [{ name: 'Quay Road', distance: 500 }, { name: '', distance: 200 }, { name: 'Mill Lane', distance: 200 }, { name: 'Alley', distance: 12 }] }] }] }) {
  const asked: string[] = []; const headers: unknown[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    asked.push(url); headers.push(init.headers); const q = new URL(url).searchParams.get('q');
    return { ok: true, json: async () => (q !== null ? MAP[q] ?? [] : route) };
  }) as unknown as typeof fetch;
  const waits: number[] = []; const tool = routeTool({ fetchImpl, wait: async (ms) => { waits.push(ms); } });
  return { asked, headers, waits, run: async (args: Record<string, unknown>) => { const r = await tool.execute('1', args); return { text: r.content[0].text, isError: 'isError' in r }; } };
}

describe('get_route', () => {
  it('says how long the way takes, along which streets, between the two places that belong together', async () => {
    const n = net(); const r = await n.run({ from: 'Star Tower, Harbour', to: 'Pier 2' });
    expect(r.isError).toBe(false); expect(r.text).toMatch(/^910 m, about 12 minutes on foot\./); expect(r.text).toContain('To: Pier 2, Harbour'); expect(r.text).toContain('Along: Quay Road, Mill Lane\n');
    expect(r.text).toContain('https://www.google.com/maps/dir/?api=1&origin=Star%20Tower%2C%20Harbour&destination=Pier%202&travelmode=walking');
    expect(n.asked[n.asked.length - 1]).toContain('routed-foot/route/v1/driving/20,10;20.005,10.005');
    // One question a second to the free place search; nothing of the person in the request.
    expect(n.waits.length).toBeGreaterThan(0); expect(JSON.stringify(n.headers)).not.toMatch(/@|\bC:\\/);
  });
  it('by car it uses the roads for cars, and says that traffic is not in it', async () => {
    const n = net({ routes: [{ distance: 12_400, duration: 1_500, legs: [] }] }); const r = await n.run({ from: 'Star Tower, Harbour', to: 'Pier 2', by: 'car' });
    expect(r.text).toMatch(/^12 km, about 25 minutes by car without traffic\./); expect(n.asked.some((u) => u.includes('routed-car'))).toBe(true);
  });
  it('an unknown place, no start, no answer: no time is made up, the link stays', async () => {
    const n = net(); const r = await n.run({ from: 'Star Tower, Harbour', to: 'Nowhere Inn' }); expect(r.isError).toBe(true); expect(r.text).toMatch(/NOT DONE: the map does not know "Nowhere Inn"/); expect(r.text).toContain('google.com/maps/dir'); expect(r.text).not.toMatch(/\d+ minutes/);
    const before = n.asked.length; expect((await n.run({ from: 'here', to: 'Pier 2' })).text).toMatch(/does not know where the user stands/); expect(n.asked).toHaveLength(before);
    const down = routeTool({ fetchImpl: (async () => { throw new Error('offline'); }) as unknown as typeof fetch, wait: async () => undefined }); expect((await down.execute('1', { from: 'Star Tower', to: 'Pier 2' })).content[0].text).toMatch(/could not be reached/);
    expect((await net({ routes: [] }).run({ from: 'Star Tower, Harbour', to: 'Pier 2' })).text).toMatch(/found no way/);
  });
  it('a little-known namesake far away is looked for again near the other place; a journey between two towns stays one', async () => {
    const big = (name: string, lat: number, lon: number) => ({ ...place(name, lat, lon), importance: 0.7 }); const asked: string[] = [];
    const fetchImpl = (async (url: string) => { asked.push(url); const u = new URL(url); const q = u.searchParams.get('q'); const near = u.searchParams.has('viewbox');
      const rows = q === 'Old Mill' ? (near ? [{ ...place('Old Mill, Harbour', 10.01, 20.01), importance: 0.1 }] : [{ ...place('Old Mill, Elsewhere', 50, -70), importance: 0.1 }]) : q === 'Harbour' ? [big('Harbour', 10, 20)] : q === 'Farport' ? (near ? [place('Farport Garage, Harbour', 10.01, 20)] : [big('Farport', 14, 20)]) : [];
      return { ok: true, json: async () => (q !== null ? rows : { routes: [{ distance: 1_500, duration: 300 }] }) }; }) as unknown as typeof fetch;
    const tool = routeTool({ fetchImpl, wait: async () => undefined }); const say = async (from: string, to: string) => (await tool.execute('1', { from, to, by: 'car' })).content[0].text;
    expect(await say('Old Mill', 'Harbour')).toContain('From: Old Mill, Harbour');
    asked.length = 0; expect(await say('Farport', 'Harbour')).toContain('From: Farport\n'); expect(asked.some((u) => u.includes('viewbox'))).toBe(false);
  });
  it('writes an address the way the map knows it', () => {
    expect(waysToWrite('Corner Cafe, Quay Road 84-92, Harbour')).toEqual(['Corner Cafe, Quay Road 84-92, Harbour', 'Corner Cafe, Quay Road 84, Harbour', 'Quay Road 84-92, Harbour', 'Quay Road 84, Harbour', 'Corner Cafe, Harbour']);
    // The middle of a town is the town; a station is found with or without its kind; names that only sound like it stay.
    expect(waysToWrite('Harbour city centre')[0]).toBe('Harbour'); expect(waysToWrite('centre of Harbour')[0]).toBe('Harbour'); expect(waysToWrite('Harbour Innenstadt')[0]).toBe('Harbour');
    expect(waysToWrite('Harbour train station')).toEqual(['Harbour train station', 'Harbour railway station', 'Harbour station', 'Harbour']);
    for (const name of ['City of London', 'Kansas City', 'Centre Pompidou, Paris', 'Arndale Centre']) expect(waysToWrite(name)).toEqual([name]);
    const p = (name: string, lat: number) => ({ name, lat, lon: 0, weight: 0 }); expect(nearestPair([p('a', 0)], [p('a', 0)])).toBeNull();
  });
  it('a placeholder end point is refused like a placeholder start, and the map is not asked for it', async () => {
    const n = net(); const before = n.asked.length;
    for (const to of ['here', 'Hier', 'my current location', 'my position']) {
      const r = await n.run({ from: 'Star Tower, Harbour', to });
      expect(r.isError).toBe(true); expect(r.text).toMatch(/does not know where the user stands/); expect(r.text).toMatch(/name both places/);
    }
    expect(n.asked).toHaveLength(before);
  });
});