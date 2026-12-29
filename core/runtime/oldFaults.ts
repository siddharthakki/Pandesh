/**
 * A check that fails with the very errors it already had before the job changed anything is no failure of the job. Pandesh ran the type check
 * of its own code first, as the order said, got the same errors again at the end, and its report called the finished work not done
 * (29 December 2026). The errors are still named: only the blame is taken away, and never when removing them was the order.
 */
const FAULT = /error|exception|fail|cannot find|not ok\b|[✗✖×]/i;
/** What Core left out of a long output, or the end of what the journal keeps: a new error may stand there. */
const CUT = /\[\.\.\. \d+ characters of output left out here \.\.\.\]|…truncated\]/;
const KEPT_CHARS = 32_000;

function faultsIn(output: string): string[] {
  // eslint-disable-next-line no-control-regex
  return output.replace(/\u001b\[[0-9;]*m/g, '').split('\n').filter((l) => FAULT.test(l) && !/^\s*(?:Check failed\. Exit code|(?:Error: )?Command failed)\b/.test(l))
    // An edit above an error moves it to another line, and no run takes the same time twice.
    .map((l) => l.replace(/\(\d+,\d+\)|:\d+(?::\d+)?(?=\D|$)/g, '').replace(/\b\d+(?:[.,]\d+)?\s?m?s\b/g, '').replace(/\s+/g, ' ').trim());
}

/** How many errors the check has, all of them from before; null when one is new, or when nobody can tell. */
export function onlyOldFaults(now: string, before: string | undefined): number | null {
  if (!before || [now, before].some((t) => CUT.test(t) || t.length >= KEPT_CHARS)) return null;
  const left = faultsIn(before); const found = faultsIn(now);
  if (!found.length) return null;
  for (const f of found) { const at = left.indexOf(f); if (at < 0) return null; left.splice(at, 1); }
  // A closing count ("Found 3 errors in 2 files.") is compared like the rest, but it is no error of its own.
  return found.filter((l) => !/^Found \d+ errors?\b/.test(l)).length || found.length;
}

/** The order is to make the errors go away: then the old ones count. */
export const ordersRepair = (request: string): boolean =>
  /\b(?:fix|repair|solve|resolve|remove|get rid of|make|get|debug)\b[^.\n]{0,100}\b(?:errors?|fail\w*|bugs?|tests?|checks?|build|compil\w*|types?|pass|green|work)\b|\b(?:fails|failing|broken|does(?: not|n't) (?:work|compile|build))\b|(?<!\p{L})(?:behebe?|repariere?|korrigiere?|beseitige?|bring)(?!\p{L})[^.\n]{0,100}(?:fehler|test|prüfung|build|typ|laufen)|kaputt|schlägt fehl|funktioniert nicht/iu.test(request);
