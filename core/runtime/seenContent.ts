/**
 * Which file contents the model has seen in full, by their SHA-256 (2026-12-23).
 *
 * Before: a whole rewrite of an existing file took what is on the disk at the moment of the write for what the model knew. A change made in
 * between was lost unseen, and a file of which the model had one page could be replaced by that page. The rule: the content that is
 * replaced must have been seen, all of it, in this conversation. A content counts wherever it stood: the same bytes are the same text.
 */
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { listAttachmentsByMessageForConversation } from '../domain/attachments';
import { readFileResult, isWhole } from './filePage';

/** A text attachment up to this size stands whole in the prompt (executor.ts cuts a longer one). */
export const WHOLE_TEXT_ATTACHMENT_BYTES = 50 * 1024;

export class SeenContent {
  private readonly turn = new Set<string>();
  private readonly byCall = new Map<string, string[]>();
  /** `tries`: the earlier tries of the same work. Their own conversations are others, and what they wrote is this work's own text. */
  constructor(private readonly db: CoreDatabase, private readonly conversationId: string | null | undefined, private readonly tries: () => readonly string[] = () => []) {}

  /** The model has this content in full, by this call: read, or written by itself. */
  note(callId: string, sha256: string | null | undefined): void {
    if (!sha256) return;
    this.turn.add(sha256);
    this.byCall.set(callId, [...(this.byCall.get(callId) ?? []), sha256]);
  }

  /** What is kept with the call, so that later turns of the conversation know it. */
  evidenceOf(callId: string): { contentSeen?: string[] } { const seen = this.byCall.get(callId); return seen ? { contentSeen: seen } : {}; }

  has(sha256: string): boolean { return this.turn.has(sha256) || this.earlier(sha256) || this.writtenByAnEarlierTry(sha256); }

  /**
   * An item whose first try had written march.csv when the PC went off ran again, wrote the same table and was refused: nobody had "read" it. The
   * finished month was called failed, and the year was left out (30 December 2026). Only the very bytes that try wrote count.
   */
  private writtenByAnEarlierTry(sha256: string): boolean {
    try {
      return this.tries().some((id) => this.db.all<{ evidence: string }>("SELECT evidence FROM tool_invocations WHERE attemptId = ? AND toolName = 'write_file' AND status = 'succeeded' AND evidence LIKE ?", [id, `%${sha256}%`])
        .some((r) => { try { return Object.values((JSON.parse(r.evidence) as { fileSha256?: Record<string, string> }).fileSha256 ?? {}).includes(sha256); } catch { return false; } }));
    } catch { return false; }
  }

  private earlier(sha256: string): boolean {
    if (!this.conversationId) return false;
    try {
      const rows = this.db.all<{ evidence: string }>(
        `SELECT ti.evidence FROM tool_invocations ti JOIN attempts a ON a.id = ti.attemptId JOIN requests r ON r.id = a.requestId
          WHERE r.conversationId = ? AND ti.toolName IN ('read_file', 'write_file') AND ti.evidence LIKE ? ORDER BY ti.rowid DESC LIMIT 20`, [this.conversationId, `%"contentSeen":%${sha256}%`]);
      if (rows.some((r) => { try { return (JSON.parse(r.evidence) as { contentSeen?: string[] }).contentSeen?.includes(sha256); } catch { return false; } })) return true;
      return Object.values(listAttachmentsByMessageForConversation(this.db, this.conversationId)).flat()
        .some((a) => a.kind === 'text' && a.status === 'ready' && !a.deletedAt && a.sha256 === sha256 && (a.byteSize ?? Infinity) <= WHOLE_TEXT_ATTACHMENT_BYTES);
    } catch { return false; }
  }
}

/** What the model gets in place of a rewrite of a content it has not seen: the present text, or its first part, and the two ways on. */
export function unseenRewrite(input: { path: string; /** Null when it may not be shown or is not text. */ text: string | null; roomChars: number; hide: (text: string) => string }): { text: string; shown: { start: number; end: number; total: number; whole: boolean; hidden: boolean } | null } {
  const name = path.basename(input.path);
  const start = `NOT WRITTEN YET: ${name} exists, and what it holds now has not been read in full in this conversation. Writing it anew would lose text nobody looked at. Nothing was written.`;
  const part = 'To change a part of it, call write_file with find and replace instead of content.';
  if (input.text === null) return { text: `${start} ${part} To write it anew, read it with read_file first.`, shown: null };
  const { text, page, hidden } = readFileResult({ path: input.path, lines: input.text.split(/\r?\n/), asked: {}, roomChars: input.roomChars - 700, hide: input.hide });
  const whole = isWhole(page);
  const anew = hidden ? 'It holds a credential that is not shown, so it cannot be written anew.'
    : whole ? 'If all of it is to be replaced, call write_file with content again and keep what has to stay.'
      : page.next ? `If all of it is to be replaced, first read the rest with read_file (startLine=${page.next}).` : 'It has a line too long to be shown, so it cannot be written anew.';
  return { text: `${start} ${part} ${anew} ${whole ? 'Its present text:' : 'The first part of its present text:'}\n\n${text}`, shown: { start: page.start, end: page.end, total: page.total, whole: whole && !hidden, hidden } };
}
