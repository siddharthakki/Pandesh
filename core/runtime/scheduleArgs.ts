/** What the model says about WHEN a job runs, as Core stores it. */
import { LEAST_MINUTES, type Recurrence } from '../domain/scheduledTasks';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const hm = (v: unknown): string | undefined => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim()); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : undefined; };

export function weekdaysFrom(value: unknown): number[] {
  const words = (Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[;,\s]+/) : []).map((d) => d.trim().toLowerCase()).filter(Boolean);
  return [...new Set(words.flatMap((d) => (/^(?:weekdays?|workdays?)$/.test(d) ? [1, 2, 3, 4, 5] : /^weekends?$/.test(d) ? [0, 6] : /^(?:daily|every ?day|all)$/.test(d) ? [0, 1, 2, 3, 4, 5, 6] : /^[0-6]$/.test(d) ? [Number(d)] : [DAYS.indexOf(d.slice(0, 3))])).filter((d) => d >= 0))].sort();
}

/** The plan in the arguments of schedule_task; null for "every day" and for a job that runs once. */
export function recurrenceFrom(args: Record<string, unknown>, today: string, leastMinutes = LEAST_MINUTES): Recurrence | null {
  const until = typeof args.until === 'string' && args.until.trim() ? { until: args.until.trim() } : {};
  const weekdays = weekdaysFrom(args.weekdays);
  const minutes = Number(args.everyMinutes) > 0 ? Math.trunc(Number(args.everyMinutes)) : Number(args.everyHours) > 0 ? Math.round(Number(args.everyHours) * 60) : 0;
  // "The second Monday of the month" is a plan, not a look every Monday whether it is the second (27 Dec 2026: it told two wrong dates that way).
  const monthDay = Math.trunc(Number(args.monthDay)); const nth = Math.trunc(Number(args.weekOfMonth));
  const months = (Array.isArray(args.months) ? args.months : args.months === undefined ? [] : [args.months]).map(Number).filter((m) => m >= 1 && m <= 12);
  if (nth && weekdays.length === 1) return { kind: 'monthly', nth: nth < 0 || nth > 4 ? -1 : nth, weekday: weekdays[0], ...(months.length ? { months } : {}), ...until };
  if (monthDay) return { kind: 'monthly', day: monthDay < 0 ? -1 : Math.min(31, monthDay), ...(months.length ? { months } : {}), ...until };
  // "Every 24 hours" is every day.
  if (minutes && minutes < 1440) return { kind: 'minutes', every: Math.max(leastMinutes, minutes), from: hm(args.from) ?? '00:00', to: hm(args.to) ?? '23:59', ...(weekdays.length ? { weekdays } : {}), ...until };
  if (weekdays.length && weekdays.length < 7) return { kind: 'weekly', weekdays, ...until };
  if (Number(args.everyDays) >= 2) return { kind: 'interval_days', every: Math.trunc(Number(args.everyDays)), anchor: today, ...until };
  return until.until ? { kind: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], ...until } : null;
}
