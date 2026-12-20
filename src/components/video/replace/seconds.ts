import { getLanguage } from "@/lib/i18n";

/** A length in seconds as the user's language writes it: "12", "0,5". */
export const secondsText = (secs: number): string => secs.toLocaleString(getLanguage(), { maximumFractionDigits: secs < 10 ? 1 : 0 });
