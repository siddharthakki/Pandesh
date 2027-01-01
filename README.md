<div align="center">

<img src="apps/desktop/assets/icon-512.png" width="96" alt="Pandesh logo: a panda with teal eyes rising into a deep-teal tile">

# Pandesh

**Your own AI team, running on your own PC.**

A free, open-source, local-first AI agent and personal desktop assistant for Windows.<br>
It writes and tests code, researches with sources, remembers what you tell it, and automates tasks with your permission.

[![Latest release](https://img.shields.io/github/v/release/siddharthakki/Pandesh?style=flat-square&label=release&color=2f8f7c)](https://github.com/siddharthakki/Pandesh/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/siddharthakki/Pandesh/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/siddharthakki/Pandesh/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f8f7c?style=flat-square)](LICENSE)
![Windows 10 and 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4?style=flat-square)
![Status: supervised alpha](https://img.shields.io/badge/status-supervised%20alpha-c27b1a?style=flat-square)

**[Download](https://github.com/siddharthakki/Pandesh/releases/latest)** &nbsp;·&nbsp;
**[Website](https://siddharthakki.github.io/Pandesh/)** &nbsp;·&nbsp;
**[Watch the tour](https://siddharthakki.github.io/Pandesh/#video)** &nbsp;·&nbsp;
**[Capabilities](docs/CAPABILITIES.md)** &nbsp;·&nbsp;
**[Roadmap](docs/ROADMAP.md)**

<br>

<a href="https://siddharthakki.github.io/Pandesh/#video">
  <img src="docs/media/videos/pandesh-showcase.gif" width="840" alt="Pandesh in action: the Stage galaxy, then a coding task where two tests fail, get fixed and pass">
</a>

<sub>A 99-second tour, recorded on a real PC with local models. <a href="https://siddharthakki.github.io/Pandesh/#video">Watch it with sound.</a></sub>

</div>

<br>

## Contents

- [Why Pandesh](#why-pandesh)
- [What it does](#what-it-does)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Safety](#safety)
- [Documentation](#documentation)
- [Project status](#project-status)
- [Contributing](#contributing)

## Why Pandesh

Looking for a Windows alternative to OpenAI Skydive, a JARVIS-style AI assistant, or your own team of Google Gemini AI agents (bots)? Pandesh brings computer use, voice assistance, multi-agent workflows, coding, memory and desktop automation together in one local-first Windows app. Run models locally with Ollama or opt in to cloud providers such as Google Gemini; connect Claude Code, OpenCode and ChatGPT for collaborative work. Pandesh is an independent open-source project, not affiliated with OpenAI or Google, and is currently a supervised alpha rather than a feature-for-feature Skydive replacement.

<table>
<tr>
<td width="50%" valign="top">

### Local by default

Models run on your PC through [Ollama](https://ollama.com) and other local engines. Chats, memory and files stay in your profile folder. Cloud models are off unless you turn them on.

</td>
<td width="50%" valign="top">

### You keep the final say

Before a file is written, a command runs or a web request leaves, a card shows exactly what will happen. No answer means no.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### A team, not a chatbot

A lead agent hands work to Coding, Research, Personal and Operations specialists, each with its own tools and limits.

</td>
<td width="50%" valign="top">

### Proof, not promises

Every tool call is recorded. "Verified" is only said when the record backs every step, and a failure is reported as a failure.

</td>
</tr>
</table>

## What it does

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/media/screenshots/03-test-failure-fix-rerun.png" alt="A coding task: the tests fail, Pandesh fixes the bug and the tests pass">
<br><b>Code that checks itself</b><br>
Writes files, runs your tests, fixes the failure and runs them again.
</td>
<td width="50%" valign="top">
<img src="docs/media/screenshots/02-approval-card.png" alt="An approval card showing the exact command and which agent is asking">
<br><b>Asks first</b><br>
The exact command, file or search, and which agent is asking.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/media/screenshots/04-research-with-citation.png" alt="A research answer with a cited source">
<br><b>Research with sources</b><br>
One consent for internet access, then answers with citations you can open.
</td>
<td width="50%" valign="top">
<img src="docs/media/screenshots/05-second-brain-provenance.png" alt="The Second Brain showing a remembered fact with its source and history">
<br><b>Second Brain</b><br>
Remember a fact, recall it in another chat, correct it, or forget one detail.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/media/screenshots/26-stage-galaxy.png" alt="The Stage: a galaxy where every star is a folder, app or task Pandesh can reach">
<br><b>The Stage</b><br>
Every star is something real Pandesh can reach: folders, apps and tasks.
</td>
<td width="50%" valign="top">
<img src="docs/media/screenshots/25-stage-room.png" alt="The Room: one chat where Claude Code, OpenCode and the owner work together">
<br><b>The Room</b><br>
Claude Code, OpenCode and ChatGPT working with you in one chat.
</td>
</tr>
</table>

### It makes things, and looks at them before it says "done"

<img src="docs/media/screenshots/b351-made-by-pandesh.jpg" width="840" alt="Four works made by Pandesh with a local model: a teapot house for a mouse, a pirate ship in a bottle, New Year fireworks over a city and a scene of a silent film about a little robot">

Scenes in Blender, animated pages, films, picture stories and parts for the 3D printer, made from a description in plain words by a model that runs on your PC. These four come from a 35B model on one graphics card, in six to seven minutes each, and nothing was touched up by hand.

- **It looks at its own work.** Pictures and pages are compared with what you asked for, films from the first second to the end, and once more without knowing the order, because fresh eyes see more.
- **It says what is not right.** What it could not put right stands under the answer in plain words.

### It learns from practice, and keeps only what passes an exam

Correct Pandesh once, and it can turn the correction into a rule. The rule is written by the model on your PC, and it counts for nothing until it has been tested:

1. **Practice.** The model writes down what it understood, in its own words.
2. **Exam.** Fresh tasks it has not seen, once with the rule and once without. A program checks the results, not the model.
3. **Confirmation.** A second set of fresh tasks. Only then is the rule switched on, and you can switch it off again.

A real run with a 35B model on one graphics card (Build 389, an invented house style for a cash sheet):

| | Without the rule | With the rule |
|---|---|---|
| Exam | 0 of 10 | 10 of 10 |
| Confirmation, new tasks | 0 of 10 | 10 of 10 |

Afterwards it used the rule by itself in an ordinary chat that asked in other words, and left it out for a list it did not fit. An earlier attempt that reached 1 of 8 was refused. That is one kind of habit, tested once, and not a promise for every habit.

### It finishes long jobs, even when something breaks

A job that needs hours goes on by itself: after a crash, after a restart, and when the model is gone for a while. Nothing is done twice, and the report at the end says what is there and what is not. Two runs of the installed app with the same 35B model on one graphics card, invented or public material, nobody at the PC. In both, Pandesh was killed in the middle and the model taken away for two minutes:

| Job | Result | Time |
|---|---|---|
| 260 service reports in English and German into one register, 16 customer pages and a summary; a quarter of the reports correct their own amount near the end (Build 396) | every line, page and sum right | 8 minutes |
| 450 guides of software packages, a card for each, an overview and a list of doubtful ones (Build 393) | 450 of 450 cards; 59 long guides were read only in part, and the report said so | 95 minutes |

**Also included**

| Area | What you get |
|---|---|
| Background work | Missions that keep running while you keep chatting |
| Google | Gmail, Calendar, Drive and Tasks for several accounts |
| Daily routine | A morning briefing, reminders, and jobs that run by themselves: on some weekdays, on the last Friday of the month, once a year, every few hours, or when a certain mail or file arrives |
| Pictures and video | Local image generation with ComfyUI, and short narrated videos |
| Voice | Speech in and out, on your PC |
| Money, for Germany | Income tax, net pay, loans, savings plans and tax on gains, worked out to the cent with the official figures and their source; bank exports read on your PC |
| Trading, without real money | A practice account with order costs, tax and stops, always beside the same money simply held; a trading rule tested on past prices against holding. Pandesh never places a real order |

The full list is in [docs/CAPABILITIES.md](docs/CAPABILITIES.md). Recorded runs are in [docs/media](docs/media/README.md).

### It goes with you, on an Android phone

<p align="center">
<img src="docs/media/screenshots/b437-phone-app.png" alt="Five phone screens: talking to the panda, the widget, a question with Yes and No, asking about an app on the screen, and the page where each ability is switched on">
</p>

The phone talks to your own PC and to nobody else. It gets its app from there: pair it under Settings → Connections → Phone, then
choose "Get the app" in the menu of the phone page.

- Talk, write, or send a photo; a message written while the PC is off is sent when it is back.
- New versions come from your PC as well, over Tailscale and without a cable: allow it once, and they install while the screen is off. An app of
  your own goes the same way: `node apps/android/offer-app.mjs my-app.apk`. It has to be on the phone already, signed with the same key.
- Yes, No and Stop stand in the alerts. A yes needs the phone to be unlocked.
- If you switch it on: it reads your notifications and answers them, works in the apps you pick, opens when you hold the power button,
  and listens for "Hey Pandesh". Sending, paying and deleting ask you each time.

Tested in the Android emulator; reports from real phones are welcome. The app came with Build 436 and the
abilities with Build 437; the public installer does not have them yet, so until the next release they need a build from source.

## Quick start

**Requirements:** Windows 10 or 11 (x64), [Ollama](https://ollama.com/download), and a GPU with about 10 GB of VRAM for the suggested model.

1. **Install a model.**

   ```powershell
   ollama pull gemma4:12b
   ```

2. **Install Pandesh.** Download **[Pandesh-Setup.exe](https://github.com/siddharthakki/Pandesh/releases/latest)** from the latest release and run it.

3. **Ask for something real.**

   > Build a tip calculator with unit tests, run them, then run it for €84.50, 15%, 3 people.

> [!NOTE]
> The installer is not code-signed yet, so Windows SmartScreen may ask you to confirm. The release page lists the SHA-256 checksum.
> Your data lives in `%LOCALAPPDATA%\KarkeDikha\desktop` and is kept when you upgrade or uninstall.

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

`npm test` runs the whole suite. CI runs the same checks on `windows-latest`.

</details>

## How it works

```mermaid
flowchart LR
    You([You]) --> Lead[Lead agent]
    Lead --> Coding[Coding]
    Lead --> Research[Research]
    Lead --> Personal[Personal]
    Lead --> Ops[Operations]
    Coding & Research & Personal & Ops --> Card{{Approval card}}
    Card -- you approve --> Tools[Tools on your PC]
    Card -- you decline --> Nothing[Nothing runs]
    Tools --> Record[(Recorded evidence)]
    Record --> Report[Report: verified or failed]
    Report --> You
```

You ask in plain language. The lead agent plans the work and hands each part to the specialist that fits. Anything consequential waits on an approval card. Every tool call is recorded, and the final report is built from that record.

More detail is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Safety

| Mode | What happens |
|---|---|
| **Ask** (default) | Every consequential action waits for you. |
| **Auto** | Only the kinds of work you pre-authorized run without asking, for at most 24 hours. |
| **Plan Only** | Pandesh reads and plans, and changes nothing. |

- **Always asks, even in Auto:** purchases and payments, deleting or uninstalling, installs and `git push`, writing files, calendar changes.
- **Agents stay in their lane:** network access is off by default for every agent, and a hand-off can only narrow what an agent may do.
- **It only stops what it started:** a service Pandesh found already running is never stopped by Pandesh.

> [!IMPORTANT]
> Pandesh is not an operating-system sandbox. Review what you approve and keep backups.

More in [docs/PRIVACY.md](docs/PRIVACY.md) and the published [audits](docs/audits).

## Documentation

| Document | For |
|---|---|
| [Capabilities](docs/CAPABILITIES.md) | Everything Pandesh can do today |
| [Architecture](docs/ARCHITECTURE.md) | How the Core, the desktop app and the agents fit together |
| [Privacy](docs/PRIVACY.md) | What stays on your PC and what can leave it |
| [Roadmap](docs/ROADMAP.md) | What is planned next |
| [Overview](docs/OVERVIEW.md) | The longer walkthrough that used to live in this README |
| [Release notes](https://github.com/siddharthakki/Pandesh/releases) | What changed in each build |

## Project status

**Supervised alpha.** Pandesh does real work, and it still needs you nearby.

Recent builds focused on reliability: a stuck model engine hands over to another local engine, a damaged lock file can no longer block startup, and reports only say "Verified" on evidence.

## Contributing

Issues, ideas and pull requests are welcome. Start with [docs/CONTRIBUTOR_START_HERE.md](docs/CONTRIBUTOR_START_HERE.md).

## License

[MIT](LICENSE)

<div align="center">
<br>
<sub>Made for people who want their AI to work for them, on their own machine.</sub>
</div>
