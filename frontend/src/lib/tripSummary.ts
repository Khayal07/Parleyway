import type { Translation } from "../i18n";
import type { Trip } from "../types";

/** "6 Jan" in the interface language. With our own month names: Chrome has none for Azerbaijani and
 * would write "M12 6". */
export function shortDate(iso: string, t: Translation): string {
  const [, month, day] = iso.split("-").map(Number);
  return `${day} ${t.months[month - 1]}`;
}

/** "6 to 8 Jan", "30 Jan to 2 Feb", or only "6 Jan" for one day. */
export function tripDates({ start_date, end_date }: Pick<Trip, "start_date" | "end_date">, t: Translation): string {
  if (start_date === end_date) return shortDate(start_date, t);
  const sameMonth = start_date.slice(0, 7) === end_date.slice(0, 7);
  const from = sameMonth ? String(Number(start_date.slice(8))) : shortDate(start_date, t);
  return t.fromTo.replace("{from}", from).replace("{to}", shortDate(end_date, t));
}

/** Whole days between today and a date where the user is; negative when it has passed. */
export function daysUntil(iso: string, now = new Date()): number {
  const [year, month, day] = iso.split("-").map(Number);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.UTC(year, month - 1, day) - today) / 86_400_000);
}
