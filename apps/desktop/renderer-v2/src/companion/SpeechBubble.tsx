/**
 * What the desktop panda says, as a comic speech bubble above his head (paper, ink outline, a tail to his face).
 *
 * It sits in the headroom the host keeps above him (companionLayout's `headroom`). Near the top of the screen there is
 * less of it, and the bubble then slides down over him instead of off the screen.
 */
import type { ReactNode, Ref } from 'react';

export function SpeechBubble({ headroom, role, children, onDismiss, dismissLabel, dismissRef }: {
  headroom: number;
  role: 'status' | 'note';
  children: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
  dismissRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <div className="pcomp-say" style={{ top: -headroom, height: headroom + 30 }}>
      <div className="pcomp-bubble" role={role}>
        {children}
        <svg className="pcomp-tail" viewBox="0 0 24 16" width="24" height="16" aria-hidden="true">
          <path className="fill" d="M3 0 C5 7 5 11 2 15 C10 13 17 8 20 0 Z" />
          <path className="ink" d="M3 1.2 C5 7 5 11 2 15 C10 13 17 8 20 1.2" />
        </svg>
        {onDismiss ? <button ref={dismissRef} type="button" className="pcomp-bubble-x" aria-label={dismissLabel} onClick={onDismiss}>✕</button> : null}
      </div>
    </div>
  );
}
