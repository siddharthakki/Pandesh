# Capability reconciliation, 2026-12-19

Scope: what exists in code and history for the Living Desktop ledger rows. Read-only investigation of branch `fix/completion-increment-a` (cut from main 4a5850ca = Build 337). Nothing was run: no Pandesh, no tests, no models. "Packaged" means the code is in commit 66491ed2 (Build 336, PR #328 merge) or 4a5850ca (Build 337). "Installed" is true for any commit in those builds because both are deployed, but nothing here proves the owner has used a feature. No live acceptance result for any capability below was found (the J01-J23 harness in `acceptance/live-acceptance/journeys.mjs` exists; commit d3deb2fe says J17-J21 are "not written yet"). Evidence of verification in history is limited to "scratch run" commit messages (P1/P2/P3) and ChatGPT review fixes, which are scratch-instance runs, not live acceptance on the installed app.

Ladder: Planned, In progress, Implemented, Integrated, Packaged, Installed, Live verified, Complete.

## Summary

| Capability | Ladder status | Main gap |
|---|---|---|
| Spell Forge | Installed (Integrated for file spells; not live verified) | No learn-from-observation, no improve loop wired in; file-organizing only |
| Instant App Materialization | Installed (Integrated; not live verified) | Typed catalog only; no UI-originated creation; no live proof |
| Proof Vision | Installed (Integrated; not live verified) | Figures vs text/spreadsheet only; no image/claim-to-screenshot evidence |
| Watches | Installed (Integrated, no model tool; not live verified) | Folder watches only; no model tool |
| Sixth Sense ("Pandesh Sees") | Installed (Build 337, off by default; not live verified) | Suggestions are first slice; not live verified |
| Fusion | Installed (Integrated via model tool; not live verified) | No drag-and-drop UI; only app-table to app-table links |
| Multiverse | Installed (Integrated; not live verified) | File-organizing alternatives only |
| Time Machine | Installed (Integrated; not live verified) | Decision recall only; no restore/rollback of state |
| Academy | Implemented only (script, not Integrated) | Not in Core, not scheduled, not packaged for the owner |
| JUGAAD integration + mobile companion | Core side Packaged since earlier builds; Android side not in this repo; not live verified | Android patch awaits owner build/sign; no verification |
| Cloud sandbox | Planned (nothing built) | Only a chat-level cloud data boundary exists |
| Magic Wand | Installed (Integrated; not live verified) | No wand-specific "point/cast" clips beyond one reused clip |
| GPU/VRAM coordination | Implemented and Integrated behind flags, default OFF | Not enabled in production; single-authority cutover not done |

## Spell Forge
- Exists: `core/runtime/spellForge.ts` (361 lines; versions, rehearsal on disposable copies, activate, preview, cast, per-run receipts, undo), `core/runtime/spellForgeTool.ts`, `core/shared/spellSpec.ts`, `core/api/spellRoutes.ts` (list/get/activate/deactivate/preview/run/undo, host-only activate), `apps/desktop/renderer-v2/src/apps/SpellsPanel.tsx`, `core/test/spellForge.test.ts` (165 lines). History: f9eb8769 (Phase 1), review fixes 239cc572, f259344d.
- Entry point: tray menu "Spells" opens the Spells capsule panel (`jarvisTray.ts`, `capsuleWindows.ts`).
- Model can call: `forge_spell` (stores and rehearses), `preview_spell`, `cast_spell` (asks approval) in `piAgentEngine.ts`, selected through the `files_more` group (`chatToolSelection.ts`). Activation is owner-only.
- Lifecycle coverage: create, validate (rehearsal), store, discover (list/panel), reuse (cast), verify (disk read-back) exist. "Learn" (inferring a spell from what the owner did) is not built: the model authors a spec from a description. "Improve" exists only as Academy (script, not wired).
- Missing: learn step, improve loop in product, spells beyond file move/copy.
- Status: Installed; Integrated; not live verified (scratch run P1 only).
- Next action: owner-approved live journey: describe a sort, forge, activate in panel, cast on a real folder, undo; add it to the J-harness.

## Instant App Materialization (typed personal apps)
- Exists: `core/shared/appSpec.ts` (480 lines, typed catalog and validators), `core/runtime/personalApps.ts`, `personalAppTool.ts`, `core/api/personalAppRoutes.ts`, `apps/desktop/renderer-v2/src/apps/PersonalApp.tsx` (279 lines). Commit 3c04d724 (Phase 1). Tests: `core/test/createPersonalAppTool.test.ts`, `chatToolSelection.test.ts`.
- Model can call: `create_personal_app` (and `connect_apps`), group `projects`.
- Entry point: ask in chat; app opens in a capsule (`CapsuleView.appId`).
- Missing: no non-chat entry (for example from a wand selection), no live proof it renders and edits on the installed build.
- Status: Installed; Integrated; not live verified (P2 scratch run fixed tool selection, a13c5002).
- Next action: live journey "make a small tracker app" on installed Qwen4, then edit a row.

## Proof Vision
- Exists: `core/runtime/proofVision.ts` (185 lines), `core/api/proofRoutes.ts` (list/get/recheck), `ProofsPanel.tsx`, `core/test/phase2Proofs.test.ts` (51 lines). Commit d67f4e79; tolerance set by Core (bc5997d7).
- Model can call: `prove_figures`. Entry: tray "Proofs"; chat for documents.
- Missing: it proves figures against source text and spreadsheet cells; no image/screenshot evidence, so "claim-to-evidence" for visual claims is not covered. Thin test file.
- Status: Installed; Integrated; not live verified.
- Next action: live check on a real report plus spreadsheet; decide whether visual evidence is in scope.

## Watches
- Exists: `core/runtime/watches.ts` (234 lines; folder watch, quiet hours, daily budget, failure state, dismissal pause, idempotent tick), `core/api/watchRoutes.ts`, `WatchesPanel.tsx`, `core/test/phase2Watches.test.ts` (152 lines). `startWatchLoop` is started in `core/api/server.ts`; notices go through `enqueueNotification`.
- Entry: tray "Watches" panel (create, enable, feedback, policy). Model tool: none found (no watch tool in `piAgentEngine.ts`).
- Missing: model cannot create a watch from chat; folder watches only; the idempotency "run across restart" test required by CLAUDE.md should be confirmed in the test file.
- Status: Installed; Integrated (UI plus Core loop); not live verified.
- Next action: live check that a real new file produces exactly one notice, across a restart; add a model tool only if the owner wants it.

## Sixth Sense ("Pandesh Sees")
- Exists: `apps/desktop/src/host/observer.ts` (instantiated in `main.ts`), slice 1 (1ff27d8d), review fixes (7b1d06f7), slice 2 suggestions with why-now and quiet rules (10743068, 8529d818), `ObserverPanel.tsx`. Shipped in Build 337.
- Entry: the "What I see" capsule panel; off unless the profile turned it on; Pause and Wipe.
- Model tool: none; local only.
- Missing: owner has not necessarily turned it on; value of suggestions is unmeasured; no live verification.
- Status: Installed (default off); not live verified.
- Next action: owner turns it on for a day; record useful/not-useful feedback counts.

## Fusion
- Exists: `core/runtime/fusion.ts` (141 lines; typed, deterministic links between app tables, cycle refusal, revision-skip), routes `/v1/fusion/links`, UI list in `PersonalApp.tsx`, `core/test/phase2Fusion.test.ts` (77 lines). Commit d67f4e79 era.
- Model: `connect_apps`. 
- Missing: the requirement is drag-and-drop composition; no drag handlers exist in the renderer (grep for draggable/onDrop found nothing in the app or capsule). It is a chat-driven link, not drag-and-drop.
- Status: Installed; Integrated via tool; not live verified; drag UI not built.
- Next action: build the drag gesture (capsule onto capsule) over the existing link API, or reword the requirement.

## Multiverse
- Exists: `core/runtime/multiverse.ts` (205 lines; alternatives previewed on copies, conflict check, commit one executing the journaled plan move by move, rollback with classification), `core/api/phase3Routes.ts`, `Phase3Panels.tsx`, `core/test/phase3MultiverseTimeMachine.test.ts` (248 lines). Commits 1c8c8276, 5f3adc88, 916a0f02.
- Model: `preview_alternatives`, `commit_alternative`, `rollback_alternative`. Entry: tray "Multiverse".
- Missing: scoped to folder organization; no alternative plans for other task types.
- Status: Installed; Integrated; not live verified (P3 scratch run).
- Next action: live journey on a real messy folder: preview 3, commit one, roll back.

## Time Machine
- Exists: `core/runtime/timeMachine.ts` (117 lines; record/recall/correct/exclude/delete decisions with SHA-256 evidence and "unchanged / changed / gone" status), routes `/v1/decisions*`, `DecisionsPanel`. Separately `core/runtime/undoReceipts.ts` (063c5efd, after Build 337) adds `undo_last_change`.
- Model: `record_decision`, `recall_decisions`.
- Missing: it is decision history, not a restore of past states; restoring files relies on spell/multiverse/undo receipts.
- Status: Installed; Integrated; not live verified. Undo receipts are on the branch, not in a shipped build.
- Next action: clarify whether "restore" is required; if so, define it over receipts.

## Academy
- Exists: `core/runtime/academy.ts` (140 lines; scratch-only, train/hold-out/refuse cases, stages a proven winner inactive), `scripts/academy/nightly.mjs`, `core/test/phase2Academy.test.ts` (84 lines).
- Not integrated: the only importer is the script; nothing in Core, the scheduler or the app calls it, and no scheduled task runs it. It requires `PANDESH_SCRATCH_ROOT` and refuses the real profile by design, and the model call goes to llama-swap at 127.0.0.1:18090.
- Status: Implemented only. Not Integrated, so not "nightly improvement" for the owner.
- Next action: decide the safe nightly host (a scheduled script on the scratch env), cases from real spell runs, and a staged-proposal card for the owner to activate.

## JUGAAD integration and mobile companion
- Exists in this repo: `core/runtime/jugaad/*` (households, gateway, uploads, receipt parser, document intake), `core/api/jugaadRoutes.ts`, `core/api/companionServer.ts`, `core/domain/companionSync.ts`, `core/runtime/companionVault.ts`, tests `jugaadDocuments`, `jugaadReprocess`, `householdIsolation` etc. (household OS commits 493d807b, 8fb740c8, Nov 2026). Phone web access: `apps/desktop/src/host/mobileServer.ts` (1008 lines, pairing, off by default since 234a8dfd).
- Android side is not in this repo. `docs/release/JUGAAD_ANDROID_RELEASE_REVIEW.md` (2026-11-20) records a patch `704bd12` in `D:\PandeshJugaadDev` (branch `feat/pandesh-documents`) and says NO-GO to install on the phone until the owner builds, signs and approves. No later evidence that it was installed.
- Status: Core side Packaged; Android side Implemented (patch) and not installed; nothing live verified.
- Next action: owner decision on building and signing the Android patch; then a live upload-to-search journey.

## Cloud sandbox (local/cloud boundary)
- Exists: only `core/runtime/cloudDataBoundary.ts` (fail-closed tool allowlist and private-context withholding on cloud chat turns, SEC-2) with `cloudDataBoundary.test.ts`. No sandbox that runs code or tasks in the cloud, no commit mentions a cloud sandbox for the Living Desktop.
- Status: Planned. The boundary rule is Implemented and Integrated for chat only.
- Next action: write the requirement (what runs in the cloud, what data may leave, owner consent card) before any build; it needs the owner's cloud-model approval per CLAUDE.md.

## Magic Wand
- Exists: `apps/desktop/src/host/wandCapture.ts` (262 lines; one fixed PowerShell capture of Explorer selection or UIA text, untrusted parse), `core/shared/selectionRef.ts`, `capsuleAttachments.ts`, capsule windows and store, `core/test/selectionRef.test.ts`. Commits 41b548c6 (v1), f3761e8a, 79f1ce5b (per-capsule files, Build 337). Hotkey Alt+Shift+W registered in `main.ts`; also the panda's right-click item and tray item.
- Flow: selection, then a Task Capsule with a new chat and attachments, then the normal model path. Execution is ordinary chat tool use with approvals, not a dedicated wand executor.
- Panda wand animation: `LIFE_CLIP_SECONDS` in `companionLife.ts` contains `cast_a_spell` (5.38 s) and no wand or point clip (no `point*`, no `wand*`). The wand cue (`COMPANION_CLIPS.wand` = `cast_a_spell` then `fold_arms`) and the "working" state reuse the same single clip. So the wand swoosh exists, but there are no distinct wand animations or transformations.
- Missing: the "wand animations/transformations" priority is mostly unmet (one reused clip); wand does not offer a quick-action menu on the selection.
- Status: Installed; Integrated; not live verified (P1 scratch run).
- Next action: live check in Explorer and a text app; decide on new clips (needs rigged assets) versus reusing existing ones.

## GPU/VRAM coordination
- Exists: lease authority (`core/runtime/inference/inferenceCoordinator.ts`, `gpuLeaseStore.ts`, `gpuLeaseDecision.ts`, migration 56, `core/api/gpuLeaseRoutes.ts` with `/v1/gpu/lease/*` and `/v1/inference/*`), gateway routing to llama-swap (`gatewayConfig.ts`, `gatewayOllamaCompat.ts`, b49b581f 2026-12-10), creative-job room making (`creativeGpuRoom.ts`), many tests (`gpuLeaseDecision`, `gpuLeaseReview`, `gpuAuthorityFixes`, `gatewayRouting`, `modelOwnershipRule`).
- Enablement: lease mode defaults to `off` (`PANDESH_GPU_LEASE_MODE`); gateway mode requires `PANDESH_GATEWAY_MODE=on`, "so the installed build keeps working until the production cutover flips it". Qwen4 turns already reach llama-swap through the engine registry (`PANDESH_LLAMA_SWAP_URL`, default 127.0.0.1:18090), but that is not the same as single-authority gateway mode. I could not read the production environment, so whether these flags are set in the installed app is unverified.
- Missing: production cutover to gateway mode and lease observe/enforce; Academy and the observer do not take leases (Academy polls nvidia-smi instead).
- Status: Implemented and Integrated behind flags, default off; not Installed as the active authority unless the production env says otherwise (unverified); not live verified.
- Next action: check the production environment variables read-only; if off, run observe mode first and compare, then the cutover per the 2026-12-09 owner decision.

## Cross-cutting findings
- Everything in #328 (Phases 1-3) is in Build 336; Pandesh Sees is in Build 337. Nothing here can honestly be "Complete" without a live acceptance result, and none was found.
- Biggest honest gaps: Academy not wired, cloud sandbox not started, Fusion has no drag UI, Watches have no model tool, wand has one reused clip, GPU authority is off by default.
- The J01-J23 live harness is the right place to record verification; J17-J21 (Spell Forge, Fusion, Observer, Academy) are not written yet.
