/** Date helpers. Every business date in this app is an IST calendar date ("YYYY-MM-DD"). */
const IST_OFFSET_MS = 5.5 * 3600_000;
const DAY_MS = 86_400_000;

export const istDate = (now: Date = new Date()): string =>
  new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export const istHour = (now: Date = new Date()): number =>
  new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(date + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10);

export const dayDiff = (from: string, to: string): number =>
  Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);

/** 0 = Sunday ... 6 = Saturday */
export const weekday = (date: string): number => new Date(date + 'T00:00:00Z').getUTCDay();

export const isSunday = (date: string): boolean => weekday(date) === 0;

/** True when proactive messages (openers, reminders) must wait until morning. */
export function inQuietHours(now: Date, startHour: number, endHour: number): boolean {
  const h = istHour(now);
  return startHour > endHour ? h >= startHour || h < endHour : h >= startHour && h < endHour;
}
