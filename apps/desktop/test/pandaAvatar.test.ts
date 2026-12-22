import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { avatarRoot, listAvatars, MAX_AVATAR_BYTES, readAvatar } from '../src/host/avatarLibrary';
import { CLIP_PREFS, CUE_MAX_S, chosenAvatar, cueFor, cueHoldMs, pickClip, type AvatarState } from '../renderer-v2/src/avatar/avatarModel';
import type { StageTask } from '../renderer-v2/src/stage/stageTypes';

/** The 20 clips every lineup panda has (core20). */
const CORE20 = ['walk', 'clap', 'look_around', 'laugh_01', 'standing_relax', 'swagger', 'heart_pose', 'sit', 'run', 'idle', 'wave_goodbye_01', 'greet_01', 'fold_arms', 'cast_a_spell', 'dance_01', 'bow', 'agree', 'turn', 'jump', 'cheer'];

describe('panda avatar: state to clip', () => {
  it('every state has a clip in the 20-clip models, and none falls back to a random clip', () => {
    for (const state of Object.keys(CLIP_PREFS) as AvatarState[]) {
      const clip = pickClip(state, CORE20);
      expect(clip, state).not.toBeNull();
      expect([...CLIP_PREFS[state], 'idle'], state).toContain(clip);
    }
  });

  it('maps the Stage moods and gestures to the intended clips', () => {
    expect(pickClip('idle', CORE20)).toBe('idle');
    expect(pickClip('listening', CORE20)).toBe('standing_relax');
    expect(pickClip('thinking', CORE20)).toBe('fold_arms');
    expect(pickClip('speaking', CORE20)).toBe('agree');
    expect(pickClip('working', CORE20)).toBe('cast_a_spell');
    expect(pickClip('greeting', CORE20)).toBe('greet_01');
    expect(pickClip('celebrating', CORE20)).toBe('cheer');
    expect(pickClip('goodbye', CORE20)).toBe('wave_goodbye_01');
  });

  it('a gesture holds the panda at most 4 s, however long its clip', () => {
    expect(cueHoldMs(3.5)).toBe(3500);
    expect(cueHoldMs(12.1)).toBe(CUE_MAX_S * 1000);
    expect(cueHoldMs(Number.NaN)).toBe(CUE_MAX_S * 1000);
    expect(cueHoldMs(0)).toBe(CUE_MAX_S * 1000);
  });

  it('uses the richer clip when the all-clips model has it', () => {
    expect(pickClip('thinking', [...CORE20, 'scratch'])).toBe('scratch');
  });

  it('falls back to idle, then to any clip, then to nothing', () => {
    expect(pickClip('thinking', ['idle', 'walk'])).toBe('idle');
    expect(pickClip('thinking', ['walk'])).toBe('walk');
    expect(pickClip('thinking', [])).toBeNull();
  });
});

describe('panda avatar: real moments become gestures', () => {
  const task = (id: string, state: StageTask['state']): StageTask => ({ id, title: id, state });

  it('greets on wake (also when it opens awake) and waves on sleep', () => {
    expect(cueFor(null, { awake: true, tasks: [] })).toBe('greeting');
    expect(cueFor(null, { awake: false, tasks: [] })).toBeNull();
    expect(cueFor({ awake: false, tasks: [] }, { awake: true, tasks: [] })).toBe('greeting');
    expect(cueFor({ awake: true, tasks: [] }, { awake: false, tasks: [] })).toBe('goodbye');
  });

  it('celebrates only a task it saw running that is now done', () => {
    const running = { awake: true, tasks: [task('a', 'running')] };
    expect(cueFor(running, { awake: true, tasks: [task('a', 'done')] })).toBe('celebrating');
    expect(cueFor(running, { awake: true, tasks: [task('a', 'failed')] })).toBeNull();
    // A task that arrives already done (history loading) is not a success happening now.
    expect(cueFor({ awake: true, tasks: [] }, { awake: true, tasks: [task('b', 'done')] })).toBeNull();
    // Nothing changed: nothing happens, however often it is asked.
    const done = { awake: true, tasks: [task('a', 'done')] };
    for (let i = 0; i < 100; i += 1) expect(cueFor(done, done)).toBeNull();
  });

  it('keeps the saved panda only while it exists, else #21, else the first', () => {
    expect(chosenAvatar('27', ['21', '22', '27'])).toBe('27');
    expect(chosenAvatar('30', ['21', '22'])).toBe('21');
    expect(chosenAvatar(null, ['22', '23'])).toBe('22');
    expect(chosenAvatar(null, [])).toBeNull();
  });
});

describe('panda avatar: the host library', () => {
  let dir: string;
  const put = (rel: string, size = 8) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(size, 7)); return f; };
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-avatars-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('finds the lineup GLBs in nested folders, one per panda, all-clips first', async () => {
    put('v5/Pandesh-21-H35-rigged-allanims.glb', 30);
    put('v5/Pandesh-21-H35-rigged-7anims.glb');
    put('v6/glb/Pandesh-22-rigged-core20.glb', 20);
    put('v6/glb/Pandesh-27-rigged-core20.glb');
    put('v6/glb/Pandesh-27-rigged-allanims.glb', 40);
    put('v6/glb/Pandesh-23-test7.glb');
    put('notes.txt');
    expect(await listAvatars(dir)).toEqual([
      { id: '21', label: 'Panda #21', clipSet: 'allanims', bytes: 30 },
      { id: '22', label: 'Panda #22', clipSet: 'core20', bytes: 20 },
      { id: '27', label: 'Panda #27', clipSet: 'allanims', bytes: 40 },
    ]);
  });

  it('reads a panda by its number only; anything else gets nothing', async () => {
    put('v6/glb/Pandesh-22-rigged-core20.glb', 12);
    expect((await readAvatar('22', dir))?.byteLength).toBe(12);
    for (const bad of ['23', '../22', '2', 22, null, 'v6/glb/Pandesh-22-rigged-core20.glb', '22/../../x']) expect(await readAvatar(bad, dir)).toBeNull();
  });

  it('skips a file over the size cap (listed nowhere, never read)', async () => {
    const f = put('v6/glb/Pandesh-24-rigged-core20.glb', 8);
    fs.truncateSync(f, MAX_AVATAR_BYTES + 1); // sparse: no real 64 MB written
    expect(await listAvatars(dir)).toEqual([]);
    expect(await readAvatar('24', dir)).toBeNull();
  });

  it('a missing folder means no pandas, not an error', async () => {
    expect(await listAvatars(path.join(dir, 'nope'))).toEqual([]);
  });

  it('the folder comes from PANDESH_AVATAR_DIR, else the private avatar folder', () => {
    expect(avatarRoot({ PANDESH_AVATAR_DIR: dir }, 'C:/home')).toBe(path.resolve(dir));
    expect(avatarRoot({}, 'C:/home')).toBe(path.join('C:/home', 'PandeshPrivate', 'avatar', 'pandesh-21'));
    // A PC without the owner's folder uses the panda that shipped with the app; the owner's own folder still wins.
    const app = { KARKEDIKHA_DESKTOP_PRODUCT_ROOT: dir }; const home = path.join(dir, 'home');
    expect(avatarRoot(app, home)).toBe(path.join(home, 'PandeshPrivate', 'avatar', 'pandesh-21'));
    fs.mkdirSync(path.join(dir, 'panda', 'avatars'), { recursive: true }); expect(avatarRoot(app, home)).toBe(path.join(dir, 'panda', 'avatars'));
    fs.mkdirSync(path.join(home, 'PandeshPrivate', 'avatar', 'pandesh-21'), { recursive: true });
    expect(avatarRoot(app, home)).toBe(path.join(home, 'PandeshPrivate', 'avatar', 'pandesh-21'));
  });
});
