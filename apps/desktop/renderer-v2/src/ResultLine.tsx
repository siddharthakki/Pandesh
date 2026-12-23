import React, { useState } from 'react';
import { Icon, type IconName } from './ui';
import { fileWords, type FileChange, type Lang, type NextStep, type ResultKind, type ResultView } from './resultModel';

const MARK: Record<ResultKind, IconName> = { checked: 'check', unchecked: 'check', extra: 'check', partly: 'alert', not_done: 'cross', stopped: 'stop', unknown: 'alert', working: 'clock' };

const WORDS = {
  en: { result: 'Result', details: 'Details', open: 'Open', reveal: 'Show in folder', undo: 'Undo', missing: 'Missing', files: 'Changed files', less: 'Show fewer', all: (n: number) => `Show all ${n} files`, next: { finish: 'Finish the rest', retry: 'Try again', reply: 'Reply' } },
  de: { result: 'Ergebnis', details: 'Details', open: 'Öffnen', reveal: 'Im Ordner zeigen', undo: 'Rückgängig', missing: 'Es fehlt', files: 'Geänderte Dateien', less: 'Weniger zeigen', all: (n: number) => `Alle ${n} Dateien zeigen`, next: { finish: 'Den Rest erledigen', retry: 'Noch einmal versuchen', reply: 'Antworten' } },
} as const;
const FIRST_FILES = 3;

export interface ResultHandlers {
  onOpen?: (path: string, reveal: boolean) => void;
  onUndo?: (undoId: string) => void;
  /** The one next step the view names. Absent: no button. */
  onNext?: (step: Exclude<NextStep, null>) => void;
  onDetails?: () => void;
}

/** One calm result under an answer that did something: done or not, what changed and where, what is missing, what next. */
export function ResultLine({ view, lang, handlers = {}, note, raw, busy }: { view: ResultView; lang: Lang; handlers?: ResultHandlers; note?: string | null;
  /** A technical reason to fold away here, for a turn that has no receipt to open. */
  raw?: string | null; busy?: boolean }) {
  const w = WORDS[lang];
  const [all, setAll] = useState(false);
  const files = all ? view.files : view.files.slice(0, FIRST_FILES);
  return (
    <div className="result" role="group" lang={lang} aria-label={`${w.result}: ${view.headline}`} data-kind={view.kind} data-tone={view.tone}>
      <div className="result-head">
        <span className="result-mark" aria-hidden="true"><Icon name={MARK[view.kind]} size={14} /></span>
        <span className="result-words">{view.headline}</span>
        {handlers.onDetails && <button type="button" className="btn link small" onClick={handlers.onDetails}>{w.details}</button>}
      </div>
      {view.lines.map((l) => <p key={l}>{l}</p>)}
      {view.missing.length === 1 && <p>{w.missing}: {view.missing[0]}</p>}
      {view.missing.length > 1 && <div><p>{w.missing}:</p><ul className="result-missing">{view.missing.slice(0, 6).map((m) => <li key={m}>{m}</li>)}{view.missing.length > 6 && <li>+{view.missing.length - 6}</li>}</ul></div>}
      {view.deeds.length > 0 && <p>{view.deeds.join(' · ')}</p>}
      {files.length > 0 && <ul className="result-files" aria-label={w.files}>{files.map((f) => <FileRow key={f.path} f={f} lang={lang} handlers={handlers} />)}</ul>}
      {view.files.length > FIRST_FILES && <button type="button" className="btn link small" aria-expanded={all} onClick={() => setAll(!all)}>{all ? w.less : w.all(view.files.length)}</button>}
      {view.next && handlers.onNext && <button type="button" className="btn small" disabled={busy} onClick={() => handlers.onNext!(view.next!)}>{w.next[view.next]}</button>}
      {raw && <Folded lang={lang} notes={[raw]} />}
      {note && <p role="status">{note}</p>}
    </div>
  );
}

function FileRow({ f, lang, handlers }: { f: FileChange; lang: Lang; handlers: ResultHandlers }) {
  const w = WORDS[lang];
  return (
    <li>
      <span className="result-file" title={f.path}><span className="name">{f.name}</span> <span className="where">{fileWords(f, lang)}</span></span>
      <span className="result-acts">
        {f.openable && handlers.onOpen && <button type="button" className="btn link small" aria-label={`${w.open}: ${f.name}`} onClick={() => handlers.onOpen!(f.path, false)}>{w.open}</button>}
        {f.openable && handlers.onOpen && <button type="button" className="btn link small" aria-label={`${w.reveal}: ${f.name}`} onClick={() => handlers.onOpen!(f.path, true)}>{w.reveal}</button>}
        {f.undoId && handlers.onUndo && <button type="button" className="btn link small" aria-label={`${w.undo}: ${f.name}`} onClick={() => handlers.onUndo!(f.undoId!)}>{w.undo}</button>}
      </span>
    </li>
  );
}

/** Technical lines, closed until asked for. */
export function Folded({ notes, lang }: { notes: string[]; lang: Lang }) {
  if (!notes.length) return null;
  return <details className="result-fold"><summary>{WORDS[lang].details}</summary>{notes.map((n) => <p key={n}>{n}</p>)}</details>;
}
