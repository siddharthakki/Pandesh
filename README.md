<div align="center">

<img src="apps/desktop/assets/icon-512.png" width="112" alt="Pandesh logo: a panda with teal eyes rising into a deep-teal tile">

# Pandesh

### Your own AI team, running on your own PC.

It writes and tests code, researches with sources, remembers what you tell it<br>
and asks before it touches anything that matters. Local models. No subscription.

[![Download](https://img.shields.io/badge/Download-Build%20328-2f8f7c?style=for-the-badge&logo=windows11&logoColor=white)](https://github.com/siddharthakki/Pandesh/releases/latest)
[![Website](https://img.shields.io/badge/Website-pandesh-5ff0ff?style=for-the-badge&logoColor=black)](https://siddharthakki.github.io/Pandesh/)

[![CI](https://github.com/siddharthakki/Pandesh/actions/workflows/ci.yml/badge.svg)](https://github.com/siddharthakki/Pandesh/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f8f7c.svg)](LICENSE)
![Windows 10 | 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4.svg)
![Status: supervised alpha](https://img.shields.io/badge/status-supervised%20alpha-c27b1a.svg)

<a href="https://siddharthakki.github.io/Pandesh/#video">
  <img src="docs/media/videos/pandesh-showcase.gif" width="820" alt="Pandesh in action: the Stage galaxy, a coding task where tests fail and get fixed, an approval card, research with sources and the Second Brain">
</a>

**[▶ Watch the 73-second tour with sound](https://siddharthakki.github.io/Pandesh/#video)**

</div>

## Why people try it

| | |
|---|---|
| 🏠 **It runs on your PC** | Models run locally through [Ollama](https://ollama.com) and other local engines. Your chats, memory and files stay in your profile folder. Cloud models are off unless you turn them on. |
| 🧑‍✈️ **You keep the final say** | Before a file is written, a command runs or a web request leaves, a card shows exactly what will happen. No answer means no. |
| 🤝 **A team, not a chatbot** | A lead agent hands work to Coding, Research, Personal and Operations specialists, each with its own tools and limits. |
| 🧾 **Proof, not promises** | Every tool call is recorded. "Verified" is only said when the record backs every step, and a failure is reported as a failure. |

## What it does

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/screenshots/03-test-failure-fix-rerun.png" alt="A coding task: the tests fail, Pandesh fixes the bug and the tests pass"><br><b>Code that checks itself.</b> Writes files, runs your tests, fixes the failure and runs them again.</td>
<td width="50%" valign="top"><img src="docs/media/screenshots/02-approval-card.png" alt="An approval card showing the exact command and which agent is asking"><br><b>Asks first.</b> The exact command, file or search, and who is asking.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/media/screenshots/04-research-with-citation.png" alt="A research answer with a cited source"><br><b>Research with sources.</b> One consent for internet access, then answers with citations.</td>
<td width="50%" valign="top"><img src="docs/media/screenshots/05-second-brain-provenance.png" alt="The Second Brain showing a remembered fact with its source and history"><br><b>Second Brain.</b> Remember, recall in another chat, correct, or forget one detail.</td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/media/screenshots/26-stage-galaxy.png" alt="The Stage: a galaxy where every star is a folder, app or task Pandesh can reach"><br><b>The Stage.</b> Every star is something real Pandesh can reach: folders, apps, tasks.</td>
<td width="50%" valign="top"><img src="docs/media/screenshots/25-stage-room.png" alt="The Room: one chat where Claude Code, OpenCode and the owner work together"><br><b>The Room.</b> Claude Code, OpenCode and ChatGPT working with you in one chat.</td>
</tr>
</table>

Also: background missions while you keep chatting · Gmail, Calendar, Drive and Tasks for several Google accounts ·
reminders and a morning briefing · local image generation with ComfyUI · voice in and out, on your PC.
The full list is in [docs/CAPABILITIES.md](docs/CAPABILITIES.md); recorded runs are in [docs/media](docs/media/README.md).

## Get started

1. Install [Ollama](https://ollama.com/download) and pull a model: `ollama pull gemma4:12b` (about 10 GB of VRAM runs it comfortably).
2. Download **[Pandesh-Setup.exe](https://github.com/siddharthakki/Pandesh/releases/latest)** (Build 328, Windows 10/11 x64) and run it.
3. Ask for something real: *"Build a tip calculator with unit tests, run them, then run it for €84.50, 15%, 3 people."*

The installer is not code-signed yet, so Windows SmartScreen may ask you to confirm; the release page lists the SHA-256 checksum.
Your data lives in `%LOCALAPPDATA%\KarkeDikha\desktop` and is kept when you upgrade or uninstall.

<details>
<summary><b>Run from source</b></summary>
<br>

You need [Node.js 24](https://nodejs.org), [Git](https://git-scm.com) and [Ollama](https://ollama.com/download).

```powershell
git clone https://github.com/siddharthakki/Pandesh.git
cd Pandesh
npm ci
cd apps\desktop; npm ci; cd ..\..
node esbuild.core.js
$env:KARKEDIKHA_DESKTOP_DATA_DIR = "$env:USERPROFILE\PandeshDev"   # a separate data folder
node apps\desktop\launch.mjs
```

`npm test` runs the whole suite; CI runs the same checks on `windows-latest`.

</details>

## Safety you can check

- **Three modes per conversation:** *Ask* (default: every consequential action waits for you), *Auto* (only the kinds of work you pre-authorized, for at most 24 hours) and *Plan Only* (reads and plans, changes nothing).
- **Always asks, even in Auto:** purchases and payments, deleting or uninstalling, installs and `git push`, writing files, calendar changes.
- **Agents stay in their lane:** network access is off by default for every agent, and a hand-off can only narrow what an agent may do.
- **It only stops what it started:** a service Pandesh found already running is never stopped by Pandesh.

Pandesh is not an operating-system sandbox: review what you approve and keep backups. More in [docs/PRIVACY.md](docs/PRIVACY.md) and the published [audits](docs/audits).

## Status

**Supervised alpha.** It does real work, and it still needs you nearby. Recent builds focused on reliability: a stuck model engine now hands over to another local engine, a damaged lock file can no longer block startup, and reports only say "Verified" on evidence. See the [roadmap](docs/ROADMAP.md) and the [release notes](https://github.com/siddharthakki/Pandesh/releases).

## Join in

Issues, ideas and pull requests are welcome. Start with [docs/CONTRIBUTOR_START_HERE.md](docs/CONTRIBUTOR_START_HERE.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
The longer overview that used to live here is in [docs/OVERVIEW.md](docs/OVERVIEW.md).

<div align="center">
<sub>MIT licensed · made for people who want their AI to work for them, on their own machine.</sub>
</div>
