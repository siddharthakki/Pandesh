// Stage (b) of the deploy gate: after install, a build counts as "accepted" only when live acceptance agrees.
//
//   node scripts/live-acceptance-gate.mjs --record-pending   run by the deploy right after install: marks the installed build
//                                                            "pending live acceptance" (idempotent; never demotes an accepted build)
//   node scripts/live-acceptance-gate.mjs                    evaluate the result files; exit 0 + state "accepted" only when two live
//                                                            runs for the EXACT installed commit pass at least 18 of the 19 in BOTH
//                                                            runs (the 17 live ones plus the 2 scratch ones, S33 and S59, for that commit)
//   node scripts/live-acceptance-gate.mjs --status           print the state, exit 0 only if the installed build is accepted
//   options: --install E:\Pandesh  --min 18  --json
//
// Exit codes: 0 accepted, 2 refused (no result file, or nothing to judge), 3 not accepted (pending). Read-only except the state file.
// Result files: acceptance/live-acceptance/results/*.json (live runs) and acceptance/live-eval/results/*.json (scratch S33/S59 runs).
// State file: acceptance/live-acceptance/results/acceptance-state.json (git-ignored; the repo's results folder, so the gate reads
// and writes in one place and the production profile is never touched).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateGate, isHarnessOnlyChange, readResultFiles, readState, writeState, recordPending, applyCheck, journeySummary, STATUS_ACCEPTED, STATUS_PENDING, DEFAULT_MIN_AGREE } from './lib/live-acceptance-lib.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const has = (name) => process.argv.includes(name);
const INSTALL = path.resolve(arg('--install', process.env.LIVE_INSTALL_ROOT ?? 'E:\\Pandesh'));
const MIN = Number(arg('--min', DEFAULT_MIN_AGREE));
const LIVE_DIR = path.resolve(arg('--live-dir', path.join(REPO, 'acceptance', 'live-acceptance', 'results')));
const SCRATCH_DIR = path.resolve(arg('--scratch-dir', path.join(REPO, 'acceptance', 'live-eval', 'results')));
const STATE_FILE = path.resolve(arg('--state', path.join(LIVE_DIR, 'acceptance-state.json')));
const out = (obj, code) => { console.log(JSON.stringify(obj, null, has('--json') ? 0 : 2)); process.exit(code); };

let installed;
try {
  const id = JSON.parse(fs.readFileSync(path.join(INSTALL, 'build-identity.json'), 'utf8'));
  if (!id.commit || !Number.isInteger(id.buildNumber)) throw new Error('no commit or buildNumber');
  installed = { commit: String(id.commit), build: id.buildNumber };
} catch (e) {
  out({ accepted: false, refused: `cannot read the installed build identity under ${INSTALL}: ${e.message}` }, 2);
}

const git = (args) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8', windowsHide: true });
/** True when the only differences between two commits are harness, scripts and docs (product code is identical). */
function harnessOnlyDrift(fromCommit, toCommit) {
  const r = git(['diff', '--name-only', fromCommit, toCommit]);
  if (r.status !== 0) return false;
  return isHarnessOnlyChange(String(r.stdout).split(/\r?\n/).filter(Boolean));
}

const now = new Date().toISOString();
if (has('--record-pending')) {
  const next = recordPending(readState(STATE_FILE), installed, now);
  writeState(STATE_FILE, next);
  out({ state: next, note: `build ${installed.build} (${installed.commit.slice(0, 8)}) is "${next.status}"` }, next.status === STATUS_ACCEPTED ? 0 : 3);
}
if (has('--status')) {
  const s = readState(STATE_FILE);
  const accepted = !!s && s.commit === installed.commit && s.status === STATUS_ACCEPTED;
  out({ installed, state: s, accepted }, accepted ? 0 : 3);
}

const files = readResultFiles([LIVE_DIR, SCRATCH_DIR]);
if (!files.some((f) => f.data)) out({ accepted: false, refused: `no readable result file under ${LIVE_DIR} or ${SCRATCH_DIR}; run acceptance/live-acceptance/installed-path.mjs twice first`, installed }, 2);
const result = evaluateGate({ installed, files, minAgree: MIN, harnessOnlyDrift });
const next = applyCheck(readState(STATE_FILE), installed, result, now);
writeState(STATE_FILE, next);
// Journeys J01..J23: reported only (executed counted, manual / not-available listed apart); never part of the decision above.
out({ installed, status: next.status, ...result, journeys: journeySummary({ installed, files }) }, result.accepted ? 0 : 3);
