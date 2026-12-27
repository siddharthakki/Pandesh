import React, { useEffect, useRef, useState } from 'react';
import { VOICE_LABELS } from './composer';
import { JumpToLatest, useStickToBottom } from './stickToBottom';
import { followsSelection, type ChatWorkspace } from './chatWorkspace';
import { MissionDock } from './Missions';
import { OutcomeReceipt, TurnReceiptCard } from './OutcomeReceipt';
import { retrySummary, showsReceipt } from './receiptModel';
import { withoutChoicesLine } from '../../../../core/shared/replyChoices';
import { Folded, ResultLine } from './ResultLine';
import { endedView, languageOf, missionResultView, resultSpoken, resultView, splitReply, type NextStep, type ResultReceipt } from './resultModel';
import { RehearsalPane } from './RehearsalPane';
import { type RehearsalPlan, type RehearsalMove } from './rehearsalModel';
import { type Receipt } from './receiptModel';
import { api, errorText, onDesktopEvent, type ApprovalCard, type BriefAction, type BriefItem, type Snapshot, type TranscriptMessage } from './bridge';
import { Icon, Mark, dayKeyOf, dayLabelOf, timeOf } from './ui';
import { ActivityAside } from './Activity';
import { asideOpen as computeAsideOpen } from './chatPaneModel';
import { windowConversation } from './chatWorkspace';
import { newRun } from './runModel';
import { doingWords, liveLine } from './liveStatus';
import { runFor, useRuns } from './runStore';
import { useWorkshop } from './workshop/useWorkshop';
import { WorkshopPanel } from './workshop/WorkshopPanel';
import { SplitHandle, useSidePaneSplit } from './SplitHandle';
import { Markdown } from './markdown';
import { CopyButton, richHtmlOf } from './copyButton';
import { useVoice } from './voice';
import type { WakeWord } from './wake';
import { useComposerControls } from './ComposerControls';
import { AttachmentChips, useAttachments } from './Attachments';
import { canSend, goalFor } from './attachmentModel';
import { useFolderControl } from './FolderControl';
import { AUTO_MODEL, isLoadFailure, LOAD_FAILURE, localEngineName, modelLabel as describeModel, modelMenu, shortModelName } from './composerModel';
import { useDialogFocus } from './dialogFocus';
import { replyToAnnounce } from './announce';
import { approvalBelongsHere, cardGoneNotice, carryAcross, coreStateLine, endsVisibleTurn, notSentNotice, restoreAfterFailedSend, visibleIn, type Scoped } from './chatModel';
import { approvalRefusalText } from './agentApprovalModel';

type StoredReceipt = ResultReceipt & { messageId: string | null };
/** How long the chat waits for the receipts, so an answer and its result appear together. Later ones are added when they come. */
const RECEIPT_WAIT_MS = 600;

interface Props {
  snapshot: Snapshot | null;
  snapshotError: string | null;
  refresh: () => void;
  narrow: boolean;
  openConversationId: string | null;
  /** Shows another chat in this window (an edited message goes on in a chat of its own). */
  onOpenChat?(id: string): void;
  onOpenPalette: () => void;
  onOpenBoard: () => void;
  /** Build 263: tasks started from each chat that are still open (needs you, running, queued, stuck), by conversation id. */
  openTasksByChat?: Record<string, number>;
  /** Shows or hides the conversation list beside the chat. Absent (narrow window): the button opens the palette's chat list. */
  onToggleHistory?: () => void;
  historyOpen?: boolean;
  /** The shell shows what needs the person above the chat, so the welcome screen does not list it a second time. */
  briefInShell?: boolean;
  /** The person started a new chat here: the shell stops pointing at the conversation it opened earlier. */
  onNewChat?: () => void;
  /** Opens Settings (models, permissions, diagnostics). */
  onOpenSettings?: () => void;
  /** Text to place in the composer (from a workspace's "Ask Pandesh"). */
  draft?: string | null;
  onDraftUsed?: () => void;
  /** Shown just above the composer (a capsule's Magic Wand chips). */
  aboveComposer?: React.ReactNode;
  /** Called with the message about to be sent; returns what is really sent (a capsule adds its selection). A rejection stops the send like any failed send. */
  onBeforeSend?: (goal: string) => Promise<string>;
  /** Called after the host accepted the message. */
  onSent?: () => void;
  /** The wake word's state and switches. Its microphone lives in App, so it listens on every view. */
  wake?: WakeWord;
  /** Set when the host heard the wake word: start a voice turn, then call onWakeTurnTaken. */
  wakeTurn?: { id: number } | null;
  onWakeTurnTaken?: () => void;
  /** True while a voice turn captures, transcribes or speaks, or a message is being sent: the wake microphone pauses. */
  onVoiceBusy?: (busy: boolean) => void;
  /** Phase 0 workspace isolation: which window this chat is in. Each keeps its own conversation; the panda's is remembered. */
  workspace?: ChatWorkspace;
}

const ROUTED: Record<string, string> = {
  stopped: 'Stop requested — waiting for the worker to confirm it has stopped.',
  queued: 'Queued behind the running task. It starts when that one finishes.',
  duplicate: 'Already running or queued — not started a second time.',
  steered: 'Added to the running task — it keeps going with your new instruction.',
  side_question: 'Answering alongside the running task — it is not stopped.',
  corrected_queued: 'Corrected — your queued request now says what you just asked for.',
  corrected_restarted: 'Corrected — it had not answered yet, so it restarted on your correction.',
  corrected_steered: 'Corrected — the running task has your correction.',
  card_declined: 'Declined. That step is not done.',
  card_waits: 'One step waits for you: press the button on its card to allow it.',
};

const AGENT_NAMES: Record<string, string> = { personal: 'Personal', coding: 'Coding', research: 'Research', operations: 'Operations', voice: 'Voice' };

/** Plain words for the governed actions users meet most; anything else falls back to Core's scope text. */
const TOOL_WORDS: Record<string, { title: string; allow: string; why?: string }> = {
  delegate_to_agent: { title: 'Let an agent use the internet', allow: 'Allow internet for this task', why: 'The agent will go online (public web only)' },
  run_checks: { title: 'Run a command in this folder', allow: 'Allow running this command', why: 'It runs code in this folder' },
  delegate_to_opencode: { title: 'Let OpenCode work in this folder', allow: 'Allow OpenCode in this folder', why: 'OpenCode can create and change files and run commands there' },
  delegate_to_coding_agent: { title: 'Let a coding agent work in this folder', allow: 'Allow this coding agent here', why: 'It can create and change files there; the card says whether it runs locally or in the cloud' },
  authorize_mission: { title: 'Change files in this folder', allow: 'Allow file changes in this folder' },
  desktop_screenshot: { title: 'Take a screenshot of your whole screen', allow: 'Allow this screenshot', why: 'It saves a picture of everything on your screen, other apps included' },
  desktop_windows_list: { title: 'List the windows you have open', allow: 'Allow listing your windows', why: 'It reads the title of every open window, other apps included' },
  write_file: { title: 'Write a file', allow: 'Allow writing this file' },
  run_command: { title: 'Run a command', allow: 'Allow running this command' },
  run_check: { title: 'Run a check', allow: 'Allow running this check' },
  send_email: { title: 'Send an email', allow: 'Allow sending this email' },
  gmail_send: { title: 'Send an email', allow: 'Allow sending this email' },
  web_research: { title: 'Search the web', allow: 'Allow this web search', why: 'It goes online (public web only)' },
  governed_research: { title: 'Search the web', allow: 'Allow this web search', why: 'It goes online (public web only)' },
  create_simulation: { title: 'Run a simulation in the Studio', allow: 'Allow the simulation', why: 'It saves a new simulation on this PC; nothing goes online' },
  build_3d_model: { title: 'Build a 3D model in the Studio', allow: 'Allow building it', why: 'It saves a new Studio file on this PC; nothing goes online' },
  build_scene: { title: 'Build a 3D scene in the Studio', allow: 'Allow building it', why: 'It saves a new scene on this PC and draws it offline in a sandbox; nothing goes online' },
  create_design: { title: 'Design a page in the Studio', allow: 'Allow designing it', why: 'It saves a new page on this PC; its preview runs offline in a sandbox' },
  create_video: { title: 'Make a video in the Studio', allow: 'Allow rendering it', why: 'It renders a new video on this PC from the pictures listed; nothing goes online' },
  workshop_edit: { title: 'Change it in the Studio', allow: 'Allow this change', why: 'It saves a new version on this PC; the earlier version is kept' },
  workshop_restore: { title: 'Undo in the Studio', allow: 'Allow undo', why: 'It makes an earlier version current again as a new version; nothing is deleted' },
  workshop_export: { title: 'Export the model (GLB)', allow: 'Allow export', why: 'It writes a GLB file on this PC' },
};
function humanize(id: string): string { const s = id.replace(/[_-]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); }

/** Which pending approval (if any) belongs in the conversation right now. */
export function pendingDecision(s: Snapshot | null, convId?: string | null): null | { kind: 'tool' | 'image' | 'weather'; approvalId: string; title: string; rows: Array<[string, string]>; detail: string; allowLabel: string; toolName?: string } {
  if (!s) return null;
  // Build 326: with a conversation given (the chat), the tool card shows only in the chat it belongs to. The Stage and Home ask without one.
  if (s.pendingApproval && (convId === undefined || approvalBelongsHere(s.pendingApproval, convId))) {
    const a: ApprovalCard = s.pendingApproval;
    const named = TOOL_WORDS[a.toolName];
    const title = named?.title ?? (a.scope || humanize(a.toolName));
    const rows: Array<[string, string]> = [['Action', title], ['Tool', a.toolName]];
    if (a.paths?.length) rows.push(['Affects', a.paths.join('\n')]);
    const why = named?.why ?? (/^(?:write_file|authorize_mission|propose_)/.test(a.toolName) ? 'It changes files' : /^(?:run_|delegate_to_opencode)/.test(a.toolName) ? 'It runs code' : /^(?:browser_|inspect_page|gmail_|calendar_)/.test(a.toolName) ? 'It acts outside this PC' : a.gate === 'mutation' ? 'It acts outside this chat' : a.gate);
    if (why) rows.push(['Why it asks', why]);
    return { kind: 'tool', approvalId: a.approvalId, title, rows, detail: a.detail, allowLabel: named?.allow ?? `Allow: ${title}`, toolName: a.toolName };
  }
  if (s.pendingImageApproval) {
    const r = s.pendingImageApproval.request;
    if (/^picture_/.test(r?.toolName ?? '')) return { kind: 'image', approvalId: s.pendingImageApproval.approvalId, title: 'Change a copy of this picture', rows: [['Action', 'Make a new file on this PC; the original stays as it is']], detail: r?.prompt ?? '', allowLabel: 'Change it' };
    return { kind: 'image', approvalId: s.pendingImageApproval.approvalId, title: 'Generate image', rows: [['Action', 'Generate an image locally (ComfyUI)']], detail: r?.prompt ?? '', allowLabel: 'Generate image' };
  }
  if (s.pendingWeatherApproval) {
    return { kind: 'weather', approvalId: s.pendingWeatherApproval.approvalId, title: 'Look up weather', rows: [['Action', 'Fetch the weather forecast over the network']], detail: '', allowLabel: 'Look up weather' };
  }
  return null;
}

export function Chat({ snapshot, snapshotError, refresh, narrow, openConversationId, onOpenPalette, onOpenBoard, openTasksByChat, onToggleHistory, historyOpen, briefInShell, onNewChat, onOpenChat, onOpenSettings, draft, onDraftUsed, aboveComposer, onBeforeSend, onSent, wake, wakeTurn, onWakeTurnTaken, onVoiceBusy, workspace = 'main' }: Props) {
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [loadedFor, setLoadedFor] = useState<string | null | undefined>(undefined);
  const [live, setLive] = useState<{ attemptId: string | null; text: string }>({ attemptId: null, text: '' });
  // Build 326: the pending "Sending…" bubble and the notice belong to the chat they were made in (see chatModel.carryAcross).
  const [pendingUserS, setPendingUserS] = useState<Scoped<string> | null>(null);
  /** Files that go with the message being sent (the host clears its staging once Core has them). */
  const [waitsForOther, setWaitsForOther] = useState(false);
  /** The chat the pending message was sent from: it goes there, whatever this window shows meanwhile. */
  const [sentFrom, setSentFrom] = useState<string | null>(null);
  const [pendingFiles, setPendingFiles] = useState<NonNullable<Snapshot['stagedAttachments']>>([]);
  const [noticeS, setNoticeS] = useState<Scoped<{ text: string; error?: boolean }> | null>(null);
  const [text, setText] = useState('');
  /** An earlier message of the person is being changed: the chat goes on from the message before it (`after`), or from nothing. */
  const [editing, setEditing] = useState<{ after: string | null; chat: string | null } | null>(null);
  const textNow = useRef('');
  textNow.current = text;
  const [busy, setBusy] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [receiptMissionId, setReceiptMissionId] = useState<string | null>(null);
  const [rehearsalPlan, setRehearsalPlan] = useState<RehearsalPlan | null>(null);

  // P7: the receipt of each turn that was not a plain answer, shown under its reply (state, four dimensions, evidence, controls).
  const [turnReceipts, setTurnReceipts] = useState<Record<string, StoredReceipt>>({});
  const [receiptNote, setReceiptNote] = useState<Record<string, string>>({});
  const fetchTurnReceipts = async (conversationId: string): Promise<Record<string, StoredReceipt> | null> => {
    try {
      const r = await api.household('receiptList', { id: conversationId }) as { receipts?: StoredReceipt[] };
      const map: Record<string, StoredReceipt> = {};
      for (const x of r?.receipts ?? []) if (x.messageId) map[x.messageId] = x;
      return map;
    } catch { return null; /* an older Core has no receipts: nothing is shown */ }
  };
  const receiptHandlers = (rc: StoredReceipt) => ({
    onOpen: (p: string, reveal: boolean) => { void api.household('receiptOpen', { id: rc.attemptId, path: p, reveal }).catch((err: unknown) => setReceiptNote((n) => ({ ...n, [rc.attemptId]: errorText(err) }))); },
    onRecheck: () => { void (async () => {
      try {
        const next = await api.household('receiptRecheck', { id: rc.attemptId }) as StoredReceipt & { changed?: boolean; checked?: number };
        setTurnReceipts((m) => ({ ...m, [rc.messageId ?? rc.attemptId]: { ...next, messageId: rc.messageId } }));
        setReceiptNote((n) => ({ ...n, [rc.attemptId]: next.changed ? 'Checked the files again; the result changed.' : `Checked ${next.checked ?? 0} file(s) again; nothing changed.` }));
      } catch (err) { setReceiptNote((n) => ({ ...n, [rc.attemptId]: errorText(err) })); }
    })(); },
    onCopy: () => { void (async () => {
      try { const rep = await api.household('receiptReport', { id: rc.attemptId }) as { markdown: string }; await navigator.clipboard.writeText(rep.markdown); setReceiptNote((n) => ({ ...n, [rc.attemptId]: 'Copied the sanitized report.' })); }
      catch (err) { setReceiptNote((n) => ({ ...n, [rc.attemptId]: errorText(err) })); }
    })(); },
    onExport: () => { void api.household('receiptExport', { id: rc.attemptId }).then((r) => { if ((r as { saved?: boolean })?.saved) setReceiptNote((n) => ({ ...n, [rc.attemptId]: 'Saved the receipt.' })); }).catch((err: unknown) => setReceiptNote((n) => ({ ...n, [rc.attemptId]: errorText(err) }))); },
    onUndo: (undoId: string) => { void (async () => {
      try {
        const r = await api.household('receiptUndo', { id: rc.attemptId, undoId }) as { message?: string };
        setReceiptNote((n) => ({ ...n, [rc.attemptId]: r?.message ?? say('Undone.', 'Rückgängig gemacht.') }));
        void loadTranscript(convId);
      } catch (err) { setReceiptNote((n) => ({ ...n, [rc.attemptId]: errorText(err) })); }
    })(); },
    onRetry: () => { void (async () => {
      setBusy(true);
      try {
        const rep = await api.household('receiptReport', { id: rc.attemptId }) as { retry?: { eligible: boolean; summary?: string } };
        await api.submitTask(rep.retry?.summary ?? retrySummary(rc), undefined, undefined, undefined, convId);
        setReceiptNote((n) => ({ ...n, [rc.attemptId]: say('Pandesh is on it again.', 'Pandesh ist wieder dran.') }));
        refresh();
      } catch (err) { setReceiptNote((n) => ({ ...n, [rc.attemptId]: errorText(err) })); } finally { setBusy(false); }
    })(); },
  });

  const fetchReceipt = async (missionId: string) => {
    try {
      const r = await api.household('missionReceipt', { id: missionId }) as { receipt: Receipt };
      if (r?.receipt) { setReceipt(r.receipt); setReceiptMissionId(missionId); }
    } catch { /* not ready */ }
  };

  const fetchRehearsal = async (roots: string[]) => {
    try {
      const r = await api.household('propose', { roots, inspectContents: true }) as { plan: any; preview: string };
      if (r?.plan) {
        const p = r.plan;
        const moves = (p.moves ?? p.proposedMoves ?? []).map((m: any) => ({
          source: m.source ?? m.from ?? '',
          destination: m.destination ?? m.to ?? '',
          bytes: m.bytes ?? m.size ?? 0,
          conflict: Boolean(m.conflict || m.destinationExists),
        }));
        const plan: RehearsalPlan = {
          planId: p.id ?? p.planId,
          totalMoves: p.totalMoves ?? moves.length,
          moves,
          duplicates: (p.duplicateSets ?? []).map((d: any, i: number) => ({ set: i + 1, files: d.files ?? d.count ?? 0, bytes: d.bytes ?? d.redundantBytes ?? 0 })),
          conflicts: moves.filter((m: RehearsalMove) => m.conflict).length,
          spaceFreedBytes: p.spaceFreedBytes ?? p.redundantBytes ?? 0,
          spaceMovedBytes: p.spaceMovedBytes ?? 0,
          digest: p.digest ?? '',
        };
        setRehearsalPlan(plan);
      }
    } catch { /* ignore */ }
  };
  const [forcedOpen, setForcedOpen] = useState(false);
  /** The reply whose checks the person asked to see: Activity opens with that receipt first. */
  const [focusReceipt, setFocusReceipt] = useState<string | null>(null);
  const [declined, setDeclined] = useState(false);
  const [routeOpen, setRouteOpen] = useState(false);
  const [brief, setBrief] = useState<BriefItem[] | null>(null);
  const [briefOpen, setBriefOpen] = useState(false);
  const [briefNote, setBriefNote] = useState('');
  const [now, setNow] = useState(Date.now());
  const runStart = useRef<{ attemptId: string | null; at: number } | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const routeBtn = useRef<HTMLButtonElement | null>(null);
  const routePanel = useRef<HTMLDivElement | null>(null);
  // The routing popover: focus moves into it, Escape closes it and focus goes back to its button (FolderControl's pattern).
  useDialogFocus(routeOpen, routePanel, { onEscape: () => setRouteOpen(false), initial: 'panel', returnTo: routeBtn });
  /** What a screen reader hears when a reply has finished: once per reply, never the stream, the timer or a reloaded chat. */
  const [announcement, setAnnouncement] = useState('');
  const lastReply = useRef<{ conv: string | null | undefined; id: string | null } | null>(null);
  const awaitingReply = useRef(false);

  useEffect(() => { if (draft) { setText(draft); onDraftUsed?.(); setTimeout(() => textarea.current?.focus(), 0); } }, [draft]);
  // Phase 0: this window's own conversation. It follows the host's selection only when this window made it, so the
  // panda's panel and the main window never switch each other's chat; each window's is remembered across restarts.
  const ownKey = `pandesh.workspace.${workspace}.conversation`;
  const [own, setOwn] = useState<string | null | undefined>(() => { try { const v = localStorage.getItem(ownKey); return v === null ? undefined : v || null; } catch { return undefined; } });
  useEffect(() => {
    if (!snapshot) return;
    // Only a selection this window made (said explicitly); a snapshot that does not say is not followed, except the
    // main window's very first one (what was selected when the app started).
    if (followsSelection(snapshot.selectedBy, workspace, own !== undefined)) setOwn(snapshot.selectedConversationId ?? null);
  }, [snapshot?.selectedConversationId, snapshot?.selectedBy]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (own !== undefined) { try { localStorage.setItem(ownKey, own ?? ''); } catch { /* ignore */ } } }, [own]); // eslint-disable-line react-hooks/exhaustive-deps
  // A capsule without a conversation yet is a NEW chat (the wand's "new distinct task"), never whatever chat another window
  // selected: its first send asks the host for a new conversation, which it then adopts (P1 scratch run: a fresh wand
  // capsule appended to an older capsule's chat).
  const capsule = workspace.startsWith('capsule:');
  // Room #506/#507: a window that has not chosen a chat is a NEW chat; it never borrows the selection another window made.
  const convId = openConversationId ?? windowConversation(own, workspace, snapshot?.selectedConversationId ?? null, snapshot?.selectedBy);
  type Notice = { text: string; error?: boolean };
  const pendingUser = visibleIn(pendingUserS, convId);
  // The words Pandesh adds to a conversation (result, running step) are in the language of the conversation.
  const lang = languageOf(pendingUser, ...messages.filter((m) => m.role === 'user').map((m) => m.content).reverse().slice(0, 4), messages[messages.length - 1]?.content);
  const say = (en: string, de: string) => (lang === 'de' ? de : en);
  const resultOf = (m: TranscriptMessage) => { const rc = turnReceipts[m.id]; return rc ? resultView(rc, lang, runFor(rc.attemptId)?.plan) : null; };
  /** An answer as it is shown: without the status lines the result line (or its Details) says instead. */
  const shownReply = (m: TranscriptMessage) => (turnReceipts[m.id] ? splitReply(m.content, lang, { lead: showsReceipt(turnReceipts[m.id].state) }) : { text: m.content, notes: [] as string[] });
  /** An answer as it is heard: when it did not work out, that comes first. */
  const spokenReply = (m: TranscriptMessage) => {
    const v = resultOf(m); const text = shownReply(m).text;
    return !v ? text : v.kind === 'checked' || v.kind === 'unchecked' ? `${text}\n\n${v.headline}.` : `${resultSpoken(v, lang)}\n\n${text}`;
  };
  const setPendingUser = (v: string | null) => setPendingUserS(v == null ? null : { value: v, convId });
  const notice = visibleIn(noticeS, convId);
  const setNotice = (v: Notice | null | ((cur: Notice | null) => Notice | null)) => setNoticeS((cur) => {
    const was = cur?.value ?? null;
    const next = typeof v === 'function' ? v(was) : v;
    if (next === was) return cur;
    return next ? { value: next, convId } : null;
  });
  const prevConv = useRef(convId);
  useEffect(() => {
    const prev = prevConv.current; prevConv.current = convId;
    if (prev === convId) return;
    const adopt = convId != null && snapNow.current.running && snapshot?.activeConversationId === convId;
    setPendingUserS((cur) => carryAcross(cur, prev, convId, adopt));
    setNoticeS((cur) => carryAcross(cur, prev, convId, adopt));
  }, [convId]);
  const snapNow = useRef<{ running: boolean; attemptId: string | null }>({ running: false, attemptId: null });
  snapNow.current = { running: Boolean(snapshot?.running), attemptId: snapshot?.attemptId ?? null };
  const runningHere = Boolean(snapshot?.running) && (snapshot?.activeConversationId ?? null) === convId;
  // Build 309: the turn ends before the saved reply has loaded. The streamed text of this chat's last task stays on
  // screen until the transcript load that replaces it clears it, so the answer is swapped in place, with no blank gap.
  // This window's message stands in line behind another chat's task until the host lets it in.
  const otherWorks = Boolean(snapshot?.running) && !runningHere;
  useEffect(() => { if (!busy || !pendingUser) setWaitsForOther(false); else if (otherWorks) setWaitsForOther(true); }, [busy, pendingUser, otherWorks]);
  const settling = !runningHere && Boolean(live.text) && live.attemptId != null && live.attemptId === snapshot?.attemptId && (snapshot?.activeConversationId ?? null) === convId;

  // Open the conversation the user picked so the next send goes there.
  useEffect(() => {
    // A capsule never selects on mount or when it is expanded (ChatGPT review, Room #430: selecting drops a pending prompt and
    // moves the shared selection). It only reads its transcript; the host selects its conversation when it sends (planSubmit).
    if (openConversationId && !workspace.startsWith('capsule:')) void api.openConversation(openConversationId, true).then(() => refresh()).catch((err) => setNotice({ text: errorText(err), error: true }));
  }, [openConversationId]);

  const loadTranscript = async (id: string | null) => {
    if (!id) { setMessages([]); setLoadedFor(null); return; }
    try {
      const opened = await api.openConversation(id, false);
      // The receipts are read after the messages (Core stores both in one step), and shown with them.
      const receipts = fetchTurnReceipts(id);
      const inTime = await Promise.race([receipts, new Promise<undefined>((r) => setTimeout(r, RECEIPT_WAIT_MS))]);
      if (inTime) setTurnReceipts(inTime);
      else void receipts.then((late) => { if (late) setTurnReceipts((cur) => ({ ...cur, ...late })); });
      setMessages(opened.messages.filter((m) => m.role !== 'system'));
      setLoadedFor(id);
      loadFailed.current = false;
      // The chat is on screen now: an earlier "Could not load this chat" no longer describes anything.
      setNotice((cur) => (cur && isLoadFailure(cur.text) ? null : cur));
    } catch (err) {
      loadFailed.current = true;
      setNotice({ text: `${LOAD_FAILURE}${errorText(err)}`, error: true });
    }
  };
  const loadFailed = useRef(false);
  useEffect(() => { if (convId !== loadedFor) void loadTranscript(convId); }, [convId]);
  // The window can ask for the chat before Core has connected (at start, after a restart). The failure used to stay
  // on screen for good; once Core is connected the chat is loaded again and the notice goes with it.
  useEffect(() => { if (snapshot?.coreState === 'connected' && loadFailed.current) void loadTranscript(convId); }, [snapshot?.coreState]);
  // A reply is awaited once a message is sent here or a run starts in this chat; picking another chat ends the wait.
  useEffect(() => { if (runningHere || pendingUser) awaitingReply.current = true; }, [runningHere, pendingUser]);
  useEffect(() => { awaitingReply.current = false; }, [openConversationId]);
  useEffect(() => {
    const said = replyToAnnounce(lastReply.current, loadedFor, messages.map((m) => (m.role === 'assistant' ? { ...m, content: spokenReply(m) } : m)), awaitingReply.current);
    lastReply.current = said.seen;
    if (said.text) { awaitingReply.current = false; setAnnouncement(said.text); }
  }, [messages, loadedFor]);

  useEffect(() => onDesktopEvent((e) => {
    if (e.kind === 'token') {
      if (e.conversationId && e.conversationId !== convId) return;
      setLive((cur) => (cur.attemptId === e.attemptId ? { attemptId: cur.attemptId, text: cur.text + (e.text ?? '') } : { attemptId: e.attemptId ?? null, text: e.text ?? '' }));
      return;
    }
    // Build 326: an error ends the visible turn only when it is about this turn (or none is live); a launcher or model-probe error does not wipe the reply.
    if (endsVisibleTurn(e, snapNow.current) || (e.kind === 'conversation_message' && (!e.conversationId || e.conversationId === convId))) {
      void loadTranscript(convId).then(() => { setLive({ attemptId: null, text: '' }); setPendingUser(null); });
    }
    if (e.kind === 'assistant_approval_changed') void loadBrief();
  }), [convId]);

  // Elapsed time counts from when Core started the attempt (not from when this window first noticed it).
  useEffect(() => {
    if (runningHere) {
      if (!runStart.current || runStart.current.attemptId !== snapshot?.attemptId) {
        const attemptId = snapshot?.attemptId ?? null;
        runStart.current = { attemptId, at: Date.now() };
        if (attemptId) void api.getTaskOverview().then(({ tasks }) => {
          const row = tasks.find((t) => t.attemptId === attemptId);
          const at = Date.parse(row?.startedAt ?? row?.createdAt ?? '');
          if (Number.isFinite(at) && runStart.current?.attemptId === attemptId) { runStart.current = { attemptId, at }; setNow(Date.now()); }
        }).catch(() => undefined);
      }
      const t = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(t);
    }
    runStart.current = null;
    return undefined;
  }, [runningHere, snapshot?.attemptId]);

  // Drop the pending user bubble once the durable transcript has it.
  useEffect(() => {
    if (pendingUser && messages.some((m) => m.role === 'user' && m.content.trim() === pendingUser.trim())) setPendingUser(null);
  }, [messages]);

  // Phase 0: follow new text only while the owner is at the latest; reading earlier, a "Jump to latest" button instead.
  const follow = useStickToBottom(scroller, [messages.length, live.text, pendingUser, runningHere, snapshot?.pendingApproval?.approvalId], convId);

  const loadBrief = async () => {
    try { const b = await api.getAssistantBrief({ external: false }); setBrief(b.home ?? []); } catch { setBrief(null); }
  };
  // Core may still be starting at mount: read the brief again once it connects and after each turn.
  useEffect(() => { if (snapshot?.coreState === 'connected') void loadBrief(); }, [snapshot?.coreState, snapshot?.lastTurnOutcome]);

  const idle = messages.length === 0 && !pendingUser && !runningHere && !live.text;
  const decision = pendingDecision(snapshot, convId);
  // Owner 2026-12-18 (Room #506/#507): approve where you are chatting. A narrow window (the panda's panel, a capsule) also
  // shows an approval waiting in another chat, labelled as such, so the owner never has to go to the main window.
  const otherDecision = !decision && narrow ? pendingDecision(snapshot) : null;
  const barDecision = decision ?? otherDecision;
  // Build 326: a card that was on screen in this chat and is gone without the person answering it here says so, once.
  const lastCard = useRef<{ approvalId: string; convId: string | null } | null>(null);
  const decidedHere = useRef(new Set<string>());
  useEffect(() => {
    const gone = cardGoneNotice(lastCard.current, decision?.approvalId ?? null, convId, decidedHere.current);
    if (gone) setNotice({ text: gone });
    lastCard.current = decision ? { approvalId: decision.approvalId, convId } : null;
  }, [decision?.approvalId, convId]);
  const showDecisionBar = narrow && Boolean(barDecision) && !deciding;

  /** The transcript last put in the composer for review, with its voice turn: sent unchanged, it is still speech. */
  const heldTranscript = useRef<{ text: string; voiceTurnId: string } | null>(null);
  const send = async (spoken?: string, voiceTurnId?: string) => {
    const stagedNow = snapshot?.stagedAttachments ?? [];
    const goal = spoken !== undefined ? spoken.trim() : goalFor(text, stagedNow);
    if (!goal || busy || folder.asking) return;
    const held = heldTranscript.current;
    heldTranscript.current = null;
    // Core is told a message was spoken, so it can ask about a misheard word instead of acting on it.
    const turnId = voiceTurnId ?? (spoken === undefined && held && held.text.trim() === goal ? held.voiceTurnId : undefined);
    // A message that names a folder by its full path: ask whether that folder becomes the workspace (and with which
    // access) before it is sent. While a task runs, the message goes on as before (it is queued or steers the task).
    if (!snapshot?.running) {
      setBusy(true);
      const asking = await folder.askAboutMention(goal, turnId);
      setBusy(false);
      if (asking) {
        setNotice(null);
        setText('');
        if (textarea.current) textarea.current.style.height = 'auto';
        return;
      }
    }
    await submitNow(goal, turnId);
  };

  /** Sends one message to the host (which routes it to Core). */
  const submitNow = async (typed: string, turnId?: string) => {
    setBusy(true);
    setNotice(null);
    setDeclined(false);
    setPendingUser(typed);
    setSentFrom(convId);
    follow.stick();
    setPendingFiles(snapshot?.stagedAttachments ?? []);
    setText('');
    if (textarea.current) textarea.current.style.height = 'auto';
    try {
      // The host puts it in this window's conversation (and refuses rather than steer a task running in another chat).
      // A capsule may put its selection in front of the message; the bubble and a restored draft keep what was typed.
      const goal = onBeforeSend ? await onBeforeSend(typed) : typed;
      if (goal !== typed) setPendingUser(goal); // the saved transcript holds the full text, so the bubble must match it to give way
      // The old chat stays as it is, with everything that came after the message; the changed one starts a chat of its own from there.
      let chat = convId;
      if (editing && editing.chat === convId) {
        if (editing.after) {
          chat = (await api.household('chatFromHere', { id: convId, after: editing.after }) as { id: string }).id;
          await api.openConversation(chat, true);
          onOpenChat?.(chat);
        } else { await api.newConversation(); onNewChat?.(); setMessages([]); setLoadedFor(null); chat = null; }
        setEditing(null);
      }
      const r = await api.submitTask(goal, undefined, turnId, undefined, chat);
      onSent?.();
      if (r?.routed && ROUTED[r.routed]) setNotice({ text: ROUTED[r.routed] });
      refresh();
    } catch (err) {
      setPendingUser(null);
      // Build 326: the typed text goes back only if the composer is still empty; otherwise it stays in the notice.
      const restored = !textNow.current.trim();
      setText((cur) => restoreAfterFailedSend(cur, typed));
      const why = errorText(err);
      if (/^Taken back before it was sent/.test(why)) setNotice({ text: restored ? 'Taken back. Your message is in the box again.' : `Taken back: "${typed}"` });
      else setNotice({ text: notSentNotice(why, typed, restored), error: true });
    } finally {
      setBusy(false);
      textarea.current?.focus();
    }
  };

  // Build 307 (owner 2026-12-08, option 1): on a cloud model Pandesh never sends files from this PC, so "what does this
  // project do" gets "switch to a local model". Under the last reply of a chat on a cloud model, one click switches to a
  // local model (Auto when Core can choose, else the first local model it offers) and sends the last message again.
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id ?? null;
  const localRetry = Boolean(snapshot?.cloud?.selectedModel) && !runningHere && !snapshot?.running;
  const askLocally = async () => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const menu = modelMenu(snapshot);
    const local = menu.options.find((o) => o.value === AUTO_MODEL && !o.disabled) ?? menu.options.find((o) => o.group === 'local' && o.value && !o.disabled);
    if (!lastUser || !local) { setNotice({ text: 'No local model is available on this PC right now.', error: true }); return; }
    try { await api.selectModel(local.value); } catch (err) { setNotice({ text: `Could not switch to a local model: ${errorText(err)}`, error: true }); return; }
    refresh();
    await submitNow(lastUser.content);
  };

  const stop = async () => {
    // Set before the request: Core can confirm the cancel before cancel() resolves.
    stopRequested.current = true;
    setNotice({ text: say('Stopping…', 'Wird angehalten…') });
    try { await api.cancel(); refresh(); } catch (err) { stopRequested.current = false; setNotice({ text: errorText(err), error: true }); }
  };
  const stopRequested = useRef(false);
  // Replace "Stop requested" with what Core actually recorded once the turn ends.
  useEffect(() => {
    if (!stopRequested.current || runningHere || !snapshot?.lastTurnOutcome) return;
    stopRequested.current = false;
    const o = snapshot?.lastTurnOutcome;
    // How it ended stands under the answer; only a task that was faster than the stop needs a word here.
    setNotice(o === 'cancelled' ? null : { text: say('It had already ended before it could be stopped.', 'Es war schon zu Ende, bevor es angehalten werden konnte.') });
  }, [runningHere, snapshot?.lastTurnOutcome]);
  // "Approved … Core runs it now" is true only while the turn runs; once it ends the answer speaks for itself.
  const approvedNotice = useRef(false);
  useEffect(() => {
    if (!approvedNotice.current || runningHere) return;
    approvedNotice.current = false;
    setNotice((n) => (n && n.text.startsWith('Approved:') ? null : n));
  }, [runningHere]);

  const resolve = async (resolution: 'approved' | 'rejected', rememberFolder = false, which = decision) => {
    const decision = which;
    if (!decision) return;
    decidedHere.current.add(decision.approvalId);
    setDeciding(true);
    try {
      if (decision.kind === 'tool') await api.resolveApproval(decision.approvalId, resolution, rememberFolder ? { rememberFolder: true } : undefined);
      else if (decision.kind === 'image') await api.resolveImageApproval(decision.approvalId, resolution);
      else await api.resolveWeatherApproval(decision.approvalId, resolution);
      setDeclined(resolution === 'rejected');
      approvedNotice.current = resolution === 'approved';
      setNotice({ text: resolution === 'approved' ? `Approved${rememberFolder ? ' for 90 days (revoke in Permissions)' : ''}: ${decision.title}. Core runs it now.` : `Declined: ${decision.title}. Nothing was run.` });
    } catch (err) {
      setNotice({ text: `The decision was not recorded: ${approvalRefusalText(errorText(err)).replace(/^Not recorded: /, '')}`, error: true });
    } finally {
      setDeciding(false);
      refresh();
    }
  };

  const runBrief = async (item: BriefItem, action: BriefAction) => {
    try {
      if (action.kind === 'resolve_approval' && action.approvalId) {
        const rejecting = /reject|deny|decline|don't/i.test(action.label);
        await api.resolveAssistantApproval(action.approvalId, rejecting ? 'rejected' : 'approved');
        setBriefNote(`${item.title}: ${rejecting ? 'declined' : 'approved'}.`);
      } else if (action.kind === 'open_conversation' && action.conversationId) {
        await api.openConversation(action.conversationId, true); refresh(); setBriefNote('');
      } else if (action.kind === 'stop_task' && action.attemptId) {
        const r = await api.cancelTask(action.attemptId); setBriefNote(r.requested ? 'Stop requested.' : 'It could not be stopped any more.');
      } else if (action.kind === 'resume_task' && action.attemptId) {
        await api.resumeTask(action.attemptId); setBriefNote('Resumed.');
      } else if (action.kind === 'refresh_brief') {
        setBriefNote('');
      } else {
        onOpenBoard(); return;
      }
    } catch (err) {
      setBriefNote(`${item.title}: ${errorText(err)}`);
    }
    await loadBrief();
  };

  const activities = (snapshot?.workspaceActivities ?? []).filter((a) => a.conversationId === convId);
  // Apps this chat made (create_personal_app): one "Open app" button each, the newest last, no repeats.
  const spellsMade = activities.some((a) => a.state === 'completed' && a.preview?.spell);
  const proofsMade = activities.some((a) => a.state === 'completed' && a.preview?.proof);
  const openApps = [...new Map(activities.filter((a) => a.state === 'completed' && a.preview?.personalApp).map((a) => [a.preview!.personalApp!.appId, a.preview!.personalApp!])).values()];
  // The Workshop: what Pandesh made in this chat, opened in a viewer that fits it (third context beside Chat and Activity).
  const workshop = useWorkshop(convId, snapshot?.coreState === 'connected' || snapshot?.coreState === 'ready');
  // Never while a decision waits: the full view replaces the transcript, where the approval card is.
  const workshopFull = Boolean(workshop.ui && workshop.ui.mode === 'full' && !narrow && !decision);
  // A picture or clip that just finished opens in the Studio by itself (Core's own Workshop tools ask the window to open
  // what they made). Artifacts that existed when the chat was opened never reopen on their own.
  const seenMedia = useRef<{ conv: string | null; ids: Set<string> } | null>(null);
  useEffect(() => {
    const media = activities.filter((a) => a.state === 'completed' && (a.preview?.kind === 'image' || a.preview?.kind === 'video')).flatMap((a) => a.preview?.artifactIds ?? []);
    if (!seenMedia.current || seenMedia.current.conv !== convId) { seenMedia.current = { conv: convId, ids: new Set(media) }; return; }
    const fresh = media.filter((id) => !seenMedia.current!.ids.has(id));
    if (!fresh.length) return;
    for (const id of fresh) seenMedia.current.ids.add(id);
    void workshop.refresh().then((list) => {
      const target = list.find((w) => w.versions.some((v) => v.artifactId === fresh[fresh.length - 1]));
      if (target) workshop.setUi({ workshopId: target.workshopId, artifactId: fresh[fresh.length - 1], mode: workshop.ui?.mode ?? 'side' });
    });
  }, [activities.map((a) => `${a.id}:${a.state}`).join(','), convId]);
  useRuns(); // re-render on every live-run change
  const liveRun = runningHere && snapshot?.attemptId ? (runFor(snapshot.attemptId) ?? newRun(snapshot.attemptId, runStart.current?.at ?? now)) : null;
  const lastTaskId = [...activities].reverse().find((a) => a.taskId)?.taskId ?? null;
  const sameChat = (snapshot?.activeConversationId ?? null) === convId;
  const shownRun = liveRun ?? (!runningHere ? ((lastTaskId ? runFor(lastTaskId) : null) ?? (sameChat ? runFor(snapshot?.attemptId) : null)) : null);
  // Activity is opened on request only, and never over an approval (chatPaneModel.ts).
  const hasRecord = activities.length > 0 || runningHere || shownRun != null || messages.length > 0;
  const asideOpen = computeAsideOpen({ forcedOpen, hasContent: hasRecord, decisionPending: Boolean(barDecision), overlays: narrow });
  useEffect(() => { setForcedOpen(false); setFocusReceipt(null); }, [convId]);
  const openActivity = (receiptFor: string | null = null) => { setFocusReceipt(receiptFor); setForcedOpen(true); };
  const closeActivity = () => { setForcedOpen(false); setFocusReceipt(null); };
  // Resizable split between the chat and the side pane. When the area is too narrow for both minimums the pane overlays the chat, as on a narrow window.
  const wsSide = Boolean(workshop.ui) && !workshopFull;
  const split = useSidePaneSplit(!narrow && (wsSide || asideOpen), wsSide && asideOpen ? 420 : 0);
  const paneNarrow = narrow || split.cramped;
  /** A pane that lies over the chat (a narrow or cramped window) steps aside while a decision waits. */
  const paneCovers = paneNarrow && Boolean(barDecision);
  const step = [...activities].reverse().find((a) => a.state === 'running');
  const modelLabel = describeModel(snapshot);
  const isLocal = (snapshot?.provider ?? snapshot?.selectedInferenceProvider ?? 'ollama') === 'ollama';
  const routeLabel = `${isLocal ? 'Local' : 'Cloud'} · ${modelLabel}`;
  const coreDown = snapshot && snapshot.coreState !== 'connected' && snapshot.coreState !== 'ready';
  const needs = brief?.length ?? 0;
  const [controlNotice, setControlNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const attach = useAttachments({ snapshot, refresh, onNotice: setControlNotice, disabled: Boolean(coreDown) || !snapshot });
  const controls = useComposerControls({ snapshot, refresh, onNotice: setControlNotice, disabled: Boolean(coreDown) || !snapshot });
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (controls.pendingCloud) { wasConfirming.current = true; setRouteOpen(false); return; }
    if (wasConfirming.current && (!document.activeElement || document.activeElement === document.body)) routeBtn.current?.focus();
    wasConfirming.current = false;
  }, [controls.pendingCloud]);
  const folder = useFolderControl({
    snapshot, refresh, onNotice: setControlNotice, disabled: Boolean(coreDown) || !snapshot,
    onSendHeld: (held, turnId) => submitNow(held, turnId),
    onRestoreText: (held) => { setText(held); setTimeout(() => textarea.current?.focus(), 0); },
  });

  const awaitingSpokenAnswer = useRef<string | null>(null);
  const voice = useVoice({
    onTranscript: (t, needsReview, reasons, voiceTurnId) => {
      if (needsReview) {
        heldTranscript.current = { text: t, voiceTurnId };
        setText(t); setNotice({ text: `Check what was heard before sending${reasons.length ? `: ${reasons.join(', ')}` : ''}.` }); textarea.current?.focus(); return;
      }
      awaitingSpokenAnswer.current = t;
      void send(t, voiceTurnId);
    },
  });
  // Speak the answer to a spoken turn when Speak replies is on (existing voice mode).
  useEffect(() => {
    const asked = awaitingSpokenAnswer.current;
    if (!asked || runningHere || !snapshot?.voiceMode) return;
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const lastAnswer = [...messages].reverse().find((m) => m.role === 'assistant');
    if (lastUser?.content.trim() === asked.trim() && lastAnswer && messages.indexOf(lastAnswer) > messages.indexOf(lastUser)) {
      awaitingSpokenAnswer.current = null;
      // Build 291: speechChunks cleans the text for speech (links, code, Markdown, numbers, money, dates).
      void voice.speak(spokenReply(lastAnswer).slice(0, 1600));
    }
  }, [messages.length, runningHere, snapshot?.voiceMode]);
  const speechReady = snapshot?.localSpeech?.capability === 'available';
  const speechBlocker = String((snapshot?.localSpeech as { blocker?: string } | undefined)?.blocker ?? 'Local speech recognition is not available.');

  // The host heard the wake word: the question is an ordinary voice turn (VAD capture, local Whisper, sent with its
  // voice turn id so Core knows it was spoken). Classic UI: beginVadUtterance('wake').
  useEffect(() => {
    if (!wakeTurn) return;
    onWakeTurnTaken?.();
    if (voice.state === 'listening' || voice.state === 'transcribing') return;
    // The footer notice shows on the home screen too (the transcript notice does not).
    if (!speechReady) { setControlNotice({ text: `Heard the wake word, but local speech recognition is not available: ${speechBlocker}`, error: true }); return; }
    void voice.listen('wake');
  }, [wakeTurn?.id]);
  const voiceBusy = busy || voice.state === 'listening' || voice.state === 'transcribing' || voice.state === 'speaking';
  const composerHidden = showDecisionBar || voice.state === 'listening' || voice.state === 'transcribing' || voice.state === 'speaking';
  const running = runningHere ? liveLine({ run: liveRun, plan: liveRun?.plan, stepTitle: step ? doingWords(step, lang) : null, awaitingApproval: Boolean(snapshot?.awaitingApproval), hasText: Boolean(live.text), now, lang }) : null;
  const ended = runningHere ? null : endedView({ outcome: sameChat ? snapshot?.lastTurnOutcome ?? null : null, run: shownRun, blockedReason: snapshot?.blockedReason ?? null, declined, lang });
  // The result under the last answer already says that this turn did not work out: it is not said a second time.
  const lastMessage = messages[messages.length - 1];
  const lastResult = lastMessage?.role === 'assistant' ? resultOf(lastMessage) : null;
  const endedAttempt = snapshot?.attemptId ?? shownRun?.attemptId;
  const endedSaid = Boolean(lastResult && turnReceipts[lastMessage.id].attemptId === endedAttempt && /^(?:partly|not_done|stopped|unknown)$/.test(lastResult.kind));
  useEffect(() => { onVoiceBusy?.(voiceBusy); }, [voiceBusy]);
  useEffect(() => () => onVoiceBusy?.(false), []);
  const wakeStatus = wake?.status;
  /** The wake failure the person already dismissed (shown again only if the reason changes). */
  const [wakeFailureSeen, setWakeFailureSeen] = useState<string | null>(null);
  const wakeAction = (work: () => Promise<void>) => { void work().catch((err) => setControlNotice({ text: `Wake word: ${errorText(err)}`, error: true })); };

  /** What is copied with an answer that did not work out: the answer alone could read as if it had. */
  const copiedResult = (m: TranscriptMessage) => { const v = resultOf(m); return v && !/^(?:checked|unchecked)$/.test(v.kind) ? `\n\n${v.headline}.` : ''; };
  const resultCard = (m: TranscriptMessage) => {
    const rc = turnReceipts[m.id];
    // Core may still be checking the turn it has just answered: its result comes when it ends.
    if (!rc || (runningHere && rc.attemptId === snapshot?.attemptId)) return null;
    const view = resultOf(m);
    if (!view) return <Folded notes={shownReply(m).notes} lang={lang} />;
    const h = receiptHandlers(rc);
    // The next step belongs to the last answer only, and only while nothing runs.
    const next = m.id === lastAssistantId && !snapshot?.running ? (step: Exclude<NextStep, null>) => (step === 'reply' ? textarea.current?.focus() : h.onRetry()) : undefined;
    return <ResultLine view={view} lang={lang} note={receiptNote[rc.attemptId]} busy={busy} handlers={{ onOpen: h.onOpen, onUndo: h.onUndo, onNext: next, onDetails: () => openActivity(m.id) }} />;
  };

  const editNote = editing && editing.chat === convId ? (
    <div className="notice" role="status">Sending goes on from this message in a new chat. The old one stays as it is, and files already changed stay changed. <button type="button" className="btn link small" onClick={() => { setEditing(null); setText(''); }}>Cancel</button></div>
  ) : null;
  const composer = (
    <div className={`composer${canSend(text, attach.staged) ? ' has-text' : ''}`} onPaste={attach.onPaste}>
      {attach.button}
      <label className="sr-only" htmlFor="v2-ask">Message Pandesh</label>
      <textarea id="v2-ask" ref={textarea} rows={1} value={text} placeholder={attach.staged.length ? 'Add a message about your file (optional)…' : wakeStatus?.kind === 'listening' ? `Ask Pandesh… or say “${wakeStatus.phrase}”` : 'Ask Pandesh…'} disabled={Boolean(coreDown)}
        onChange={(e) => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`; }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      <button type="button" className="icon-btn" aria-label={VOICE_LABELS.talkFull} title={speechReady ? `${VOICE_LABELS.talkFull} (local speech recognition)` : speechBlocker} disabled={!speechReady || Boolean(coreDown)} onClick={() => void voice.listen()}><Icon name="mic" /></button>
      <button type="button" className={`icon-btn send-btn${canSend(text, attach.staged) && !folder.asking ? ' ready' : ''}`} title={folder.asking ? 'Answer the folder question first' : 'Send (Enter)'} aria-label="Send" disabled={!canSend(text, attach.staged) || busy || folder.asking} onClick={() => void send()}><Icon name="send" /></button>
    </div>
  );

  const route = (
    <div className="route-wrap">
      <button type="button" ref={routeBtn} className="route-btn" aria-expanded={routeOpen} aria-haspopup="dialog" title={snapshot?.modelServerReachable === false ? `${routeLabel}: the model server is not answering` : `${routeLabel}: model and how this chat is routed`} onClick={() => setRouteOpen(!routeOpen)}>
        <span className="dot" style={{ width: 6, height: 6, background: snapshot?.modelServerReachable === false ? 'var(--danger)' : 'var(--pulse)' }} aria-hidden="true" />
        <span>{snapshot?.model && !snapshot.modelIsAuto ? `${isLocal ? 'Local' : 'Cloud'} · ${shortModelName(snapshot.model)}` : routeLabel}</span>
      </button>
      {routeOpen && (
        <div ref={routePanel} className="popover route-pop" role="dialog" aria-label="How this chat is routed">
          <div className="kv"><span className="k">Provider</span><span>{isLocal ? `Local · ${localEngineName(snapshot)} on this PC` : `Cloud · ${snapshot?.provider}`} (in use now)</span></div>
          <div className="kv"><span className="k">Model</span><span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 }}><span style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{modelLabel}</span>{!composerHidden && <button type="button" className="btn small" disabled={Boolean(controls.modelLocked)} onClick={() => { setRouteOpen(false); controls.openModelMenu(); }}>Change model</button>}{!composerHidden && controls.modelLocked && <span style={{ color: 'var(--muted)', fontSize: 13 }}>{controls.modelLocked}</span>}</span></div>
          {onOpenSettings && <div className="kv"><span className="k">Change</span><span><button type="button" className="btn small" onClick={() => { setRouteOpen(false); onOpenSettings(); }}>Model and permission settings</button></span></div>}
          {snapshot?.modelServerReachable === false && <div className="kv"><span className="k">Model server</span><span>Not answering</span></div>}
          <div className="kv"><span className="k">Outward actions</span><span>{snapshot?.permission?.mode === 'plan' ? 'None: Plan only changes nothing' : snapshot?.permission?.mode === 'auto' ? 'Ask you first, except what Auto covers' : 'Ask you first (approval rules)'}</span></div>
          <div className="kv"><span className="k">Speech</span><span>{speechReady ? `Local recognition ready${(snapshot?.localSpeech as { engine?: string } | undefined)?.engine ? ` (${(snapshot?.localSpeech as { engine?: string }).engine})` : ''}` : speechBlocker}</span></div>
          <div className="kv"><span className="k">Speak replies</span><span><button type="button" className="btn small" onClick={() => void voice.setVoiceMode(!snapshot?.voiceMode).then(refresh)}>{snapshot?.voiceMode ? 'On — turn off' : 'Off — turn on'}</button></span></div>
          {wake && snapshot?.wakeWord && (
            <div className="kv"><span className="k">Wake word</span>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <span>{wake.status.text}</span>
                {wake.status.kind !== 'unavailable' && (
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {wake.status.kind === 'off'
                      ? <button type="button" className="btn small" onClick={() => wakeAction(() => wake.setEnabled(true))}>Turn on</button>
                      : <>
                          <button type="button" className="btn small" onClick={() => wakeAction(() => wake.setMuted(!wake.status.muted))}>{wake.status.muted ? 'Unmute' : 'Mute'}</button>
                          <button type="button" className="btn small" onClick={() => wakeAction(() => wake.setEnabled(false))}>Turn off</button>
                        </>}
                  </span>
                )}
              </span>
            </div>
          )}
          {snapshot?.modelNote && <div className="kv"><span className="k">Note</span><span>{snapshot.modelNote}</span></div>}
        </div>
      )}
    </div>
  );

  return (
    <div ref={split.wrapRef} className={`split-wrap${split.split ? ' is-split' : ''}${split.split && !wsSide ? ' only-aside' : ''}`} style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', position: 'relative' }}>
    <div style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
      <div className="topbar">
        {onToggleHistory
          ? (!historyOpen && <button type="button" className="ghost-icon" title="Show conversations" aria-label="Show conversations" aria-expanded={false} onClick={onToggleHistory}><Icon name="chats" size={18} /></button>)
          : <button type="button" className="ghost-icon" title="Chats (Ctrl K)" aria-label="Open chats" onClick={onOpenPalette}><Icon name="chats" size={18} /></button>}
        <span className="title">{idle ? 'New chat' : 'Chat'}</span>
        {snapshot?.selectedAgentId && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '2px 4px 2px 10px', border: '1px solid var(--pulse)', borderRadius: 999, fontSize: 13 }}>
            Talking to {AGENT_NAMES[snapshot.selectedAgentId] ?? snapshot.selectedAgentId}
            <button type="button" className="btn small" style={{ height: 26 }} onClick={() => void api.household('selectAgent', { agentId: null }).then(refresh)}>Back to Pandesh</button>
          </span>
        )}
        <span className="grow" />
        {route}
        {(workshop.list.length > 0 || workshop.ui) && (
          <button type="button" className="btn small" aria-pressed={Boolean(workshop.ui)} title="What Pandesh made in this chat, to look at, change and export"
            onClick={() => workshop.setUi(workshop.ui ? null : { workshopId: workshop.list[0]?.workshopId ?? null, artifactId: null, mode: 'side' })}>
            Studio{workshop.list.length ? ` · ${workshop.list.length}` : ''}
          </button>
        )}
        {convId && (openTasksByChat?.[convId] ?? 0) > 0 && <button type="button" className="btn small" title="Tasks started from this chat that are still open, in Work" onClick={onOpenBoard}>Tasks · {openTasksByChat![convId]}</button>}
        {hasRecord && <button type="button" className="btn small" aria-expanded={asideOpen} disabled={narrow && Boolean(barDecision)} title={narrow && barDecision ? 'Answer the approval first' : 'Steps, checks and technical details for this chat'} onClick={() => (asideOpen ? closeActivity() : openActivity())}>Activity</button>}
        {workspace === 'main' && <button type="button" className="ghost-icon" title="Open this chat in its own window" aria-label="Open this chat in its own window" disabled={!convId || !api.capsuleOpen} onClick={() => { if (convId) void api.capsuleOpen?.(convId).catch(() => undefined); }}><Icon name="popout" size={18} /></button>}
        <button type="button" className="ghost-icon" title="New chat" aria-label="New chat" onClick={() => { void api.newConversation().then(() => { onNewChat?.(); setMessages([]); setLoadedFor(null); refresh(); }); }}><Icon name="plus" size={18} /></button>
        <button type="button" className="search-btn" title="Search everything (Ctrl K)" onClick={onOpenPalette}><Icon name="search" size={16} /><span>Search</span>{!narrow && <kbd>Ctrl K</kbd>}</button>
      </div>

      <div className={`body${idle && !decision && !narrow && !workshopFull ? ' idle-wide' : ''}${workshopFull ? ' ws-full' : ''}`}>
        <div className="spacer-v" />
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
        {coreDown && (
          <div className="notice error" role="alert" style={{ marginBottom: 12 }}>
            Pandesh Core is {coreStateLine(snapshot?.coreState, snapshot?.coreDetail)}. <button type="button" className="btn link" onClick={() => void api.retryCoreConnection().then(refresh)}>Try again</button>
          </div>
        )}
        {snapshotError && <div className="notice error" role="alert">{snapshotError}</div>}

        {workshopFull ? (
          <WorkshopPanel conversationId={convId} workshop={workshop} narrow={narrow} />
        ) : idle && !decision ? (
          <div className="hero-wrap">
            <div className="hero">
              <div className="dateline"><Mark size={28} /><span>{new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}</span></div>
              <h1>{greeting()}</h1>
              {(briefInShell || brief === null) && <p>Ask me anything. I use local models by default; you decide what else is allowed.</p>}
              {!briefInShell && brief && needs === 0 && <p>Nothing needs you right now.</p>}
              {!briefInShell && brief && needs > 0 && (
                <button type="button" className="btn" style={{ alignSelf: 'flex-start', borderRadius: 19, display: 'flex', alignItems: 'center', gap: 10 }} aria-expanded={briefOpen} onClick={() => setBriefOpen(!briefOpen)}>
                  <span className="dot attention" aria-hidden="true" />{needs === 1 ? '1 thing needs you' : `${needs} things need you`}<span style={{ color: 'var(--muted)', fontSize: 14 }}>{briefOpen ? 'Hide' : 'Show'}</span>
                </button>
              )}
              {!briefInShell && brief && briefOpen && needs > 0 && (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0, border: '1px solid var(--line)', borderRadius: 12, background: 'var(--surface)' }}>
                  {brief.map((item, i) => (
                    <li key={item.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px 12px', padding: '12px 14px', borderBottom: i < brief.length - 1 ? '1px solid var(--line)' : 0 }}>
                      <span className={`dot ${item.stance === 'fact' && /fail|error/i.test(item.state) ? 'danger' : 'attention'}`} aria-hidden="true" />
                      <div style={{ flex: '1 1 200px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        <span style={{ fontWeight: 500 }}>{item.title}</span>
                        <span style={{ fontSize: 13.5, color: 'var(--muted)' }}>{item.detail} · {item.source.label}, checked {timeOf(item.source.checkedAt)}</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {item.actions.map((a) => <button key={a.kind + a.label} type="button" className="btn small" onClick={() => void runBrief(item, a)}>{a.label}</button>)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <p role="status" aria-live="polite" style={{ margin: 0, fontSize: 14, minHeight: 1 }}>{briefNote}</p>
            </div>
          </div>
        ) : (
          <div className="transcript" ref={scroller} {...follow.bind}>
            {/* role="log" names the transcript; it is not live itself, so opening a chat does not read out its whole
                history. Finished replies are announced once by the hidden status line at the top of the chat body. */}
            <div className="transcript-inner" role="log" aria-live="off" aria-label="Conversation">
              <div />
              {messages.map((m, i) => (
                <React.Fragment key={m.id}>
                  {i === 0 || dayKeyOf(messages[i - 1]?.createdAt) !== dayKeyOf(m.createdAt)
                    ? <div className="day-sep" aria-hidden="true"><span>{dayLabelOf(m.createdAt)}</span></div>
                    : null}
                  {m.role === 'user'
                    ? <div className="msg-user">{m.content}{m.attachments?.length ? <AttachmentChips items={m.attachments} /> : null}<span className="msg-time">{!snapshot?.running && !m.attachments?.length && onOpenChat ? <button type="button" className="btn link small msg-edit" title="Change this message and go on from here" onClick={() => { setEditing({ after: messages[i - 1]?.id ?? null, chat: convId }); setText(m.content); textarea.current?.focus(); }}>Edit</button> : null}{timeOf(m.createdAt)}</span></div>
                    : (
                  <div key={m.id} className="msg-assistant" data-msg={m.id}>
                    <Mark />
                    <div className="content">
                      <Markdown text={shownReply(m).text} />
                      <div className="meta">
                        {/* Build 249: Copy the whole reply (Markdown text + the formatting as shown), on every reply, old ones too. */}
                        <CopyButton label="Copy" getText={() => `${shownReply(m).text}${copiedResult(m)}`} getHtml={() => { const html = richHtmlOf(document.querySelector(`[data-msg="${m.id}"] .md-body`)); return html && copiedResult(m) ? `${html}<p>${copiedResult(m).trim()}</p>` : html; }} />
                        <span>{timeOf(m.createdAt)}</span>
                        {/* Build 307 (owner, option 1): a cloud model never reads files on this PC; one click asks again locally. */}
                        {localRetry && m.id === lastAssistantId && (
                          <button type="button" className="btn link small" disabled={busy} title="Cloud models never get files from this PC. This switches the chat to a model on this PC and sends your last message again."
                            onClick={() => void askLocally()}>Ask a local model instead</button>
                        )}
                      </div>
                      {resultCard(m)}
                      {m.id === lastAssistantId && m.choices?.length && !snapshot?.running && !pendingUser ? (
                        <div className="reply-choices" role="group" aria-label="Answers to choose from">
                          {m.choices.map((c) => <button key={c} type="button" className="btn small" disabled={busy} onClick={() => { const draft = text; void send(c).then(() => { if (draft.trim()) setText((cur) => cur || draft); }); }}>{c}</button>)}
                        </div>
                      ) : null}
                    </div>
                  </div>
                    )}
                </React.Fragment>
              ))}
              {pendingUser && !(waitsForOther && sentFrom !== convId) && <div className="msg-user"><span className="sr-only">Sending: </span>{pendingUser}{pendingFiles.length ? <AttachmentChips items={pendingFiles} /> : null}</div>}
              {pendingUser && waitsForOther && (
                <div className="notice" role="status">Waiting for the task in another chat. This starts by itself when that one ends.{sentFrom !== convId ? ` It goes to the chat you sent it from: “${pendingUser.slice(0, 60)}”.` : ''} <button type="button" className="btn link" onClick={() => void api.takeBackSend?.()}>Take it back</button></div>
              )}
              {receipt && (
                <div style={{ margin: '16px 0' }}>
                  <ResultLine view={missionResultView(receipt, lang)} lang={lang} handlers={{ onDetails: () => openActivity() }} />
                  <button type="button" className="btn link" onClick={() => setReceipt(null)}>{say('Hide this result', 'Dieses Ergebnis ausblenden')}</button>
                </div>
              )}
              {rehearsalPlan && (
                <div style={{ margin: '16px 0' }}>
                  <RehearsalPane plan={rehearsalPlan} onAuthorize={() => { void (async () => { try { await api.household('apply', { id: rehearsalPlan.planId, digest: rehearsalPlan.digest }); setRehearsalPlan(null); } catch { /* ignore */ } })(); }} onCancel={() => setRehearsalPlan(null)} />
                </div>
              )}
              {(runningHere || settling) && live.text && (
                <div className="msg-assistant">
                  <Mark />
                  <div className="content"><p className="text">{withoutChoicesLine(live.text)}</p></div>
                </div>
              )}
              {ended && !endedSaid && <div role="status"><ResultLine view={ended.view} lang={lang} raw={ended.raw} /></div>}
              {decision && (
                <section className="approval" aria-label={`Approval needed: ${decision.title}`}>
                  <div className="approval-head"><span className="dot attention" aria-hidden="true" /><span className="title">Needs your OK · {decision.title}</span></div>
                  <dl>{decision.rows.filter(([k]) => decision.kind !== 'tool' || (k !== 'Tool' && k !== 'Action')).map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd className={k === 'Affects' ? 'code' : undefined} style={{ whiteSpace: 'pre-wrap' }}>{v}</dd></React.Fragment>)}</dl>
                  {decision.detail && <div className="detail">{decision.detail}</div>}
                  {!narrow && (
                    <div className="actions">
                      <button type="button" className="btn primary" disabled={deciding} onClick={() => void resolve('approved')}>{decision.allowLabel}</button>
{decision.toolName === 'request_search_permission' && <button type="button" className="btn" disabled={deciding} onClick={() => void resolve('approved', true)}>Always allow reading this folder (90 days)</button>}
                      <button type="button" className="btn" disabled={deciding} onClick={() => void resolve('rejected')}>Don't allow</button>
                    </div>
                  )}
                  <div className="foot">Nothing runs until you choose.</div>
                </section>
              )}
              {notice && <div className={`notice${notice.error ? ' error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</div>}
            </div>
            <JumpToLatest show={follow.away} fresh={follow.fresh} onJump={follow.jump} />
          </div>
        )}

        <div className="footer">
          <div className="footer-inner">
            <MissionDock conversationId={convId} narrow={narrow} onReport={(missionId) => { void loadTranscript(convId); if (missionId) void fetchReceipt(missionId); else void (async () => {
              try {
                const r = await api.household('missions', { conversationId: convId ?? undefined }) as { missions: Array<{ id: string; status: string }> };
                const done = (r.missions ?? []).find((m) => m.status === 'completed' || m.status === 'completed_with_issues' || m.status === 'failed');
                if (done) void fetchReceipt(done.id);
              } catch { /* ignore */ }
            })(); }} />
            {/* One line while a task runs, always in the same place, with Stop in reach whatever is scrolled or waiting. The plan and the steps are in Activity. */}
            {running && (
              <div className="thinking run-bar" role="group" lang={lang} aria-label={say('Pandesh is working', 'Pandesh arbeitet')}>
                <span className={`dot${running.quietTooLong || snapshot?.awaitingApproval ? ' attention' : ''}`} aria-hidden="true" />
                <span className="what" title={running.text}>{running.text}</span>
                {running.progress && <span className="progress-words" role="status">{running.progress}</span>}
                <button type="button" className="btn small" aria-label={say('Stop the running task', 'Stopp: laufende Aufgabe anhalten')} onClick={() => void stop()}>{say('Stop', 'Stopp')}</button>
              </div>
            )}
            {!showDecisionBar && controls.panel}
            {!showDecisionBar && folder.card}
            {/* On the home screen there is no transcript to hold a send error, so it shows here. */}
            {idle && !decision && notice && <div className={`notice${notice.error ? ' error' : ''}`} role={notice.error ? 'alert' : 'status'} style={{ margin: 0 }}>{notice.text} <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} onClick={() => setNotice(null)}>OK</button></div>}
            {controlNotice && <div className={`notice${controlNotice.error ? ' error' : ''}`} role={controlNotice.error ? 'alert' : 'status'} style={{ margin: 0 }}>{controlNotice.text} <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} onClick={() => setControlNotice(null)}>OK</button></div>}
            {wakeStatus?.kind === 'failed' && wakeFailureSeen !== wakeStatus.reason && <div className="notice error" role="alert" style={{ margin: 0 }}>The wake word is not listening: {wakeStatus.reason}. <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} onClick={() => setWakeFailureSeen(wakeStatus.reason ?? null)}>OK</button></div>}
            {showDecisionBar && barDecision ? (
              <div className="decision-bar" role="group" aria-label={`Decide: ${barDecision.title}${decision ? '' : ' (another chat)'}`}>
                <div style={{ fontSize: 14, color: 'var(--muted)', width: '100%' }}>{decision ? barDecision.title : `From another chat: ${barDecision.title}`}{barDecision.detail ? ` · ${barDecision.detail.slice(0, 140)}` : ''}</div>
                <button type="button" className="btn primary" disabled={deciding} onClick={() => void resolve('approved', false, barDecision)}>{barDecision.allowLabel}</button>
{barDecision.toolName === 'request_search_permission' && <button type="button" className="btn" disabled={deciding} onClick={() => void resolve('approved', true, barDecision)}>Always allow reading this folder (90 days)</button>}
                <div className="row"><button type="button" className="btn" disabled={deciding} onClick={() => void resolve('rejected', false, barDecision)}>Don't allow</button></div>
              </div>
            ) : voice.state === 'listening' || voice.state === 'transcribing' ? (
              <div className="composer" role="status" aria-live="polite" style={{ borderColor: 'var(--pulse)', alignItems: 'center', flexWrap: 'wrap', gap: '10px 14px', padding: '12px 14px' }}>
                <span aria-hidden="true" style={{ display: 'flex', gap: 3, alignItems: 'center', height: 22 }}>{[8, 18, 12, 22, 10].map((h, i) => <span key={i} style={{ width: 3, height: voice.heard ? h : 4, borderRadius: 2, background: 'var(--pulse)' }} />)}</span>
                <span style={{ flex: '1 1 160px', display: 'flex', flexDirection: 'column' }}><strong style={{ fontWeight: 500 }}>{voice.state === 'listening' ? 'Listening…' : 'Transcribing on this PC…'}</strong><span style={{ fontSize: 14, color: 'var(--muted)' }}>{voice.state === 'listening' ? (voice.heard ? 'Stops when you pause' : voice.source === 'wake' ? `Heard “${wakeStatus?.phrase ?? 'Hey Jarvis'}”. Ask your question.` : 'Speak now') : 'Local Whisper'}</span></span>
                <button type="button" className="btn small" onClick={() => { void voice.stopListening(); textarea.current?.focus(); }}>Type instead</button>
                {voice.state === 'listening' && <button type="button" className="btn small" onClick={() => void voice.stopListening()}>Stop listening</button>}
              </div>
            ) : voice.state === 'speaking' ? (
              <div className="composer" role="status" aria-live="polite" style={{ alignItems: 'center', flexWrap: 'wrap', gap: '10px 14px', padding: '12px 14px' }}>
                <span className="dot" aria-hidden="true" style={{ width: 10, height: 10 }} />
                <span style={{ flex: '1 1 160px', display: 'flex', flexDirection: 'column' }}><strong style={{ fontWeight: 500 }}>Speaking</strong><span style={{ fontSize: 14, color: 'var(--muted)' }}>{(snapshot as { speechInterrupt?: { spokenBargeIn?: boolean } } | null)?.speechInterrupt?.spokenBargeIn ? 'Talk over me or press Stop.' : 'Press Stop to interrupt.'}</span></span>
                <button type="button" className="btn small" onClick={() => voice.stopSpeaking()}>Stop speaking</button>
              </div>
            ) : (
              <>
                {voice.state === 'interrupted' && <div role="status" style={{ alignSelf: 'flex-start', display: 'flex', alignItems: 'center', gap: 8, padding: '4px 12px', borderRadius: 999, background: 'var(--raised)', fontSize: 14 }}>Stopped speaking. <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} onClick={() => voice.clear()}>OK</button></div>}
                {voice.state === 'error' && <div role="alert" className="notice error" style={{ margin: 0 }}>{voice.detail} <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} onClick={() => voice.clear()}>OK</button></div>}
                {voice.state === 'idle' && voice.detail && <div role="status" style={{ fontSize: 14, color: 'var(--muted)' }}>{voice.detail}</div>}
                {proofsMade && (
                  <div className="open-apps"><button type="button" className="btn small" disabled={!api.capsuleOpenPanel} onClick={() => { void api.capsuleOpenPanel?.('proofs').catch(() => undefined); }}>Open proofs</button></div>
                )}
                {spellsMade && (
                  <div className="open-apps"><button type="button" className="btn small" disabled={!api.capsuleOpenSpells} onClick={() => { void api.capsuleOpenSpells?.().catch(() => undefined); }}>Open Spells</button></div>
                )}
                {openApps.length > 0 && (
                  <div className="chat-apps" role="group" aria-label="Apps made in this chat" style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {openApps.map((a) => <button key={a.appId} type="button" className="btn small" disabled={!api.capsuleOpenApp} onClick={() => { void api.capsuleOpenApp?.(a.appId).catch(() => undefined); }}>Open app: {a.title}</button>)}
                  </div>
                )}
                {aboveComposer}
                {attach.strip}
                {editNote}
                {composer}
              </>
            )}
            {!showDecisionBar && (
              <div className="composer-controls">
                {folder.chip}
                {controls.modeControl}
                {controls.internetControl}
                <span className="grow" />
                {/* Owner 2026-12-22: the picker belongs under the message box, always in sight; the top bar only says what is in use. */}
                {controls.modelControl}
              </div>
            )}
          </div>
        </div>
        <div className="spacer-v" />
      </div>
    </div>
    {attach.overlay}
    {split.split && <SplitHandle s={split} />}
    {workshop.ui && !workshopFull && !paneCovers && <WorkshopPanel conversationId={convId} workshop={workshop} narrow={paneNarrow} />}
    {asideOpen && !paneCovers && <ActivityAside activities={activities} conversationId={convId} narrow={paneNarrow} run={shownRun} running={runningHere} now={now} currentTaskId={runningHere ? snapshot?.attemptId ?? null : lastTaskId} onClose={closeActivity}
      plan={shownRun?.plan} checksFirst={Boolean(focusReceipt)}
      checks={(receipt || messages.some((m) => turnReceipts[m.id] && showsReceipt(turnReceipts[m.id].state))) ? <>
        {receipt && <OutcomeReceipt receipt={receipt} />}
        {[...messages].reverse().filter((m) => turnReceipts[m.id]).sort((a, b) => Number(b.id === focusReceipt) - Number(a.id === focusReceipt)).map((m) => (
          <TurnReceiptCard key={`${m.id}:${m.id === focusReceipt}`} receipt={turnReceipts[m.id]} handlers={receiptHandlers(turnReceipts[m.id])} note={receiptNote[turnReceipts[m.id].attemptId]} coreLines={shownReply(m).notes} defaultOpen={m.id === focusReceipt} />
        ))}
      </> : null}
      diagnostics={[
        `Context: ${snapshot?.contextEnvelope ? `${Math.round(snapshot.contextEnvelope / 1024)}K tokens` : 'not reported'}`,
        `Model server: ${snapshot?.modelServerReachable === false ? 'not answering' : snapshot?.modelServerReachable ? 'answering' : 'unknown'}`,
        ...messages.filter((m) => m.role === 'assistant' && m.model).slice(-10).map((m) => `Reply at ${timeOf(m.createdAt)} answered by ${m.model}`),
      ]} />}
    </div>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? 'Good evening.' : h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.';
}
