/**
 * The tools that only look: running one of them twice changes nothing. An explicit list, because no rule about names or risks
 * proves it. `classifyEffect` answers 'other' for a tool it does not know, and a governed risk of 'read_only' means "needs no
 * approval card": operate_act, operate_draw and browser_click have it and act all the same.
 * A tool that is not here counts as one that changes something. core/test/toolNameListsDrift.test.ts fails for a new tool that
 * is neither here nor among the known changing ones.
 */
export const READ_TOOLS: ReadonlySet<string> = new Set([
  // files and documents
  'read_file', 'read_file_outside_workspace', 'list_directory', 'list_directory_outside_workspace', 'search_files', 'search_content', 'find_files', 'find_duplicate_files', 'file_hash',
  'find_project_roots', 'get_project_context', 'list_projects', 'search_recent_projects', 'document_read', 'document_ocr', 'media_inspect', 'blender_inspect', 'sandbox_list', 'sandbox_read', 'verify_web_artifact',
  // this PC
  'system_query', 'system_folder_sizes', 'system_hardware_telemetry', 'system_list_models', 'system_list_processes', 'system_list_services', 'system_list_startup_items', 'run_system_diagnostics', 'software_updates', 'command_status',
  'pc_right_now', 'pc_capability_inventory', 'pc_organize_plan', 'find_installed_app', 'installed_programs', 'listening_ports', 'port_check_setup', 'port_list_services', 'port_service_health', 'list_printers', 'printer_list_devices',
  'list_network_drives', 'list_system_drives', 'desktop_screenshot', 'desktop_windows_list', 'operate_read', 'operate_browser_read', 'browser_read', 'inspect_page',
  'ollama_list_models', 'comfyui_status', 'image_list_checkpoints', 'workshop_status',
  // the web
  'money_calculator', 'web_research', 'governed_research', 'agent_reach', 'get_weather', 'get_route', 'get_city_time', 'github_read_issue',
  // mail, calendar, drive, chats
  'gmail_search', 'gmail_read_thread', 'gmail_read_attachment', 'gmail_show_attachment', 'gmail_analyze_inbox', 'gmail_collect_documents', 'gmail_recurring_payments', 'gmail_task_status', 'calendar_list_events', 'calendar_check_availability',
  'drive_search', 'drive_read_file', 'google_tasks_list', 'whatsapp_list_conversations',
  // questions to the person
  'ask_user', 'request_search_permission', 'preview_spell',
  // Pandesh's own records
  'personal_overview', 'search_second_brain', 'search_chats', 'find_anywhere', 'get_briefing_data', 'activity_report', 'recall_decisions', 'memory_export', 'memory_impact', 'list_tasks', 'list_reminders', 'list_commitments', 'list_scheduled_tasks',
  'routine_list', 'household_obligations', 'jugaad_status', 'jugaad_records', 'phone_notifications', 'phone_apps', 'phone_look', 'revenue_list', 'wish_status', 'wish_assess_opportunities', 'wish_production_options', 'scout_list_watches', 'dev_stories_status', 'bot_list', 'hermes_list_skills',
  'n8n_find_workflows', 'n8n_workflow_details', 'n8n_execution_result',
]);
