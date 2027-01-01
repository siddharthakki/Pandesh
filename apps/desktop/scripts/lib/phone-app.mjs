/**
 * Builds the Android app (apps/android) and puts it beside the phone page, so the PC can hand it to a connected phone. A PC without Android's build
 * tools builds Pandesh without it, and the page then offers no app; with the tools, an app that does not build stops the packaging.
 *
 * It is signed with this PC's own Android key (~/.android/debug.keystore). Android takes an update only with the same key: made on another PC, the app
 * has to be removed and installed again, which loses nothing but the connection.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** The first folder that really holds it: an uninstalled Android Studio leaves an empty one behind. */
const first = (list, proof) => list.filter(Boolean).find((p) => fs.existsSync(path.join(p, ...proof))) ?? null;

export function androidTools(env = process.env) {
  const studio = ['Android Studio', 'Android Studio1'].map((n) => path.join(env.ProgramFiles ?? 'C:/Program Files', 'Android', n, 'jbr'));
  const java = first([env.PANDESH_ANDROID_JAVA_HOME, ...studio, env.JAVA_HOME], ['lib', 'jvm.cfg']);
  const sdk = first([env.ANDROID_HOME, env.ANDROID_SDK_ROOT, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk')], ['platforms']);
  return java && sdk ? { java, sdk } : null;
}

/** `run(command, args, cwd)` throws when the command fails. Returns what was written, or null without the tools. */
export function addPhoneApp({ repoRoot, rendererDir, build, run, tools = androidTools() }) {
  if (!tools) { console.log('Phone app: no Android build tools on this PC, so this build carries none.'); return null; }
  const project = path.join(repoRoot, 'apps', 'android'); const had = { JAVA_HOME: process.env.JAVA_HOME, ANDROID_HOME: process.env.ANDROID_HOME };
  process.env.JAVA_HOME = tools.java; process.env.ANDROID_HOME = tools.sdk;
  const apk = path.join(project, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'); fs.rmSync(apk, { force: true }); // what ships is what this run made
  // Java itself and not a starter script: its exit code is the build's. No helper stays behind in memory.
  try { run(path.join(tools.java, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'), ['-classpath', path.join(project, 'gradle', 'wrapper', 'gradle-wrapper.jar'), 'org.gradle.wrapper.GradleWrapperMain', '-p', project, '--offline', '--no-daemon', ':app:testDebugUnitTest', ':app:assembleRelease', `-PpandeshBuild=${build}`]); }
  finally { for (const [k, v] of Object.entries(had)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  const bytes = fs.readFileSync(apk);
  const about = { build, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  const out = path.join(rendererDir, 'phone-app'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'Pandesh.apk'), bytes); fs.writeFileSync(path.join(out, 'about.json'), `${JSON.stringify(about)}\n`);
  console.log(`Phone app: build ${build}, ${bytes.length} bytes.`); return about;
}
