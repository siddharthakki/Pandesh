/** Plain words for the questions Pandesh asks before it acts; the chat on the PC and the phone say the same. */
export interface ApprovalWords { title: string; allow: string; why?: string }

const WORDS: Record<string, ApprovalWords> = {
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
  operate_open_app: { title: 'Use an app on your PC', allow: 'Allow this app', why: 'It clicks and types in that app for you' },
  operate_send: { title: 'Do this step in the app on your PC', allow: 'Allow this step', why: 'It may send, buy, delete or sign in' },
  operate_browser_open: { title: 'Use a web page on your PC', allow: 'Allow this page', why: 'It clicks and types on that page for you' },
  operate_browser_send: { title: 'Do this step on the web page', allow: 'Allow this step', why: 'It may send, buy, delete or sign in' },
  browser_open_site: { title: 'Open a web page', allow: 'Allow this page', why: 'It goes online' },
  open_app: { title: 'Open an app on your PC', allow: 'Open it' },
  phone_send: { title: 'Tap this on your phone', allow: 'Allow this tap', why: 'It may send, buy, delete or confirm something' },
  phone_reply: { title: 'Send this reply from your phone', allow: 'Send it', why: 'Somebody gets this message' },
  calendar_create_event: { title: 'Add this to your calendar', allow: 'Add it' },
  calendar_update_event: { title: 'Change this calendar entry', allow: 'Change it' },
  calendar_delete_event: { title: 'Delete this calendar entry', allow: 'Delete it' },
  create_office_document: { title: 'Create a document', allow: 'Create it', why: 'It saves a new file on this PC' },
  export_document_pdf: { title: 'Save this as a PDF', allow: 'Save it', why: 'It saves a new file on this PC' },
  download_file: { title: 'Download a file', allow: 'Download it', why: 'It saves a file from the internet on this PC' },
  memory_remember: { title: 'Remember this', allow: 'Remember it' },
  memory_forget: { title: 'Forget this', allow: 'Forget it' },
  move_file: { title: 'Move a file', allow: 'Move it' },
  copy_file: { title: 'Copy a file', allow: 'Copy it' },
  delete_file: { title: 'Delete a file', allow: 'Delete it' },
};

const plain = (id: string): string => { const s = id.replace(/[_-]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

/** `scope` is what Core calls the action. "mutation:operate_open_app" is its own shorthand and nothing to show a person. */
export function approvalWords(toolName: string, scope?: string | null): ApprovalWords {
  if (Object.hasOwn(WORDS, toolName)) return WORDS[toolName]!;
  const title = scope && !/^[a-z_]+:[a-z0-9_]+$/i.test(scope) ? scope : plain(toolName);
  return { title, allow: `Allow: ${title}` };
}
