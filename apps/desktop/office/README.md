# Activity office (optional)

A read-only 3D view of what Pandesh is doing: the chief at the manager's desk, specialists and coding agents
(Claude Code, Codex, OpenCode, Hermes) at their own desks, local model calls at the "Local models" desk, approvals,
routines, failures and finished tasks. It can also play back the last 24 hours.

**Off by default.** Turn it on in the tray menu ("Activity office (3D view)"), then use "Open activity office".

## How it works

- `../src/host/officeFeed.ts` maps Core's existing runtime events (`runtime_events`, received live by the host and
  readable through `GET /v1/runtime-events`) to office events. It reads only identifiers, numbers and enum values; it
  never reads prompts, tool arguments, outputs, paths, titles, reasons, errors or email fields
  (`../test/activityOfficeFeed.test.ts` plants such text in every field and checks none of it comes out).
- `../src/host/activityHistory.ts` loads the last hours for playback (binary search on the sequence, then paging).
- `../src/host/activityOffice.ts` owns the window: its own in-memory session that answers only `pandesh-office:`
  and blocks every other request, sandbox, context isolation, no pop-ups or navigation, and a preload
  (`../src/officePreload.ts`) that exposes `onEvent` and `replay` only. The host listens to events only while the window
  is open; a closed office costs nothing and cannot affect a task.
- Rendering is light by default because the GPU is shared with local models: no post-processing or soft shadows, 1×
  resolution, at most 30 frames per second, and nothing drawn while the window is hidden or covered.

## Building

`../esbuild.mjs` builds this folder into `../renderer/office/` (git-ignored) when its dependencies are installed:

```
npm ci --prefix apps/desktop/office
node apps/desktop/esbuild.mjs
```

Without `office/node_modules` the step is skipped and Pandesh works as before.

## Origin and licences

- The office UI is a trimmed fork of [GENERAL009/Agent-Office](https://github.com/GENERAL009/Agent-Office)
  (commit 1817267, MIT, see `LICENSE`): the free office only, external location lookups and remote fonts removed,
  a Pandesh event source and playback added.
- `public/kit/` holds CC0 models (licence files inside): Kenney Furniture Kit, Quaternius Universal Base Characters
  [Standard] and Universal Animation Library [Standard]. Regenerate it from the unzipped packs with
  `node scripts/prepare-kit.mjs <folder>` (needs Blender; keeps only the pieces and clips the office uses, textures at
  512 px). The free characters ship without clothes; `src/Human.jsx` paints clothes per vertex.
