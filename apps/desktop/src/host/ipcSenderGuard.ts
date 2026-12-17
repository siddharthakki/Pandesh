import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Build 333 (review 2026-12-17): who may call the desktop host over IPC.
 *
 * Every handler in main.ts can change something that matters (provider keys, approvals, the permission mode, the workspace),
 * so the rule is one rule for all of them: the caller is the top frame of one of the app's own windows, and that frame shows
 * that window's own entry document from the packaged renderer folder (the query string and hash are ignored). A frame inside a
 * window (a Workshop preview), another page of the renderer folder and a page from anywhere else are refused before the
 * handler runs. main.ts also checks that the sender is the live main window or pop-out window itself. The windows already block
 * navigation and give frames no preload; this is the check in the main process, which does not depend on those staying as they are.
 */
export interface IpcSenderFrame { url: string; parent: unknown | null }

export function trustedIpcSender(frame: IpcSenderFrame | null | undefined, allowedEntryFiles: string[]): boolean {
  if (!frame || frame.parent !== null) return false;
  let file: string;
  try {
    const u = new URL(frame.url);
    if (u.protocol !== 'file:' || u.host) return false; // a file:// URL with a host is a network share
    file = fileURLToPath(u);
  } catch {
    return false;
  }
  const actual = path.resolve(file).toLowerCase();
  return allowedEntryFiles.some((entry) => path.resolve(entry).toLowerCase() === actual);
}
