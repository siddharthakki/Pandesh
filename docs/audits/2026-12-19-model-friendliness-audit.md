# Model-friendliness audit: the model-to-execution path (2026-12-19)

Scope: static read of `core/runtime/piAgentEngine.ts` (10,737 lines), `chatToolSelection.ts`, `core/domain/taskToolSurface.ts`, `piCapabilityBridge.ts`, `progressGuard.ts`, `escalation.ts`, `core/domain/permissionModes.ts`. No code changed, nothing run. Branch base: `fix/completion-increment-a`. Token numbers are chars/4 estimates from `wc -c` of source line ranges; the engine already records the real figure in the `tool_selection` runtime event (`offeredChars`, `allChars`, `piAgentEngine.ts:6735`), so the first benchmark step is to read those from existing run data.

Principle used: the runtime should constrain effects (security, scope, resources), not reasoning. A rule is "reasoning-constraining" when it tells the model how to think, which tool to prefer for a phrase, or withholds a tool based on wording.

## Executive summary (top findings)

1. The system prompt is roughly 5K tokens on an ordinary file/web turn and up to roughly 10K when mail, calendar, specialist and PC-organisation blocks are all present. The email/calendar block alone is 9.5K chars (~2.4K tokens). Much of it restates what the tool descriptions, approval cards and Core already enforce.
2. Tool exposure is decided by regex over the request text (35 `TOOL_GROUPS`, each with a `pattern`), so a model that needs a tool the regex missed must spend a turn on `request_tools` (max 4 calls/turn), and hidden tools are refused by the native-call gate.
3. About 17 phrase-specific "turn facts" (`addTurnFact` + `.test(requestText)`, `piAgentEngine.ts:7452-7480`) patch individual failed acceptance prompts (Paint, ComfyUI, File Explorer, Blender, "window titled"). They are the clearest sign of a rigid workflow-engine pattern.
4. Hard ceilings are sensible as resource guards (30 model / 80 tool calls; 120/400 in Auto folder), but the exploration guard (16 non-productive reads), the 3-identical-failure stop, and the "nothing_built"/"not_done" judgements can end or re-route a turn that was progressing; thinking is off by default for local models (`:1773`).
5. Approvals: 28 call sites of `requestToolApproval`. `classifyChatToolCall` is default-deny: anything not in a 31-name read allowlist is "mutating" (`permissionModes.ts:1401-1409`), so new read-only tools prompt until someone adds them.

## 1. System prompt size and content

Assembled at `piAgentEngine.ts:7368-7440` (main template) plus section constants `7195-7303` and `decideLines`/`toolPointers` `7321-7367`, then appended blocks at `7496-7550` (PDF, Office, Office-apps, projects, PC facts, numbers, agent scope). Per-turn facts go to the state block (`turnStateParts`, `7418`+), not the cached prompt, which is good for prefix caching.

Section sizes (source chars, tokens = /4). Most are conditional on tools being offered:

| Section | Lines | Chars | ~Tokens |
|---|---|---|---|
| Main template (identity, workspace, truthfulness protocol, "do the work", latest-message rules) | 7368-7440 | 9,166 | 2,300 |
| `decideLines` + `toolPointers` ("HOW YOU DECIDE") | 7321-7367 | 5,500 | 1,400 |
| Email / calendar / reminders / briefings (8.) | 7259-7286 | 9,512 | 2,400 |
| Specialists (computer/browser/Hermes) | 7219-7222 | 3,868 | 970 |
| PC organisation | 7230-7233 | 2,311 | 580 |
| Wishes | 7248-7258 | 1,796 | 450 |
| Task records (10.) | 7293-7303 | 1,723 | 430 |
| Bots | 7223-7229 | 1,442 | 360 |
| Web research (7.) | 7241-7247 | 1,357 | 340 |
| Files and documents (6a.) | 7234-7240 | 1,253 | 310 |
| Memory (9.) | 7287-7292 | 1,001 | 250 |
| Printing, model, weather, system analysis, setup health | 7195-7218 | ~3,000 | 750 |
| Appended: PDF/Office/Office-apps/projects/PC facts/numbers | 7496-7514 | ~3,000 | 750 |
| Specialist agent block (`SPECIALIST_COMMON_RULES`, permissions) | 7528-7550 | varies | - |

Estimates: typical files+web+chat turn about 21K chars (~5.3K tokens); mail turn about 25K (~6.3K); worst case with every block about 42K chars (~10.5K tokens). This is before the capability brief, the permission section and the per-turn facts (state block) and before tool definitions (section 2). The tool-definition comment at `piCapabilityBridge.ts:63-67` records the earlier failure mode: 149 tools and ~29K prompt tokens produced a one-token answer, which is why selection exists; but the fix reduced tools, not the prose.

Findings:

- Rules the runtime already enforces, restated in prose: "Say something is done only when a tool result shows it" (`:7342`; `update_task_outcome` also refuses `satisfied` without evidence, `:7298`); "When an approval is required, tell the user to approve it on the card" (`:7351`) next to "ACT, DO NOT ASK IN TEXT... Pandesh itself shows the approval card" (`:7457-7458`); "Never read credential files" (`:7432`) while path/secret checks exist in code; workspace path rules (`:7385-7395`) while `checkPathArguments` and workspace scoping are code. Cloud/privacy rule (`:7344`) is "prompt-only", enforcement is the boundary code.
- Contradictory or tension pairs: (a) "STRICT RULES" headers on 16 blocks versus the instruction to "act on the most likely meaning, ask only when a wrong guess would cost something that cannot be undone" (`:7433`); (b) "use one of your own tools when one call settles it" versus "Answer directly... no recap" versus task-record rule "call update_task_outcome early for any request that means doing something" (`:7294`), so a simple action costs an extra bookkeeping call; (c) "SEVERAL STEPS: call update_plan FIRST" (`:7480`) versus "Skip it for a quick answer" (`:7301`); (d) "If no workspace is selected, say so and offer to write the file" (`:7418`) versus the later "whole PC readable, writes by card" owner direction; (e) the workspace block tells the model to report "None" while the owner's general-chat direction is that no folder is fine.
- Phrase-specific patches inside the prompt itself: PDF (`:7496`), Office (`:7499`), Office apps (`:7502`), Projects wording (`:7507`), listening ports vs `port_list_services` (`:7510`), NUMBERS block (`:7514`), TESTS YOU WRITE (`:7540`). Each is a fix for one observed failure, written as a global rule.
- Structure: roughly 40 markers of NEVER/ALWAYS/STRICT across the file near the prompt (16 `STRICT RULES` headers in the whole engine). A 27B local model follows a short prompt with good tool descriptions better than a long rulebook; this has not been measured here, which is why the benchmark in section 8 matters.

## 2. Tool surface

- Native tools defined in `piAgentEngine.ts`: about 89 named definitions and 105 `description:` fields, about 27.7K chars of descriptions in that file alone (~6.9K tokens if all were offered; longest single description 968 chars). Capabilities add more through `piCapabilityBridge` (allowlist `CHAT_CAPABILITY_IDS`, 11 ids, `:49-66`), with the rest `deferred` until `request_tools` asks for their group.
- Selection: `selectChatTools` (`chatToolSelection.ts:454-511`) offers `BASE_TOOLS` (~17 names, `:235`) plus the tools of every group whose regex matches. 35 groups (`TOOL_GROUPS`, `:36-230`). Plain knowledge questions get only 4 tools (`KNOWLEDGE_TOOLS`, `:274`). Tool sets are sticky across a conversation, with a 16,000-char extra allowance (`STICKY_EXTRA_CHARS`, `:560`, about 4K tokens).
- Workspace code changes get 4 tools only: `read_file`, `run_command`, `propose_text_edit`, `propose_file_change` (`taskToolSurface.ts:27`). This is the most model-hostile surface: no `list_directory`, `search_files`, `search_content`, or web lookup unless a regex in `NON_WORKSPACE_MARKERS` matches (about 24 regex families, `:30-93`). Mentions of "research", "online", "memory", "status", "extract", "contract" or a drive path all flip the surface to full; the absence of such words removes search. Uncertainty falls back to full, but a plain "fix the failing test in this repo" gets no `search_content`, so the model must `run_command grep`.
- Duplicate or overlapping tools: `search_files` / `search_content` / `find_files` / `find_project_roots` / `request_search_permission` (five ways to locate files, with a consent card in front of two); `write_file` / `propose_file_change` / `propose_text_edit` / `create_office_document` / `office_app_edit` / `export_document_pdf` (six writers chosen by prose rules); `run_checks` vs `run_command`; `web_research` / `governed_research` / `agent_reach`; `open_app` / `open_local_file` / `operate_open_app`; `list_tasks` / `list_projects` / Google Tasks. Each pair needs a prompt rule to disambiguate (e.g. `:7507`, `:7496`, `:7502`), which is the cost of the overlap.
- Gating tools: `operate_browser_*` tools are withheld unless wording points at the browser (`chatToolSelection.ts:497`); `toolsWithheldForOwnData` removes tools when the request says "my tasks/files" (`:595-615`).
- Backend tools never offered to chat by default: the registry holds more capabilities than the 11 allowlisted ids; others are reachable only as deferred groups through `request_tools`, whose group list is itself prose (`describeRequestTools`, `:582`). The bridge comment states this is deliberate because of the 149-tool failure.
- Real numbers to collect: `offered`, `total`, `offeredChars`, `allChars` from the `tool_selection` events of recent runs. Expect `allChars` large (all native descriptions ~27.7K chars plus schemas) and `offeredChars` a fraction of it.

## 3. Hardcoded intent classification and regex routing

Where wording decides what a model may do or see:

- `TOOL_GROUPS[*].pattern` (35 regexes, many hundreds of characters; `chatToolSelection.ts:36-230`) plus `CONTROLS_PATTERN`, `DRAW_IN_APP`, `BUILD_3D_REQUEST` (`:31-34`, `:419`), `MAIL_NOUN`, `CALENDAR_SUBJECT_ONLY`, `FOLDER_WORD`, `DEV_CONTEXT` (`:353-390`).
- `NON_WORKSPACE_MARKERS` (24 families) in `taskToolSurface.ts`.
- `NOT_PLAIN_KNOWLEDGE`, `ACT_ON_PC_START`, `NOT_PLAIN_THING`, `PLAIN_CHAT_MAX_WORDS = 80` (`chatToolSelection.ts:256-275`): decide "plain chat" and strip tools.
- `makeIntent.ts` (250 lines, 34 regexes), `BOT_INTENT`/`BOT_TOPIC` (`piCapabilityBridge.ts:82-90`), `selectCapabilitiesForIntent` (`:93`).
- Turn-fact regexes in the engine, `piAgentEngine.ts:7452-7480`: `asksForTextOnly`, `asksForSources`, `asksToMakeOutsideChat`, the "WINDOW ALREADY ON SCREEN" regex (`:7459`), PICTURES (`comfy|textures|images...`), COMFYUI WORKFLOWS, BLENDER, PAINT DRAWING, FILE EXPLORER, `multiStepRequest`, `suppliesItsOwnData`, `needsStepwiseWorking`. Each exists because one acceptance run failed with the previous behaviour; comments cite run ids (cs10b, 2026-12-13/14).
- Deterministic shortcuts that bypass the model: `parseDirectFileRequest` and `clearSaveRequest` (`:1870-1871`, `:1283`) answer or save without loading the model; `localCoreQuestion.ts` (528 lines) answers questions about Core itself.
- Effect on a capable model: any prompt whose wording misses a regex has the right tool hidden and is refused if called; the model's only recovery is `request_tools`, capped at 4 calls per turn (`:6710`). Multilingual and paraphrased requests are the obvious misses (the regexes are English plus a few German words).

## 4. Execution limits and cut-offs

- Per-turn ceilings: 30 model calls and 80 tool calls (`:315-316`); in an Auto folder 120 and 400 (`:318-319`). On reaching it the turn is stopped and reported (`:1889-1893`). Origin: a 221-call turn and a 2,641-iteration loop. Reasonable as a resource guard; 30 model steps is tight for a computer-use or multi-file build turn with one tool call per step.
- ProgressGuard (`progressGuard.ts`): identical failure 3 times ends the turn; the 3rd repeat of a read is refused and the 6th ends it; exploration stops at 16 reads that add nothing (halfway nudge). New-target reads are exempt. Risk: a model retrying a flaky UI/COM step or polling a build is counted as "no progress"; the stop is by call signature, not by outcome.
- `run_checks` default timeout 120 s (`:276`), tool-yield to interactive lane (`DEFAULT_MAX_TOOL_YIELD_MS`, `:7985`), approval wait 15 min (`:2469`, `:5991`), first-output timeout 120 s for a resident model (`:1942`). Long builds need the model to request a larger `timeoutSeconds` (`:287`).
- "nothing_built" judgement (`escalation.ts:278-331`, `taskOutcomes.ts:488`): a completed turn is re-labelled unfinished when no file was written or changed, the reply says it "could not be done", a stand-in (stub/simulation) was built, or the tool call was written as text. It is judged from tool records, not task success, so a legitimate answer-only or research outcome after a build-sounding request can be re-run. A turn recorded unfinished is handed to a stronger local model (`MAX_ESCALATIONS = 2`, `:50`), never cloud without asking. The side-effect rule (no re-run after a mutation) limits harm, and permission blocks skip escalation (`:629-640`), which is correct.
- Thinking off by default for local models (`:1773`, Build 315): the model's own thinking is enabled only on request or on a retry of an unfinished turn. For multi-step planning with Qwen4/Gemma this trades accuracy for latency; the escalation retry is the only path that turns it on.
- Model context window handling is good (engine-reported window used, `:1956-1971`).

## 5. Approvals and confirmations

- `requestToolApproval` is called from 28 sites (`:2469`-`:10517`): file moves/commits/rollbacks, `cast_spell`, `connect_apps`, `mission_start`, `mission_cloud_grant` (always), `promote_skill` (always), run_checks/`run_command` when not read-only (`:5483`), delegation (`:5557`), search permission (`:2296`, 15 min), web access for scoped agents (`:6548`), wish owner decisions, Office/desktop actions.
- Read-only consent cards: `READ_ONLY_CONSENT_TOOLS` = `request_search_permission`, `web_research`, `agent_reach` (`permissionModes.ts:1436`). These ask consent for reading or a public lookup, so they interrupt ordinary read work; Plan Only keeps them as cards.
- Default classification is deny-by-default: only 31 tool names are `CHAT_READ_TOOLS` (`:1383`), bookkeeping is 2, everything else not in the bridge read-only set is "mutating" (`:1401-1409`). A new read-only tool, or a read-only operator action, therefore triggers a card until added.
- Owner direction 2026-12-18 ("approve plans, not steps; reads never ask; reversible = undo not card") is not yet reflected in the engine: each write tool still raises its own card (a 5-file task is 5 cards unless the folder is in Auto mode, which only changes ceilings and standing authorization).

## 6. Model-specific assumptions

- Prompt shaped for instruction-following with strong adherence: long numbered rulebooks, "STRICT RULES", conditional blocks; local models skip or half-follow these, which is why many rules were added as repeat patches.
- Several deterministic wrappers exist to repair local-model failures: `tool_call_as_text` detection (`escalation.ts:321`), inline tool-call parsing for Ollama (test `piOllamaInlineToolCalls`), `Gemma` inline reasoning strip (`:8312`), reasoning filter (`createReasoningFilter`, `:219`), reasoning-budget exhaustion replies (`:385-397`). These are correct harness work, not restrictions.
- Engine split: Ollama gets native `/api/chat` with explicit window and thinking; llama-swap/Strata/LocalAI run via OpenAI-compatible `/v1` with `reasoning: false` (`:1966`) and `api: 'openai-completions'`. Strata ignoring a large `json_schema` (known) means any structured-output path (e.g. `modelQualification.ts:136` uses `response_format: json_object`) must not be required for the main tool loop; the main loop uses tool calls only, which is the right choice. Audit item: confirm that tool parameter schemas sent to Strata are small (long `description` plus nested `oneOf` schemas are the likely failure, per the 2026-12-18 Qwen4 "invalid model name"/schema issues).
- Default model constant is `qwen3.8:27b-mtp-q4_K_M` (`:1573`) and Pi window 32K tuned to gemma4 VRAM (`:292`); Qwen4 on Strata runs a 65K window only when the engine reports it (`:1956`).
- Cloud models are prompt-identical except scrub (`scrubForCloud`, `:7898`).

## 7. Top 15 changes, ranked

Format: problem | evidence | minimal change | risk | expected effect.

### Safe to do now (no policy decision)

1. **Cut the email/calendar block to the facts the tools do not carry.** Problem: 2.4K tokens on every mail/calendar turn. Evidence: `:7259-7286` (9.5K chars). Change: keep 5-8 lines (draft vs send, timezone via `resolve_time`, confirm before send); move per-tool detail into tool descriptions. Risk: low (acceptance tests on mail wording). Effect: about 1.5-2K tokens saved on mail turns, less rule-following load.
2. **Delete prompt text that duplicates enforced behaviour.** Problem: "say done only with a tool result", approval-card prose, credential-file rule, workspace-path rules. Evidence: `:7342`, `:7351`, `:7432`, `:7385-7395`. Change: remove or reduce to one line each; keep code enforcement. Risk: low-medium (verify with the existing honesty/evidence tests). Effect: about 0.8-1K tokens.
3. **Merge the three "ACT, do not ask in text" facts and the TEXT-ONLY fact into the one approval rule.** Evidence: `:7457-7458`, `:7451`, `:7351`. Risk: low. Effect: fewer contradictory instructions.
4. **Make the progress-guard exploration stop a nudge-then-ask, not a hard stop, when the last call succeeded.** Evidence: `progressGuard.ts:15`. Change: keep the 3-identical-failure and 6-repeat stops; for exploration, after the note at 8, allow continuing if reads keep adding new targets (already exempt) and stop only on failure/no-change. Risk: low. Effect: fewer cut-off research/search turns.
5. **Give the workspace code-change surface `search_content` and `list_directory`.** Evidence: `taskToolSurface.ts:27`. Change: add the two read tools (read-only, small) to `WORKSPACE_CODE_CHANGE_TOOLS`. Risk: low (bigger of 4 to 6 tools). Effect: code tasks stop needing `run_command grep`.
6. **Raise the model-call ceiling outside Auto folders from 30 to about 60 while keeping 80 tool calls and the guards.** Evidence: `:315`, `:1889`. Risk: low (guards still stop loops). Effect: long multi-step turns finish instead of being cut.
7. **Add read-only operator and inspection tools to `CHAT_READ_TOOLS` systematically.** Evidence: deny-by-default `permissionModes.ts:1401`. Change: a unit test listing every registered tool with a `readOnly` flag and failing when an unclassified tool exists. Risk: low. Effect: fewer cards for reads.
8. **Log the real prompt budget per turn.** Change: extend the existing `tool_selection` event with `systemPromptChars` and the section sizes. Risk: none. Effect: the numbers in this audit become measured.

### Needs owner / ChatGPT decision

9. **Replace regex group selection with "offer a small core and let the model discover by name".** Evidence: 35 regexes, `request_tools` cap 4. Change: always offer ~25 core tool names with one-line descriptions plus a `find_tools(query)` search that adds tools immediately; keep regexes only to hide dangerous groups. Risk: medium (prompt-cache stability, 27B tool-choice quality, which is the reason selection exists, `piCapabilityBridge.ts:63`). Effect: removes the largest class of "tool not offered" failures; needs the benchmark first.
10. **Retire the phrase-specific turn facts into tool descriptions.** Evidence: `:7452-7480`. Change: move the Paint/ComfyUI/Blender/Explorer/window text to the owning tool's `description`, delete the request regexes. Risk: medium (each was a measured fix; re-run the acceptance prompts). Effect: shorter state block, fewer misfires on paraphrases.
11. **Plan-level approval instead of per-step cards.** Evidence: 28 sites; owner direction 2026-12-18. Change: one plan card (list of effects, scope, reversible flags) covering the batch; per-step cards only for send/pay/delete. Risk: medium-high (security semantics, owner decision). Effect: the largest cut in approvals per task.
12. **Re-judge `nothing_built` by outcome evidence instead of wording.** Evidence: `escalation.ts:315-331`. Change: treat answer-only and research turns as complete unless the task record has an unmet success condition. Risk: medium (loses an escalation safety net the owner asked for in 2026-11-12). Effect: fewer pointless re-runs on bigger models.
13. **Allow thinking for planning steps on local models.** Evidence: `:1773`. Change: enable the model's own thinking on turns with 3 or more steps or after a first failed tool call, instead of only on whole-turn retry. Risk: latency and the reasoning-budget exhaustion replies (`:385`). Effect: better multi-step plans; needs measurement on Qwen4 and Gemma.
14. **Merge overlapping tools.** Evidence: section 2 pairs. Change: one `search` with `kind`, one `write` path with approval, one `web` tool. Risk: high churn (tests, prompts, telemetry). Effect: smaller tool list, fewer disambiguation rules.
15. **A "minimal harness" lane for capable local models.** Change: a configuration where the model gets identity, safety rules and a short tool list, no section rulebook, behind a setting for A/B (see section 8). Risk: needs the benchmark; keep the current path as default. Effect: the data to decide items 9-14.

## 8. Benchmark plan

Arms (same model, same GPU, same tasks, same seeds where possible):
- A: minimal tool-calling harness (system prompt under 400 tokens; about 12 tools: read_file, list_directory, search, write_file, run_command, open, web_search, fetch, desktop actions via the existing operator adapter; effects still go through the same approval/scope gate).
- B: current Pandesh (production configuration, installed app, scratch instance only per `D:\PandeshP0Dev\safe-launch.mjs`).
- C: optimised (changes 1-8 applied, then 9-11 in a second variant).

Models: Qwen4 35B-A3B (Strata/llama-swap) and Gemma 4 26B. Run when the GPU is idle (owner rule), one model at a time.

Tasks (5 runs each, 7 categories): file find and open; document creation (docx/xlsx/pdf); browser research with sources; script run (write, run, fix); app automation (Notepad/Paint through the operator); multi-step (5+ steps with a dependency); failure recovery (a tool fails once, a path is wrong, a file is locked).

Metrics per run: completion (verified by a checker, not by the reply), approvals raised, tool calls, model calls, prompt tokens (first and total), output tokens, time to first tool call, total time, escalations triggered, guard stops, and wrong-tool calls. Report completion rate with counts and the paired differences per task; judge unattended completion separately from supervised.

Order: (1) collect `tool_selection` and call metrics from recent production/acceptance events to get real prompt and tool sizes; (2) implement item 8; (3) run A vs B on 14 tasks; (4) apply 1-7, run C; (5) decide 9-15 from the gap between A and C.

Caveat: no test, model or Pandesh instance was run for this audit. Everything above is from source reading; sizes are estimates until step (1).
