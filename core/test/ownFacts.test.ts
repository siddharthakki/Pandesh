import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PairingStore } from '../../apps/desktop/src/host/mobilePairing';
import { buildPromptLine, installedBuildIdentity, pairedPhoneCount } from '../runtime/ownFacts';
import { asksForOwnNews, NEWS_SINCE, newsSection, PANDESH_NEWS } from '../shared/pandeshNews';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-facts-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('paired phones', () => {
  it('counts what the real pairing store of the app writes', () => {
    const store = new PairingStore(PairingStore.fileIn(dir));
    expect(pairedPhoneCount(dir)).toBe(0);
    expect(store.tryPair(store.currentCode().code, 'Mozilla/5.0 (Linux; Android 15) Chrome/140').ok).toBe(true);
    expect(pairedPhoneCount(dir)).toBe(1);
    expect(store.tryPair(store.currentCode().code, 'Mozilla/5.0 (iPhone)').ok).toBe(true);
    expect(pairedPhoneCount(dir)).toBe(2);
  });
  it('still reads the format before version 2, where the token of the PC is no phone', () => {
    fs.writeFileSync(path.join(dir, 'mobile-pair.json'), JSON.stringify({ code: 'AB12', token: 'pc', sessions: ['pc', 'a', 'b', 'a'] }));
    expect(pairedPhoneCount(dir)).toBe(2);
  });
  it('is 0 without a file or with a broken one', () => {
    expect(pairedPhoneCount(dir)).toBe(0);
    fs.writeFileSync(path.join(dir, 'mobile-pair.json'), '{');
    expect(pairedPhoneCount(dir)).toBe(0);
  });
});

describe('the build that runs', () => {
  const install = (file: string) => { fs.mkdirSync(path.join(dir, 'runtime'), { recursive: true }); fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), JSON.stringify({ buildNumber: 345, commit: 'abc', builtAt: '2026-12-23T19:54:37.661Z' })); };
  it('is found where the installer puts it: beside runtime', () => {
    install('build-identity.json');
    const b = installedBuildIdentity(null, path.join(dir, 'runtime', 'core.js'));
    expect(b.buildNumber).toBe(345);
    expect(buildPromptLine(b)).toContain('Build 345 is installed and running, made on 2026-12-23');
  });
  it('is found in the app folder too', () => {
    install(path.join('app', 'build-identity.json'));
    expect(installedBuildIdentity(null, path.join(dir, 'runtime', 'core.js')).buildNumber).toBe(345);
  });
  it('is not made up for a Core that runs from source', () => {
    const b = installedBuildIdentity(null, path.join(dir, 'runtime', 'core.js'));
    expect(b.buildNumber).toBeNull();
    expect(buildPromptLine(b)).toContain('no build number');
  });
});

describe('what is new in Pandesh (29 Dec 2026: "nothing on record", and it named release notes that do not exist)', () => {
  it('every build says what is new in it, newest first', () => {
    const build = JSON.parse(fs.readFileSync(path.resolve('apps/desktop/build-number.json'), 'utf8')).buildNumber as number;
    expect(PANDESH_NEWS[0]!.build, 'core/shared/pandeshNews.ts has no entry for this build').toBe(build);
    for (let i = 1; i < PANDESH_NEWS.length; i++) { expect(PANDESH_NEWS[i]!.build).toBeLessThan(PANDESH_NEWS[i - 1]!.build); expect(PANDESH_NEWS[i]!.day <= PANDESH_NEWS[i - 1]!.day).toBe(true); }
    expect(PANDESH_NEWS.at(-1)!.day).toBe(NEWS_SINCE);
    for (const n of PANDESH_NEWS) expect(n.news.length).toBeGreaterThan(0);
  });
  it('is known when a person asks for it, in their words and with a slip of the finger', () => {
    for (const q of ['Yes what are uodates from last week in pandesh code', 'What is new in Pandesh?', "what's new with you?", 'which features did pandesh get this week', 'What changed in the last Pandesh build?', 'Was ist neu bei dir?', 'Was hat sich bei Pandesh geändert?', 'What can you do now that you couldn’t before?', 'Show me the pandesh changelog', 'What is new in Build 408?']) expect(asksForOwnNews(q), q).toBe(true);
  });
  it('is no part of other questions', () => {
    for (const q of ['What is new in the world today?', 'Any updates from Anna?', 'What are the latest news about Nvidia?', 'Which of my apps have updates?', 'Read D:\\Projects\\Pandesh\\notes.md and tell me what changed', 'Pandesh, what is the weather today?', 'Ist die neue Rechnung da?']) expect(asksForOwnNews(q), q).toBe(false);
  });
  it('leaves out what the installed build does not have, and old months when there is newer', () => {
    const now = new Date('2026-12-29T21:10:00Z');
    expect(newsSection(now, 410)).toContain('Build 410'); expect(newsSection(now, 410)).not.toContain('Build 411');
    expect(newsSection(now, null)).toContain(`Build ${PANDESH_NEWS[0]!.build}`);
    expect(newsSection(new Date('2028-01-01T00:00:00Z'), null)).toContain('Build ');
    // It grows with every build: the newest stays whole, the oldest days make room, and it says from which day it speaks.
    const all = newsSection(new Date(`${PANDESH_NEWS[0]!.day}T12:00:00Z`), null); expect(all.length).toBeLessThan(6_000); expect(all).toContain(PANDESH_NEWS[0]!.news.at(-1)!);
    const days = [...all.matchAll(/^- (\d{4}-\d\d-\d\d)/gm)].map((m) => m[1]!); expect(all).toContain(`it begins on ${days.length === PANDESH_NEWS.length ? NEWS_SINCE : days.at(-1)}`);
  });
});
