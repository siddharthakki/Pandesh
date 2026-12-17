# Open-source status

**Checked:** 2026-12-17. **Status: the Core, desktop app and extension source are published in this repository, and releases ship from it.**

Pandesh was developed in a private repository (`siddharthakki/ollama-agent`), which stays private because its history holds old CI configuration, logs and personal paths. This public repository started on 2026-10-24 with a fresh history. The source arrived as one reviewed snapshot in [PR #7](https://github.com/siddharthakki/Pandesh/pull/7) ("publish audited buildable Pandesh Core source v0.1.2"), merged 2026-10-24.

## How to build it

See *Run from source* in the [README](https://github.com/siddharthakki/Pandesh/blob/main/README.md#quick-start). CI builds and tests every change on GitHub-hosted `windows-latest` runners ([ci.yml](https://github.com/siddharthakki/Pandesh/blob/main/.github/workflows/ci.yml)).

## Publication gates

Each gate says what shows it. Gates without evidence stay open.

| Gate | State | Evidence |
|---|---|---|
| Fresh tree, without the private commit history | Done | This repository's history starts on 2026-10-24; the source came in as one snapshot (PR #7). |
| Gitleaks scan of the exported source | Done | PR #7 reports 0 findings. Commits are scanned with `npm run secrets:scan:staged`; GitHub secret scanning and push protection are on. |
| OpenCode session credential hardening (private PR #78) | Done | Merged 2026-10-24 17:12 UTC, before the source was published (PR #7, 19:31 UTC). |
| Build completeness and tests on the published tree | Done | CI on `windows-latest` passes on `main`; README *Run from source*. |
| Published source matches the released builds | Done | Releases are published here and name their build; Build 330 was built from `main` commit `54be6de`. |
| README, package metadata, `LICENSE`, CONTRIBUTING and SECURITY agree | Done | MIT throughout; CONTRIBUTING, SUPPORT and SECURITY updated on 2026-12-17 to the single-repository setup. |
| Review the **private** repository's history for past secret exposure; rotate affected credentials | Open | No record of a full history scan yet. |
| Review every published image, icon, font, voice sample and video for provenance and permission | Open | Media made for the site are documented in [docs/media](media/README.md); the rest has not been inventoried. |
| Inventory production dependencies and include the required third-party notices | Open | Only `scripts/pocket-tts/NOTICE.md` exists so far. |
| Remove obsolete experiment and debug scripts | Open | Not re-checked since publication. |
| Deregister the old self-hosted runner of the private repository and disable its auto-start tasks | Open | Private repository; not verifiable from here. |

Open gates are tracked in [issue #1](https://github.com/siddharthakki/Pandesh/issues/1).

## Releases

Current installers are published in this repository's [releases](https://github.com/siddharthakki/Pandesh/releases). The older [Pandesh_Releases](https://github.com/siddharthakki/Pandesh_Releases) repository holds the first public alphas (v0.1.1 to v0.1.4, Builds 142 to 145) and is no longer updated.

## Staging aid

[`scripts/prepare-public-source.ps1`](https://github.com/siddharthakki/Pandesh/blob/main/scripts/prepare-public-source.ps1) prepared the original export: an uncommitted review directory with selected file types, no history or artifacts, and a Gitleaks run. It never pushes or changes visibility.
