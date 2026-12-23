# Isolated test desktop

Runs one computer-use task (Pandesh reading windows, clicking and typing) in Windows Sandbox, a throwaway Windows desktop.
Live computer-use tests never run on a person's own desktop.

```
node scripts/isolated-desktop/run.mjs scripts/isolated-desktop/tasks/editor-save.json
node scripts/isolated-desktop/run.mjs --stop     # closes a sandbox an earlier run left open, and only that one
node scripts/isolated-desktop/batch.mjs          # says which tasks a real model would get; --start runs them, --times 3 runs each three times
```

A run takes about 25 seconds plus the task (45 with the switch to English). The last lines say PASS or FAIL and where
`evidence.json` is. The run folder also holds a screenshot, the logs and the files the task made. The 60 newest runs are kept.

## What it needs

- Windows 11 Pro with Windows Sandbox and its `wsb` command. No admin rights, no change to Windows settings.
- On this PC already, copied into the kit: Node, the cua-driver, Notepad++. Nothing is downloaded.
- Everything lives in `D:\PandeshP0Dev\isolated-desktop` (`PANDESH_ISOLATED_DESKTOP_DIR` changes that).

## How it works

1. `kit.mjs` copies the programs and bundles Pandesh's code into single files.
2. `run.mjs` starts the sandbox without network, graphics card or clipboard. The kit and the task are mapped read-only; the
   run's `out` folder is the only place the sandbox can write to.
3. The sandbox has a desktop only while its window is open, so `connect.ps1` opens the window and minimizes it at once.
   Reading, clicking, typing and screenshots work while it is minimized. Do not close it during a run.
4. The sandbox starts in the language of the Windows image. Pandesh looks for English window titles, so the sandbox account
   switches to English and signs in once more (`"language": "as-is"` leaves it).
5. An unrelated window, standing in for the person's own, is in front during the task. It must still be there, unchanged, at
   the end.
6. The task's files are checked on the host again. The sandbox is closed by its id on success, failure, time limit and Ctrl+C.
   If the program on the host is killed, the sandbox shuts itself down two minutes after the time limit.

## The model

The sandbox has no network, so it cannot reach the model server. A relay passes calls through the mapped folders: the
sandbox writes a request file, the host sends it to `127.0.0.1` and adds the answer to a file the sandbox can only read.
No port is opened. Only the paths in `RELAY_ROUTES` and only the model named in the task pass; downloads and deletions do not.
Measured on 2026-12-23: about 30 ms per call, streaming works, 4 MB (a screenshot) in 0.1 s.

`run.mjs <task> --model <name>` and `batch.mjs --start` load a model on the graphics card. Check that the card is free first.
The card rules are in `card.mjs`: cool to 40 C or 15 minutes first, pause at 70 C until 64 C, unload at the end. A pause
holds back the next call; a call that is already running is not cut off.

## Comparing two versions

`batch.mjs --pair <old commit>` measures that commit against this checkout, which must be committed. Every task runs three times
with each version, each time in a new sandbox; which version goes first is drawn by lot for every task and round. Without
`--start` it only builds both kits and says what would run. The old source comes from `git archive`, not from a second checkout.

- Both kits are built once, before the first run. Every run checks that its kit is unchanged.
- It stops at once when text of a file is lost, a file that had to stay is overwritten, or the same change is made twice.
  `--old-may-fail` counts such a fault of the old version and goes on; one of the new version always stops it.
- Passed: 8 of 10 on average, not worse than the old version, and no such fault in the new one.
- A run in which the sandbox did not come up (no model call was made) is repeated once.
- The kits (`pair` in the folder above) are removed at the end. The result is `batch-pair-*.json`, written after every run.

## Task files

| kind | what runs |
|---|---|
| `driver` | the cua-driver alone: opens the editor, reads its window, types a line |
| `scripted` | a whole Pandesh turn; the model's answers are in `script` |
| `model` | a whole Pandesh turn with `model` through the relay (with a `script`: a pretend model on the host) |
| `livetest` | one of `core/test/*.live.test.ts`, unchanged |
| `relay` | speed and refusals of the relay |

`scripted` and `model` tasks need a `check`: `equals`, `lines`, `contains` or `exists` for a file, `tree` for the exact list of
files, `zip` with `holds`, or `reply`. `wrong` is a deliberately wrong result; a run whose check would accept it does not pass.
`site` serves pages on `127.0.0.1:8765` in the sandbox and writes what a form sends to `received.json`. `{{workspace}}` is the
task's folder.
Every approval card is answered with yes, because nothing in the sandbox belongs to anybody.

## Limits

- Windows Sandbox has no Notepad, Calculator, Paint, Office or Chrome; it has Explorer, Edge, Settings and Character Map.
- Its Smart App Control blocks programs without their own valid signature, such as a copied `notepad.exe`. It stays on.
- The Store versions of Notepad, Calculator and Paint need Microsoft's signed packages, which are not part of the kit.
- `operatorCapability.live.test.ts` (Calculator, Paint, Notepad) and the Chrome live test therefore cannot pass here yet.
  Pandesh's own browser window is Edge here.
- The driver takes 3 to 9 seconds for each browser call in the sandbox, so a browser task needs about four minutes.
