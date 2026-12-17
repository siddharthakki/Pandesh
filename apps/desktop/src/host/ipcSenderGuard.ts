import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Build 333 (review 2026-12-17): who may call the desktop host over IPC.
 *
 * Every handler in main.ts can change something that matters (provider keys, approvals, the permission mode, the workspace),
 * so the rule is one rule for all of them: the caller is the top frame of a window, and that frame shows a page of Pandesh's
 * own interface, loaded from the app's renderer folder. A frame inside a window (a Workshop preview) and a page from anywhere
 * else is refused before the handler runs. The windows already block navigation and give frames no preload; this is the check
 * in the main process, which does not depend on those staying as they are.
 */
export interface IpcSenderFrame { url: string; parent: unknown | null }

export function trustedIpcSender(frame: IpcSenderFrame | null | undefined, rendererRoot: string): boolean {
  if (!frame || frame.parent !== null) return false;
  let file: string;
  try {
    const u = new URL(frame.url);
    if (u.protocol !== 'file:' || u.host) return false; // a file:// URL with a host is a network share
    file = fileURLToPath(u);
  } catch {
    return false;
  }
  const rel = path.relative(path.resolve(rendererRoot).toLowerCase(), path.resolve(file).toLowerCase());
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
