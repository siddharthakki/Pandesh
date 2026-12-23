/**
 * The two tools that change a picture only ever write a NEW file next to it (core/runtime/pictureEditCapability.ts): the original stays,
 * nothing is replaced. Owner side, 23 Dec 2026: such a copy needs no card with Full Access on, or when it lands inside an Auto folder.
 * This says which file would be made; permissionModes.ts and fullAccess.ts decide. What may be done to a picture of a person is
 * settled before any of that (core/shared/pictureRules.ts) and does not depend on it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export const PICTURE_COPY_TOOLS: ReadonlySet<string> = new Set(['picture_remove_background', 'picture_change']);

let ownFolder: string | null = null;
/** Where a changed copy goes when its picture lies in no folder of the person (an attachment, no folder open). Set by the tool itself. */
export function setOwnPictureFolder(dir: string): void { ownFolder = path.resolve(dir); }
export function isOwnPictureFolder(file: string): boolean { return ownFolder !== null && path.dirname(path.resolve(file)).toLowerCase() === ownFolder.toLowerCase(); }

/** The new picture this call would write, or null when it is not settled, no plain picture file, or already there. `output` is always the tool's own. */
export function newPictureCopy(args: Record<string, unknown>): string | null {
  const file = typeof args.output === 'string' ? args.output : '';
  if (typeof args.refused === 'string' || args.alwaysAsk === true) return null;
  if (!path.isAbsolute(file) || !/\.png$/i.test(file) || fs.existsSync(file)) return null;
  return path.resolve(file);
}
