/**
 * One OK for the job, not one for each script.
 *
 * Match 8 (25 December 2026): a job that wrote a script, ran it, put it right and ran it again asked the person each time, for work they
 * had just allowed. So the OK for running a command in a folder also covers the further runs of the same answer in the same folder, and the
 * card says so before it is given. What it never covers, whatever was allowed before: deleting, installing, the internet, system commands,
 * taking back git changes, moving or writing outside the folder, a command whose text hides what it runs, and any other folder.
 * It ends with the answer.
 */
import * as path from 'node:path';
import { canonicalPathSpelling, folderAutoEscalation } from '../domain/permissionModes';
import { isInstallCommand } from './actionClaims';

/** The line on the card that makes the OK an OK for the job. */
export const JOB_LINE = 'Your OK also covers further runs in this folder until this answer is finished. Deleting, installing, anything on the internet and other folders ask again.';

/** Whether a command is one that an OK for the job can cover (and whose own card offers it). */
export function jobCovers(summary: Record<string, unknown>): boolean {
  const folder = summary.workingDirectory; const command = summary.command;
  if (summary.toolName !== 'run_checks' || summary.alwaysAsk === true || typeof command !== 'string' || !command.trim()) return false;
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || isInstallCommand(command)) return false;
  return folderAutoEscalation({ command }, folder) === null;
}

/** The folders of this answer in which the person allowed running commands, each with the approval that says so. */
export class JobApprovals {
  private readonly byFolder = new Map<string, string>();
  /** A person said yes to this card. Only a card that carried the line above counts for more than itself. */
  approved(summary: Record<string, unknown>, approvalId: string): void {
    if (String(summary.cardText ?? '').includes(JOB_LINE) && jobCovers(summary)) this.byFolder.set(canonicalPathSpelling(String(summary.workingDirectory)), approvalId);
  }
  /** The approval that covers this command, or null when it has to ask. */
  covering(summary: Record<string, unknown>): string | null {
    return jobCovers(summary) ? this.byFolder.get(canonicalPathSpelling(String(summary.workingDirectory))) ?? null : null;
  }
}
