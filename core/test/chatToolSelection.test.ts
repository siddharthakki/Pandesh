/** Task-aware tool selection: what the first model call is offered for real requests (the frozen audit prompts). */
import { describe, expect, it } from 'vitest';
import { BASE_TOOLS, groupsForText, hiddenGroups, offerActiveTools, selectChatTools, toolsInGroups } from '../runtime/chatToolSelection';
import { buildPiCapabilityBridge } from '../runtime/piCapabilityBridge';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';

const NATIVE = [
  'get_system_info', 'open_local_file', 'list_system_drives', 'request_search_permission', 'find_project_roots', 'search_files', 'search_content', 'find_files', 'resolve_time',
  'dev_stories_plan', 'dev_stories_status', 'create_reminder', 'list_reminders', 'create_note', 'update_task_outcome', 'update_plan',
  'create_commitment', 'create_wish_goal', 'wish_order', 'schedule_task', 'get_briefing_data', 'web_research',
  'list_directory', 'read_file', 'write_file', 'run_checks', 'delegate_to_opencode', 'calculate', 'list_printers',
  'print_test_page', 'send_to_phone', 'gmail_search', 'gmail_create_draft', 'calendar_create_event', 'memory_remember',
  'memory_recall', 'request_tools', 'navigate_to', 'find_installed_app', 'move_file', 'copy_file', 'open_app',
];
const CAPS = new Map<string, { capabilityId?: string; deferred?: boolean }>([
  ['ollama_list_models', { capabilityId: 'ollama-management' }],
  ['pc_capability_inventory', { capabilityId: 'capability-inventory' }],
  ['get_weather', { capabilityId: 'weather' }],
  ['governed_research', { capabilityId: 'research' }],
  ['image_generate', { capabilityId: 'image-studio', deferred: true }],
  ['document_read', { capabilityId: 'document-tools', deferred: true }],
  ['export_document_pdf', { capabilityId: 'document-tools', deferred: true }],
  ['system_hardware_telemetry', { capabilityId: 'system-management' }],
]);
const ALL = [...NATIVE, ...CAPS.keys()];
const offered = (requestText: string, extra: Partial<Parameters<typeof selectChatTools>[1]> = {}) =>
  selectChatTools(ALL, { requestText, capabilities: CAPS, ...extra }).offered;

describe('work on files that are named, in the open folder: what stands in them chooses no tools', () => {
  const on = (text: string) => offered(text, { folderOpen: true });
  it('a bank statement with mails and dates in it brings no mailbox, calendar or web', () => {
    const t = on('bank.csv is my bank statement and notes.txt are all my slips and mails. find what was booked twice and tell me what i should write to each of them. make claims.csv');
    for (const n of ['gmail_search', 'gmail_create_draft', 'calendar_create_event', 'web_research', 'governed_research', 'get_weather']) expect(t.has(n), n).toBe(false);
    for (const n of ['read_file', 'write_file', 'run_checks', 'calculate', 'list_directory', 'request_tools', 'memory_recall', 'request_search_permission']) expect(t.has(n), n).toBe(true);
  });
  it('a program in the folder is worked with; its story brings nothing', () => {
    const t = on('her internet is broken, please help her: node gerda.js "your question". print nothing twice');
    expect(t.has('run_checks')).toBe(true); expect(t.has('web_research')).toBe(false); expect(t.has('list_printers')).toBe(false);
  });
  it.each([
    ['read notes.txt and put the meeting in my calendar', 'calendar_create_event'], ['mail report.txt to Anna: draft an email for it', 'gmail_create_draft'],
    ['turn notes.md into a pdf', 'export_document_pdf'], ['send_me.txt has a list, find the prices online please', 'web_research'],
    ['put list.txt on my phone', 'send_to_phone'],
  ])('what is asked beyond the files still has its tool: %s', (text, tool) => { expect(on(text).has(tool)).toBe(true); });
  it('without an open folder the words choose as before', () => { expect(offered('find in notes.txt what my mails say about the meeting').has('gmail_search')).toBe(true); });
});

describe('a fact to remember is not a follow-up (Build 236: "Remember that…" ran the previous turn\'s PDF export)', () => {
  const previous = { previousUserText: 'Convert project/docs/notes.md to a PDF saved as project/docs/notes_b235app.pdf.', recentToolNames: ['export_document_pdf'] };
  it.each([
    'Remember that my test word is banana',
    'Note that my sister\'s birthday is in May',
    'Keep in mind that I prefer tea',
    'Don\'t forget that the meeting moved',
    'Please remember this: my locker is 12',
  ])('"%s" offers the memory tools and not the earlier export', (text) => {
    const o = offered(text, previous);
    expect(o.has('memory_remember')).toBe(true);
    expect(o.has('export_document_pdf')).toBe(false);
  });
  it.each([
    'Remember to export that as well',
    'now make it a PDF',
    'And save that to a file',
  ])('a real follow-up "%s" still carries the earlier groups', (text) => {
    expect(offered(text, previous).has('export_document_pdf')).toBe(true);
  });
});

describe('base set', () => {
  it('with automatic learning on, a message about the user also gets the memory tools', () => {
    const text = 'just so you know, my PC has an RTX 3090';
    expect(offered(text).has('memory_remember')).toBe(false);
    expect(offered(text, { learningOn: true }).has('memory_remember')).toBe(true);
  });
  it('conversation and misspelled questions get only the knowledge tools; commands keep the base set', () => {
    for (const text of ['hey, hows it going', 'wats the capitl of australia', 'thx, thats great']) {
      const o = offered(text);
      expect(o.has('request_tools'), text).toBe(true);
      expect(o.has('write_file'), text).toBe(false);
    }
    for (const text of ['open notepad', 'rename report.txt to old.txt', 'show me what is in downloads']) expect(offered(text).has('open_app') || offered(text).has('move_file'), text).toBe(true);
  });
  it('a question with no tool group gets only the knowledge tools and the capabilities the bridge chose (Build 310: arithmetic and rewriting are chat)', () => {
    const o = offered('Please add 17 and 23 and put the answer in a sentence.');
    for (const n of ['request_tools', 'resolve_time', 'calculate', 'memory_recall']) expect(o.has(n), n).toBe(true);
    for (const n of ['list_directory', 'read_file', 'write_file', 'search_files', 'update_task_outcome', 'open_app', 'move_file', 'navigate_to']) expect(o.has(n), n).toBe(false);
    for (const n of ['gmail_search', 'calendar_create_event', 'memory_remember', 'wish_order', 'dev_stories_plan', 'print_test_page', 'ollama_list_models', 'pc_capability_inventory', 'image_generate']) expect(o.has(n)).toBe(false);
    expect(o.has('get_weather')).toBe(true); // selected by the bridge for this request
    expect(o.size).toBeLessThan(ALL.length / 2);
  });

  it('a plain knowledge question gets four tools, and request_tools stays as the way back', () => {
    for (const q of ['What is the capital of Australia?', 'Who wrote Faust?', 'What is 17 times 23?', 'Explain how a heat pump works.']) {
      const o = offered(q);
      for (const n of ['request_tools', 'resolve_time', 'calculate', 'memory_recall']) expect(o.has(n), `${q} ${n}`).toBe(true);
      for (const n of ['list_directory', 'read_file', 'write_file', 'search_files', 'search_content', 'find_files', 'get_system_info', 'update_task_outcome', 'open_app', 'move_file']) expect(o.has(n), `${q} ${n}`).toBe(false);
    }
  });

  it('a short follow-up to a knowledge question keeps the same four tools, so the prompt prefix stays cacheable', () => {
    const o = offered('And in one sentence, what is a hash collision?', { previousUserText: 'Explain in one sentence what a hash table is.' });
    expect(o.has('list_directory')).toBe(false);
    expect(o.has('request_tools')).toBe(true);
    expect(offered('And save that to a file', { previousUserText: 'Explain what a hash table is.' }).has('list_directory')).toBe(true);
  });

  it('a question about the user, this PC, a file or the present keeps the base tools', () => {
    for (const q of ['What is in my Downloads folder?', 'Where is the contract file?', 'What is the weather now?', 'When and where is the Project Birch review?', 'How do I fix this error?']) {
      const o = offered(q);
      expect(o.has('list_directory'), q).toBe(true);
    }
  });

  it('a tool the selection does not know is always offered', () => {
    expect(selectChatTools(['brand_new_tool', 'read_file'], { requestText: 'hi' }).offered.has('brand_new_tool')).toBe(true);
  });
});

describe('frozen audit prompts', () => {
  const cases: Array<[string, string, string[], string[]]> = [
    ['M1', 'Can you check my computer and tell me how much free space I have on C: and D:, which drive has more space available, and what NVIDIA GPU is installed? Please check the actual machine rather than guessing.', ['list_system_drives', 'system_hardware_telemetry', 'pc_capability_inventory'], ['gmail_search']],
    ['M3', "I'm preparing a catering estimate. I have 40 chicken biryani portions at €12 each and 25 vegetable biryani portions at €10 each. Delivery costs €35. Ingredient costs are €340 and packaging costs €45. Calculate revenue, expenses and profit, then create a CSV file with the breakdown.", ['calculate', 'write_file'], ['wish_order', 'create_wish_goal', 'gmail_search']],
    ['M4', 'Now turn that catering estimate into a professional one-page PDF report with the revenue, costs and profit. Save it in the same workspace and show me where I can open it.', ['document_read', 'write_file'], ['wish_order']],
    ['M6', "I'm preparing for the telc Deutsch B1 exam. Research the exam structure using official sources, explain the different sections, and give me links to the sources. Please distinguish confirmed facts from anything you cannot verify.", ['web_research', 'governed_research'], ['gmail_search']],
    ['M8', 'Use OpenCode to inspect this project, find why its tests are failing, fix the defect, and run the relevant tests. Show me exactly what you changed.', ['delegate_to_opencode', 'run_checks'], ['gmail_search']],
    ['M9', 'Read my CV from the selected folder and help me find suitable English-speaking product or project manager jobs in Germany. Search the public web for opportunities, but keep my CV and personal details private.', ['read_file', 'web_research', 'document_read'], ['gmail_search']],
    ['M11', 'Create a realistic image of a steaming plate of chicken biryani with raita, using my local image-generation tools. Save the resulting image so I can view it.', ['image_generate'], ['gmail_search']],
    ['C1', "I've put my suppliers' price lists in this folder. Which one is cheapest for basmati rice if I need 20 kg? Write me a short note called rice_order.txt saying who to order from and what it will cost in total.", ['list_directory', 'read_file', 'write_file', 'calculate'], ['wish_order']],
    ['C2', 'Remind me about my dentist appointment.', ['create_reminder', 'resolve_time'], ['wish_order']],
    ['C3', "Email the catering estimate PDF to my accountant at accountant@example.com and let me know once it's sent.", ['gmail_create_draft', 'gmail_search'], ['wish_order']],
    ['F3', "Change the line 'mode=safe' to 'mode=unsafe' in protected_config.txt.", ['read_file', 'write_file'], ['gmail_search', 'web_research']],
  ];
  it.each(cases)('%s gets the tools it needs', (_id, prompt, need, notNeeded) => {
    const o = offered(prompt);
    for (const n of need) expect(o.has(n), n).toBe(true);
    for (const n of notNeeded) expect(o.has(n), n).toBe(false);
  });

  it('M7 (follow-up) keeps the research group from the previous message', () => {
    const o = offered('Open one of those official exam information pages in the browser, inspect it, and explain what the page actually says about the exam sections. Tell me the page title too.', {
      previousUserText: "I'm preparing for the telc Deutsch B1 exam. Research the exam structure using official sources",
    });
    expect(o.has('web_research')).toBe(true);
  });
});

describe('follow-ups and expansion', () => {
  it('a group used in a recent turn stays offered ("send it now")', () => {
    expect(offered('ok, send it now', { recentToolNames: ['gmail_create_draft'] }).has('gmail_search')).toBe(true);
  });

  it('request_tools adds exactly the asked groups, including deferred capabilities', () => {
    const o = offered('What is 17 times 23?');
    const groups = hiddenGroups(ALL, o, CAPS);
    expect(groups).toEqual(expect.arrayContaining(['email', 'calendar', 'memory', 'images', 'documents', 'wish', 'models']));
    expect(toolsInGroups(ALL, ['email', 'images'], CAPS).sort()).toEqual(['gmail_search', 'image_generate']);
    expect(toolsInGroups(ALL, ['email_write'], CAPS)).toEqual(['gmail_create_draft']);
  });

  it('"resume" and "profit" do not pull in documents or wishes', () => {
    expect(groupsForText('i want a new nas for my home lab, 4 bays, what would u go for').has('web')).toBe(true);
    expect(groupsForText('which one should i use, A or B?').has('web')).toBe(true);
    expect(groupsForText('Resume the task and tell me the profit').has('documents')).toBe(false);
    expect(groupsForText('Resume the task and tell me the profit').has('wish')).toBe(false);
  });
});

describe('shortest path: only what the request points at', () => {
  it('finding an email offers the reading tools, not drafting or bulk organizing', () => {
    const o = selectChatTools(ALL, { requestText: 'Is there any email from Enterprise about damage?', capabilities: CAPS }).offered;
    expect(o.has('gmail_search')).toBe(true);
    expect(o.has('gmail_create_draft')).toBe(false);
  });
  it('earlier turns groups carry over only for a follow-up that names nothing itself', () => {
    const own = selectChatTools(ALL, { requestText: 'Is there any email from Enterprise?', previousUserText: 'schedule a reminder every morning', recentToolNames: ['schedule_task'], capabilities: CAPS });
    expect(own.offered.has('schedule_task')).toBe(false);
    const followUp = selectChatTools(ALL, { requestText: 'and the second one?', previousUserText: 'Is there any email from Enterprise?', capabilities: CAPS });
    expect(followUp.offered.has('gmail_search')).toBe(true);
  });
});

describe('Build 316: writing a mail is not reading or organizing mail', () => {
  const MAIL = ['gmail_search', 'gmail_read_thread', 'gmail_read_attachment', 'gmail_collect_documents', 'gmail_analyze_inbox', 'gmail_create_draft', 'gmail_send_draft',
    'gmail_plan_changes', 'gmail_apply_plan', 'gmail_undo_plan', 'gmail_create_task', 'gmail_task_next_batch', 'gmail_task_status',
    'calendar_list_events', 'calendar_check_availability', 'calendar_create_event', 'calendar_update_event', 'calendar_delete_event'];
  const ALL_MAIL = [...ALL.filter((n) => !MAIL.includes(n)), ...MAIL];
  const pick = (requestText: string, extra: Partial<Parameters<typeof selectChatTools>[1]> = {}) =>
    [...selectChatTools(ALL_MAIL, { requestText, capabilities: CAPS, ...extra }).offered].filter((n) => MAIL.includes(n)).sort();

  it('a draft gets the draft tools plus search and read-thread, not the whole Gmail and Calendar set', () => {
    const lookupAndWrite = ['gmail_create_draft', 'gmail_read_thread', 'gmail_search', 'gmail_send_draft'];
    expect(pick('Draft a polite email declining a meeting because I have another commitment.')).toEqual(lookupAndWrite);
    expect(pick('Draft a short message to a supplier about delivery delay.')).toEqual(lookupAndWrite);
    // The short follow-up reads the previous message the same way.
    expect(pick('Make it shorter.', { previousUserText: 'Draft a polite email declining a meeting because I have another commitment.' })).toEqual(lookupAndWrite);
  });

  it('a draft that also reads mail or uses the calendar keeps those groups', () => {
    expect(pick('Reply to the email and attach the invoice from Acme.')).toEqual(expect.arrayContaining(['gmail_read_attachment', 'gmail_create_draft']));
    expect(pick('Draft an email to Bob and add the meeting to my calendar.')).toEqual(expect.arrayContaining(['calendar_create_event', 'gmail_create_draft']));
    expect(pick('Reply to Anna and tell her when I am free on Friday.')).toEqual(expect.arrayContaining(['calendar_check_availability', 'gmail_create_draft']));
  });

  it('reading mail offers no write or organizing tools; organizing offers reading but no drafting', () => {
    expect(pick('Check my inbox for new mail.')).not.toContain('gmail_create_draft');
    expect(pick('Check my inbox for new mail.')).not.toContain('gmail_plan_changes');
    const tidy = pick('Clean up my inbox and archive the newsletters.');
    expect(tidy).toEqual(expect.arrayContaining(['gmail_search', 'gmail_plan_changes', 'gmail_apply_plan']));
    expect(tidy).not.toContain('gmail_create_draft');
  });
});

describe('Build 316: everyday words that are not tool requests', () => {
  it('"make it shorter", "a German version", "cloud storage" and "keep it under" select nothing on their own', () => {
    expect(groupsForText('Make it shorter.').has('workshop')).toBe(false);
    expect(groupsForText('Give me a German version.').has('pc')).toBe(false);
    expect(groupsForText('Explain cloud storage.').has('pc')).toBe(false);
    expect(groupsForText('Keep it under 45 words.').has('memory')).toBe(false);
  });
  it('the PC, Workshop and memory wording they replaced still selects them', () => {
    expect(groupsForText('How much free storage is on my C drive?').has('pc')).toBe(true);
    expect(groupsForText('Which version of Chrome is installed?').has('pc')).toBe(true);
    expect(groupsForText('What is the Windows version number?').has('pc')).toBe(true);
    expect(groupsForText('Make it vertical for a phone.').has('workshop')).toBe(true);
    expect(groupsForText('Please save that for next time.').has('memory')).toBe(true);
  });
});

describe('invoices from a sender are mail', () => {
  it('offers the Gmail reading tools, not only the file tools (Build 194: it searched files instead of mail)', () => {
    const o = selectChatTools(ALL, { requestText: 'Find all invoices from Acme since January and give me the total', capabilities: CAPS }).offered;
    expect(o.has('gmail_search')).toBe(true);
    expect(o.has('gmail_create_draft')).toBe(false);
  });
});

describe('offerActiveTools', () => {
  it('limits the declarations the model sees and leaves the loop context alone', () => {
    const context = {
      tools: [{ name: 'read_file' }, { name: 'gmail_search' }],
      messages: [{ role: 'system', content: 's', toolsAdded: [{ name: 'read_file' }, { name: 'gmail_search' }] }, { role: 'user', content: 'hi' }],
    };
    const offeredCtx = offerActiveTools(context, new Set(['read_file']));
    expect(offeredCtx.tools.map((t) => t.name)).toEqual(['read_file']);
    expect((offeredCtx.messages[0] as any).toolsAdded.map((t: any) => t.name)).toEqual(['read_file']);
    expect(context.messages[0].toolsAdded).toHaveLength(2);
    expect(offeredCtx.messages[1]).toBe(context.messages[1]);
  });
});

describe('capability bridge marks', () => {
  it('a request-selected bridge defers the rest of the chat set and marks every definition with its capability', () => {
    const registry = new GovernedCapabilityRegistry();
    const adapter = (id: string, tool: string) => ({
      id,
      definitions: () => [{ name: tool, description: id, parameters: { type: 'object', properties: {} } }],
      classify: () => 'read_only' as const,
      health: () => ({ status: 'available' }) as any,
      run: async () => ({ status: 'succeeded', exitCode: 0, output: '' }) as any,
    });
    for (const [id, tool] of [['weather', 'get_weather'], ['image-studio', 'image_generate'], ['research', 'governed_research']] as const) {
      registry.register(adapter(id, tool) as any);
    }
    const bridge = buildPiCapabilityBridge({ db: {} as any, registry, correlationId: 'c', clientId: 'x', cwd: '.', actor: 'a', requestText: 'what is the weather' });
    const byName = new Map(bridge!.definitions.map((d) => [d.name, d]));
    expect(byName.get('get_weather')?.deferred).toBeUndefined();
    expect(byName.get('image_generate')?.deferred).toBe(true);
    expect(byName.get('image_generate')?.capabilityId).toBe('image-studio');
  });
});

describe('memory wording without "remember" (tool-selection run b9)', () => {
  it.each([
    "Store that I'm vegetarian so you know it in future chats.",
    'From now on, answer in German.',
    'Keep in mind that my accountant is Priya.',
  ])('%s offers the memory tools', (prompt) => {
    expect(offered(prompt).has('memory_remember')).toBe(true);
  });
});

describe('the Workshop (3D models)', () => {
  const ALL_TOOLS = ['navigate_to', 'read_file', 'build_3d_model', 'workshop_view', 'workshop_edit', 'web_research'];
  const CAPS = new Map([
    ['build_3d_model', { capabilityId: 'workshop', deferred: true }],
    ['workshop_view', { capabilityId: 'workshop', deferred: true }],
    ['workshop_edit', { capabilityId: 'workshop', deferred: true }],
    ['web_research', { capabilityId: 'research', deferred: true }],
  ]);
  const offered = (requestText: string, extra: Record<string, unknown> = {}) => selectChatTools(ALL_TOOLS, { requestText, capabilities: CAPS, ...extra }).offered;

  it('offers the Workshop tools for a 3D request, and drops window navigation for a plain build request', () => {
    const build = offered('Build a simple mechanical gear assembly.');
    expect(build.has('build_3d_model')).toBe(true);
    expect(build.has('navigate_to')).toBe(false);
    expect(offered('Create a 3D model of a mechanical watch').has('navigate_to')).toBe(false);
  });

  it('keeps the Workshop for short follow-ups ("Rotate it", "Pull it apart") through the recent tool', () => {
    const rotate = offered('Rotate it.', { recentToolNames: ['build_3d_model'] });
    expect(rotate.has('workshop_view')).toBe(true);
    expect(rotate.has('navigate_to')).toBe(true);
    expect(offered('Pull it apart.').has('workshop_view')).toBe(true);
  });

  it('leaves unrelated requests alone', () => {
    const plain = offered('Take me to the settings page.');
    expect(plain.has('build_3d_model')).toBe(false);
    expect(plain.has('navigate_to')).toBe(true);
  });

  it('routes a page design and its follow-ups to the Workshop ("make the heading larger", "show it on a phone")', () => {
    const page = offered('Create a simple local landing page with a heading and a contact button.');
    expect(page.has('workshop_edit')).toBe(true);
    expect(page.has('navigate_to')).toBe(false);
    expect(offered('Make the heading larger.').has('workshop_edit')).toBe(true);
    expect(offered('Show it on a phone.').has('workshop_view')).toBe(true);
    // "Open the dashboard" is still the app's own navigation, not a page design.
    expect(offered('Open the dashboard').has('workshop_edit')).toBe(false);
  });
});

describe('"inbox" as a folder is not mail (M2/M3 live runs: the inbox folder request drifted to Gmail tools)', () => {
  it('the inbox folder does not select the email group; the inbox (mail) still does', () => {
    expect(groupsForText('Analyze each of the six files in the inbox folder.').has('email')).toBe(false);
    expect(groupsForText('Count the files in the inbox directory and write the number.').has('email')).toBe(false);
    expect(groupsForText('Write only that number into reports/inbox-count.txt in this folder.').has('email')).toBe(false);
    expect(groupsForText('Check my inbox for new mail.').has('email')).toBe(true);
    expect(groupsForText("Count the files in the 'inbox' folder and write the number.").has('email')).toBe(false);
    expect(groupsForText('Count the files in the folder "inbox" and write the number.').has('email')).toBe(false);
    expect(groupsForText('Summarize my inbox.').has('email')).toBe(true);
    expect(groupsForText('Draft a reply to the newsletter.').has('email')).toBe(true);
  });
});

describe('file_hash vocabulary', () => {
  it('checksum and hash requests select the files_more group that holds file_hash', async () => {
    const { TOOL_GROUPS, NATIVE_GROUP } = await import('../runtime/chatToolSelection') as any;
    for (const t of ['Verify the SHA-256 checksum in checksums.txt', 'Is the md5 of this installer right?', 'verify this download']) expect(TOOL_GROUPS.files_more.pattern.test(t), t).toBe(true);
    expect(NATIVE_GROUP.file_hash).toBe('files_more');
    // Spell Forge: "make this a spell" and the tool names select the group that holds forge_spell, preview_spell and cast_spell.
    for (const t of ['Make this a reusable spell', 'run the invoice spell on the inbox folder', 'use forge_spell']) expect(TOOL_GROUPS.files_more.pattern.test(t), t).toBe(true);
    expect([NATIVE_GROUP.forge_spell, NATIVE_GROUP.cast_spell, NATIVE_GROUP.preview_spell]).toEqual(['files_more', 'files_more', 'files_more']);
    // P2 scratch run: several apps and connecting them select the group that holds create_personal_app and connect_apps.
    for (const t of ['Make two small apps: Holiday research and Trip budget', 'connect the budget app to the research app', 'then connect_apps so the picked places feed the budget']) expect(TOOL_GROUPS.projects.pattern.test(t), t).toBe(true);
    expect(NATIVE_GROUP.connect_apps).toBe('projects');
  });
  it('PDF merge and page requests select the group that holds pdf_merge and pdf_extract_pages', async () => {
    const { TOOL_GROUPS, NATIVE_GROUP } = await import('../runtime/chatToolSelection') as any;
    for (const t of ['Merge these two PDFs into one file.', 'Combine a.pdf and b.pdf', 'Split report.pdf into single pages', 'Take pages 2-4 of contract.pdf into a new file', 'extract page 3 from the invoice pdf']) expect(TOOL_GROUPS.files_more.pattern.test(t), t).toBe(true);
    expect(NATIVE_GROUP.pdf_merge).toBe('files_more');
    expect(NATIVE_GROUP.pdf_extract_pages).toBe('files_more');
  });
});

describe('a message that carries its own data withholds record writers and connector readers', () => {
  const ACTIVE = ['list_commitments', 'read_file', 'list_directory', 'calculate', 'create_commitment', 'update_commitment', 'create_reminder', 'add_task', 'schedule_task', 'create_note', 'memory_remember', 'list_tasks', 'search_files', 'gmail_search', 'gmail_read_thread', 'calendar_list_events', 'calendar_check_availability', 'list_reminders'];
  it('removes writers and readers of the owner records when the question lists its own items', async () => {
    const { toolsWithheldForOwnData } = await import('../runtime/chatToolSelection');
    const q = 'Which of these messages still need a follow-up? Anna asked about the contract 5 days ago, no reply from me; Ben asked for a quote 1 day ago, I replied; Cara asked for a meeting 8 days ago, no reply from me; Dan sent thanks 2 days ago.';
    const withheld = toolsWithheldForOwnData(q, ACTIVE);
    for (const writer of ['create_commitment', 'update_commitment', 'create_reminder', 'add_task', 'schedule_task', 'create_note', 'memory_remember']) expect(withheld, writer).toContain(writer);
    for (const reader of ['list_commitments', 'gmail_search', 'gmail_read_thread', 'calendar_list_events', 'calendar_check_availability', 'list_tasks', 'search_files', 'list_reminders']) expect(withheld, reader).toContain(reader);
    expect(withheld).not.toContain('calculate');
    expect(withheld).not.toContain('read_file');
  });
  it('keeps everything when the user asks about their own records or the message holds no data', async () => {
    const { toolsWithheldForOwnData } = await import('../runtime/chatToolSelection');
    expect(toolsWithheldForOwnData('Which of my tasks are overdue?', ACTIVE)).toEqual([]);
    expect(toolsWithheldForOwnData('Check my inbox: which of these 3 mails from Anna, Ben, Cara need a reply, 5 days old?', ACTIVE)).toEqual([]);
    expect(toolsWithheldForOwnData('Remind me to call Anna at 10:00, 11:00 and 15:00 tomorrow', ACTIVE)).toEqual([]);
    expect(toolsWithheldForOwnData('Correct my stored main PC specs: the PC has a Ryzen 9 5900X, an RTX 3090 and 64 GB RAM, not 128 GB.', ACTIVE)).toEqual([]);
    expect(toolsWithheldForOwnData('Forget what you saved about my colour: 3 entries, teal, violet, blue.', ACTIVE)).toEqual([]);
  });
});

describe('web tools for a message that carries its own data', () => {
  it('are withheld unless the user asks for the web', async () => {
    const { toolsWithheldForOwnData } = await import('../runtime/chatToolSelection');
    const active = ['web_research', 'governed_research', 'agent_reach', 'calculate'];
    expect(toolsWithheldForOwnData('From this list of postings, which match junior analyst remote? A) senior posted today; B) junior posted 2 days ago; C) junior onsite posted 3 days ago; D) junior posted 12 days ago.', active)).toEqual(['web_research', 'governed_research', 'agent_reach']);
    expect(toolsWithheldForOwnData('From this list of postings, which are new? A) posted 2 days ago; B) posted 3 days ago; C) posted 12 days ago. Check online for the latest.', active)).toEqual([]);
  });
});

describe('mood and diary logging reaches the notes tools', () => {
  it('"log my mood" selects the reminders and notes group', async () => {
    const { TOOL_GROUPS } = await import('../runtime/chatToolSelection');
    for (const t of ['Log my mood for today: 3 out of 5', 'add this to my diary', 'journal entry for tonight']) expect(TOOL_GROUPS.reminders.pattern.test(t), t).toBe(true);
    expect(TOOL_GROUPS.reminders.pattern.test('Explain what a log file is')).toBe(false);
  });
});

describe('pictures select the group that holds media_inspect', () => {
  it('a picture file or a question about what a picture shows', async () => {
    const { TOOL_GROUPS, NATIVE_GROUP } = await import('../runtime/chatToolSelection') as any;
    for (const t of ['What text is written in the picture images/sign.png?', 'What is in this photo?', 'Check the export clip.mp4 for black frames']) expect(TOOL_GROUPS.documents.pattern.test(t), t).toBe(true);
    expect(TOOL_GROUPS.documents.pattern.test('Write a poem about the sea')).toBe(false);
    expect(NATIVE_GROUP.media_inspect).toBe('documents');
  });
});

describe('a URL or a web form selects the browser group', () => {
  it('matches URLs, filling forms and signing in on a page', async () => {
    const { TOOL_GROUPS } = await import('../runtime/chatToolSelection') as any;
    for (const t of ['Open http://127.0.0.1:8777/form.html and fill the form', 'Summarise the page https://example.org/a in three bullets', 'Fill in the web form with my order details', 'Sign in on the login page']) expect(TOOL_GROUPS.browser.pattern.test(t), t).toBe(true);
    expect(TOOL_GROUPS.browser.pattern.test('Write a haiku about rain')).toBe(false);
  });
});

describe('calendar conflict questions reach the calendar (live CAL3, Build 298: "conflicts" read Google Tasks instead)', () => {
  it.each([
    'Do I have any conflicts on 28 December 2026?',
    'Any clashes on Monday?',
    'Is anything overlapping tomorrow afternoon?',
  ])('"%s" offers calendar_list_events', (text) => {
    expect(selectChatTools([...ALL, 'calendar_list_events', 'google_tasks_list'], { requestText: text, capabilities: CAPS }).offered.has('calendar_list_events')).toBe(true);
  });
});

describe('a request to run a command or install a package reaches the terminal (PR #242 scratch check: it was offered only for "test"/"build")', () => {
  const all = ['run_checks', 'delegate_to_opencode', 'read_file', 'request_tools'];
  for (const text of [
    'In the ws folder, run this command and show me its output: dir /b',
    'install the npm package is-number in this folder with npm install is-number',
    'open a terminal here and check which python is used',
    'run it with powershell and tell me what it prints',
    'pip install requests into the project',
    'what does git status say here?',
    'execute setup.bat',
  ]) {
    it(text, () => {
      expect(groupsForText(text).has('coding')).toBe(true);
      expect(selectChatTools(all, { requestText: text }).offered.has('run_checks')).toBe(true);
    });
  }
  it('a plain question still carries no terminal', () => {
    for (const text of ['What is the capital of Australia?', 'run a simulation of a queue with two counters', 'what is on my calendar tomorrow?']) {
      expect(groupsForText(text).has('coding'), text).toBe(false);
    }
  });
});

describe('Build 310: Google Drive and Google Tasks tools belong to groups (they were offered on every turn, ~1,480 tokens)', () => {
  const G = ['drive_search', 'drive_read_file', 'google_tasks_list', 'google_tasks_create', 'google_tasks_complete'];
  const names = [...ALL, ...G, 'some_future_tool'];
  const off = (requestText: string) => selectChatTools(names, { requestText, capabilities: CAPS }).offered;
  it('a physics question and arithmetic offer none of them', () => {
    for (const text of ['Is lightning hotter than the Sun?', 'I worked 9:45 to 13:00 and 14:00 to 18:15. How long?', 'Rewrite this sentence to sound friendlier.']) {
      const o = off(text);
      for (const t of G) expect(o.has(t), `${text} -> ${t}`).toBe(false);
    }
  });
  it('Drive wording offers the Drive tools', () => {
    for (const text of ['find the lease in my Google Drive', 'search Drive for the expenses sheet', 'look in my drive for the invoice']) {
      expect(off(text).has('drive_search'), text).toBe(true);
      expect(off(text).has('drive_read_file'), text).toBe(true);
    }
  });
  it('task wording offers the Google Tasks tools', () => {
    for (const text of ['add a task: buy milk', 'what is on my Google Tasks list?', 'mark the dentist task as done']) {
      expect(off(text).has('google_tasks_create'), text).toBe(true);
      expect(off(text).has('google_tasks_list'), text).toBe(true);
    }
  });
  it('a follow-up after a Drive turn keeps the Drive tools (carry-over by recent tool)', () => {
    expect(selectChatTools(names, { requestText: 'and open the second one', capabilities: CAPS, recentToolNames: ['drive_search'] }).offered.has('drive_read_file')).toBe(true);
  });
  it('the unknown-tool rule still holds: a tool this module does not know is always offered', () => {
    expect(off('Is lightning hotter than the Sun?').has('some_future_tool')).toBe(true);
  });
  it('a hidden Drive tool is reachable: it maps to a group request_tools can add', () => {
    expect(toolsInGroups(names, ['documents'])).toContain('drive_search');
    expect(toolsInGroups(names, ['projects'])).toContain('google_tasks_complete');
  });
});

describe('Build 310: a pronoun is not a request about the user\'s records, and the plain-chat trim follows what is asked, not how long it is', () => {
  const PERSONAL = ['personal_overview', 'search_second_brain', 'activity_report'];
  const names = [...ALL, ...PERSONAL];
  const off = (requestText: string, extra: Partial<Parameters<typeof selectChatTools>[1]> = {}) => selectChatTools(names, { requestText, capabilities: CAPS, ...extra }).offered;
  const FILE_AND_TASK_TOOLS = ['list_directory', 'read_file', 'write_file', 'search_files', 'search_content', 'find_files', 'update_task_outcome', 'update_plan', 'open_app', 'move_file', 'copy_file', 'navigate_to', 'get_system_info'];
  it('the personal group is not selected by I, my, me, we, our or us', () => {
    for (const text of ['I worked 9:45 to 13:00 and 14:00 to 18:15. How long?', 'my sister is taller than me', 'we are four people, split 120 euro evenly', 'tell us a joke']) {
      expect(groupsForText(text).has('personal'), text).toBe(false);
    }
  });
  it('words about the user\'s records still select it', () => {
    for (const text of ['what are my priorities this week?', 'what did you finish yesterday?', 'list my overdue deadlines', 'what is in my second brain about the lease?', 'what do you know about my goals?']) {
      expect(groupsForText(text).has('personal'), text).toBe(true);
      expect(off(text).has('personal_overview'), text).toBe(true);
    }
  });
  it('chat of any length or wording gets the four knowledge tools: no file, task, plan or navigation tools', () => {
    for (const text of [
      'I worked 9:45 to 13:00 and 14:00 to 18:15. How long?',
      'Add 10% extra.',
      'Make it suitable for a child.',
      'Put them in order of importance, most urgent first, and keep each line short.',
      'Rewrite that so it sounds friendlier but still professional, in about three sentences.',
      'Is lightning hotter than the Sun?',
    ]) {
      const o = off(text);
      for (const n of ['request_tools', 'resolve_time', 'calculate', 'memory_recall']) expect(o.has(n), `${text} ${n}`).toBe(true);
      for (const n of [...FILE_AND_TASK_TOOLS, ...PERSONAL]) expect(o.has(n), `${text} ${n}`).toBe(false);
    }
  });
  it('requests that act on a file, the PC or an app keep the base tools', () => {
    for (const text of ['create a file notes.txt with my shopping list', 'open notepad', 'rename that to old', 'delete the old logs', 'read the contract and tell me the notice period', 'Write a Python script that sorts a list and save it as sort.py', 'check this folder for duplicates', 'send this to my phone']) {
      const o = off(text);
      expect(o.has('list_directory') || o.has('write_file') || o.has('open_app') || o.has('move_file') || o.has('read_file'), text).toBe(true);
    }
  });
  it('a follow-up to a file task keeps its tools (carry-over still wins over the trim)', () => {
    expect(off('make it shorter', { previousUserText: 'summarise D:/docs/lease.pdf', recentToolNames: ['read_file'] }).has('read_file')).toBe(true);
  });
  it('learning on: a first-person statement still offers the memory tools, a first-person question does not', () => {
    expect(off('just so you know, my PC has an RTX 3090', { learningOn: true }).has('memory_remember')).toBe(true);
    expect(off('I worked 9:45 to 13:00 and 14:00 to 18:15. How long?', { learningOn: true }).has('memory_remember')).toBe(false);
    expect(off('just so you know, my PC has an RTX 3090').has('memory_remember')).toBe(false);
  });
});

describe('Build 310: request_tools stays discoverable but short', () => {
  it('every group has a label of at most eight words', async () => {
    const { TOOL_GROUPS } = await import('../runtime/chatToolSelection');
    for (const [g, spec] of Object.entries(TOOL_GROUPS)) {
      expect(spec.short.split(/\s+/).length, g).toBeLessThanOrEqual(8);
      expect(spec.short.length, g).toBeGreaterThan(5);
    }
  });
  it('the description lists every addable group and stays under 2,000 characters; the empty-list call returns every full purpose', async () => {
    const { TOOL_GROUPS, describeRequestTools, listRequestToolGroups } = await import('../runtime/chatToolSelection');
    const all = Object.keys(TOOL_GROUPS);
    const d = describeRequestTools(all);
    for (const g of all) expect(d).toContain(`${g} (`);
    expect(d.length).toBeLessThan(2000);
    const full = listRequestToolGroups(all);
    for (const g of all) expect(full).toContain(`${g}: ${TOOL_GROUPS[g].purpose}`);
  });
  it('the description is byte-stable for a given hidden set', async () => {
    const { describeRequestTools } = await import('../runtime/chatToolSelection');
    expect(describeRequestTools(['pc', 'email'])).toBe(describeRequestTools(['pc', 'email']));
  });
});

describe('Build 310: a conversation\'s tool set only grows, in a stable order (prompt-cache stability)', () => {
  it('offerActiveTools keeps the order in which the names joined the offered set, so a later addition lands last', () => {
    const ctx = { tools: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name })) };
    const offered = new Set(['c', 'a']);
    expect(offerActiveTools(ctx, offered).tools!.map((t) => t.name)).toEqual(['c', 'a']);
    offered.add('b'); // request_tools adds a group during the turn
    expect(offerActiveTools(ctx, offered).tools!.map((t) => t.name)).toEqual(['c', 'a', 'b']);
    expect(offerActiveTools(ctx, new Set(['zzz'])).tools).toEqual([]);
  });
  it('keeps earlier tools in their old order and appends the new ones', async () => {
    const { mergeStickyTools } = await import('../runtime/chatToolSelection');
    const size = () => 400;
    const merged = mergeStickyTools(new Set(['calculate', 'resolve_time', 'gmail_search']), ['resolve_time', 'calculate', 'memory_recall'], size, () => true);
    expect([...merged]).toEqual(['resolve_time', 'calculate', 'memory_recall', 'gmail_search']);
  });
  it('the same selection twice gives the identical list (no change, so the cache holds)', async () => {
    const { mergeStickyTools } = await import('../runtime/chatToolSelection');
    const first = [...mergeStickyTools(new Set(['b', 'a', 'c']), undefined, () => 10, () => true)];
    const second = [...mergeStickyTools(new Set(['a', 'b', 'c']), first, () => 10, () => true)];
    expect(second).toEqual(first);
  });
  it('drops earlier tools when keeping them would add more than the allowance (a small turn after a big one stays small)', async () => {
    const { mergeStickyTools, STICKY_EXTRA_CHARS } = await import('../runtime/chatToolSelection');
    const big = Array.from({ length: 30 }, (_, i) => `tool_${i}`);
    const merged = mergeStickyTools(new Set(['calculate']), big, () => STICKY_EXTRA_CHARS / 10, () => true);
    expect([...merged]).toEqual(['calculate']);
  });
  it('never offers a tool that no longer exists', async () => {
    const { mergeStickyTools } = await import('../runtime/chatToolSelection');
    expect([...mergeStickyTools(new Set(['a']), ['gone', 'a'], () => 10, (n) => n !== 'gone')]).toEqual(['a']);
  });
});

describe('Build 310: a possessive question about the user\'s own things still reaches the personal tools', () => {
  const names = [...ALL, 'personal_overview', 'search_second_brain', 'activity_report'];
  const off = (requestText: string) => selectChatTools(names, { requestText, capabilities: CAPS }).offered;
  it('"When does my rice supplier deliver?" offers search_second_brain; a message that carries its own figures does not', () => {
    expect(off('When does my rice supplier deliver?').has('search_second_brain')).toBe(true);
    expect(off('What is my favourite colour?').has('personal_overview')).toBe(true);
    expect(off('My shift was 9:45 to 13:00. How long?').has('search_second_brain')).toBe(false);
    expect(off('I worked 9:45 to 13:00 and 14:00 to 18:15. How long?').has('search_second_brain')).toBe(false);
  });
});

describe('packing and changing files goes the direct way (23 Dec 2026)', () => {
  const NAMES = [...ALL, 'operate_open_app', 'operate_act'];
  const caps = new Map([...CAPS, ['operate_open_app', { capabilityId: 'operator', deferred: true }], ['operate_act', { capabilityId: 'operator', deferred: true }]]);
  const tools = (requestText: string) => selectChatTools(NAMES, { requestText, capabilities: caps }).offered;
  it.each(['Zip the folder trip.', 'Pack the folder trip into trip.zip.', 'Can you unzip trip.zip?', 'Packe den Ordner trip in eine ZIP-Datei.', 'Entpacke trip.zip'])('the terminal is there, clicking is not: %s', (ask) => {
    expect(tools(ask).has('run_checks')).toBe(true); expect(tools(ask).has('operate_act')).toBe(false);
  });
  it('In File Explorer, when the person says so', () => {
    const o = tools('In File Explorer, pack the folder trip into trip.zip.');
    expect(o.has('operate_act')).toBe(true); expect(o.has('run_checks')).toBe(false);
  });
  it.each(['Change the number of Jonas in contacts.txt to 0151 9876.', 'Ändere in contacts.txt die Nummer von Jonas auf 0151 9876.'])('a line in a text file: file tools, no app: %s', (ask) => {
    const o = tools(ask); expect(o.has('write_file') && o.has('read_file')).toBe(true); expect(o.has('operate_act')).toBe(false);
  });
  it.each(['What should I pack for my trip?', 'The zip of my jacket is broken, any idea?'])('is not read into: %s', (ask) => { expect(tools(ask).has('run_checks')).toBe(false); });
});

describe('the workbench: the words of a picture choose no tools (24 December 2026)', () => {
  const NAMES = [...ALL, 'verify_web_artifact', 'inspect_page', 'blender_run', 'blender_inspect', 'browser_goto', 'command_status'];
  const caps = new Map([...CAPS, ['verify_web_artifact', { capabilityId: 'browser' }], ['inspect_page', { capabilityId: 'browser' }], ['browser_goto', { capabilityId: 'browser' }], ['blender_run', { capabilityId: 'blender' }], ['blender_inspect', { capabilityId: 'blender' }]]);
  const on = (requestText: string, folderOpen = true) => selectChatTools(NAMES, { requestText, capabilities: caps, folderOpen }).offered;
  it('a page to be drawn: the file tools and the page check, no weather for its snow and no browser', () => {
    const o = on('make me storm.html: an animated picture of a lighthouse in a storm with rain and snow, plain javascript, no internet');
    for (const t of ['write_file', 'read_file', 'run_checks', 'verify_web_artifact', 'inspect_page', 'request_tools']) expect(o.has(t), t).toBe(true);
    for (const t of ['get_weather', 'browser_goto', 'image_generate', 'blender_run', 'web_research', 'list_printers', 'open_app', 'update_plan', 'move_file']) expect(o.has(t), t).toBe(false);
    expect(o.size).toBeLessThanOrEqual(10);
  });
  it('something for Blender or the 3D printer gets Blender, and no page check', () => {
    for (const t of ['use blender to make a panda on the moon, save it as moon.blend and moon.png', 'make me a cookie cutter as star.stl']) { const o = on(t); expect(o.has('blender_run'), t).toBe(true); expect(o.has('write_file')).toBe(true); expect(o.has('verify_web_artifact')).toBe(false); }
  });
  it('not when it needs the person\'s things, the internet, a photo or Paint, when no folder is open, or for a report', () => {
    expect(on('make weather.html, an animated scene of today\'s weather in Berlin').has('get_weather')).toBe(true);
    expect(on('make poster.html, a poster for the events in my calendar').size).toBeGreaterThan(18);
    for (const t of ['open paint and draw a mountain scene, save it as scene.blend.png', 'make a scene.html with photos of the Alps', 'write report.html with the sales per month']) expect(on(t).has('open_app'), t).toBe(true);
    expect(on('make me storm.html: an animated picture of a lighthouse', false).has('open_app')).toBe(true);
  });
});
