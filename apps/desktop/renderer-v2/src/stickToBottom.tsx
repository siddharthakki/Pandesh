import { useEffect, useRef, useState, type DependencyList, type RefObject, type UIEvent } from 'react';

/** Within this many pixels of the end counts as "at the latest". */
export const NEAR_BOTTOM_PX = 48;

export function nearBottom(scrollHeight: number, scrollTop: number, clientHeight: number, px = NEAR_BOTTOM_PX): boolean {
  return scrollHeight - scrollTop - clientHeight <= px;
}

/**
 * Phase 0 (Room #400): one rule for every chat surface (the chat, the desktop panda's panel, the Room).
 * - At the latest: new messages and streamed text keep the view at the end.
 * - Reading earlier: nothing moves; a "Jump to latest" button shows, and says "New messages" when something arrived.
 * - Switching conversation (`resetKey`) or sending (`stick`) goes to the end.
 */
export function useStickToBottom(ref: RefObject<HTMLElement | null>, changes: DependencyList, resetKey?: unknown) {
  const atBottom = useRef(true);
  const settled = useRef(false);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);

  const toEnd = () => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true; setAway(false); setFresh(false);
  };
  // Another conversation: start at its end, with nothing marked new.
  useEffect(() => { settled.current = false; toEnd(); }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (atBottom.current) { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }
    else if (settled.current) setFresh(true); // the first load is not "new"
    settled.current = true;
  }, changes); // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = (e: UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const b = nearBottom(el.scrollHeight, el.scrollTop, el.clientHeight);
    atBottom.current = b;
    setAway(!b);
    if (b) setFresh(false);
  };
  /** The owner sent something: follow it to the end. */
  const stick = () => { atBottom.current = true; };
  /** Something else placed the view (a deep link to one message): stop following until the owner scrolls back down. */
  const hold = () => { atBottom.current = false; };
  return { onScroll, away, fresh, jump: toEnd, stick, hold };
}

/** The floating button, placed as the last child inside the scrolling element (it sticks to the bottom edge). */
export function JumpToLatest({ show, fresh, onJump }: { show: boolean; fresh: boolean; onJump: () => void }) {
  if (!show) return null;
  return (
    <div className="jump-latest-wrap">
      <button type="button" className={`jump-latest${fresh ? ' fresh' : ''}`} onClick={onJump} aria-label={fresh ? 'New messages: jump to the latest' : 'Jump to the latest message'}>
        {fresh ? 'New messages' : 'Jump to latest'} <span aria-hidden="true">↓</span>
      </button>
    </div>
  );
}
