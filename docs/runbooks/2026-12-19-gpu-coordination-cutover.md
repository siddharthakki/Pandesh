# GPU coordination cutover (C1)

Date 2026-12-19. Rule: llama-swap is the ONE GPU/RAM scheduler; engines are its children; Pandesh is a consumer. Pandesh never kills another app's process and never unloads a model it did not load itself (its own residency record: `coreLoaded`, engineHandover `ownRefs`). Every production step needs the owner's OK. Do not use port 3030 or the production profile for steps 0-2.

## Flags (all default OFF / unset)

| Flag | Values | Effect |
|---|---|---|
| `PANDESH_GPU_LEASE_MODE` | `off` (default), `observe`, `enforce` | off: nothing gated. observe: every Pandesh model load and lease acquire records what enforce would do (`gpu_admission_observed`), proceeds. enforce: loads are admitted against measured free VRAM (InferenceLab status / nvidia-smi), Pandesh's own idle models are unloaded (verified) to make room, interactive chat outranks background holders (they are asked to release), a load that cannot fit is refused with the numbers instead of crashing. |
| `PANDESH_GATEWAY_MODE` | `on` or unset | on: every local model address resolves to llama-swap (`PANDESH_GATEWAY_URL` / `PANDESH_LLAMA_SWAP_URL`, default `http://127.0.0.1:18090`), no 11434 default, a 404/503 from the gateway is reported (bounded wait of 60 s for a profile hold), never answered by another engine or the cloud. Optional `PANDESH_GATEWAY_KEY`. |
| `PANDESH_GPU_IDLE_RECLAIM_MIN` | minutes, unset or 0 = off | NEW. Needs lease mode observe or enforce. A model Pandesh loaded and has not used for N minutes is unloaded (enforce) or logged once (`gpu_idle_reclaim_observed`, observe). One unload per 60 s tick, only when no Pandesh task runs, never a model a lease names, stops after 3 failures per model. Models other clients loaded are never candidates. |

Where it is visible: `GET /v1/health` now carries `gpuCoordination` (lease_mode, gateway_mode/url, idle_reclaim_min, active_leases, owned_models with idle_ms, cached free VRAM). `GET /v1/gpu/lease/status` (bearer token) has the full picture. Events: `runtime_events` domain `gpu` (`gpu_admission_observed|granted|refused`, `gpu_idle_reclaim_*`, `inference_op`).

Production today: `E:\Pandesh\Launch-Pandesh.cmd` sets none of these. Qwen4 runs on llama-swap (v270, :18090) via the engine registry, Ollama separate at :11434.

## Step 0: observe only, nothing changes (no owner OK needed)
Read-only. Confirm the baseline:
1. `curl -s http://127.0.0.1:18090/running` (what llama-swap holds) and `nvidia-smi --query-gpu=memory.used,memory.total --format=csv`.
2. Scratch instance health (see step 1 for the port): `/v1/health` shows `gpuCoordination.lease_mode: "off"`.
Expected: lease_mode off, gateway_mode off, no `gpu_*` events. Rollback: none needed.

## Step 1: lease mode in the scratch instance (observe, then enforce)
Scratch only (3991/3992/9481 via `D:\PandeshP0Dev\safe-launch.mjs`, which passes the parent environment through).
1. In PowerShell: `$env:PANDESH_GPU_LEASE_MODE='observe'; $env:PANDESH_GPU_IDLE_RECLAIM_MIN='5'; node D:\PandeshP0Dev\safe-launch.mjs` (record the pid it prints).
2. Chat once with Qwen4, then wait 6+ minutes idle.
3. Verify: `/v1/health` shows `lease_mode: "observe"`, `owned_models` lists Qwen4; runtime_events has `gpu_admission_observed` per load and exactly one `gpu_idle_reclaim_observed` per idle model (never repeated). `nvidia-smi` unchanged (nothing unloaded in observe).
4. Restart with `PANDESH_GPU_LEASE_MODE='enforce'`; chat, go idle 6 min. Expect `gpu_idle_reclaimed`, Qwen4 gone from `/running`, free VRAM up, the next chat reloads it. Load a second large model (Gemma 26B) while Qwen4 is idle: expect `gpu_admission_granted` with `evicted` listing only Pandesh's own model; if it cannot fit, `gpu_admission_refused` with numbers, not an OOM.
5. Verify not touched: start ComfyUI or another Ollama client with its own model; it must stay resident through all of the above.
Rollback: stop by recorded pid (`node D:\PandeshP0Dev\safe-launch.mjs --stop` or `Stop-Process -Id <pid>`), relaunch without the variables.

## Step 2: gateway mode in the scratch instance
1. Add `$env:PANDESH_GATEWAY_MODE='on'` to step 1's enforce launch (llama-swap must be running on :18090).
2. Verify: `/v1/health` gateway_mode "on", gateway_url `http://127.0.0.1:18090`; a chat answers through llama-swap; nothing connects to :11434 (`netstat -ano | findstr 11434` shows no connection from the scratch pid).
3. Hold test: `PUT http://127.0.0.1:18090/api/profiles/active` with `comfy-busy` (scratch only, by the person running the test), chat: expect a bounded wait and the message "The local GPU is being coordinated (comfy-busy)...", then clear the profile and chat again. No fallback to another engine or the cloud.
4. Creative handover: start a creative job in scratch; expect the note "Pandesh unloaded its own idle model(s) ..." and nothing of ComfyUI's or other clients' touched.
Rollback: relaunch without `PANDESH_GATEWAY_MODE`.

## Step 3: production observe-only (OWNER OK REQUIRED)
Precondition: steps 1-2 passed with evidence; Core idle and no user message in 5 minutes (no restart otherwise). Change: add `set PANDESH_GPU_LEASE_MODE=observe` to `E:\Pandesh\Launch-Pandesh.cmd` (do not write HKCU or Run keys), restart via the normal deploy stop (`--shutdown-for-upgrade`). No idle reclaim, no gateway flag.
Verify: `/v1/health` on production shows lease_mode observe; over a day of normal use `gpu_admission_observed` events show what enforce would have refused or evicted; check none would have evicted something the owner was using; morning briefing VRAM failure shows up as a `refuse`/`wait` decision.
Rollback (owner OK): remove the line, restart the same way.

## Step 4: production lease mode (OWNER OK REQUIRED)
Precondition: step 3 ran at least a day with decisions that make sense. Change: `set PANDESH_GPU_LEASE_MODE=enforce`, optionally `set PANDESH_GPU_IDLE_RECLAIM_MIN=20`. Restart as in step 3.
Verify: a morning-briefing-style load (Qwen4 12.6 GB then Gemma 26B 15.2 GB) either evicts Pandesh's idle Qwen4 first or is refused with numbers; `/running` and `nvidia-smi` agree; ComfyUI untouched.
Rollback (owner OK): set the mode back to observe or remove the line; restart.
Later, separate OWNER OK: `PANDESH_GATEWAY_MODE=on` in production (repeat step 2's checks against production data only after approval).

## Known gaps (not closed here)
- Ownership is in memory: after a Pandesh restart nothing is "owned" until Pandesh loads again, so models it loaded before the restart are never reclaimed (safe by design, but they stay until llama-swap's own TTL).
- `core/runtime/academyRoutine.ts` still polls nvidia-smi with spawnSync and takes no lease (the test "no spawnSync of nvidia-smi" in `gpuAuthorityFixes.test.ts` fails on it; Academy is out of scope for C1).
- No queue priority beyond interactive vs background holders; no cancellation of a waiting admit other than the caller's abort signal.
- CPU fallback exists only as "no GPU: nothing to gate" (`cpuOnly`); no automatic CPU-offload retry.
- ComfyUI/Blender do not call llama-swap themselves; Pandesh-launched creative jobs ask Pandesh's handover to unload Pandesh's models first.
