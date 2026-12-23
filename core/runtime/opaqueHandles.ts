/**
 * Short handles for long opaque ids (P1, 2026-12-01).
 *
 * A Gmail attachment id is a ~400-character token. Asked to copy it from one tool result into the next call, the local
 * model got it wrong in 4 of 11 production calls (a few characters short, the message id instead, or an invented id),
 * and Gmail answered "Invalid attachment token". Core now shows the model a short handle ("att1") next to the item's
 * name and size, and turns the handle back into the exact id itself.
 *
 * Rules:
 * - A handle is scoped: it resolves only in the scope it was issued in (for Gmail: the account and the message). Handles
 *   are unique within a registry, so "att3" names one attachment of one message of one account, never "the third
 *   attachment of whatever message the caller names". A handle used with another message or account is refused.
 * - One registry per conversation (conversationHandleRegistry), held in memory and bounded, so a handle from an earlier
 *   turn still resolves to the exact item it was issued for. After a Core restart the registry is gone: an old handle is
 *   refused with "list the message again", never re-derived from attachment order. Nothing is persisted.
 * - Resolution order: the handle, then the exact id, then a label (a file name) that names exactly one item.
 * - Two items with the same label never resolve by label: the caller gets the list and must pick a handle.
 * - An id that is not in the scope's list is refused with the list; it is never sent on as it is.
 * - The registry resolves ids only. Permission and approval checks run afterwards on the real id, unchanged.
 *
 * Any other long opaque id (a Drive file id, a calendar event id) can reuse this with its own prefix.
 */

export interface HandleItem {
  /** The exact opaque id. */
  id: string;
  /** A human label that may identify the item (a file name). */
  label?: string;
  size?: number;
  mimeType?: string;
}

export interface HandledItem extends HandleItem {
  handle: string;
}

export type HandleResolution =
  | { ok: true; id: string; item: HandledItem; via: 'handle' | 'id' | 'label' }
  | { ok: false; reason: 'unknown_scope' | 'not_found' | 'ambiguous_label' | 'wrong_scope'; candidates: HandledItem[] };

export class OpaqueHandleRegistry {
  private readonly scopes = new Map<string, HandledItem[]>();
  /** handle (lower case) -> the scope it was issued in. Handles are unique across scopes. */
  private readonly handleScopes = new Map<string, string>();
  private nextHandle = 1;
  private readonly handlePattern: RegExp;

  constructor(private readonly prefix: string) {
    this.handlePattern = new RegExp(`^${prefix}\\d+$`, 'i');
  }

  /** Is this text shaped like one of this registry's handles ("att3")? */
  looksLikeHandle(ref: string): boolean {
    return this.handlePattern.test(String(ref ?? '').trim());
  }

  /** Issue handles for a scope's items, in order. Re-registering keeps each known id's handle and appends new ids. */
  register(scope: string, items: readonly HandleItem[]): HandledItem[] {
    const known = this.scopes.get(scope) ?? [];
    for (const item of items) {
      if (!item.id) continue;
      const existing = known.find((k) => k.id === item.id);
      if (existing) Object.assign(existing, { ...item, handle: existing.handle });
      else {
        const handle = `${this.prefix}${this.nextHandle++}`;
        known.push({ ...item, handle });
        this.handleScopes.set(handle.toLowerCase(), scope);
      }
    }
    this.scopes.set(scope, known);
    return items.map((item) => known.find((k) => k.id === item.id)).filter((k): k is HandledItem => Boolean(k));
  }

  has(scope: string): boolean {
    return this.scopes.has(scope);
  }

  /** The scope a handle was issued in, if this registry issued it. */
  scopeOfHandle(ref: string): string | undefined {
    return this.handleScopes.get(String(ref ?? '').trim().toLowerCase());
  }

  candidates(scope: string): HandledItem[] {
    return [...(this.scopes.get(scope) ?? [])];
  }

  /**
   * Resolve a reference the model gave (a handle, the exact id or a label) to the exact id. `label` is an optional
   * second hint (the filename argument) tried only when the reference itself does not resolve.
   */
  resolve(scope: string, ref: string, label?: string): HandleResolution {
    const wanted = String(ref ?? '').trim();
    const issuedIn = this.scopeOfHandle(wanted);
    // A handle issued for another message or account is never resolved here, whatever the label hint says.
    if (issuedIn !== undefined && issuedIn !== scope) return { ok: false, reason: 'wrong_scope', candidates: [...(this.scopes.get(scope) ?? [])] };
    const items = this.scopes.get(scope);
    if (!items) return { ok: false, reason: 'unknown_scope', candidates: [] };
    const byHandle = items.find((i) => i.handle.toLowerCase() === wanted.toLowerCase());
    if (byHandle) return { ok: true, id: byHandle.id, item: byHandle, via: 'handle' };
    const byId = items.find((i) => i.id === wanted);
    if (byId) return { ok: true, id: byId.id, item: byId, via: 'id' };
    for (const name of [wanted, String(label ?? '').trim()]) {
      if (!name) continue;
      const named = items.filter((i) => i.label && i.label.toLowerCase() === name.toLowerCase());
      if (named.length > 1) return { ok: false, reason: 'ambiguous_label', candidates: [...items] };
      if (named.length === 1) return { ok: true, id: named[0].id, item: named[0], via: 'label' };
    }
    return { ok: false, reason: 'not_found', candidates: [...items] };
  }
}

/** "att1: INV-1042.pdf (application/pdf, 48211 bytes)" lines, for a refusal the model can act on. */
export function describeCandidates(items: readonly HandledItem[]): string {
  return items.map((i) => `${i.handle}: ${i.label ?? '(no name)'}${i.mimeType || i.size !== undefined ? ` (${[i.mimeType, i.size !== undefined ? `${i.size} bytes` : ''].filter(Boolean).join(', ')})` : ''}`).join('; ');
}

const CONVERSATION_REGISTRY_LIMIT = 200;
const conversationRegistries = new Map<string, OpaqueHandleRegistry>();

/**
 * The handle registry of one conversation (per prefix), so handles stay valid across its turns. In memory only and
 * bounded: the least recently used conversation's handles are dropped past CONVERSATION_REGISTRY_LIMIT.
 */
export function conversationHandleRegistry(conversationId: string, prefix: string): OpaqueHandleRegistry {
  const key = `${prefix}\u0000${conversationId}`;
  let registry = conversationRegistries.get(key);
  if (registry) conversationRegistries.delete(key);
  else registry = new OpaqueHandleRegistry(prefix);
  conversationRegistries.set(key, registry);
  while (conversationRegistries.size > CONVERSATION_REGISTRY_LIMIT) {
    const oldest = conversationRegistries.keys().next().value;
    if (oldest === undefined) break;
    conversationRegistries.delete(oldest);
  }
  return registry;
}

// ── Gmail attachments ──

export const GMAIL_ATTACHMENT_HANDLE_PREFIX = 'att';

export function gmailScope(account: string, messageId: string): string {
  return `gmail\u0000${account}\u0000${messageId}`;
}

type RawAttachment = { id?: unknown; filename?: unknown; mimeType?: unknown; size?: unknown };

/**
 * Replace every attachment id in a gmail_search / gmail_read_thread result with a handle scoped to the account and the
 * message. Returns the rewritten output, or the original output when it is not JSON (a truncated result keeps its ids).
 */
export function withGmailAttachmentHandles(output: string, account: string, registry: OpaqueHandleRegistry): { output: string; issued: number } {
  let data: unknown;
  try { data = JSON.parse(output); } catch { return { output, issued: 0 }; }
  let issued = 0;
  const visitMessage = (message: Record<string, unknown>) => {
    const messageId = typeof message.id === 'string' ? message.id : null;
    if (!messageId || !Array.isArray(message.attachments)) return;
    const raw = message.attachments as RawAttachment[];
    const items: HandleItem[] = raw.filter((a) => typeof a?.id === 'string' && a.id).map((a) => ({
      id: String(a.id),
      ...(typeof a.filename === 'string' && a.filename ? { label: a.filename } : {}),
      ...(typeof a.mimeType === 'string' ? { mimeType: a.mimeType } : {}),
      ...(typeof a.size === 'number' ? { size: a.size } : {}),
    }));
    const handled = registry.register(gmailScope(account, messageId), items);
    issued += handled.length;
    message.attachments = handled.map((h) => ({ attachmentId: h.handle, filename: h.label ?? '', ...(h.mimeType ? { mimeType: h.mimeType } : {}), ...(h.size !== undefined ? { size: h.size } : {}) }));
  };
  const root = data as Record<string, unknown> | null;
  for (const list of [root?.results, root?.messages]) {
    if (Array.isArray(list)) for (const m of list) if (m && typeof m === 'object') visitMessage(m as Record<string, unknown>);
  }
  if (!issued) return { output, issued: 0 };
  return { output: JSON.stringify(data), issued };
}

export type GmailAttachmentArgsResolution =
  | { ok: true; args: Record<string, unknown>; via: 'handle' | 'id' | 'label' | 'passthrough' }
  | { ok: false; message: string; reason: 'not_found' | 'ambiguous_label' | 'wrong_scope' | 'unknown_handle' };

/**
 * Turn gmail_read_attachment's attachmentId (a handle, the exact id or a file name) into the exact id for this account
 * and message. A message this turn never listed passes a non-handle id through unchanged (Gmail checks it, as before).
 */
export function resolveGmailAttachmentArgs(args: Record<string, unknown>, account: string, registry: OpaqueHandleRegistry): GmailAttachmentArgsResolution {
  const messageId = typeof args.messageId === 'string' ? args.messageId.trim() : '';
  const ref = typeof args.attachmentId === 'string' ? args.attachmentId.trim() : '';
  const filename = typeof args.filename === 'string' ? args.filename.trim() : '';
  if (!messageId || (!ref && !filename)) return { ok: true, args, via: 'passthrough' };
  const scope = gmailScope(account, messageId);
  if (registry.looksLikeHandle(ref)) {
    const issuedIn = registry.scopeOfHandle(ref);
    if (issuedIn !== undefined && issuedIn !== scope) {
      return { ok: false, reason: 'wrong_scope', message: `NOT DONE: ${ref} is an attachment of a different message (or account), not of message ${messageId}, so Core did not read it. Call gmail_read_attachment with the messageId that ${ref} was listed under.` };
    }
    if (issuedIn === undefined) {
      return { ok: false, reason: 'unknown_handle', message: `NOT DONE: ${ref} is not a known attachment handle in this conversation (handles do not survive a restart). Call gmail_read_thread (or gmail_search with includeAttachments: true) for message ${messageId}, then pass one of its handles.` };
    }
  }
  // A message this conversation never listed, given a real id or a file name: passed on unchanged. The adapter checks a
  // file name against that one message's attachments (unique names only); Gmail checks an id.
  if (!registry.has(scope)) return { ok: true, args, via: 'passthrough' };
  const resolved = registry.resolve(scope, ref, filename);
  if (resolved.ok) {
    return { ok: true, via: resolved.via, args: { ...args, attachmentId: resolved.id, ...(resolved.item.label && !filename ? { filename: resolved.item.label } : {}), ...(resolved.item.mimeType && !args.mimeType ? { mimeType: resolved.item.mimeType } : {}) } };
  }
  const list = describeCandidates(resolved.candidates);
  if (resolved.reason === 'ambiguous_label') {
    return { ok: false, reason: 'ambiguous_label', message: `NOT DONE: message ${messageId} has more than one attachment with that name, so Core did not pick one. Its attachments: ${list}. Call gmail_read_attachment again with the handle of the one you need.` };
  }
  return { ok: false, reason: 'not_found', message: `NOT DONE: that attachment is not in message ${messageId}. Its attachments: ${list || 'none'}. Call gmail_read_attachment again with one of these handles as attachmentId.` };
}
