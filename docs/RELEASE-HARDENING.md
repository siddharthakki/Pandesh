# Release hardening notes (P9)

## Electron fuses (needs a decision and a packaged test)
Packaging is `apps/desktop/scripts/package-portable.mjs` + Inno Setup (no electron-builder, no asar: the app ships as a
plain `app/` folder next to a copy of `electron/electron.exe`, icon set with `rcedit`). `@electron/fuses` is **not** a
dependency, so nothing was added. The exact change:

1. `npm i -D @electron/fuses` in `apps/desktop` (owner approval for a new dependency).
2. In `package-portable.mjs`, right after the `rcedit` call on `electron.exe`:
   ```js
   import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses';
   await flipFuses(path.join(outDir, 'electron', 'electron.exe'), {
     version: FuseVersion.V1,
     [FuseV1Options.RunAsNode]: false,                       // BUT see below
     [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
     [FuseV1Options.EnableNodeCliInspectArguments]: false,
   });
   ```
3. `OnlyLoadAppFromAsar` and `EnableEmbeddedAsarIntegrityValidation` need the app packed as `app.asar`; today it is a folder,
   so leave them off until packaging moves to asar (native modules such as onnxruntime-node need `asarUnpack`).

**Blocker for RunAsNode=false:** `src/core-client/CoreLauncher.ts` starts Core with `ELECTRON_RUN_AS_NODE=1` using the app's
own `electron.exe` as the Node runtime. Turning the fuse off breaks that. Options: ship a separate `node.exe` for Core, or
launch Core in-process / via `utilityProcess.fork`. This needs an owner decision and a packaged-app test (Core start,
wake-word worker, Kokoro worker). Do the two other fuses first; they do not affect Core.

## Window settings (done)
All windows: `nodeIntegration:false`, `contextIsolation:true`, `sandbox` (off only with `KARKEDIKHA_DESKTOP_SMOKE_MODE=1`),
`webSecurity:true`, `allowRunningInsecureContent:false`, `webviewTag:false`; `<webview>` attach is refused; the pop-out window
now has the same open-window/navigation guard as the main window; the permission handlers (microphone only, main frame only)
are session-wide.

## Kept on purpose (compatibility, not renamed)
`%LOCALAPPDATA%\KarkeDikha\desktop` data dir, `KARKEDIKHA_*` env vars, the `kkd_session` cookie, `jarvis*` source file and
function names, the `jarvisVoiceCapture` window global, installer `AppId`, wake phrase "Hey Jarvis" (the detector only knows
it), and the "Jarvis butler / Jarvis mode" persona feature name.
