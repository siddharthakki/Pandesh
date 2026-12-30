/**
 * Trial files that a program of the job wrote, not a file tool: "probe-out.txt", written by the test the job had just made. In an Auto folder the job may
 * tidy those up without a card: seven of the eight questions a job of three hours asked (30 December 2026) were about them, and nobody was there.
 *
 * Both must hold: the file came into being WHILE a command of this same job ran, and it is recognisable as a trial (its name, its folder, or the command
 * names it). A letter somebody saves during a long test run is no trial file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { COMMAND_TOOLS } from './replayGuard';

const TRIAL_NAME = /(?:^|[^a-z])(?:probes?\d*|scratch\d*|tmp|temp|trial|zz)(?=$|[^a-z])|^zz/i;
const TRIAL_FOLDER = /^\.?(?:tmp|temp|scratch)$/i;
const GRACE_MS = 1_500;

export function madeByOwnCommand(db: CoreDatabase, attemptId: string, folder: string, file: string): boolean {
  let born: number; try { const st = fs.lstatSync(file); if (!st.isFile()) return false; born = st.birthtimeMs; } catch { return false; }
  const name = path.basename(file); const trial = TRIAL_NAME.test(name) || path.relative(folder, path.dirname(file)).split(/[\\/]/).some((d) => TRIAL_FOLDER.test(d));
  return db.all<{ toolName: string; startedAt: string; endedAt: string | null; argsSummary: string }>('SELECT toolName, startedAt, endedAt, argsSummary FROM tool_invocations WHERE attemptId = ?', [attemptId])
    .some((c) => COMMAND_TOOLS.has(c.toolName) && c.endedAt !== null && born >= Date.parse(c.startedAt) - GRACE_MS && born <= Date.parse(c.endedAt) + GRACE_MS && (trial || c.argsSummary.toLowerCase().includes(name.toLowerCase())));
}
