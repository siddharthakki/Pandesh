/**
 * Audit B-05 (F-15): programs Pandesh starts must not inherit its tokens and keys.
 *
 * Every spawn site that starts something Pandesh did not write, or that runs model-chosen or workspace code, builds
 * its environment with `createSanitizedChildEnvironment` (an allowlist) or, for programs whose own needs are not
 * documented, `createPandeshSecretFreeEnvironment` (a deny of Pandesh-owned secrets). This test builds the environment a
 * child would receive from a parent environment stuffed with FAKE secrets and asserts (a) no secret name is present and
 * (b) the exact list of names passed. Widening the allowlist fails here and needs a reviewer's decision.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  createCredentialFreeEnvironment,
  createPandeshSecretFreeEnvironment,
  createSanitizedChildEnvironment,
  sanitizedEnvironmentAllowlist,
} from '../security/childEnvironment';
import { hardenedGitEnv } from '../security/hardenedGit';
import { openCodeEnv } from '../runtime/opencodeEngine';
import { CODING_AGENTS } from '../runtime/codingAgents';
import { botProcessEnv } from '../runtime/bots/hermesBotRuntime';

/** Names of the variables Pandesh's own processes and providers hold. Values below are obviously fake. */
const SECRET_NAMES = [
  'KARKEDIKHA_CORE_TOKEN',
  'KARKEDIKHA_HOST_TOKEN',
  'KARKEDIKHA_OPERATOR_TOKEN',
  'KARKEDIKHA_OPERATOR_SECRET',
  'KARKEDIKHA_MANAGED_SERVICE_TOKEN',
  'KARKEDIKHA_OPENROUTER_API_KEY',
  'KARKEDIKHA_GMAIL_OAUTH_CLIENT_SECRET',
  'KARKEDIKHA_CONNECTOR_GMAIL_CREDENTIAL',
  'KARKEDIKHA_CONNECTOR_GOOGLE_CALENDAR_CREDENTIAL',
  'KARKEDIKHA_CONNECTOR_GOOGLE_DRIVE_CREDENTIAL',
  'KARKEDIKHA_CONNECTOR_GOOGLE_TASKS_CREDENTIAL',
  'KARKEDIKHA_CONNECTOR_WHATSAPP_CREDENTIAL',
  'KARKEDIKHA_CONNECTOR_PRINTER_CREDENTIAL',
  'PANDESH_VOICESTUDIO_API_KEY',
  'PANDESH_PAIRING_SECRET',
  'N8N_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_WORKSPACE_CLI_TOKEN',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'HERMES_API_KEY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
] as const;

/** The exact names `createSanitizedChildEnvironment` may ever pass. Edit deliberately. */
const EXPECTED_ALLOWLIST = [
  'ALLUSERSPROFILE', 'APPDATA', 'COMPUTERNAME', 'COMSPEC', 'CARGO_HOME', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432',
  'ComSpec', 'DriverData', 'GIT_EXEC_PATH', 'GIT_PAGER', 'GOPATH', 'GOROOT', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'JAVA_HOME',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'LOCALAPPDATA', 'NODE_ENV', 'NODE_OPTIONS', 'NODE_PATH', 'NUMBER_OF_PROCESSORS', 'NVM_HOME',
  'NVM_SYMLINK', 'OS', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER', 'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION', 'PUBLIC', 'Path', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'RUSTUP_HOME',
  'SHELL', 'SYSTEMROOT', 'SystemDrive', 'SystemRoot', 'TEMP', 'TERM', 'TMP', 'TMPDIR', 'TZ', 'USERDOMAIN', 'USERNAME',
  'USERPROFILE', 'WINDIR', 'windir', 'npm_config_user_agent',
].sort();

/** Windows environment names are case-insensitive, so process.env based checks compare lower-cased unique names. */
const lc = (names: readonly string[]) => [...new Set(names.map((n) => n.toLowerCase()))].sort();

function fakeSecretEnv(withAllowlisted = true): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of SECRET_NAMES) env[name] = `fake-${name.toLowerCase()}-not-a-real-secret`;
  if (withAllowlisted) for (const name of sanitizedEnvironmentAllowlist()) env[name] = `value-of-${name}`;
  env.SOME_UNLISTED_TOOL_SETTING = 'unlisted';
  return env;
}

describe('B-05: the sanitized child environment (every sanitized spawn site)', () => {
  it('passes exactly the allowlisted names and none of the secret names', () => {
    const out = createSanitizedChildEnvironment(fakeSecretEnv());
    for (const name of SECRET_NAMES) expect(Object.keys(out)).not.toContain(name);
    expect(Object.keys(out)).not.toContain('SOME_UNLISTED_TOOL_SETTING');
    expect(Object.keys(out).sort()).toEqual(EXPECTED_ALLOWLIST);
    expect([...sanitizedEnvironmentAllowlist()].sort()).toEqual(EXPECTED_ALLOWLIST);
  });

  it('refuses a secret-named override', () => {
    const out = createSanitizedChildEnvironment({ PATH: 'p' }, { MY_TOKEN: 'x', PORT: '3000' });
    expect(out).toEqual({ PATH: 'p', PORT: '3000' });
  });

  it('git runs get the same allowlist plus its two fixed switches', () => {
    const saved = { ...process.env };
    Object.assign(process.env, fakeSecretEnv(false));
    try {
      const out = hardenedGitEnv();
      for (const name of SECRET_NAMES) expect(Object.keys(out)).not.toContain(name);
      for (const name of Object.keys(out)) expect(lc([...EXPECTED_ALLOWLIST, 'GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT'])).toContain(name.toLowerCase());
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
});

describe('B-05: sites whose environment is built from process.env at call time', () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  it('OpenCode: sanitized base plus only its own fixed and per-session names', () => {
    Object.assign(process.env, fakeSecretEnv(false));
    const out = openCodeEnv('D:\\work', { model: 'x' }, { OPENCODE_SERVER_PASSWORD: 'session-pw', OPENCODE_PASSWORD: 'session-pw' });
    for (const name of SECRET_NAMES) expect(Object.keys(out)).not.toContain(name);
    const allowed = lc([...EXPECTED_ALLOWLIST, 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_PASSWORD', 'OPENCODE_SERVER_PASSWORD', 'PWD', 'XDG_CONFIG_HOME']);
    for (const name of Object.keys(out)) expect(allowed).toContain(name.toLowerCase());
    for (const name of ['OPENCODE_CONFIG_CONTENT', 'OPENCODE_DISABLE_AUTOUPDATE', 'OPENCODE_PASSWORD', 'OPENCODE_SERVER_PASSWORD', 'PWD', 'XDG_CONFIG_HOME']) expect(Object.keys(out)).toContain(name);
    expect(out.OPENCODE_SERVER_PASSWORD).toBe('session-pw');
  });

  it('coding agents: Aider and Codex add no secrets', () => {
    Object.assign(process.env, fakeSecretEnv(false));
    process.env.ANTHROPIC_API_KEY = 'fake-anthropic-not-a-real-secret';
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fake-oauth-not-a-real-secret';
    const spec = (id: string) => CODING_AGENTS.find((a) => a.id === id)!;
    expect(Object.keys(spec('aider').env!('m')).sort()).toEqual(['OLLAMA_API_BASE', 'PYTHONIOENCODING', 'PYTHONUTF8']);
    expect(spec('codex').env).toBeUndefined();
  });

  it('the person\'s own agents (Claude Code, Cline, Hermes): their variables stay, Pandesh\'s tokens and keys go', () => {
    Object.assign(process.env, fakeSecretEnv(false));
    process.env.SOME_PROVIDER_SETTING = 'kept';
    for (const id of ['cline', 'hermes']) {
      const out = CODING_AGENTS.find((a) => a.id === id)!.env!('m');
      expect(Object.keys(out)).not.toContain('KARKEDIKHA_CORE_TOKEN');
      expect(Object.keys(out)).not.toContain('KARKEDIKHA_HOST_TOKEN');
      expect(Object.keys(out)).not.toContain('KARKEDIKHA_OPENROUTER_API_KEY');
      expect(Object.keys(out)).not.toContain('PANDESH_PAIRING_SECRET');
      expect(Object.keys(out).filter((k) => /^(karkedikha|pandesh)_.*(token|secret|key|credential|password)/i.test(k))).toEqual([]);
      expect(out.SOME_PROVIDER_SETTING).toBe('kept');
    }
  });

  it('model-written commands and Claude Code: development variables stay, credential-named variables go', () => {
    const source = { PATH: 'p', VIRTUAL_ENV: 'v', PYTHONPATH: 'pp', HTTPS_PROXY: 'x', HF_HOME: 'h', PIP_INDEX_URL: 'i', OPENAI_API_KEY: 'c', GH_TOKEN: 'g', KARKEDIKHA_CORE_TOKEN: 'a', ANTHROPIC_API_KEY: 'k' };
    expect(createCredentialFreeEnvironment(source)).toEqual({ PATH: 'p', VIRTUAL_ENV: 'v', PYTHONPATH: 'pp', HTTPS_PROXY: 'x', HF_HOME: 'h', PIP_INDEX_URL: 'i' });
    expect(createCredentialFreeEnvironment(source, {}, ['ANTHROPIC_API_KEY', 'KARKEDIKHA_CORE_TOKEN']).ANTHROPIC_API_KEY).toBe('k');
    expect(Object.keys(createCredentialFreeEnvironment(source, {}, ['KARKEDIKHA_CORE_TOKEN']))).not.toContain('KARKEDIKHA_CORE_TOKEN');
    Object.assign(process.env, fakeSecretEnv(false));
    process.env.ANTHROPIC_API_KEY = 'fake-anthropic-not-a-real-secret';
    process.env.SOME_PROVIDER_SETTING = 'kept';
    const claude = CODING_AGENTS.find((a) => a.id === 'claude-code')!.env!('m');
    expect(claude.ANTHROPIC_API_KEY).toBe('fake-anthropic-not-a-real-secret');
    expect(claude.SOME_PROVIDER_SETTING).toBe('kept');
    for (const name of SECRET_NAMES) expect(Object.keys(claude)).not.toContain(name);
  });

  it('secret-free environment drops only Pandesh-owned secret-like names', () => {
    const out = createPandeshSecretFreeEnvironment({ KARKEDIKHA_CORE_TOKEN: 'a', KARKEDIKHA_OLLAMA_URL: 'u', PANDESH_X_SECRET: 'b', OPENAI_API_KEY: 'c', PATH: 'p' }, { KARKEDIKHA_HOST_TOKEN: 'z', EXTRA: 'e' });
    expect(out).toEqual({ KARKEDIKHA_OLLAMA_URL: 'u', OPENAI_API_KEY: 'c', PATH: 'p', EXTRA: 'e' });
  });

  it('Hermes bots (explicit list, existing): paths and locale only', () => {
    const out = botProcessEnv(fakeSecretEnv());
    for (const name of SECRET_NAMES) expect(Object.keys(out)).not.toContain(name);
    expect(Object.keys(out).sort().every((k) => EXPECTED_ALLOWLIST.includes(k) || ['HERMES_HOME', 'PYTHONIOENCODING', 'PYTHONUTF8', 'NO_COLOR'].includes(k))).toBe(true);
  });
});

describe('B-05: the spawn sites keep their sanitizing (guards against a later revert)', () => {
  const root = path.resolve(__dirname, '..', '..');
  /** file, then a fragment that must stay in it. */
  const SITES: Array<[string, string]> = [
    ['core/runtime/piAgentEngine.ts', 'env: createSanitizedChildEnvironment(process.env, env)'],
    // PR #242: the terminal still gets the credential-free environment; the folder's own Python environment is added to it.
    // run_checks builds the credential-free environment once and passes it to both the plain and the confined launch.
    ['core/runtime/piAgentEngine.ts', "const childEnv = windowsToolsBeforeGit(createCredentialFreeEnvironment(process.env, { ...projectPythonEnvironment(cwd), ...extraEnv }));"],
    ['core/runtime/pluginCapability.ts', '{ ...createCredentialFreeEnvironment(process.env), ...(e.env ?? {}) }'],
    ['core/runtime/piAgentEngine.ts', "cp.spawn(command, { cwd, shell: true, windowsHide: true, env: childEnv })"],
    ['core/runtime/piAgentEngine.ts', "spawnConfined({ launcherPath: launcher, command, cwd, env: childEnv })"],
    ['core/runtime/piAgentEngine.ts', 'env: { ...createSanitizedChildEnvironment(), ...env }'],
    ['core/runtime/opencodeEngine.ts', '...createSanitizedChildEnvironment(),'],
    ['core/runtime/hermesEngine.ts', 'env: createPandeshSecretFreeEnvironment()'],
    ['core/runtime/kandev/kandevClient.ts', 'env: createPandeshSecretFreeEnvironment()'],
    ['core/runtime/kandev/devStories.ts', 'env: createCredentialFreeEnvironment()'],
    ['core/runtime/missionLoop.ts', '...createSanitizedChildEnvironment(),'],
    ['core/runtime/missionLoop.ts', 'env: createCredentialFreeEnvironment(),'],
    ['core/runtime/missionDiffReview.ts', 'env: createSanitizedChildEnvironment(),'],
    ['core/runtime/missionSearch.ts', 'env: createSanitizedChildEnvironment(),'],
    ['core/runtime/browserSession.ts', "stdio: 'ignore', env: createSanitizedChildEnvironment()"],
    ['core/runtime/browserInspection.ts', 'env: createSanitizedChildEnvironment(),'],
    ['core/runtime/mediaProduction.ts', 'env: createSanitizedChildEnvironment()'],
    ['core/runtime/narratedVideo.ts', 'env: createSanitizedChildEnvironment()'],
    ['core/runtime/capabilityInventory.ts', 'env: createSanitizedChildEnvironment()'],
    ['core/runtime/setup/engineInstall.ts', 'env: createSanitizedChildEnvironment()'],
    ['core/runtime/fastFiles.ts', 'env: createSanitizedChildEnvironment()'],
    ['core/runtime/mail/outlookConnector.ts', 'env: createSanitizedChildEnvironment()'],
    ['core/runtime/bots/botSources.ts', 'env: createSanitizedChildEnvironment()'],
    ['core/runtime/projectPorts.ts', 'env: createPandeshSecretFreeEnvironment(env, { PORT:'],
    ['core/runtime/operatorCapability.ts', 'createSanitizedChildEnvironment(process.env, { CUA_DRIVER_EMBEDDED'],
    ['core/runtime/appLaunch.ts', 'env: createPandeshSecretFreeEnvironment()'],
    ['core/platform/repo/workspaceHost.ts', 'env: createSanitizedChildEnvironment()'],
  ];
  it.each(SITES)('%s still contains: %s', (file, fragment) => {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    expect(source).toContain(fragment);
  });
});
