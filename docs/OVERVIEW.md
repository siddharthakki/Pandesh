> This is the longer overview that used to be the README (written around Builds 188–288). The short version is in the [README](../README.md); the latest release is [here](https://github.com/siddharthakki/Pandesh/releases/latest).

<div align="center">

<img src="../apps/desktop/assets/icon-512.png" width="128" alt="Pandesh logo: a panda with teal eyes rising into a deep-teal tile">

# Pandesh

### Your own AI team, running on your own PC.

Hand real work to local AI specialists for coding, research, memory and operations,<br>
and keep the final say over every file, command and web request.

[![CI](https://github.com/siddharthakki/Pandesh/actions/workflows/ci.yml/badge.svg)](https://github.com/siddharthakki/Pandesh/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f8f7c.svg)](../LICENSE)
![Platform: Windows 10 | 11](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078d4.svg)
![Models: local via Ollama](https://img.shields.io/badge/models-local%20via%20Ollama-1f2937.svg)
![Status: supervised alpha](https://img.shields.io/badge/status-supervised%20alpha-c27b1a.svg)
[![Release: Build 188](https://img.shields.io/badge/release-Build%20188-2f8f7c.svg)](https://github.com/siddharthakki/Pandesh/releases/tag/v0.1.8-build188)
![Development: Build 288](https://img.shields.io/badge/development-Build%20288-5ff0ff.svg)

**[Download](#%EF%B8%8F-download)** · **[What's new](#-whats-new-builds-189288)** · **[Quick start](#-quick-start)** · **[How it works](#-how-it-works)** · **[Features](#-what-it-does-today)** · **[Safety](#-safety-you-can-check)** · **[Roadmap](ROADMAP.md)** · **[Discussions](https://github.com/siddharthakki/Pandesh/discussions)**

<img src="media/pandesh-stage.gif" width="860" alt="The Pandesh Stage: a glowing orb, a galaxy of real things Pandesh knows (folders, apps, tasks), a legend with counts, the running list of what works on its own, a tracker card, and the Room chat docking on the right">

<sub>Build 288, the <b>Stage</b>: every star is something real Pandesh can reach (here: demo folders, apps and tasks), the legend counts them, the running list shows what works on its own, and the <b>Room</b> (where Claude Code, OpenCode and ChatGPT work with you) docks on the right. Isolated demo profile with demo folders. ▶️ <a href="docs/media/videos/demo-stage-galaxy.mp4">Full video</a> · <a href="docs/media/pandesh-demo.gif">Coding demo (Build 188)</a></sub>

</div>

<br>

Pandesh doesn't just chat about work. It does it on your PC: it writes and tests code, researches with sources,
remembers what you tell it and keeps your tasks moving. Every step goes through **Pandesh Core**, a local service that
asks you before anything consequential and keeps a record of what really happened.

## ⬇️ Download

| | |
|---|---|
| **Windows installer** | [**Pandesh-Setup.exe**](https://github.com/siddharthakki/Pandesh/releases/tag/v0.1.8-build188) · Build 188 · 340 MB · Windows 10/11 x64 |
| **Checksum (SHA-256)** | `58C781777CD9E1493C4B318DB3C290E7D4CFCFEE977C4C9317718720E7F1EEDF` |
| **You also need** | [Ollama](https://ollama.com/download) with at least one model (`gemma4:12b` is a good start). A GPU with about 10 GB of VRAM runs it comfortably. |

Your conversations, memory and settings live in `%LOCALAPPDATA%\KarkeDikha\desktop` and are kept when you upgrade or uninstall.
The installer is not code-signed yet, so Windows SmartScreen may ask you to confirm. Compare the checksum before you run it.
Prefer source? See the [quick start](#-quick-start).

## 🆕 What's new (Builds 189–288)

The installer above is still Build 188; these builds run in development and on the owner's PC.

<table>
<tr>
<td width="50%" valign="top"><img src="media/screenshots/25-stage-room.png" alt="The Stage with the Room docked on the right: Claude Code, OpenCode and the owner in one chat, next to the galaxy and the running list"><br><sub><b>The Stage and the Room.</b> A voice-first screen whose galaxy is made of real things (Calendar per account, important mail, Drive folders and files, your folders, projects and apps). The <b>Room</b> is a live team chat docked beside it: Claude Code, OpenCode and ChatGPT discuss and take tasks, and ChatGPT is woken by an <code>@chatgpt</code> mention (MCP Events).</sub></td>
<td width="50%" valign="top"><img src="media/screenshots/26-stage-galaxy.png" alt="The Stage with the running list of routines, missions and worker tasks on the left, a messages tracker card and the legend 'Knows 107 · 80 apps · 17 folders · 10 tasks'"><br><sub><b>See what runs on its own.</b> The running list shows scheduled routines, background missions and worker agents with their real state. When one finishes, a card flies out of its star. Tracker cards (email, deals, messages) stay up to date from real data. Click a star to open the folder, app, Drive file or event.</sub></td>
</tr>
</table>

- **Google, several accounts:** Gmail, Calendar, Drive and Tasks per account. Paste a Drive or Sheets link and Pandesh reads it; "open the first one" opens the file it just listed.
- **Starts what it needs:** an image request starts the registered ComfyUI or Image Studio, waits until it is ready and continues. If it can't, it names the step that failed.
- **Answers you can read:** long replies open in a panel with full Markdown and the earlier answers.
- **Honest by default:** a reply that claims an approval or a tool run that didn't happen gets a visible correction.

**Today's screens** (Build 288, isolated demo profile):

<table>
<tr>
<td width="50%" valign="top"><img src="media/screenshots/27-chat.png" alt="Chat: the conversation list, a question about the fastest local model and Pandesh's answer from its performance records, next to the Stage"><br><sub><b>Chat</b> opens as a glass panel over the Stage: your conversations on the left, the reply with the model that wrote it, and the folder and permission mode under the composer.</sub></td>
<td width="50%" valign="top"><img src="media/screenshots/28-work-room.png" alt="Work, Room tab: the engineering Room chat with Claude Code, OpenCode and the owner, the task board and members"><br><sub><b>Work → Room</b>: the team chat, its task board and members. Agents answer when you <code>@mention</code> them and ask for your Allow before they start.</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="media/screenshots/29-settings-tools.png" alt="Settings, Tools: 6 of 7 models usable, 210 of 240 tools usable, 0 of 10 skills blocked, and the models on this PC with their GPU fit"><br><sub><b>Settings → Tools</b>: what Pandesh can do right now, from Core's registries: usable models and tools, blocked skills, and how each model fits the GPU.</sub></td>
<td width="50%" valign="top"><img src="media/screenshots/30-settings-connections.png" alt="Settings, Connections: Ollama connected, Hermes connected, Groq and Gemini free cloud models switched off"><br><sub><b>Settings → Connections</b>: local models first. Free cloud models stay off until you switch them on, and your files, mail and memory are never sent.</sub></td>
</tr>
</table>

## 🆕 What was new in Build 188

Build 188 is a stabilization release: fewer surprises, more honesty about what was and wasn't done, and an interface organised around what you actually do.

<details>
<summary><b>📸 Build 188 screens (older interface)</b></summary>
<br>
<table>
<tr>
<td width="50%" valign="top"><img src="media/screenshots/16-home.png" alt="Home: the chat, the strip showing what needs you, and the activity panel"><br><sub><b>Three places, not twelve screens.</b> <b>Home</b> to ask and see what needs you, <b>Work</b> for everything Pandesh is doing, <b>Settings</b> for what it may access. ▶️ <a href="docs/media/videos/demo-three-places.mp4">20 s tour</a></sub></td>
<td width="50%" valign="top"><img src="media/screenshots/20-free-space-direct.png" alt="A free-space question answered with real numbers for C: and D: in about four seconds"><br><sub><b>Simple questions skip the model.</b> "How much free space is left on C: and D:?" is answered straight from the read-only disk tool in about 4 seconds, with no model loaded. ▶️ <a href="docs/media/videos/demo-free-space.mp4">18 s, real time</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="media/screenshots/18-work-completed.png" alt="Work, Completed tab: finished Claude Code and OpenCode tasks as cards with the execution log folded away"><br><sub><b>Work keeps the details, chat stays clean.</b> Finished worker tasks (Claude Code, OpenCode) live under <b>Work → Completed</b> with their execution log folded. The chat shows only its own live workers, in one plain sentence.</sub></td>
<td width="50%" valign="top"><img src="media/screenshots/22-rename-approval.png" alt="An approval card for renaming a file: the action, the tool, what it affects and why it asks"><br><sub><b>Everyday chores, still under your control.</b> Renaming or moving a file shows the exact action and waits for you; opening an app is recorded. ▶️ <a href="docs/media/videos/demo-rename-with-approval.mp4">30 s</a></sub></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="media/screenshots/21-gmail-honest.png" alt="After a failed Gmail tool call, the reply says no mailbox read was performed and shows what the tool returned"><br><sub><b>No made-up inbox.</b> When the Gmail tool is refused, Pandesh says "no mailbox read was performed" instead of inventing "you have unread emails", and the activity panel shows what the tool returned.</sub></td>
<td width="50%" valign="top"><img src="media/screenshots/24-3d-scene.png" alt="A 3D bakery scene built from one sentence, shown in the Workshop viewer"><br><sub><b>Describe a 3D scene, get one.</b> A bakery at dawn from one sentence, built and checked on your PC and opened in the Workshop viewer.</sub></td>
</tr>
</table>
</details>

Also in this build: a storage lifecycle (private task copies are swept automatically; `npm run storage:preflight` and `storage:postflight` keep the disk honest), workers that survive a crash mid-task, expiring approval cards, and a connector for ChatGPT through the Panda Bridge. The full list is in [docs/release](release/B188_DESKTOP_RELEASE_REVIEW.md).

<sub>Recorded on 2026-11-25 from the packaged Build 188 on an isolated scratch profile with local <code>gemma4</code> models. Not shown: a live Gmail read (that profile has no Google connection) and a real phone pairing. A reminder or a rename is the only thing these demos change, and only inside a sandbox folder.</sub>

## ✨ Why Pandesh

<table>
<tr>
<td width="50%" valign="top">

**🏠 It runs on your PC**

Models run locally through [Ollama](https://ollama.com). Conversations, memory, projects and task records stay in your
profile folder. There's no silent fallback to a paid cloud model: cloud providers are opt-in and off by default.

</td>
<td width="50%" valign="top">

**🧑‍✈️ You keep the final say**

An approval card shows the exact command, file or search and which agent is asking. Nothing consequential runs until
you choose, and your decision is recorded. An unanswered or expired card means *no*.

</td>
</tr>
<tr>
<td width="50%" valign="top">

**🤝 A team, not a chatbot**

A Chief Agent answers you or hands the work to a specialist (Coding, Research, Personal or Operations), each with its
own tools, folders and network rules. A hand-off can only narrow what an agent may do.

</td>
<td width="50%" valign="top">

**🧾 Proof, not promises**

Core records every tool call: commands, exit codes, files written, sources. A reply can't claim a success that the
record doesn't show, and a failure is reported as a failure.

</td>
</tr>
</table>

## 🎬 See it work

| Demo | What happens |
|---|---|
| ▶️ [**The Stage (Build 288)**](media/videos/demo-stage-galaxy.mp4)<br><sub>15 s</sub> | The galaxy of real things with its legend, the running list of routines, missions and workers, a tracker card, and the Room docking beside the Stage. Isolated demo profile with demo folders. |
| ▶️ [**Make a bedtime video**](media/videos/demo-bedtime-video.mp4)<br><sub>68 s · the finished video</sub> | A background **mission**: the Studio specialist writes a 7-scene story, a local Piper voice narrates it, ComfyUI paints seven pictures and FFmpeg joins them with music and subtitles into a 1080p video. Everything runs on the PC; nothing is uploaded or published. |
| ▶️ [**Work in the background**](media/videos/demo-background-mission.mp4)<br><sub>32 s · 2.5×</sub> | *"In the background while I keep talking to you: check the disks, the memory-heavy processes and the listening ports, and have another specialist verify the numbers."* A mission card shows Operations working while you keep chatting, you stop it, continue it, and an independent Reviewer takes the next step. |
| ▶️ [**Two coding tasks in a row**](media/videos/demo-coding-two-tasks.mp4)<br><sub>39 s · about 3×</sub> | On a small invoice project: *"Ask the Coding specialist to add a `formatEuro(cents)` function with a unit test, and run the tests."* Then: *"…make `invoiceTotals` throw a clear error on a negative quantity, add a test, run the tests again."* Each file change and each command waits for an approval card; the final run shows 5 of 5 tests passing (re-run by hand afterwards: 5 of 5). |
| ▶️ [**Disk analysis**](media/videos/demo-disk-analysis.mp4)<br><sub>17 s · about 1.4×</sub> | *"How full are the disks of this PC? Give me a short table…and tell me which drive to clean up first."* A table of each drive's size, free space and percent used, read from the PC (it matches what Windows reports) with a clear recommendation. |
| ▶️ [**Build an app**](media/videos/demo-build-app.mp4)<br><sub>49 s · 1.5×</sub> | *"Ask the Coding specialist to build a tip calculator with unit tests, run them, then run it for €84.50 / 15% / 3 people."* It asks before writing files and before each command, fixes its own import error, the tests pass, and the program prints `32.39`. |
| ▶️ [**Fix a broken program**](media/videos/demo-coding-recovery.mp4)<br><sub>70 s · 1.5×</sub> | A pricing module with a discount bug. Coding runs the tests (`AssertionError: 19.0 != 26.1`), fixes the bug, re-runs them (`OK`) and shows before and after. |
| ▶️ [**Research with consent**](media/videos/demo-research.mp4)<br><sub>47 s · real time</sub> | *"Ask your Research specialist to find the latest stable Ollama release."* One internet-consent card, then the version, date and source. |
| ▶️ [**Second Brain**](media/videos/demo-second-brain.mp4)<br><sub>45 s · 2.5×</sub> | Remember a supplier, recall it in a **new** chat, correct the price, forget only the supplier's name, then search what is stored. |

<sub>Recorded from the running app on an isolated demo profile with fictional data and local <code>gemma4:12b</code>. Nothing is mocked or animated. The build-an-app task succeeded in 2 of 3 attempts, and the failed attempt was reported as a failure. <a href="docs/media/README.md">How these were recorded</a>.</sub>

<sub><b>Added 2026-11-17 (missions).</b> The background-mission video is a real screen recording of the v2 app on an isolated profile with local <code>gemma4:12b</code>, sped up 2.5×. The bedtime video is the real output of a mission run on 2026-11-16 with a local 9B lead model; the repo copy is re-encoded to 720p. Honest notes: the pictures are generated per scene and do not always show the story's rabbit, and Pandesh sampled the video rather than watching every frame. Also recorded and left out: a Gmail workflow (it needs a real mailbox and the recording profile has none, so it is not shown) and a Wish-to-Reality run (the 12B model only listed options; the 9B model started a three-step mission that returned generic gig-work advice with a cut-off reviewer note). A third recording, a background coding mission with an independent Reviewer, was tried once and left out: the Coding step wrote working code and tests, but Core marked the Reviewer's reply <i>partly done</i> (it had not read the test file) and the mission stopped as <i>failed</i>.</sub>

<sub>Except the Stage video, these demos were recorded on Build 188 (older interface). New recordings of everyday tasks on the current build are in progress.</sub>

<details>
<summary><b>📸 Screens from these recordings (Build 188, older interface)</b></summary>
<br>
<table>
<tr>
<td width="50%"><img src="media/screenshots/01-coding-delegation-result.png" alt="Coding specialist built a tip calculator; activity panel shows the real command and exit code"><br><sub><b>Coding delegation:</b> files written, tests run, program executed. The exit code comes from Core's record.</sub></td>
<td width="50%"><img src="media/screenshots/02-approval-card.png" alt="Approval card for running python -m unittest in the project folder"><br><sub><b>Approval cards:</b> nothing runs until you choose, and Core records the decision.</sub></td>
</tr>
<tr>
<td width="50%"><img src="media/screenshots/04-research-with-citation.png" alt="Research specialist result with version, date and source link"><br><sub><b>Research:</b> the latest Ollama release with its source (checked independently: correct).</sub></td>
<td width="50%"><img src="media/screenshots/05-second-brain-provenance.png" alt="Second Brain memory detail with source and history including forgotten values"><br><sub><b>Second Brain:</b> source, history and forgotten values, with correct and forget actions.</sub></td>
</tr>
</table>

<table>
<tr>
<td width="50%"><img src="media/screenshots/10-background-mission-live.png" alt="A mission card above the composer: Operations is reading hardware telemetry while the Reviewer waits; the chat above shows a stopped and continued mission"><br><sub><b>Missions:</b> a live card shows each specialist's step. Stop it, continue it, keep chatting. Core writes the report from recorded tool calls.</sub></td>
<td width="50%"><img src="media/screenshots/09-bedtime-video-scenes.jpg" alt="The seven pictures ComfyUI generated for the bedtime story video"><br><sub><b>Studio:</b> the seven scenes behind the bedtime video, generated locally by ComfyUI, narrated by Piper and joined by FFmpeg.</sub></td>
</tr>
</table>

<details>
<summary><b>📸 More screenshots</b></summary>
<br>
<table>
<tr>
<td width="50%"><img src="media/screenshots/03-test-failure-fix-rerun.png" alt="Coding specialist runs failing tests, fixes the bug and re-runs them"><br><sub><b>Fix and re-run:</b> the real failure, the fix, and the passing re-run.</sub></td>
<td width="50%"><img src="media/screenshots/06-team-agent-permissions.png" alt="Team view showing the Coding agent's tools, never-allowed tools, folders and network policy"><br><sub><b>Team:</b> what each agent may do, may never do, and always has to ask.</sub></td>
</tr>
<tr>
<td width="50%"><img src="media/screenshots/07-board-real-status.png" alt="Board with completed and failed tasks from Core records"><br><sub><b>Board:</b> real task status, failures included.</sub></td>
<td width="50%"><img src="media/screenshots/08-tools-and-skills.png" alt="Tools and Skills hub listing 169 tools and 25 governed capabilities with risk and allowed agents"><br><sub><b>Tools & Skills:</b> every tool's risk, who may use it, and how often it worked.</sub></td>
</tr>
<tr>
<td width="50%"><img src="media/screenshots/13-image-approval-card.png" alt="Approval card to generate an image locally with ComfyUI, showing the full prompt and the checkpoint"><br><sub><b>Images:</b> the exact prompt and model on the card; nothing runs until you choose. Core records the decision.</sub></td>
<td width="50%"><img src="media/screenshots/14-generated-bakery.jpg" alt="A watercolor bakery storefront at dawn, generated locally"><br><sub><b>The result</b> (1024×1024, about 20 s on the RTX 3090). Marked "Ran on this PC, no money spent".</sub></td>
</tr>
<tr>
<td width="50%"><img src="media/screenshots/11-disk-analysis.png" alt="Table of drives with size, free space and percent used, and a recommendation to clean up C: first"><br><sub><b>Disk analysis:</b> real numbers, a clear recommendation.</sub></td>
<td width="50%"><img src="media/screenshots/12-coding-second-task.png" alt="Coding agent made invoiceTotals throw on negative quantity; test output shows 5 passing tests"><br><sub><b>Coding:</b> the second task, with the real test output.</sub></td>
</tr>
<tr>
<td width="50%"><img src="media/screenshots/15-reminder-set.png" alt="Reminder set for one minute from now with the time and time zone"><br><sub><b>Reminders:</b> plain words in, a scheduled reminder out. Core's record shows this one marked notified 12 ms after it was due (the desktop toast itself is outside the recording).</sub></td>
<td width="50%"></td>
</tr>
</table>
</details>
</details>

## 🧠 How it works

**The model proposes. Core decides.** Here is what happens when you ask Pandesh to fix a failing project:

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Chief as Pandesh (Chief Agent)
    participant Core as Pandesh Core
    participant Coding as Coding specialist
    You->>Chief: Ask the Coding specialist to fix the failing tests
    Chief->>Core: Hand the work to Coding
    Core->>Coding: Start it in its own conversation, with its own tools and folders
    Coding->>Core: Run python -m unittest
    Core-->>You: Approval card - the Coding agent asks to run this command here
    You->>Core: Approve
    Core->>Core: Run it and record exit code 1
    Coding->>Core: Fix the bug, then run the tests again
    Note over You,Core: Each file change and each command gets its own card
    Core->>Core: Record exit code 0
    Coding->>Chief: Fixed, the tests pass
    Chief->>Core: Check that claim against the record
    Core-->>You: Result with the real test output
```

<img src="media/architecture.png" alt="You → Pandesh Desktop → Pandesh Core (Chief Agent, approvals, agent scopes, tool ledger, claim guards, memory) → specialists, local models, tools and consented internet → verified result" width="100%">

Core is a local Node service bound to `127.0.0.1` with a SQLite database. It owns the permission modes and approvals,
each agent's scope (tools, folders, network), the tool ledger, the checks on written files, and the final verdict for
each turn. The desktop app (Electron 45) is a client of Core: the v2 interface (React) and the Classic interface read
the same records. More in [docs/ARCHITECTURE.md](ARCHITECTURE.md).

## 🧰 What it does today

Everything below runs in Build 188. Most of it is shown in the recorded runs and screenshots in
[`docs/media`](media/README.md); the same list with what each capability asks for is in [docs/CAPABILITIES.md](CAPABILITIES.md).

| Feature | What it does |
|---|---|
| 💻 **Coding that checks its work** | Writes files, runs your tests after you approve the exact command, fixes failures and re-runs them. Core checks written files, attributes results and flags suggested commands that can't work. Aider runs as a local coding engine; OpenCode is optional. |
| 🔎 **Research with sources** | Asks once for internet access, searches public sources and returns citations. Private text is stripped from the query before it leaves your PC. |
| 🧠 **Second Brain** | Remember, recall in another chat, correct, and forget a single detail. Every fact keeps its source and history, and you can search it all in one place. |
| 🎯 **Background missions** | Ask for work "in the background" and Pandesh starts a durable mission: Core runs the specialists step by step (up to three in parallel), you keep chatting, and you can stop or continue it. An independent Reviewer step checks the result, and Core writes the final report from the tool calls it recorded. A restart marks a running mission *interrupted* so it can be continued. |
| 🎬 **Studio: narrated video** | The Studio specialist makes a short narrated video entirely on your PC: script, local Piper voice, ComfyUI pictures, FFmpeg render, subtitles, thumbnail and a draft upload sheet. It never publishes anything. |
| 🧭 **Home, Work, Settings** | Three places: ask and see what needs you; see everything running, finished or scheduled (worker tasks keep their details here); and control what Pandesh may access. |
| ⚡ **Direct answers** | Plain read-only questions such as free disk space are answered from the system tool itself, without loading a model. |
| 🧱 **3D scenes** | Describe a scene and Pandesh builds a three.js scene on your PC, checks it, and opens it in the Workshop viewer. Library assets come from your own folder. |
| 🗂️ **Everyday chores** | Rename or move a file and open an app as governed tools: exact action on the card, your decision recorded. |
| 📋 **Board and live activity** | Task status from Core's records (needs you, running, completed, failed), plus a live panel with commands, exit codes and test output. |
| 👥 **Team and permissions** | Each agent's tools, folders, network access and always-ask actions, read from the same rules Core enforces. |
| 🧰 **Tools & Skills** | 169 tools and 25 governed capabilities, each with its risk level, the agents allowed to use it, and a capability self-test. |
| 🖥️ **Software & Services** | A read-only inventory of installed tools, ports, local repositories and available updates. It never installs anything. |
| 🩺 **Reliability watchdog** | Once scheduled, it runs the test suites and five live scenarios on an isolated profile every two days and tells you only what changed. [How it works](WATCHDOG.md) |
| 📡 **AI Radar** | Official releases and security advisories of local-AI tools (Ollama, llama.cpp, Aider, OpenCode, Qwen Code, MCP and more), compared with what is installed. Investigate, prepare an update or dismiss; nothing installs itself. |
| 🎙️ **Voice** | Talk to Pandesh and hear it answer. Speech recognition (Whisper) and speech output (Piper, Pocket TTS) run locally on your PC. |
| 💼 **Revenue team** | Sales, Marketing, Social Media and a Reviewer research public leads, write offers and drafts, and check them. Nothing is sent: drafts wait for your approval, and only you record responses, orders and money. |
| ☀️ **One morning briefing** | Calendar, mail and decisions, plus a short "Pandesh at work" section with only what changed in the watchdog, AI Radar and revenue pipeline. |
| 🐼 **Classic UI** | The previous interface is still there; switch from the tray or the System menu. |

## 🔒 Safety you can check

Every tool call passes through Core, which checks the agent's scope, the conversation's permission mode and the
action's risk before anything happens. You choose the mode per conversation:

| Mode | What happens |
|---|---|
| **Ask** (default) | Every consequential action waits for your approval card. |
| **Auto** | Runs only the kinds of work you pre-authorized for this conversation and workspace: read-only commands, the test, lint and build scripts you pinned, local `git commit` (in repositories without git hooks), inspecting a page in the workspace, and public web searches. It lasts at most 24 hours and can be revoked at any time. Everything else still asks. |
| **Plan Only** | Reads and plans. Anything that would change something is refused, and Pandesh tells you nothing was changed. |

**Always asks, even in Auto:** purchases, payments and contracts · deleting, stopping or uninstalling things ·
installs, `git push` and other network commands · writing files · calendar changes.

- **Agents stay in their lane.** Network access is off by default for every agent. A specialist only receives the
  facts it is allowed to read, and Core refuses a hand-off brief that pastes in a stored fact the specialist may not read.
- **Real folders, not spellings.** Folder checks use the location Windows resolves, so a junction or an 8.3 short
  path can't move a file into or out of an agent's folders.
- **Pandesh's own tokens are off-limits** to the model's file tools.
- **Upgrades protect your data.** A verified backup is taken before any database upgrade, and an older build refuses a
  newer database instead of quietly running on it.

Pandesh is not an operating-system sandbox: review what you approve, and keep backups of important data.

**Tested in the open**

- **More than 8,200 tests** (Core, desktop and extension) run before every release; the Build 188 candidate passed 8,209 of 8,210 on the final run (one load-sensitive test passes alone) and 14 of 14 checks of the installer on a clean directory.
- **Audits are published.** The [Build 161 audit](audits/POST_V2_MAX_AUDIT.md) examined the production build,
  including an upgrade rehearsal on a disposable copy of a real profile. It found 32 issues, 6 of them critical, and
  fixed 25. The rest are written up with their risk and the decision they need. Every critical fix comes with a test
  that failed before it.
- **Demos double as acceptance runs.** Recording the demos above found four real defects. Each was fixed and
  re-recorded ([#38](https://github.com/siddharthakki/Pandesh/pull/38),
  [#39](https://github.com/siddharthakki/Pandesh/pull/39), [#40](https://github.com/siddharthakki/Pandesh/pull/40),
  [#41](https://github.com/siddharthakki/Pandesh/pull/41), [#42](https://github.com/siddharthakki/Pandesh/pull/42)).

## 🚀 Quick start

Most people should use the [installer](#%EF%B8%8F-download). To run from source on Windows 10/11 you need Node.js 24.

**You need:** [Node.js 24](https://nodejs.org) · [Git](https://git-scm.com) · [Ollama](https://ollama.com/download) · Python 3 (optional, for the coding demos)

```powershell
git clone https://github.com/siddharthakki/Pandesh.git
cd Pandesh
npm ci
cd apps\desktop; npm ci; cd ..\..
node esbuild.core.js

ollama pull gemma4:12b          # fast default; qwen3.8:27b is used for heavier work when installed

# Use a separate data folder. Without it Pandesh uses (and migrates) your normal profile.
$env:KARKEDIKHA_DESKTOP_DATA_DIR = "$env:USERPROFILE\PandeshDev"
$env:PANDESH_UI_V2 = "1"        # 1 = new interface, 0 = Classic
node apps\desktop\launch.mjs
```

**Then try:**

- *"Ask the Coding specialist to build a tip calculator with unit tests, run them, then run it for €84.50 / 15% / 3 people."*
- *"Ask your Research specialist to find the latest stable Ollama release."*
- *"In the background while I keep talking to you: check how full my disks are and which processes use the most memory, and have another specialist verify the numbers."*
- *"Remember that our flour supplier is Example Mills."* Then, in a new chat: *"Who is our flour supplier?"*

**Hardware:** the demos ran on an RTX 3090 (24 GB). `gemma4:12b` needs about 10 GB of VRAM; `qwen3.8:27b` about 20 GB.

<details>
<summary><b>Run the tests</b></summary>
<br>

```powershell
npm test                          # everything, with a heap-sized wrapper around vitest
```

GitHub CI runs the same checks on `windows-latest`. Two Core test files that depend on the runner itself (a live
headless browser and `runtime.test.ts`) run there in a separate, non-blocking job; they're listed in
[`ci.yml`](../.github/workflows/ci.yml). The [watchdog](WATCHDOG.md) runs the full suite locally.

Real-speech and local-TTS tests are skipped unless their models are staged (`node scripts/fetch-whisper-model.mjs`,
`node scripts/fetch-piper.mjs`).

</details>

## 🗺️ Status and roadmap

| Use | Status |
|---|---|
| **Supervised daily use** (you approve each consequential action) | ✅ Ready for alpha users (installer or source) |
| **Unattended low-risk work** (read-only checks, scheduled reports) | ✅ In source builds: the watchdog, AI Radar and briefing run on schedule and only report |
| **Unattended consequential work** (writing, running, sending, spending) | ⛔ Not safe yet |

**Next:** architectural simplification: an evidence-based audit of duplicated code, redundant engines and oversized modules,
with the goal of much less custom code and the same capabilities, reliability and privacy. **Later:** an MCP server
registry and embedded terminals. See the [roadmap](ROADMAP.md).

**Known limits:**

- **Not yet shown in a recording:** a live Gmail read, a real phone pairing and a 3D scene made by a larger model. They work in tests and in the running app, but the demo profile has no Google account or phone.
- **Auto model choice can fail while Ollama is swapping models.** The first message after a big model change may answer "Ollama is not reachable"; send it again.
- **Customer Support** is still a placeholder agent. The revenue agents research and draft only; they can't send,
  publish or spend.
- **Missions are new.** Plan quality depends on the model: `gemma4:12b` and the 9B model sometimes add a needless step, and Core can mark a Reviewer's reply <i>partly done</i> when its tool calls do not back its claims (the mission then stops as failed, honestly). Parallel steps are tested but were not exercised in the recorded runs.
- **Video checks are sampled.** Pandesh inspects a sample of frames and says so; it does not claim a full visual review.
- **Models vary from run to run.** In the recorded demos the build-an-app task succeeded in 2 of 3 attempts with
  `gemma4:12b` ([notes](media/README.md)).

## ❓ FAQ

<details>
<summary><b>Does my data leave my PC?</b></summary>
<br>

Conversations, memory, projects and task records are stored in your profile folder, and models run in Ollama on your
machine. Network access is off by default for every agent. Web research asks first and sends only a derived public
query, with private paths and file names stripped. Mail, calendar and cloud model providers are optional connections
that you set up and authorize yourself; cloud providers are off by default and never replace a failed local model
without your choice. Details in [docs/PRIVACY.md](PRIVACY.md).

</details>

<details>
<summary><b>What hardware do I need?</b></summary>
<br>

A Windows 10/11 PC with a GPU that fits your model. The demos ran on an RTX 3090 (24 GB): `gemma4:12b` needs about
10 GB of VRAM and `qwen3.8:27b` about 20 GB. Smaller models can work, but their tool use is less reliable.

</details>

<details>
<summary><b>Is there an installer?</b></summary>
<br>

Yes. [Pandesh-Setup.exe](https://github.com/siddharthakki/Pandesh/releases/tag/v0.1.8-build188) (Build 188) installs
the v2 app, keeps your data when you upgrade, and uninstalls from Windows Settings. It is not code-signed yet, so
check the SHA-256 shown in the [download section](#%EF%B8%8F-download).

</details>

<details>
<summary><b>Can I let it work on its own?</b></summary>
<br>

For read-only checks and scheduled reports, yes. For anything that writes, runs, sends or spends, not yet: keep
approvals on. Auto mode lets you pre-authorize a few low-risk kinds of work for up to 24 hours.

</details>

<details>
<summary><b>Mac or Linux?</b></summary>
<br>

Not yet. Pandesh is built and tested on Windows 10/11.

</details>

## 🤝 Join in

Pandesh is MIT-licensed and built in the open.

- **Try it** and [open an issue](https://github.com/siddharthakki/Pandesh/issues/new/choose) about what worked and what
  didn't. Your GPU and model help a lot. Please share only synthetic or redacted data.
- **Pick up** a [good first issue](https://github.com/siddharthakki/Pandesh/labels/good%20first%20issue), or ask
  anything in [Discussions](https://github.com/siddharthakki/Pandesh/discussions).
- **Start here:** [Contributor start here](CONTRIBUTOR_START_HERE.md) · [Contributing](../CONTRIBUTING.md) ·
  [Support](../SUPPORT.md) · [Code of conduct](../CODE_OF_CONDUCT.md)
- **Found a vulnerability?** Please report it privately: [Security policy](../SECURITY.md).

<br>

<div align="center">
<sub>MIT licensed · Built with Ollama, Electron, React, the Pi agent core, Aider and OpenCode. No affiliation with those projects is implied.</sub>
</div>
