# Screenshots and recorded demos

Everything here was captured from the **running Pandesh v2 app** on 2026-11-09. The setup:

- an isolated demo profile (`KARKEDIKHA_DESKTOP_DATA_DIR`) with fictional data (a made-up bakery, "Morgenrot")
- local `gemma4:12b` through Ollama on an RTX 3090, with no cloud models
- frames taken from the app window over the Chrome DevTools Protocol at real capture times, then assembled with FFmpeg

Nothing is mocked or animated. The caption bar on each video says how much it was sped up. Approvals were given by the
operator recording the demo, one card at a time.

## Videos

| Demo | Length | What happens |
|---|---|---|
| [Make a bedtime video](videos/demo-bedtime-video.mp4) | 68 s (finished video) | Output of a background mission run on 2026-11-16 (local 9B lead model, Studio specialist): 7 scenes, Piper voice (58.7 s of speech), 7 ComfyUI pictures, FFmpeg render at 1920x1080 with ambient bed and burned-in subtitles. Re-encoded to 720p for this repository. The pictures do not always show the rabbit; nothing was published. |
| [Work in the background](videos/demo-background-mission.mp4) | 32 s (2.5×) | Recorded 2026-11-17 on an isolated profile with local `gemma4:12b`: a mission starts, a side question is answered while it runs (Tokyo, 391), the mission is stopped and continued, and the Reviewer step begins. The recording stops before the final report because the report lists this PC's running programs. |
| [Two coding tasks in a row](videos/demo-coding-two-tasks.mp4) | 39 s (about 3×) | Recorded 2026-11-17, local `gemma4:12b`, on a copy of a small invoice project: add `formatEuro` with a test, then make `invoiceTotals` reject negative quantities, each with the tests run. Four approval cards (file changes and commands) were allowed by the operator. Final result 5 of 5 tests; re-run by hand afterwards: 5 of 5. |
| [Disk analysis](videos/demo-disk-analysis.mp4) | 17 s (about 1.4×) | Recorded 2026-11-17: a table of every drive with size, free space and percent used. Checked against `Get-Volume`: C: 110 GB free, D: 538 GB, E: 696 GB. |
| [Build an app](videos/demo-build-app.mp4) | 49 s (1.5×) | "Ask the Coding specialist to build a tip calculator with unit tests, run them, then run it for €84.50 / 15% / 3 people." Pandesh asks before writing files and before each command, the agent fixes its own import error, the tests pass, and the program prints `32.39`. |
| [Fix a broken program](videos/demo-coding-recovery.mp4) | 70 s (1.5×) | A pricing module with a discount bug. Coding runs the tests (`AssertionError: 19.0 != 26.1`), fixes the bug, re-runs them (`OK`) and shows before/after. |
| [Research with consent](videos/demo-research.mp4) | 47 s (real time) | "Ask your Research specialist to find the latest stable Ollama release." One internet-consent card, then version, date and source. |
| [Second Brain](videos/demo-second-brain.mp4) | 45 s (2.5×) | Remember a supplier fact → recall it in a **new** chat → correct the price → forget the supplier's name only → ask what is stored → search the Second Brain (the forgotten name no longer matches). |

## Screenshots

| | |
|---|---|
| ![](screenshots/01-coding-delegation-result.png) | ![](screenshots/02-approval-card.png) |
| ![](screenshots/03-test-failure-fix-rerun.png) | ![](screenshots/04-research-with-citation.png) |
| ![](screenshots/05-second-brain-provenance.png) | ![](screenshots/06-team-agent-permissions.png) |
| ![](screenshots/07-board-real-status.png) | ![](screenshots/08-tools-and-skills.png) |

### Added 2026-11-17

| | |
|---|---|
| ![](screenshots/10-background-mission-live.png) | ![](screenshots/09-bedtime-video-scenes.jpg) |

| ![](screenshots/13-image-approval-card.png) | ![](screenshots/14-generated-bakery.jpg) |
| ![](screenshots/11-disk-analysis.png) | ![](screenshots/12-coding-second-task.png) |
| ![](screenshots/15-reminder-set.png) | |

Also recorded on 2026-11-17 and not turned into videos: **images** (an approval card with the exact prompt, then a 1024×1024 ComfyUI picture in about 20 s) and a **reminder** set in plain words (due in one minute; Core marked it notified 12 ms after the due time; the OS toast is not visible to the recorder).

Tried and **not published**: a **Gmail** workflow (needs a real mailbox, the recording profile has none, and a recording of a real inbox would not be fit to publish); a **Wish-to-Reality** run (twice: with `gemma4:12b` Pandesh only listed three options; with the 9B model it started a three-step mission whose report was generic gig-work advice, with a reviewer note cut off mid-sentence). The Wish-to-Reality pipeline itself is covered by Core tests, not by a recording.

Also tried and not published: a background **coding** mission with an independent Reviewer on a copy of a small invoice project. The Coding step wrote `formatEuro` and a passing test (checked by running `node --test`: 4 of 4), but Core marked the Reviewer's reply *partly done* (it had not read the test file), so that step and the mission ended as failed. One attempt, not repeated.

## What the recordings also showed

These sessions were also used as an acceptance run, and they found real defects. Each one was fixed, merged and
re-recorded before the final videos above:

| Found while recording | Fix |
|---|---|
| The folder name "price-tool" made a coding request look like a shopping search. The Coding agent was left with **no tools**, made 519 model calls in 6.7 minutes, and the parent then proposed a web search with the prompt as the query. | [#38](https://github.com/siddharthakki/Pandesh/pull/38) |
| Core warned that `python tip.py …` "will not work" right after it had run with exit code 0 in the project's subfolder. | [#39](https://github.com/siddharthakki/Pandesh/pull/39) |
| "Remember … our flour supplier is …" was saved as a plain note, so memory recall could not find it. | [#40](https://github.com/siddharthakki/Pandesh/pull/40) |
| Business facts stored in a project scope were invisible to a later recall at user scope. | [#41](https://github.com/siddharthakki/Pandesh/pull/41), [#42](https://github.com/siddharthakki/Pandesh/pull/42) |

The build-an-app demo succeeded in **2 of 3** attempts. The second attempt hit `ModuleNotFoundError`, gave up, and
Pandesh reported that it could not run the tests instead of claiming success.

Not shown on purpose: the Software & Services inventory (it lists the recording machine's own installed software), and
voice, which still needs a human microphone test.

## Recording it yourself

1. Start an isolated instance with a CDP port:
   `KARKEDIKHA_DESKTOP_DATA_DIR=<empty folder>`, `KARKEDIKHA_DESKTOP_CDP_PORT=9491`, `PANDESH_UI_V2=1`, then `node apps/desktop/launch.mjs`.
2. Capture frames with `Page.captureScreenshot` at a fixed interval and record each frame's timestamp. Don't use viewport
   emulation: it resizes the visible window and makes it flicker.
3. Assemble the frames with FFmpeg's concat demuxer, using the real frame durations divided by the speed-up you print in
   the caption.

## Added 2026-11-25 (Build 188)

Recorded from the **packaged Build 188** (the same files as the installer) on an isolated scratch profile, with local
`gemma4` models on an RTX 3090. Frames were taken over the Chrome DevTools Protocol at real capture times and assembled
with FFmpeg; nothing is mocked. These ran in a sandbox folder; no real mailbox or phone was involved.

| Demo | Length | What happens |
|---|---|---|
| [Three places](videos/demo-three-places.mp4) | 19 s (real time) | Home, then Work (Active and Completed, with finished Claude Code and OpenCode tasks and their log folded), then Settings, then back. |
| [Free space without a model](videos/demo-free-space.mp4) | 18 s (real time) | "How much free space is left on my C: and D: drives?" answered with real numbers in about 4 s; the tool call is recorded, no model is loaded. |
| [Rename with approval](videos/demo-rename-with-approval.mp4) | 31 s (real time) | "Rename draft.txt to final.txt." An approval card shows the action, tool, what it affects and why it asks; after Allow, Core runs it and the answer is checked against the record. |

| | |
|---|---|
| ![](screenshots/16-home.png) | ![](screenshots/18-work-completed.png) |
| ![](screenshots/20-free-space-direct.png) | ![](screenshots/22-rename-approval.png) |
| ![](screenshots/21-gmail-honest.png) | ![](screenshots/24-3d-scene.png) |

Notes: the Gmail screenshot shows the **refusal** path (the scratch profile has no Google grant): `gmail_analyze_inbox` and
`gmail_search` failed with "does not have the 'read' permission", and the reply says no mailbox read was performed. The 3D
scene (a bakery at dawn) took about four minutes with a local model; the screenshot is the finished scene in the Workshop
viewer, and a video of the run was not kept. The footer under the free-space answer shows the selected model's name even though
no model ran for it. Two attempts at the rename recording failed with "Ollama is not reachable" while Ollama was swapping models;
the third succeeded, and that is the one published.

## Added 2026-12-17 (Build 329, for the website)

Recorded from **Build 329** on 16 December 2026 on the scratch profile (`D:\PandeshP0Dev`, fictional bakery data), with
the local model `strata-qwen4-35b-a3b-iq3xxs` through llama-swap, ComfyUI (Juggernaut-XL) for pictures and Piper for voice.
Frames were taken over the Chrome DevTools Protocol at real capture times; the raw clips and their sidecars (exact prompts,
approval cards, timings, caveats) were the source of the 99-second film and of these files.

- `screenshots/b329-*.jpg`: stills taken from those raw clips for the home page (scroll story, Stage, bento, no-JS fallback).
- `../showcase/<slug>/run.mp4`: one clip per challenge, re-encoded to 720p with a caption bar that names the build, the model
  and the speed (real time, sped up, or waits cut). The data and every caveat are in `scripts/site/challenges.mjs`;
  `node scripts/site/build-showcase.mjs` rebuilds the pages, posters, social previews and the home-page cards.

Not published from that day: the Room (OpenCode answered "pricing.py does not exist" because its working folder was not the
demo folder), and reminders (the alert is a Windows notification the recorder cannot capture; only the database row shows
it fired, 6 ms after the due time).
