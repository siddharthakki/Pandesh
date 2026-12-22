/**
 * R5: the shared composer contract. One set of plain-language labels and one toggle button
 * for the voice affordances, so every composer surface (chat page, stage) speaks the same way
 * and new surfaces reuse the same behavior instead of reinventing it.
 */
import * as React from 'react';

/** Plain-language labels for the voice affordances. No jargon ("interrupt", "barge-in", "follow-up"). */
export const VOICE_LABELS = {
  talk: 'Talk',
  talkFull: 'Talk to Pandesh',
  talkOver: 'Talk over me',
  keepListening: 'Keep listening after replies',
} as const;

/** A toggle button for a voice affordance — identical look and behavior on every surface. */
export function VoiceToggle({ on, title, onToggle, children }: {
  on: boolean;
  title: string;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className={on ? 'on' : ''} aria-pressed={on} title={title} onClick={onToggle}>
      {children}
    </button>
  );
}

/** The keep-listening state reads as a sentence, not jargon: "Keep listening after replies — on". */
export function keepListeningLabel(on: boolean): string {
  return `${VOICE_LABELS.keepListening} — ${on ? 'on' : 'off'}`;
}
