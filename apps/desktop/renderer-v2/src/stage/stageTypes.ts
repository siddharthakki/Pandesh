/**
 * Build 264 "Pandesh Stage": the voice-first Jarvis screen.
 *
 * The one contract between Pandesh and the Stage. Anything (a demo script today; Core's runtime events, the voice
 * module and the Inbox later) drives the Stage only by dispatching these events to a StageController. The Stage never
 * reads Core itself, so it can be developed, demoed and tested on its own.
 *
 * Honesty rule: everything that glows, moves or appears must come from an event that reports something real
 * (`read` = nodes Pandesh actually read, `card` = a real result, `task` = a real task, `hands` = what it is really
 * driving). The Stage adds style, never facts.
 */

export type StageMood = 'idle' | 'listening' | 'thinking' | 'speaking' | 'working';
export type StageMode = 'talk' | 'focus' | 'away';

/** What a node in the owner's "brain" is. Colours and clusters follow the kind. */
export type StageNodeKind = 'person' | 'mail' | 'file' | 'task' | 'note' | 'skill' | 'event' | 'folder' | 'app';
export const STAGE_NODE_KINDS: readonly StageNodeKind[] = ['person', 'mail', 'file', 'task', 'note', 'skill', 'event', 'folder', 'app'];

export interface StageNode {
  id: string;
  label: string;
  kind: StageNodeKind;
  /** 0..1, how central it is (bigger star). */
  weight?: number;
  /** One line shown on hover ("From R. Verma · today 08:14"). */
  summary?: string;
  /** When it last changed, for the hover line ("2 days ago"). */
  when?: string;
  /** Build 285: a Google link (Drive, Calendar) the star can open. */
  link?: string;
  /** A mail that is not read yet, and the time it came. */
  unread?: boolean;
  at?: string;
}
export interface StageEdge { from: string; to: string }
export interface StageGraph { nodes: StageNode[]; edges: StageEdge[] }

/** `code`: body is shown monospaced; lines starting with + / - are coloured as a diff. */
export type StageCardKind = 'mail' | 'calendar' | 'file' | 'image' | 'web' | 'decision' | 'task' | 'text' | 'code' | 'app';
export interface StageCardAction { id: string; label: string; primary?: boolean }
export interface StageCard {
  id: string;
  kind: StageCardKind;
  title: string;
  body?: string;
  /** Small line above the title: source and time ("Gmail · 08:14"). */
  meta?: string;
  /** The node it came from: the card flies out of that star. */
  sourceNodeId?: string;
  /** A data URL or local URL for an image card. */
  imageUrl?: string;
  actions?: StageCardAction[];
}

export interface StageTask { id: string; title: string; state: 'running' | 'done' | 'failed'; /** "2 of 3", "40 %", … */ progress?: string }

export type StageEvent =
  | { type: 'wake' }
  | { type: 'sleep' }
  | { type: 'mood'; mood: StageMood }
  | { type: 'mode'; mode: StageMode }
  /** What the person said so far (streamed: each event carries the whole text so far). */
  | { type: 'heard'; text: string }
  /** What Pandesh says so far (streamed the same way). */
  | { type: 'say'; text: string }
  /** Voice loudness 0..1 (the mic while listening, the reply while speaking). Drives the orb; not kept in state. */
  | { type: 'level'; value: number }
  /** Nodes Pandesh really read or used just now: they light up and the camera glides to them. */
  | { type: 'read'; nodeIds: string[] }
  | { type: 'card'; card: StageCard }
  | { type: 'uncard'; id: string }
  | { type: 'task'; task: StageTask }
  /** Build 271: the owner closed a finished task row. */
  | { type: 'untask'; id: string }
  /** What Pandesh is driving right now ("Chrome · gmail.com"), or null when its hands are off. */
  | { type: 'hands'; target: string | null }
  | { type: 'model'; label: string };

export interface StageState {
  awake: boolean;
  mood: StageMood;
  mode: StageMode;
  heard: string;
  said: string;
  /** Newest last. */
  cards: StageCard[];
  tasks: StageTask[];
  hands: string | null;
  model: string;
  /** Ids from the latest `read`, and when (ms clock of the reducer's caller). */
  lastRead: string[];
}
