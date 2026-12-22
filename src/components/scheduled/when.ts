import { getLanguage } from "@/lib/i18n";

/** "Tue, Dec 22, 9:00 AM", in the app's language. */
export function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString(getLanguage(), { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
