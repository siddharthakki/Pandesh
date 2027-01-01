// Puts an app of yours on offer for your phone: node apps/android/offer-app.mjs <file.apk> [data folder]
// Pandesh's app on the phone fetches it over your own network when it is newer than the installed one (apps/desktop/src/host/phoneUpdates.ts).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [apk, data = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'KarkeDikha', 'desktop')] = process.argv.slice(2);
if (!apk || !data || !fs.existsSync(data)) { console.error('usage: node apps/android/offer-app.mjs <file.apk> [data folder]'); process.exit(2); }
const sdk = process.env.ANDROID_HOME ?? path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk'); const tools = path.join(sdk, 'build-tools');
const version = fs.readdirSync(tools).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
const said = execFileSync(path.join(tools, version, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'), ['dump', 'badging', apk], { encoding: 'utf8', maxBuffer: 1 << 26 });
const [, pkg, code, name] = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m.exec(said) ?? []; if (!pkg) { console.error('This is no app.'); process.exit(1); }
const label = /^application-label:'([^']*)'/m.exec(said)?.[1] || pkg; const dir = path.join(data, 'phone-apps'); fs.mkdirSync(dir, { recursive: true });
const to = path.join(dir, `${pkg}.apk`); const note = path.join(dir, `${pkg}.json`);
// The note goes first and comes back last: in between, nothing half copied is on offer.
fs.rmSync(note, { force: true }); fs.copyFileSync(apk, `${to}.part`); fs.renameSync(`${to}.part`, to);
fs.writeFileSync(`${note}.part`, `${JSON.stringify({ package: pkg, name: label, versionCode: Number(code), versionName: name, bytes: fs.statSync(to).size })}\n`); fs.renameSync(`${note}.part`, note);
console.log(`${label} ${name} (${code}) is on offer for your phone.`);
