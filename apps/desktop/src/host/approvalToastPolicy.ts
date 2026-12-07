/**
 * Whether an outbox notification should be shown as a Windows toast right now. Kept apart from Electron so it can be tested.
 *
 * Only "Pandesh needs your OK" toasts are held back, and only while the owner is looking at Pandesh (window visible and
 * focused): the approval card is already on screen. Hidden, minimised, in the tray or unfocused: toast.
 */
export interface WindowAttention {
  visible: boolean;
  minimized: boolean;
  focused: boolean;
}

export function ownerIsLookingAtWindow(w: WindowAttention): boolean {
  return w.visible && !w.minimized && w.focused;
}

export function shouldSkipToast(kind: string, windowAttended: boolean): boolean {
  return kind === 'approval_needed' && windowAttended;
}
