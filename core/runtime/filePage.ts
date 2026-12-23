/**
 * One page of a file for the model: whole lines, as many as fit the room there is, and where to go on (2026-12-23).
 *
 * Both engines and the record of what was read use this one piece, so a heading never names lines that a later cut took out. The idea of
 * a page that ends at a line and names the next one is from pi (MIT, packages/coding-agent/src/core/tools/read.ts).
 */

export interface FilePage {
  start: number;
  /** The last line on the page; below `start` when the page is empty (a start behind the end, an empty file). */
  end: number;
  total: number;
  text: string;
  /** The line to go on with, or null when nothing follows. */
  next: number | null;
  /** The only line of the page did not fit: its beginning is shown. The next page goes on behind it, so nobody asks for it for ever. */
  cutLine?: { line: number; chars: number; shown: number };
}

export function filePage(
  lines: readonly string[],
  asked: { startLine?: number; endLine?: number },
  roomChars: number,
  render: (line: string, n: number) => string = (line) => line,
): FilePage {
  const total = lines.length;
  const start = Math.max(1, Math.floor(asked.startLine ?? 1) || 1);
  const last = asked.endLine !== undefined && asked.endLine >= start ? Math.min(Math.floor(asked.endLine), total) : total;
  const shown: string[] = [];
  let chars = 0;
  for (let n = start; n <= last; n += 1) {
    const line = render(lines[n - 1], n);
    if (chars + line.length + 1 > roomChars) {
      if (shown.length) break;
      let keep = Math.max(1, roomChars - 1);
      if (/[\ud800-\udbff]/.test(line[keep - 1])) keep -= 1; // never half of a character
      return { start, end: n, total, text: line.slice(0, keep), next: n < total ? n + 1 : null, cutLine: { line: n, chars: lines[n - 1].length, shown: keep } };
    }
    shown.push(line);
    chars += line.length + 1;
  }
  const end = start + shown.length - 1;
  return { start, end, total, text: shown.join('\n'), next: end < total && shown.length ? end + 1 : null };
}

/** Whether these lines are the whole file. */
export const isWhole = (page: FilePage): boolean => page.start === 1 && page.end >= page.total && !page.cutLine;

/** The first line of a result that is not the whole file: what it is, and how to go on. */
export function partialNotice(page: FilePage): string {
  if (isWhole(page)) return '';
  const cut = page.cutLine ? ` Of line ${page.cutLine.line} (${page.cutLine.chars} characters) only the beginning is shown.` : '';
  const go = page.next ? `Go on with startLine=${page.next}.` : 'This is the end of the file.';
  return `PARTIAL: lines ${page.start}-${page.end} of ${page.total}, not the whole file.${cut} ${go}\n`;
}

/** The largest share so that all the sizes, each cut to it, fit the total: small ones stay whole and leave their room to the others. */
export function fairShare(sizes: number[], total: number): number {
  let left = total;
  const sorted = [...sizes].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    const share = left / (sorted.length - i);
    if (sorted[i] > share) return Math.floor(share);
    left -= sorted[i];
  }
  return total;
}

const HEADING_ROOM = 400;

/** The text read_file answers with: the notice, the heading and the numbered lines, at most `roomChars` long after `hide` has removed secrets. */
export function readFileResult(input: {
  path: string; lines: readonly string[]; asked: { startLine?: number; endLine?: number }; roomChars: number;
  /** Takes credentials out; the text may get longer. */
  hide: (text: string) => string;
  /** What stands behind the lines of a page that is not the last. */
  after?: (end: number) => string;
}): { text: string; page: FilePage; /** Something was taken out: what the model saw is not what the file holds. */ hidden: boolean } {
  const { path, lines, asked, roomChars, hide } = input;
  let room = Math.max(200, roomChars - HEADING_ROOM - path.length - (input.after?.(asked.startLine ?? 1).length ?? 0));
  for (let round = 0; ; round += 1) {
    const page = filePage(lines, asked, room, (line, n) => `${n}: ${line}`);
    if (page.end < page.start) return { text: `${path} has ${page.total} lines; there is no line ${page.start} (startLine=${page.start}). Nothing was read. Ask for lines between 1 and ${page.total}.`, page, hidden: false };
    const plain = `${partialNotice(page)}[${path} (lines ${page.start}-${page.end} of ${page.total})]:\n${page.text}${input.after?.(page.end) ?? ''}`;
    const text = hide(plain);
    if (text.length <= roomChars || round >= 4 || room <= 200) return { text, page, hidden: text !== plain };
    room = Math.max(200, room - (text.length - roomChars) - 50);
  }
}

/**
 * The room for a read. Several reads in one reply of the model stand in the window together before it answers again, so they share
 * what one step may bring; without this the window's own cut would go through their middle.
 */
export function createReadRoom(input: { cap: () => number; stepRoom: () => number; step: () => number }): { next(): number; used(chars: number): void } {
  let step = -1;
  let used = 0;
  const now = () => { if (step !== input.step()) { step = input.step(); used = 0; } };
  return {
    next() { now(); return Math.max(2_000, Math.min(input.cap(), input.stepRoom() - used)); },
    used(chars) { now(); used += chars; },
  };
}
