/**
 * The same program, changed and run again, and it fails again.
 *
 * Match of 25 December 2026, a box with a lid for the 3D printer: the model's own check said "open edge" and nothing more. It wrote the whole
 * script anew four times, each time by a guess, and the ten minutes were gone; the same model without any tools had it right in 79 seconds.
 * A person who fails twice stops guessing: first the cause is made visible, and if it fails again, a simpler way is taken.
 */
const WROTE = /^(?:write_file|edit_file|apply_patch|multi_edit|copy_file|move_file)$/;
/** Nothing ran, so nothing failed. */
const NOT_RUN = /\b(?:declined|not run|nothing was (?:run|done|started)|not approved|no approval|refused|blocked|cancelled|stopped by)\b/i;
const PROGRAM = /[^\s"'|&;<>()]+\.(?:py|[cm]?[jt]sx?|ps1|sh|bat|cmd|rb|go|rs|java|php|pl|r|lua|blend)\b/gi;

export class StuckRuns {
  private readonly failed = new Map<string, number>();
  private changed = true;

  /** What the program of a command is: the same script with other options is the same program. */
  static programOf(command: string): string {
    const names = [...command.matchAll(PROGRAM)].map((m) => m[0].split(/[\\/]/).pop()!.toLowerCase());
    return names.length ? [...new Set(names)].join(' ') : command.trim().replace(/\s+/g, ' ').toLowerCase();
  }

  /** After every tool call; '' when there is nothing to say. */
  after(tool: string, args: unknown, failed: boolean, text: string): string {
    if (WROTE.test(tool)) { if (!failed) this.changed = true; return ''; }
    if (tool !== 'run_checks') return '';
    const command = (args as { command?: unknown } | null)?.command; if (typeof command !== 'string' || !command.trim()) return '';
    const program = StuckRuns.programOf(command);
    if (!failed) { this.failed.delete(program); return ''; }
    if (NOT_RUN.test(text.slice(0, 400))) return '';
    // Run again without a change it fails again; that says nothing new.
    if (!this.changed) return '';
    this.changed = false; const times = (this.failed.get(program) ?? 0) + 1; this.failed.set(program, times);
    const name = program.length > 60 ? 'this command' : program;
    if (times === 2) return `Pandesh: ${name} has failed twice now, with a change in between. Do not guess at a third version. Make the cause visible first: let it print exactly what it found (which item, which values, what was expected), or go through one case by hand. Then change that one thing with a small replacement.`;
    if (times > 2) return `Pandesh: ${name} has failed ${times} times. The way it is built is the problem now, not a detail. Take a simpler way with fewer special cases: one small helper that makes every part, or a library or program that is on this PC. Ask also whether the check demands something the user did not ask for.`;
    return '';
  }

  /** Something failed and has not worked since: the next step may be thought about longer. */
  get stuck(): boolean { return this.failed.size > 0; }
}
