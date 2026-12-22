/**
 * The swap step of rollback-portable.mjs, kept apart so its failure paths can be tested (test/rollbackSwap.test.ts).
 * The canonical package is never left missing: a package on another drive is copied beside it and checked first, and when
 * the last rename fails the previous package goes back.
 */
import * as nodeFs from 'node:fs';
import * as path from 'node:path';

/** @returns {string} where the previous package was moved to */
export function swapPackage({ candidate, canonical, archivesRoot, stamp, isPackage, fs = nodeFs }) {
  const sameDrive = path.parse(path.resolve(candidate)).root.toLowerCase() === path.parse(path.resolve(canonical)).root.toLowerCase();
  let incoming = candidate;
  if (!sameDrive) {
    incoming = path.join(path.dirname(canonical), `.incoming-${stamp}`);
    try {
      fs.cpSync(candidate, incoming, { recursive: true });
      if (!isPackage(incoming)) throw new Error('the copy is not a complete package');
    } catch (err) {
      fs.rmSync(incoming, { recursive: true, force: true });
      throw new Error(`could not copy the package next to the current one (${err.message}); the current package is untouched`);
    }
  }
  const superseded = path.join(archivesRoot, `.superseded-${stamp}`);
  const hadCanonical = fs.existsSync(canonical);
  if (hadCanonical) fs.renameSync(canonical, superseded);
  try {
    fs.renameSync(incoming, canonical);
  } catch (err) {
    if (!hadCanonical) throw err;
    try { fs.renameSync(superseded, canonical); } catch (back) {
      throw new Error(`the new package could not be moved into place (${err.message}) and the previous one could not be put back (${back.message}); it is safe in ${superseded}`);
    }
    throw new Error(`the new package could not be moved into place (${err.message}); the previous package was put back`);
  }
  return superseded;
}
