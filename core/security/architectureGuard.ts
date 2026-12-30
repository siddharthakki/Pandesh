/**
 * M54-A0 Authoritative Static Architecture Guard.
 *
 * Enforces that direct production imports of child_process / node:child_process
 * are strictly restricted to an authoritative, host-reviewed allowlist.
 * Prevents future developers or autonomous agents from introducing ungoverned
 * process spawns and bypassing the security kernel.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The ONLY production files permitted to import node:child_process or child_process.
 * All paths normalized with forward slashes relative to repository root.
 */
export const AUTHORITATIVE_PROCESS_SPAWN_ALLOWLIST: ReadonlySet<string> = new Set([
  // Core authoritative executors and confinement
  'core/runtime/toolRunner.ts',
  'core/runtime/windowsShellExec.ts',
  'core/runtime/windowsConfinement.ts',
  // Build 334: the confined command runner. Starts only (a) its own launcher, compiled by Core from source embedded in that
  // file with the Windows .NET compiler (fixed argv), and (b) `icacls` with a fixed argv to label the owner-approved
  // folder Low. No shell; the command text goes to the launcher in an environment variable, never in an argv.
  'core/runtime/confinedRunner.ts',
  'core/security/hardenedGit.ts',
  'core/security/safeMode.ts',
  'core/singleton/processStartTime.ts',
  'core/index.ts',
  // The shared process-ownership boundary. It only READS a process's identity
  // (one PID, read-only) and never terminates anything itself: the kill is
  // always the caller's, and only after the boundary verified ownership.
  'core/runtime/processOwnership.ts',
  // The shared process-TREE termination mechanism: it enumerates the owned
  // tree, terminates it with the platform tree primitive and VERIFIES that
  // the processes are gone. Every "stop the work" path uses it.
  'core/runtime/processTree.ts',
  // Build 291: stops a registered project's own dev server with a fixed
  // `taskkill /PID <pid> /T /F` argv (no shell, nothing from a model) and only
  // after the shared ownership boundary has verified the pid is the process
  // Pandesh started. Missed from this allowlist in the Build 291 change; the
  // guard failed until it was recorded here.
  'core/runtime/portManager.ts',

  // Core quarantined / platform capabilities
  'core/attachments/audioProcessing.ts',
  'core/platform/repo/workspaceHost.ts',
  'core/runtime/connectors/gwsTransport.ts',
  'core/runtime/githubCapability.ts',
  'core/runtime/browserInspection.ts',
  // Reads the workspace's own git configuration with a fixed `git config
  // --list` argv (no shell, no model-supplied argument) so a standing
  // authorization can be bound to the repository it applies to.
  'core/domain/permissionModes.ts',
  // Protects a secret with the Windows DPAPI through one encoded PowerShell
  // command: no shell string, a fixed argv, a bounded timeout.
  'core/platform/osSecretProtector.ts',
  // Build 300: reads (never writes) one Windows Credential Manager generic credential (the n8n MCP token) through one
  // encoded PowerShell command calling CredReadW: fixed argv, no shell, 30 s timeout; the target goes in on stdin and the
  // secret comes back on stdout only, never on a command line or in a log.
  'core/platform/windowsCredentialRead.ts',
  // Probes what this PC can really do: each executable is run with its own
  // fixed version argv (no shell) and a bounded timeout. The probe never
  // runs anything the model supplied.
  'core/runtime/capabilityInventory.ts',
  // Renders and inspects media with FFmpeg/FFprobe: a fixed argv, no shell,
  // a bounded timeout, and a verified output file.
  'core/runtime/mediaProduction.ts',
  // The narrated-video pipeline: Piper, FFmpeg and FFprobe with fixed argv built by Core, no shell, bounded
  // timeouts; the model supplies only narration and picture prompts, never a path or a command.
  'core/runtime/narratedVideo.ts',
  // Launches the host browser (path from the host-pinned env var or fixed install paths, never model input)
  // with a fixed argv and no shell, and force-kills only the PIDs it recorded itself (taskkill, no shell).
  'core/runtime/browserSession.ts',
  // Project Ports: starts a registered project's own dev-server command (from the project's saved configuration, never model
  // input) with a fixed argv, no shell, hidden window; the PID is recorded in the port manager's ownership registry.
  'core/runtime/projectPorts.ts',
  'core/runtime/missionLoop.ts',
  'core/runtime/missionDiffReview.ts',
  'core/runtime/missionSearch.ts',
  // Runs a planned dev story's verify argv in its Kandev worktree / KKD integration worktree (git goes via hardenedGit).
  'core/runtime/kandev/devStories.ts',
  'core/runtime/kandev/kandevClient.ts',
  'core/runtime/kandev/storyAcceptance.ts',
  // A5: runs a registered project's OWN declared test command (package.json scripts.test) in Pandesh's private copy before and after a
  // change: `node --test --test-reporter=tap <script's own file args>` (fixed argv, no shell) or `npm test` (fixed argv; shell only for
  // npm.cmd on Windows), minimal environment, bounded timeout. No model-supplied input reaches the argv.
  'core/runtime/kandev/projectTests.ts',
  // Runs `node --test` (fixed argv, minimal environment) in a fresh checkout of a delivered deliverable to verify it independently of the worker.
  'core/runtime/operatorTestRun.ts',
  // Runs the reliability watchdog: `node <operator-configured checkout>/scripts/watchdog/run-watchdog.mjs` with a fixed
  // argv (no shell, no model-supplied input), a 5-hour limit and a verified process-tree kill past it. The checkout path
  // comes from the authenticated watchdog schedule the operator created, never from a model.
  'core/runtime/watchdogRoutine.ts',
  // Academy nightly routine (Build 338): runs Pandesh's own Node (process.execPath) on the checkout's
  // scripts/academy/nightly.mjs with a fixed argv; the values come from the owner's academy-nightly.json in the scratch
  // slot, never from a model. No shell, a 3-hour limit, scratch data dir only (assertScratch refuses production).
  'core/runtime/academyRoutine.ts',
  // Build 322 (#272) added these without registering them, so the Reality J guard failed on main from then on:
  // - Blender: starts the configured blender.exe with a fixed argv (--background --factory-startup --python <Pandesh's own
  //   worker>), a sanitized environment and a verified process-tree kill (taskkill /T on its own pid); ffprobe/ffmpeg with
  //   fixed argv to measure and assemble its own rendered frames. No model-supplied text reaches an argv as a flag.
  'core/runtime/blenderCapability.ts',
  // - Windows controls: runs Pandesh's own bundled PowerShell script (-File, fixed parameter names, numeric values) for
  //   volume/brightness/media keys, and rundll32 url.dll to open a validated http(s) link. Follow-up: move both onto
  //   windowsShellExec (the sanctioned runner) and drop this entry.
  'core/runtime/windowsControls.ts',
  // First-run setup (PR #340; missed in the allowlist then): installs one vetted engine (Ollama) with winget's own path and
  // fixed arguments (never a shell string, nothing from a model or a page), a cleaned environment and a one-hour limit, and
  // only after the person approved the card that shows the exact command. The route is host-only: no model or tool reaches it.
  'core/runtime/setup/engineInstall.ts',
  // Reads the local GPU's name and VRAM with one fixed-argument `nvidia-smi` query (no caller-supplied input); bounds concurrent GPU workloads.
  'core/runtime/hardwareCapacity.ts',
  // Frozen-loop watchdog (worker thread): only while Core's event loop is frozen, lists THIS process's own child
  // processes with one fixed read-only argv (`powershell -Command Get-CimInstance Win32_Process -Filter
  // "ParentProcessId=<own pid>"`, or `ps --ppid <own pid>`): no shell string from any input, a 30 s timeout, never
  // overlapping itself; it reports only PID, executable name, parent PID and age (never command lines). It starts
  // nothing else and stops nothing.
  'core/runtime/frozenLoopWatchdog.ts',
  // Opens one named everyday app (Notepad, Calculator, a registered app) from a fixed target table, never with
  // arguments, never a shell, script host or installer (deny-list), and probes the result with a fixed `tasklist` argv.
  'core/runtime/appLaunch.ts',
  // Operates Windows apps through Pandesh's private cua-driver (Build 254, PR #180; missed in the allowlist then): starts
  // the installed cua-driver.exe directly (path from the host-pinned KARKEDIKHA_CUA_DRIVER_BIN or its fixed install
  // folder, never model input) with fixed argv (`serve --embedded --socket <own pipe>`, `mcp --embedded --socket`), no
  // shell, and on stop force-kills only the PIDs it started itself (taskkill /PID, fixed argv).
  'core/runtime/operatorCapability.ts',
  // Starts the programs the person added as plugins, each after a card with the exact command.
  'core/runtime/pluginCapability.ts',
  // Local OCR and PDF text extraction: runs Poppler's `pdftoppm`/`pdftotext`
  // and Tesseract with a fixed argv (no shell, no model-supplied flags), a
  // sanitized child environment, a bounded timeout and a verified
  // process-tree kill. Every argument is either a resolved binary path or a
  // document path the caller already had to be authorized for.
  'core/runtime/documentOcr.ts',
  // Word, Excel and PowerPoint through COM (office_app_edit, 2026-12-13): starts Windows PowerShell directly (no shell) with
  // the fixed argv `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File <its own worker script> <its own job file>`, both
  // written by Pandesh into a fresh temp folder; the job holds only checked paths and operations (data, never code). Sanitized
  // child environment, bounded timeout, abort on stop; on timeout or stop it ends only the Office pid the worker reported
  // starting itself (taskkill /PID with an IMAGENAME filter, fixed argv).
  'core/runtime/officeCom.ts',
  'core/runtime/germanProof.ts', // the dictionary of Windows: a fixed script, the text goes in on stdin
  // Launch ledger for test runs (round 2, 2026-12-13): lists the processes and visible windows of fixed program names with
  // Windows PowerShell started directly (no shell), argv `-NoProfile -NonInteractive -EncodedCommand <its own read-only
  // script>`; the names are checked against [\w .-] before they go into the script. It never starts or stops anything else:
  // the scratch launcher ends what it recorded.
  'core/runtime/launchLedger.ts',

  // Tailscale status, read-only: starts the installed tailscale.exe directly (no shell) with the single fixed argv
  // `status --json` (nothing from a task, user or model), an 8 s timeout and a field allow-list on the output (no keys,
  // auth URLs or user profiles leave the module). No other Tailscale command is expressible in this file.
  'core/runtime/tailscaleStatus.ts',

  // Runs the Agent Reach command-line tool the person installed (<data dir>/tools/agent-reach.json) for read-only public
  // lookups: the program starts directly with a fixed argv (no shell), only (channel, action) pairs on a login-free
  // allowlist, an isolated home folder, a 90 s timeout, and a capped, untrusted-labelled result. Consent is asked by the caller.
  'core/runtime/agentReachTool.ts',

  // My Bots: starts the installed Hermes program directly (no shell) with a fixed argv: `--version`, `profile
  // create|delete|purge-identity <name>`, and the one-shot Bot turn `-p <profile> -z <prompt> -t memory`. The profile is
  // checked to be local-only first, the toolset is always `memory`, the environment is reduced to paths and locale, and
  // every call has a timeout that ends the whole process tree.
  'core/runtime/bots/hermesBotRuntime.ts',
  // The Pandesh Engineer's evidence: `git -C <repo>` with read-only subcommands only (rev-parse, log, show --stat,
  // grep, rev-list, diff --quiet), started directly (no shell) with a 20 s timeout. It never writes to the repository.
  'core/runtime/bots/botSources.ts',

  // Mail Hub: starts powershell.exe directly (no shell) with a fixed argv (-STA, the worker script Core wrote itself) to read Classic
  // Outlook over COM. The worker has no write command; every call has a timeout that ends the whole process tree.
  'core/runtime/mail/outlookConnector.ts',

  // Build 247 Fast Files: starts rg.exe directly (no shell) with a fixed argv over folders the caller already authorized,
  // read-only, capped in output and time; killed on timeout or cancel.
  'core/runtime/fastFiles.ts',
  // Build 247: reads (never writes) the user's "User Shell Folders" with `reg query`, no shell, 3 s timeout, once per process.
  'core/platform/userFolders.ts',

  // Core external engine and agent runtimes
  'core/runtime/hermesEngine.ts',
  'core/runtime/opencodeEngine.ts',
  'core/runtime/piAgentEngine.ts',

  // Extension Host sandbox / coding validation executors
  'src/sandbox/DirectProcessBackend.ts',
  'src/coding/ValidationRunner.ts',
  'src/coding/ExecutionIntegrity.ts',
  'src/coding/DiffReviewStage.ts',
  'src/coding/GeneratedArtifactPolicy.ts',
  'src/coding/GovernedCodingExecutor.ts',
  'src/coding/WorkspaceInspection.ts',
  'src/coding/WorkspaceMutation.ts',
  'src/repository/gitRunner.ts',
  'src/repository/RepoFastPath.ts',
  'src/orchestration/WorktreeManager.ts',
  'src/orchestration/LocalDeliveryService.ts',
  'src/organization/GhEngineeringIntegration.ts',
  'src/services/CommandService.ts',
  'src/validation/BaseValidationRunner.ts',
  'src/telemetry/ResourceTelemetry.ts',
  'src/workspace/GitOnboarding.ts',
  'src/workspace/WorkspaceDiscovery.ts',
  'src/roles/TrustedSequentialAgentRuntime.ts',
  'src/scrum/M18AutonomousScrum.ts',
  'src/workforce/M19AgentWorkforceRuntime.ts',
  'src/ui/AgentPanel.ts',

  // Trusted Extension Host Core launcher and diagnostics
  'src/core-client/CoreLauncher.ts',
  'src/diagnostics/SelfDiagnostics.ts',

  // Trusted workspace git context / worktree coordination
  'src/context/RepositoryContextService.ts',
  'src/context/RepositoryIndex.ts',
  'src/autonomous/M15AutonomousWork.ts',
  'src/activation/M22EngineeringOrganizationController.ts',

  // Acceptance test harnesses residing under src/
  'src/acceptance/M17DogfoodAcceptance.ts',
  'src/acceptance/M17GitHubDeliveryDogfood.ts',
]);

const CHILD_PROCESS_IMPORT_PATTERN = /(?:from\s+['"](?:node:)?child_process['"]|require\(['"](?:node:)?child_process['"]\)|import\(['"](?:node:)?child_process['"]\))/;

export interface ArchitectureViolation {
  filePath: string;
  matchedLine: string;
  lineNumber: number;
}

export function auditRepositoryArchitecture(repoRoot: string = process.cwd()): {
  ok: boolean;
  passed: boolean;
  violations: readonly ArchitectureViolation[];
} {
  const violations: ArchitectureViolation[] = [];
  const scannedDirs = ['core', 'src'];

  function walkDir(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        // Skip tests, fixtures, and node_modules
        if (
          entry.name === 'test' ||
          entry.name === 'tests' ||
          entry.name === 'fixtures' ||
          entry.name === 'node_modules' ||
          entry.name === 'ui-test'
        ) {
          continue;
        }
        walkDir(fullPath);
      } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.js'))) {
        // Skip test files
        if (
          entry.name.endsWith('.test.ts') ||
          entry.name.endsWith('.spec.ts') ||
          entry.name.endsWith('.test.js')
        ) {
          continue;
        }

        const relativePath = path.relative(repoRoot, fullPath).replace(/\\/g, '/');
        const content = fs.readFileSync(fullPath, 'utf8');

        if (CHILD_PROCESS_IMPORT_PATTERN.test(content)) {
          if (!AUTHORITATIVE_PROCESS_SPAWN_ALLOWLIST.has(relativePath)) {
            const lines = content.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              if (CHILD_PROCESS_IMPORT_PATTERN.test(lines[i])) {
                violations.push({
                  filePath: relativePath,
                  matchedLine: lines[i].trim(),
                  lineNumber: i + 1,
                });
              }
            }
          }
        }
      }
    }
  }

  for (const dir of scannedDirs) {
    const target = path.join(repoRoot, dir);
    if (fs.existsSync(target)) {
      walkDir(target);
    }
  }

  return {
    ok: violations.length === 0,
    passed: violations.length === 0,
    violations,
  };
}

export const checkArchitectureGuard = auditRepositoryArchitecture;
