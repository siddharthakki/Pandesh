/**
 * Build 320 (performance programme, W1/W3 audit items E8-E10): which environment facts a turn carries.
 *
 * Each of these used to go into every turn of the main assistant. They are now sent when the turn can use them, so a
 * general question is not answered with the user's GPU, the project's build notes or a list of Google accounts.
 * Every check here rests on the tool selection Core already made for the request (chatToolSelection.ts); none adds a
 * word list of its own. Whatever is left out can still be fetched: get_system_info / capability_explain for the PC,
 * read_file for the notes, and each Google tool's `account` parameter names the accounts.
 */

/** The main assistant reads at most this much of the folder's AGENTS.md / CLAUDE.md; the coding specialist reads more. */
export const PROJECT_NOTES_LEAD_MAX_CHARS = 2_000;

/** The groups whose work depends on how the selected project is built and tested. */
const PROJECT_NOTE_GROUPS = new Set(['coding', 'dev_stories']);

/** Tools that take the `account` parameter of a connected Google account. */
const GOOGLE_TOOL = /^(?:gmail_|calendar_|drive_|google_tasks_)/;

export interface PcFactsInput {
  /** The groups the request's tool selection pointed at; null = the whole catalog was offered. */
  selectedToolGroups: readonly string[] | null;
  /** A public-research turn (web only): it offers the whole catalog but is never about this PC. */
  publicResearch: boolean;
  /** "what can you do?", "can you run a 70B model?": answered from this install's facts. */
  selfAssessment: boolean;
}

/**
 * The models/GPU summary of this PC. E8: a public-research turn offers every tool (selectedToolGroups is null), which
 * used to pull the summary in, and answers quoted it ("your 3 GB free VRAM").
 */
export function pcFactsNeeded(input: PcFactsInput): boolean {
  if (input.selfAssessment) return true;
  if (input.selectedToolGroups === null) return !input.publicResearch;
  return input.selectedToolGroups.some((g) => g === 'models' || g === 'pc');
}

export interface ProjectNotesInput {
  selectedToolGroups: readonly string[] | null;
  /** The specialist handling the turn, or null for the main assistant. */
  agentId: string | null;
}

/**
 * The selected folder's project notes. E9: the coding specialist always gets them; the main assistant only when the
 * request points at coding work (or the whole catalog is offered). Other specialists never.
 */
export function projectNotesNeeded(input: ProjectNotesInput): boolean {
  if (input.agentId === 'coding') return true;
  if (input.agentId && input.agentId !== 'chief') return false;
  if (input.selectedToolGroups === null) return true;
  return input.selectedToolGroups.some((g) => PROJECT_NOTE_GROUPS.has(g));
}

/** E10: the GOOGLE ACCOUNTS fact goes with a turn that offers at least one Google tool. */
export function offersGoogleTools(toolNames: Iterable<string>): boolean {
  for (const name of toolNames) if (GOOGLE_TOOL.test(name)) return true;
  return false;
}
