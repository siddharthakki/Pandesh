/** Whether a window showing `windowConversation` answers a Workshop command for `commandConversation` (pure; tested). */
export function workshopCommandIsMine(commandConversation: string | null | undefined, windowConversation: string | null | undefined): boolean {
  if (!windowConversation) return false;
  return !commandConversation || commandConversation === windowConversation;
}
