import type { ApprovalRecord } from '../shared/wireTypes';

/** What an approval's tool does, in the words a person uses. Unknown tools fall back to their own name, never an invention. */
export const APPROVAL_TOOL_PHRASE: Record<string, string> = {
  run_checks: 'run a command',
  run_command: 'run a command',
  write_file: 'write a file',
  move_file: 'rename or move a file',
  copy_file: 'copy a file',
  delete_file: 'delete a file (to the recycle bin)',
  pdf_merge: 'merge PDFs into a new PDF',
  pdf_extract_pages: 'copy pages of a PDF into a new PDF',
  pdf_annotate: 'highlight or add a note in a copy of a PDF',
  open_app: 'open an app',
  propose_file_change: 'change a file',
  propose_text_edit: 'edit a file',
  web_research: 'search the web',
  calendar_create_event: 'add a calendar event',
  calendar_update_event: 'change a calendar event',
  calendar_delete_event: 'delete a calendar event',
  gmail_send_draft: 'send an email',
  gmail_save_attachment: 'save an attachment from your mail',
  gmail_apply_plan: 'organize your Gmail',
  gmail_undo_plan: 'undo a Gmail change',
  memory_remember: 'remember something',
  memory_forget: 'forget something',
  memory_correct: 'correct a remembered fact',
  image_generate: 'generate an image',
  picture_remove_background: 'remove the background in a copy of a picture',
  picture_change: 'change one thing in a copy of a picture',
  video_generate: 'generate a video',
};

export function describeApprovalIntent(approval: ApprovalRecord): string {
  const presentation = (approval.presentation ?? {}) as Record<string, unknown>;
  const summary = (approval.summary ?? {}) as Record<string, unknown>;
  const toolName = typeof summary.toolName === 'string'
    ? summary.toolName
    : typeof presentation.toolName === 'string' ? presentation.toolName : '';
  if (toolName) {
    const phrase = APPROVAL_TOOL_PHRASE[toolName];
    if (phrase) return phrase;
    const kind = approval.kind === 'delivery' ? 'delivery' : approval.kind === 'proposal' ? 'proposal' : 'change';
    return `${kind}: ${toolName.replace(/_/g, ' ')}`;
  }
  return `${approval.kind} approval`;
}

