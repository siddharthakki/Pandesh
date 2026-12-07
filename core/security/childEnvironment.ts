/**
 * M54-A0 Authoritative Child Environment Scrubber.
 *
 * Implements an explicit ALLOWLIST of environment variables required
 * for compilers, runtime engines, and system toolchains.
 * Under NO circumstances may parent process credentials, tokens, or
 * secrets leak into child process environments.
 */

const ALLOWED_ENV_VAR_KEYS = new Set([
  // Windows System & Paths
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'windir',
  'WINDIR',
  'COMSPEC',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'DriverData',
  'PUBLIC',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION',
  'NUMBER_OF_PROCESSORS',
  'SystemDrive',
  'USERNAME',
  'USERDOMAIN',
  'COMPUTERNAME',
  'ALLUSERSPROFILE',
  'ProgramW6432',
  'CommonProgramW6432',

  // POSIX / Cross-platform standard
  'HOME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',

  // Toolchain runtime identifiers (without auth)
  'NODE_ENV',
  'NODE_OPTIONS',
  'NODE_PATH',
  // Toolchain locations (paths only) that project tests and coding agents commonly need.
  'JAVA_HOME',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'GOPATH',
  'GOROOT',
  'NVM_HOME',
  'NVM_SYMLINK',
  'npm_config_user_agent',
  'GIT_EXEC_PATH',
  'GIT_PAGER',
]);

const SECRET_KEY_PATTERN = /(?:token|secret|password|passwd|key|auth|credential|bearer|session|oauth|google|gh_|github_|karkedikha)/i;

const ALLOWED_ENV_VAR_KEYS_LOWER = new Set(
  Array.from(ALLOWED_ENV_VAR_KEYS).map((k) => k.toLowerCase()),
);

export function isEnvironmentKeyPermitted(key: string): boolean {
  if (SECRET_KEY_PATTERN.test(key)) {
    return false;
  }
  return ALLOWED_ENV_VAR_KEYS.has(key) || ALLOWED_ENV_VAR_KEYS_LOWER.has(key.toLowerCase());
}

export function createSanitizedChildEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  overrides: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (isEnvironmentKeyPermitted(key)) {
      env[key] = value;
    }
  }

  // Apply explicit overrides, ensuring none violate secret policy
  for (const [key, value] of Object.entries(overrides)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      continue; // Refuse to inject secret keys even via overrides
    }
    env[key] = value;
  }

  return env;
}

/** The names of the variables the sanitized environment can ever contain (for the allowlist test and reviewers). */
export function sanitizedEnvironmentAllowlist(): readonly string[] {
  return Array.from(ALLOWED_ENV_VAR_KEYS);
}

const PANDESH_OWNED_NAME = /^(?:karkedikha|pandesh)_/i;
const PANDESH_SECRET_WORD = /(?:token|secret|password|passwd|key|auth|credential|bearer|session|oauth)/i;

/**
 * For a program Pandesh did not write whose own environment needs are not documented (a "configured" coding agent such as
 * Cline or Hermes, the Kandev launcher): everything the person's environment already holds is kept, so a provider key the
 * person set for THAT program still works, but every Pandesh-owned token, key, secret or credential variable
 * (KARKEDIKHA_* / PANDESH_* with a secret-like name) is removed. Also used wherever Pandesh runs the person's own work
 * (shell commands in their folder, their project's tests and dev server, their apps): those need the person's toolchain
 * variables to complete the task, and the risk addressed is Pandesh's own secrets reaching a child, which this removes.
 * Use createSanitizedChildEnvironment for fixed helper programs.
 */
export function createPandeshSecretFreeEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  overrides: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (PANDESH_OWNED_NAME.test(key) && PANDESH_SECRET_WORD.test(key)) continue;
    env[key] = value;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (PANDESH_OWNED_NAME.test(key) && PANDESH_SECRET_WORD.test(key)) continue;
    env[key] = value;
  }
  return env;
}

/**
 * For a command the MODEL wrote (a shell line, a project check a mission runs) and for a delegated agent: the person's
 * development environment is kept whole (Python environments, proxies, caches, PATH, tool settings), but no variable whose
 * NAME says it is a credential is passed, whoever owns it. Concrete risk: text the model read can steer the command it
 * writes, and a credential in that command's environment could be sent out. Uses the same name words as the Pandesh-owned
 * check; no command inspection. `keep` names the credentials a delegated agent documents as its own.
 */
export function createCredentialFreeEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  overrides: Record<string, string> = {},
  keep: readonly string[] = [],
): NodeJS.ProcessEnv {
  const kept = new Set(keep.map((k) => k.toLowerCase()));
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries({ ...source, ...overrides })) {
    if (value === undefined) continue;
    if (PANDESH_OWNED_NAME.test(key) && PANDESH_SECRET_WORD.test(key)) continue;
    if (PANDESH_SECRET_WORD.test(key) && !kept.has(key.toLowerCase())) continue;
    env[key] = value;
  }
  return env;
}
