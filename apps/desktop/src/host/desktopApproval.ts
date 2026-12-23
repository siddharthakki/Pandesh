import type { AttemptStatus, CapabilityActionRestoreEntry } from '../../../../core/shared/wireTypes';
import type { DesktopApprovalCard, DesktopApprovalResolution } from '../ipc';

const MAX_DETAIL_CHARS = 4_000;

export interface DesktopApprovalEnvelope {
  approvalId: string;
  attemptId: string;
  expectedAttemptRevision: number;
  expectedAttemptStatus: AttemptStatus;
  requestedActionDigest: string;
  frozenContextHash: string;
}

export interface DesktopCapabilityResolveInput extends DesktopApprovalEnvelope {
  resolution: DesktopApprovalResolution;
}

export function selectActionableApproval(
  actions: CapabilityActionRestoreEntry[],
): CapabilityActionRestoreEntry | null {
  return actions.find((action) => action.actionable && action.status === 'pending') ?? null;
}

export function toDesktopApprovalCard(action: CapabilityActionRestoreEntry, conversationId?: string | null): DesktopApprovalCard {
  return {
    approvalId: action.approvalId,
    gate: action.kind,
    toolName: action.toolName,
    // Build 161 audit: a delegated agent's card says which agent is asking.
    scope: `${action.requestedBy ? `${action.requestedBy.agentName} agent asks: ` : ''}${scopeSummary(action)}`,
    paths: affectedPaths(action),
    detail: scopeDetail(action),
    // Build 326: which conversation the card belongs to (the one Core listed it under).
    ...(conversationId ? { conversationId } : {}),
  };
}

export function toApprovalEnvelope(action: CapabilityActionRestoreEntry): DesktopApprovalEnvelope {
  return {
    approvalId: action.approvalId,
    attemptId: action.attemptId,
    expectedAttemptRevision: action.expectedAttemptRevision,
    expectedAttemptStatus: action.expectedAttemptStatus,
    requestedActionDigest: action.requestedActionDigest,
    frozenContextHash: action.frozenContextHash,
  };
}

export function toCapabilityResolveInput(
  envelope: DesktopApprovalEnvelope,
  resolution: DesktopApprovalResolution,
): DesktopCapabilityResolveInput {
  return {
    approvalId: envelope.approvalId,
    attemptId: envelope.attemptId,
    expectedAttemptRevision: envelope.expectedAttemptRevision,
    expectedAttemptStatus: envelope.expectedAttemptStatus,
    requestedActionDigest: envelope.requestedActionDigest,
    frozenContextHash: envelope.frozenContextHash,
    resolution,
  };
}

export function requireMatchingPending(
  pending: DesktopApprovalEnvelope | null,
  approvalId: string,
): DesktopApprovalEnvelope {
  if (!pending) {
    throw new Error('no pending Core approval to resolve');
  }
  if (pending.approvalId !== approvalId) {
    throw new Error('approval id does not match the pending Core gate');
  }
  return pending;
}

function scopeSummary(action: CapabilityActionRestoreEntry): string {
  if (action.toolName === 'authorize_mission') return 'Authorize autonomous mission';
  if (action.toolName === 'request_search_permission') {
    const roots = affectedPaths(action);
    return roots.length > 0
      ? `Authorize search across ${roots.join(', ')}`
      : 'Authorize file and directory search';
  }
  const paths = affectedPaths(action);
  const command = firstString(action.arguments?.command);
  if (paths.length > 0) return `${action.toolName} ${paths.join(', ')}`;
  if (command) return `${action.toolName} ${command}`;
  return `${action.kind}:${action.toolName}`;
}

function affectedPaths(action: CapabilityActionRestoreEntry): string[] {
  const presentation = action.presentation ?? {};
  const args = action.arguments ?? {};
  const rawValues = [
    presentation.path,
    args.path,
    presentation.filePath,
    args.filePath,
    presentation.proposedRoots,
    args.proposedRoots,
    presentation.searchRoots,
    args.searchRoots,
    presentation.dirPath,
    args.dirPath,
  ];
  const paths: string[] = [];
  for (const item of rawValues) {
    if (Array.isArray(item)) {
      for (const v of item) {
        if (typeof v === 'string' && v.trim() && !paths.includes(v.trim())) {
          paths.push(v.trim());
        }
      }
    } else if (typeof item === 'string' && item.trim() && !paths.includes(item.trim())) {
      paths.push(item.trim());
    }
  }
  return paths;
}

function scopeDetail(action: CapabilityActionRestoreEntry): string {
  const presentation = action.presentation ?? {};
  const cardText = firstString(presentation.cardText);
  if (cardText) return bound(cardText);
  const diff = firstString(presentation.diff);
  if (diff) return bound(diff);
  const args = action.arguments ?? {};
  const content = firstString(args.content);
  if (content) return bound(content);
  const command = firstString(args.command);
  if (command) return bound(command);
  // Core writes what an Office call will do in plain words (documentToolsCapability.ts officeCard).
  if (/^(?:office_app_edit|create_office_document)$/.test(action.toolName) && firstString(args.card)) return bound(firstString(args.card)!);
  if (action.toolName === 'gmail_create_draft') return bound(mailDraftCard(args));
  if (action.toolName === 'browser_submit') return bound(formSubmitCard(args));
  if (action.toolName === 'inspect_page') {
    const target = firstString(args.url, args.path) ?? '(nothing named)';
    return bound(`Open this in Pandesh's local inspection browser and take a picture of it:
${target}

Only files in your workspace or a site running on this computer can be opened this way.`);
  }
  if (action.toolName === 'operate_open_app') {
    const app = firstString(args.app) ?? '(no app named)';
    return bound(`Let Pandesh operate ${app} on this PC for this conversation: read its window, click its controls, type, and save new files into Pandesh's operator folder.\n\nAnything that sends, buys, pays, deletes, signs in or installs asks you again. Passwords and card numbers are never typed.`);
  }
  if (action.toolName === 'operate_browser_open') {
    const url = firstString(args.url) ?? '(no address)';
    return bound(`Let Pandesh use YOUR Chrome, signed in as you, on this site:\n${url}\n\nIt opens one new tab and works only there and only on this site; your other tabs are never touched. Anything that sends, buys, posts or signs in asks you again. Passwords and card numbers are never typed.`);
  }
  if (action.toolName === 'operate_browser_send') {
    const steps = Array.isArray(args.steps) ? (args.steps as Array<Record<string, unknown>>).map((s, i) => `${i + 1}. ${String(s.action ?? '')} ${firstString(s.name, s.url, s.ref) ?? ''}${firstString(s.text) ? ` ${JSON.stringify(String(s.text).slice(0, 120))}` : ''}`) : [];
    return bound(`${firstString(args.summary) ?? 'Pandesh will act on this site in your Chrome.'}\n\nIn Pandesh's Chrome tab${firstString(args.site) ? ` on ${firstString(args.site)}` : ''}, step by step:\n${steps.join('\n')}`);
  }
  if (action.toolName === 'operate_send') {
    const app = firstString(args.app) ?? 'the app';
    const steps = Array.isArray(args.steps) ? (args.steps as Array<Record<string, unknown>>).map((s, i) => {
      const name = firstString(s.name);
      const text = firstString(s.text);
      const keys = Array.isArray(s.keys) ? (s.keys as unknown[]).map(String).join('+') : firstString(s.key);
      const place = [s.all === true && firstString(s.find) ? ' every' : '', ...(['find', 'after', 'before'] as const).map((k) => (firstString(s[k]) ? `${k === 'find' ? '' : ` ${k}`} ${JSON.stringify(firstString(s[k])!.slice(0, 120))}` : ''))].join('');
      return `${i + 1}. ${String(s.action ?? '')}${name ? ` "${name}"` : ''}${place}${text ? `${firstString(s.find) ? ' by' : ''} ${JSON.stringify(text.slice(0, 120))}` : ''}${keys ? ` ${keys}` : ''}`;
    }) : [];
    // First, so that a long list of steps cannot push it off the card.
    const lost = Array.isArray(args.replaces) && args.replaces.length ? `THIS REPLACES A FILE THAT IS THERE. What it holds now is lost:\n${(args.replaces as unknown[]).map(String).join('\n')}\n\n` : '';
    return bound(`${lost}${firstString(args.summary) ?? `Pandesh will act in ${app}.`}\n\nIn ${app}, step by step:\n${steps.join('\n')}`);
  }
  if (action.toolName === 'browser_decline_cookies') {
    const page = firstString(args.page) ?? '(this page)';
    const button = firstString(args.button) ?? 'reject';
    return bound(`This site asks about cookies before it shows anything:\n${page}\n\nDecline non-essential cookies by pressing its "${button}" button. Pandesh never accepts cookies.`);
  }
  if (action.toolName === 'browser_open_site') {
    return bound(`Let Pandesh's browser open this site and move around on it for this conversation:\n${firstString(args.url) ?? '(no address)'}\n\nNothing is sent to the site without a separate approval.`);
  }
  try {
    return bound(JSON.stringify(args, null, 2) ?? '');
  } catch {
    return '';
  }
}

function mailDraftCard(args: Record<string, unknown>): string {
  const list = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '');
  const lines = ['Save this as a draft in your Gmail (it will NOT be sent):'];
  const to = list(args.to);
  if (to) lines.push(`To: ${to}`);
  const cc = list(args.cc);
  if (cc) lines.push(`Cc: ${cc}`);
  const bcc = list(args.bcc);
  if (bcc) lines.push(`Bcc: ${bcc}`);
  lines.push(`Subject: ${firstString(args.subject) ?? '(no subject)'}`, '', firstString(args.bodyText, args.bodyHtml) ?? '(empty body)');
  return lines.join('\n');
}

/** The exact values the browser holds (Core read them from the page) and where they go. */
function formSubmitCard(args: Record<string, unknown>): string {
  const fields = args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields) ? Object.entries(args.fields as Record<string, unknown>) : [];
  const destination = firstString(args.destination);
  const lines = ['Send this form from Pandesh\'s browser:'];
  if (destination) lines.push(`To: ${destination}`);
  const page = firstString(args.page);
  if (page) lines.push(`From page: ${page}`);
  lines.push('', ...(fields.length ? fields.map(([k, v]) => `${k}: ${String(v)}`) : ['(no typed values)']));
  lines.push('', 'Only these values are sent, once. Reject and nothing is submitted.');
  return lines.join('\n');
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return undefined;
}

function bound(text: string): string {
  return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS)}\n…[truncated]` : text;
}
