/**
 * Writing one file again and again is only wrong when it goes round in circles.
 *
 * There was a limit of twenty writes for each file (a model once wrote the same file 321 times). It also stopped work that was getting better:
 * on 24 December 2026 two pages were blocked in the middle of their repair. What tells the two apart is the text itself: work that moves
 * on makes a text that was not there before, a circle comes back to one that was. Going back once or twice is trying something out.
 */
import * as crypto from 'node:crypto';

/** So often may a file come back to a text it had before. */
const RETURNS = 3;
/** Nothing that moves on needs this many; the other guards of a turn end it long before. */
const NEVER_MORE = 200;

export class WriteCircles {
  private readonly files = new Map<string, { seen: Set<string>; returns: number; writes: number }>();

  /** Notes a write that is about to happen; true when it goes round in circles and should not. */
  goesRound(file: string, before: Buffer | null, after: string): boolean {
    const of = (text: Buffer | string): string => crypto.createHash('sha256').update(text).digest('base64');
    const f = this.files.get(file) ?? { seen: new Set<string>(), returns: 0, writes: 0 };
    this.files.set(file, f);
    if (before) f.seen.add(of(before));
    const next = of(after);
    if (f.seen.has(next)) f.returns += 1;
    f.writes += 1; f.seen.add(next);
    return f.returns > RETURNS || f.writes > NEVER_MORE;
  }
}
