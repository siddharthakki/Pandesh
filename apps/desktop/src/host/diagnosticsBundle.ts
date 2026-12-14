/**
 * "Save diagnostics": one zip with what a person needs to attach to a bug report. Everything is sanitized here, and the
 * zip is written only where the person chooses; nothing is sent anywhere.
 *
 * Contents: build identity, OS and hardware summary, engine and model status (the dashboard read), Core health, recent
 * runtime errors, and the last lines of the host and Core logs. Not included: conversations, messages, files, prompts.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import { createZip, type ZipEntry } from '../../../../core/platform/zipWriter';

export const LOG_TAIL_LINES = 500;
const TAIL_BYTES = 256 * 1024;
const MAX_LINE = 300;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Profile paths become %USERPROFILE%; emails, bearer tokens, keys and long secrets are replaced. */
export function sanitizeText(text: string, home: string = os.homedir(), user: string = os.userInfo().username): string {
  let out = text;
  if (home) out = out.replace(new RegExp(escapeRe(home).replace(/\\\\/g, '[\\\\/]+'), 'gi'), '%USERPROFILE%');
  if (user && user.length > 2) out = out.replace(new RegExp(`(?<=[\\\\/])${escapeRe(user)}(?=[\\\\/])`, 'gi'), '%USER%');
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]');
  out = out.replace(/\b(sk|pk|rk|ghp|gho|xox[abp]|AIza)[-_A-Za-z0-9]{16,}/g, '[key]');
  out = out.replace(/\b((?:api[_-]?key|token|secret|password|passwd|authorization|cookie|code)["']?\s*[:=]\s*["']?)[^\s"',;&]{4,}/gi, '$1[redacted]');
  out = out.replace(/\b[A-Fa-f0-9]{32,}\b/g, '[hex]');
  out = out.replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '[secret]');
  return out;
}

/** Lines that can carry what a person typed or a model answered: never put in the bundle. */
const CONTENT_LINE = /"(?:content|text|prompt|goal|message|messages|body|query|answer|transcript)"\s*:|\b(?:prompt|goal|user said|transcript)\s*[:=]/i;

export function sanitizeLogLines(lines: string[], home?: string, user?: string): string[] {
  const out: string[] = [];
  let dropped = 0;
  for (const raw of lines) {
    if (!raw.trim()) continue;
    if (CONTENT_LINE.test(raw)) { dropped += 1; continue; }
    out.push(sanitizeText(raw.length > MAX_LINE ? `${raw.slice(0, MAX_LINE)}…` : raw, home, user));
  }
  if (dropped) out.push(`(${dropped} line(s) that might contain conversation content were left out)`);
  return out;
}

/** The last `n` lines of a file, reading at most TAIL_BYTES from its end. */
export function tailLines(file: string, n = LOG_TAIL_LINES): string[] {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split(/\r?\n/);
    if (size > len) lines.shift(); // the first line is cut
    return lines.slice(-n);
  } catch { return []; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ } }
}

const ERROR_LINE = /\b(error|failed|failure|exception|unhandled|crash|refused|timed out|ECONN|ENOENT|EBUSY)\b/i;

export interface BundleInput {
  now?: Date;
  /** The same block "Report" shows (build, platform, runtime state; no credentials). */
  report: string;
  identity: unknown;
  coreHealth: { state: string | null; detail: string | null; version: string | null; modelServerReachable: boolean | null };
  /** GET /v1/dashboard as the System panel reads it (engines, GPU memory, recent turns, failures); null when Core did not answer. */
  dashboard: Record<string, unknown> | null;
  logs: Array<{ name: string; file: string }>;
  home?: string; user?: string;
}

export function buildBundleEntries(i: BundleInput): ZipEntry[] {
  const put = (name: string, text: string): ZipEntry => ({ name, data: Buffer.from(text, 'utf8') });
  const s = (t: string) => sanitizeText(t, i.home, i.user);
  const json = (v: unknown) => s(JSON.stringify(v, null, 2));
  const cpus = os.cpus();
  const dash = i.dashboard as { recent?: Array<Record<string, unknown>>; last24h?: { topFailures?: unknown }; engineProblems?: unknown } | null;
  const entries: ZipEntry[] = [
    put('README.txt', 'Pandesh diagnostics\r\n\r\nSaved on this PC at your request; nothing was sent anywhere. It holds the build, a summary of this PC, engine and model status, Core health, recent errors and the last lines of the logs, with your profile folder, e-mail addresses, keys and tokens removed. Conversations, messages and files are not included. Look through it before you share it.\r\n'),
    put('report.txt', s(i.report)),
    put('build-identity.json', json(i.identity)),
    put('system.json', json({ platform: os.platform(), release: os.release(), arch: os.arch(), cpuModel: cpus[0]?.model ?? null, logicalCores: cpus.length, ramTotalMb: Math.round(os.totalmem() / 1048576), ramFreeMb: Math.round(os.freemem() / 1048576), uptimeHours: Math.round(os.uptime() / 3600) })),
    put('core-health.json', json(i.coreHealth)),
    put('engines-and-models.json', json(i.dashboard ?? { note: 'Core did not answer, so engine and model status could not be read.' })),
  ];
  const errors: string[] = [];
  if (dash?.last24h?.topFailures) errors.push(`Most common failures, last 24 h: ${JSON.stringify(dash.last24h.topFailures)}`);
  if (dash?.engineProblems) errors.push(`Engine configuration problems: ${JSON.stringify(dash.engineProblems)}`);
  for (const l of i.logs) {
    const lines = sanitizeLogLines(tailLines(l.file), i.home, i.user);
    entries.push(put(`logs/${l.name}.txt`, lines.length ? `${lines.join('\r\n')}\r\n` : '(no log lines)\r\n'));
    for (const line of lines.filter((x) => ERROR_LINE.test(x)).slice(-50)) errors.push(`[${l.name}] ${line}`);
  }
  entries.push(put('recent-errors.txt', errors.length ? `${s(errors.join('\r\n'))}\r\n` : 'No recent errors were found.\r\n'));
  return entries;
}

export function buildDiagnosticsZip(input: BundleInput): Buffer { return createZip(buildBundleEntries(input), input.now); }
