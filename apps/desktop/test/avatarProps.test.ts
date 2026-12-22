import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_PROP_BYTES, parseProp, readAvatarProp } from '../src/host/avatarProps';
import { burstDue, holdsProp, keyed, stageMoveDue, within } from '../renderer-v2/src/avatar/propModel';
import { travelYaw } from '../renderer-v2/src/avatar/companionModel';

const WAND = {
  role: 'Pandesh', prop: 'Star wand', bone: 'mixamorig:RightHand', position: [0, 0.1, 0.02], rotation: [0, 0, 0, 1], scale: 1.2,
  live: { file: 'live/Pandesh-21-star-wand.glb' }, clips: { file: 'anim/Pandesh-21-prop-clips.glb' },
  signature: 'sig_wave', fx: { trail: 'star' },
};

describe('panda props: what the host reads', () => {
  let home = ''; let root = '';
  const put = (rel: string, data: string | Buffer) => { const f = path.join(home, 'props', rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
  const spec = (props: unknown) => put('props.json', JSON.stringify({ props }));
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-props-')); root = path.join(home, 'pandesh-21'); fs.mkdirSync(root); });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('gives the prop, its clips and where it sits in the paw', async () => {
    spec({ 21: WAND }); put(WAND.live.file, Buffer.alloc(12, 7)); put(WAND.clips.file, Buffer.alloc(9, 7));
    const got = await readAvatarProp('21', root);
    expect(got?.prop.byteLength).toBe(12); expect(got?.clips?.byteLength).toBe(9);
    expect(got?.spec).toEqual({ id: '21', prop: 'Star wand', bone: 'mixamorig:RightHand', position: [0, 0.1, 0.02], rotation: [0, 0, 0, 1], scale: 1.2, signature: 'sig_wave', fx: { trail: 'star' } });
  });

  it('no folder, no entry, no file or broken JSON: no prop, never an error', async () => {
    expect(await readAvatarProp('21', root)).toBeNull();
    put('props.json', '{ not json'); expect(await readAvatarProp('21', root)).toBeNull();
    for (const odd of ['null', '[]', '{"props":null}', '{"props":{"21":null}}', '{"props":{"21":7}}']) { put('props.json', odd); expect(await readAvatarProp('21', root), odd).toBeNull(); }
    spec({ 21: WAND }); expect(await readAvatarProp('21', root)).toBeNull(); // named, but not there
    put(WAND.live.file, Buffer.alloc(3)); expect((await readAvatarProp('21', root))?.clips).toBeNull(); // no clips: the prop alone
    expect(await readAvatarProp('22', root)).toBeNull();
    for (const bad of ['../21', '2', 21, null, 'constructor']) expect(await readAvatarProp(bad, root)).toBeNull();
  });

  it('reads only files shaped like that panda\'s own, whatever props.json asks for', async () => {
    for (const file of ['../secret.glb', 'live/../../secret.glb', 'C:/secret.glb', 'masters/Pandesh-21-star-wand.glb', 'live/Pandesh-22-star-wand.glb', 'live/Pandesh-21-star-wand.glb.txt', 'live\\Pandesh-21-star-wand.glb', 5]) expect(parseProp({ props: { 21: { ...WAND, live: { file } } } }, '21'), String(file)).toBeNull();
    expect(parseProp({ props: { 21: { ...WAND, clips: { file: '../x.glb' } } } }, '21')?.clipsFile).toBeNull();
    for (const bad of [{ bone: 'mixamorig:Head' }, { position: [0, 1] }, { position: [0, null, 1] }, { rotation: [0, 0, 0, 1e9] }, { scale: 0 }, { scale: '1' }]) expect(parseProp({ props: { 21: { ...WAND, ...bad } } }, '21'), JSON.stringify(bad)).toBeNull();
  });

  it('a file over the cap is not sent, and a link is not followed', async () => {
    spec({ 21: WAND }); put(WAND.live.file, Buffer.alloc(MAX_PROP_BYTES + 1));
    expect(await readAvatarProp('21', root)).toBeNull();
    const outside = path.join(home, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'Pandesh-21-star-wand.glb'), 'x');
    fs.rmSync(path.join(home, 'props', 'live'), { recursive: true });
    fs.symlinkSync(outside, path.join(home, 'props', 'live'), 'junction');
    expect(await readAvatarProp('21', root)).toBeNull();
  });
});

describe('panda props: when they show', () => {
  it('kept in the paw where the clip suits it, put away where both paws are needed', () => {
    for (const c of ['idle', 'walk', 'fly', 'wand_cast', 'wand_hold', 'sig_paint']) expect(holdsProp(c), c).toBe(true);
    for (const c of ['cheer', 'greet_01', 'basketball_shot', 'play_mobile_game', 'climb', null]) expect(holdsProp(c), String(c)).toBe(false);
  });
  it('a hit fires once as the clip passes it, also on slow frames, and again on the next loop', () => {
    const hits = [[0.76, 1], [0.8, 0.4]] as const;
    let fired = 0; let from = -1;
    for (let t = 0; t < 1.5; t += 0.07) { if (burstDue(hits, from, t) > 0) fired += 1; from = t; }
    expect(fired).toBeLessThanOrEqual(2); expect(fired).toBeGreaterThan(0);
    expect(burstDue(hits, 0.5, 1.2)).toBe(1); // one long frame over both: the strong one
    expect(burstDue(hits, 0.8, 1.5)).toBe(0); expect(burstDue(undefined, -1, 9)).toBe(0);
    expect(burstDue([[0, 0.5]], -1, 0)).toBe(0.5); // right at the start
  });
  it('on the Stage the move comes once per stretch of work, however often the mood changes', () => {
    let last: number | null = null; let rested = true; let moves = 0;
    for (let now = 0; now < 600_000; now += 2_000) {
      const mood = (now / 2_000) % 2 ? 'thinking' : 'working';
      if (stageMoveDue({ mood, rested, lastAt: last, now })) { moves += 1; last = now; rested = false; }
    }
    expect(moves).toBe(1);
    expect(stageMoveDue({ mood: 'working', rested: true, lastAt: 0, now: 30_000 })).toBe(false); // a short rest is not a new start
    expect(stageMoveDue({ mood: 'working', rested: true, lastAt: 0, now: 60_000 })).toBe(true);
  });
  it('spans and keys', () => {
    expect(within([[0.1, 1]], 0.5)).toBe(true); expect(within([[0.1, 1]], 1.1)).toBe(false); expect(within(undefined, 0)).toBe(false);
    expect(keyed([[0, 0], [1, 10]], 0.5)).toBe(5); expect(keyed([[0, 2], [1, 10]], -1)).toBe(2); expect(keyed([[0, 2], [1, 10]], 4)).toBe(10); expect(keyed([], 1)).toBe(0);
  });
  it('faces the way he goes: half towards the owner in flight, side-on when he can only run', () => {
    expect(travelYaw({ walking: true, direction: -1, gait: 'fly', canFly: true })).toBe(-1.05);
    expect(travelYaw({ walking: true, direction: 1, gait: 'fly', canFly: false })).toBe(Math.PI / 2);
    expect(travelYaw({ walking: true, direction: 1, gait: 'climb', canFly: true })).toBe(Math.PI);
    expect(travelYaw({ walking: false, direction: 0, gait: 'fly', canFly: true })).toBe(0);
  });
});
