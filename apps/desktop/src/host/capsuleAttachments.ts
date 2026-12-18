/**
 * Files a Task Capsule's wand selection staged for that capsule's OWN next send.
 *
 * ChatGPT review (Room #434): the first version put them in the session's shared staging, which the next send from any
 * window takes. Here they are held per capsule id (the host looks the id up from the sender, never from the page),
 * handed to the session only as that capsule's send's explicit `preStaged` list, kept for a retry in that capsule
 * when the send is refused, and deleted when the capsule closes or drops its selection.
 */
import type { SelectionRef } from '../../../../core/shared/selectionRef';
import type { StagedAttachment } from './desktopAttachments';
import { stageSelectionRefs, type StageOutcome } from './wandCapture';

interface Held { items: StagedAttachment[]; outcome: StageOutcome }

export class CapsuleAttachments {
  private readonly held = new Map<string, Held>();

  constructor(private readonly release: (items: StagedAttachment[]) => void) {}

  /** Stages the capsule's files once; a retry after a refused send gets the same copies back. */
  stage(capsuleId: string, refs: readonly SelectionRef[], stageOwned: (absolutePath: string) => StagedAttachment): StageOutcome {
    const existing = this.held.get(capsuleId);
    if (existing) return existing.outcome;
    const items: StagedAttachment[] = [];
    let outcome: StageOutcome;
    try {
      outcome = stageSelectionRefs(refs, (p) => { items.push(stageOwned(p)); });
    } catch (err) {
      this.release(items);
      throw err;
    }
    if (items.length > 0) this.held.set(capsuleId, { items, outcome });
    return outcome;
  }

  /** The files for this capsule's send, or undefined. They stay held until `sent` or `drop`. */
  forSend(capsuleId: string | null | undefined): StagedAttachment[] | undefined {
    if (!capsuleId) return undefined;
    const h = this.held.get(capsuleId);
    return h && h.items.length > 0 ? h.items.map((i) => ({ ...i })) : undefined;
  }

  /** Core accepted the send: the session already released the copies. */
  sent(capsuleId: string): void {
    this.held.delete(capsuleId);
  }

  /** The capsule closed or its selection was removed: delete its copies. */
  drop(capsuleId: string): void {
    const h = this.held.get(capsuleId);
    if (!h) return;
    this.held.delete(capsuleId);
    this.release(h.items);
  }

  dropAll(): void {
    for (const id of [...this.held.keys()]) this.drop(id);
  }
}
