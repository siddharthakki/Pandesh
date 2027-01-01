/**
 * The border of core/runtime/fileCommit.ts: nothing else in Core writes a person's file. Every module with a write call of its own is on one
 * of the two lists below; a new one fails here. It then either goes through commitFile / moveFile, or writes only Pandesh's own data and says so.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const CORE = path.join(__dirname, '..');
const WRITES = /\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|copyFile(?:Sync)?|cp(?:Sync)?|rename(?:Sync)?|renameWithRetry(?:Sync)?|createWriteStream|linkSync|writeTextFileAtomic|moveExclusive|placeExclusive|writeFileWithUndo)\s*\(|\bopenSync\([^)]*,\s*['"](?:w|a|r\+)/;

/** Pandesh's own database folder, logs, caches, temporary and staging files, its Workshop, skills and worktrees. */
const OWN_DATA = `api/companionServer api/toolHubRoutes attachments/parakeetEngine attachments/storage discovery/record domain/projectRegistry domain/revenuePipeline
domain/workshops platform/hostVoicePreference platform/logRotation platform/renameRetry platform/repo/graphStore platform/skills/practiceSkill platform/skills/skillAdmin
platform/skills/skillCatalog platform/skills/skillExam platform/skills/sharedSkills platform/skills/skillWorkflow runtime/academy runtime/academyExerciseKit runtime/academyPractice
runtime/academyPracticeRunner runtime/aiRadar runtime/bots/botStore runtime/bots/hermesBotRuntime runtime/browserInspection runtime/pluginCapability runtime/commandLeftovers runtime/browserCapability runtime/browserSession
runtime/companionVault runtime/confinedRunner runtime/connectors/gmailPayments runtime/executor runtime/fileWriteStyle runtime/freeModelRegistryService runtime/fusion runtime/intelligenceScout
runtime/jugaad/households runtime/jugaad/keepPaper runtime/jugaad/uploads runtime/kandev/devStories runtime/kandev/pandaBridge runtime/kandev/storyAcceptance runtime/kandev/workerProfile
runtime/kandev/workspaceSweep runtime/launchLedger runtime/mail/outlookConnector runtime/missionList runtime/multiverse runtime/officeCom runtime/personalApps
runtime/pageContrast runtime/pageMoments runtime/pictures/comfyMask runtime/pictures/findThing runtime/portManager runtime/practiceAccountTool runtime/processOwnership runtime/proofVision runtime/setup/connectEngine
runtime/setup/engineInstall runtime/setup/starterDownload runtime/shownInBrowser runtime/software/updates runtime/timeMachine runtime/visualTarget runtime/watches runtime/whereabouts runtime/webArtifactCheck
runtime/windowsConfinement runtime/windowsControls runtime/wishFulfilment runtime/workshopVideo singleton/acquireSingleton singleton/lockFile`.split(/\s+/);

/** Modules that change a person's files through the commit path and also write something of their own: this many lines, for this. */
const MIXED: Record<string, [number, string]> = {
  'runtime/cloudSandbox': [1, 'the cloud task\'s own sandbox folder'],
  'runtime/documentExport': [1, 'the HTML the browser prints, in a temporary folder'],
  'runtime/documentToolsCapability': [1, 'the draft Excel calculated, back over the draft'],
  'runtime/imageStudioCapability': [4, 'the job ledger, and the studio\'s own output folder'],
  'runtime/mediaProduction': [3, 'the working folder of FFmpeg'],
  'runtime/ownChrome': [1, 'a copy of what Chrome saved, under a temporary name beside its place'],
  'runtime/papers': [1, 'its own on/off setting in the data folder'],
  'runtime/operator': [1, 'the undo manifest of a run'],
  'runtime/pdfTools': [1, 'one page in a temporary folder'],
  'runtime/ppOcr': [2, 'the list of page pictures for PP-OCRv6, in a temporary folder'],
  'runtime/windowsOcr': [1, 'the list of page pictures for the OCR of Windows, in a temporary folder'],
  'runtime/pictureEditCapability': [1, 'the draft that is checked first'],
  'runtime/projectPorts': [2, 'Pandesh\'s list of services'],
  'runtime/publicFileDownload': [1, 'the unfinished download beside its place'],
  'runtime/spellForge': [3, 'the spell records and the rehearsal copies'],
};

/** A person's files written another way. Each one needs a reason. */
const EXCEPTIONS: Record<string, [number, string]> = {
  'runtime/fileCommit': [3, 'the commit path itself'],
  'runtime/undoReceipts': [21, 'the steps the commit path is made of, and Undo'],
  'runtime/pcOrganizer': [4, 'whole project folders, and other drives with checks between the steps; its journal undoes the plan. Files on one drive: moveExclusive'],
  'runtime/officeDocuments': [4, 'writes the draft its caller names; documentToolsCapability commits it'],
  'runtime/narratedVideo': [16, 'a package in a folder it has just made under a free name'],
  'runtime/operatorCapability': [4, 'own ledgers, own empty file, and a browser download that gets the first free name (computer-use stream)'],
  'runtime/folderSteps': [3, 'whole folders are renamed, copied and moved as one; single files, ZIP files and what is unpacked go through the commit path'],
  'runtime/trialRun': [1, 'writes nothing: a pattern that finds write calls in the program it might start'],
  'runtime/blenderCapability': [2, 'the request for Blender; Blender itself saves the project and its renders'],
};

const found = new Map<string, string[]>();
(function walk(dir: string) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'test' && e.name !== 'node_modules') walk(p); continue; }
    if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) continue;
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).map((l, i) => `${i + 1}: ${l.trim()}`)
      .filter((l) => WRITES.test(l) && !/^\d+: (?:\*|\/\/|\/\*|import )/.test(l) && !/^\d+: (?:export |private |async )*(?:function )?\w+\([^)]*:.*\{$/.test(l));
    const key = path.relative(CORE, p).replace(/\\/g, '/').replace(/\.ts$/, '');
    if (lines.length) found.set(key, lines);
  }
})(CORE);
/** Names a write call without making one: the list of commands that change something, and a method that is called writeFile. */
const ONLY_NAMES = new Set(['domain/mutationPolicy', 'runtime/toolRunner']);

describe('one way to change a person\'s files', () => {
  it('no module writes files without being known here', () => {
    const known = new Set([...OWN_DATA, ...Object.keys(MIXED), ...Object.keys(EXCEPTIONS), ...ONLY_NAMES]);
    const strangers = [...found].filter(([k]) => !known.has(k)).map(([k, lines]) => `${k}.ts\n  ${lines.join('\n  ')}`);
    expect(strangers, `write a person's file with commitFile or moveFile (core/runtime/fileCommit.ts):\n${strangers.join('\n')}`).toEqual([]);
  });
  it.each(Object.entries({ ...MIXED, ...EXCEPTIONS }))('%s writes no more by itself than is said here', (key, [most]) => {
    const lines = found.get(key) ?? [];
    expect(lines.length, lines.join('\n')).toBeLessThanOrEqual(most);
  });
  it('the lists hold nothing that is gone', () => {
    expect([...OWN_DATA, ...Object.keys(MIXED), ...Object.keys(EXCEPTIONS)].filter((k) => !found.has(k))).toEqual([]);
  });
  it('the tool modules themselves hold no write call at all', () => {
    for (const k of ['runtime/piAgentEngine', 'runtime/mailAttachmentSave', 'runtime/fileMove', 'runtime/pictures/newPicture', 'runtime/opencodeEngine']) expect(found.get(k) ?? [], k).toEqual([]);
  });
  it('only the commit path uses the steps it is made of', () => {
    const users = [...found].filter(([, lines]) => lines.some((l) => /\bwriteFileWithUndo\(/.test(l))).map(([k]) => k).sort();
    expect(users.filter((k) => k !== 'runtime/fileCommit' && k !== 'runtime/undoReceipts')).toEqual([]);
  });
});
