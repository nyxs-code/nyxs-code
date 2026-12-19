import type { Translations } from "@/lib/i18n";
import { CloudError } from "@/lib/cloud/cloudApi";

type CloudTexts = Translations["cloud"];

const STOPS: Record<string, string> = { ja: "。", hi: "।" };

/** One phrase as it is; several, each as a sentence. */
export function sentences(locale: string, parts: string[]): string {
  if (parts.length < 2) return parts.join("");
  const stop = STOPS[locale.slice(0, 2)] ?? ".";
  return parts.map((p) => p + stop).join(stop === "。" ? "" : " ");
}

/** Sentences that already have their full stop, one after another. */
export const joined = (locale: string, parts: string[]): string => parts.join(locale.startsWith("ja") ? "" : " ");

/** "A, B and C", or with "or". */
export const listOf = (locale: string, names: string[], type: "conjunction" | "disjunction" = "conjunction"): string =>
  new Intl.ListFormat(locale, { type }).format(names);

/** The time something has left, in the language's words: "10 minutes", and in the last one "42 seconds". */
export function timeLeft(locale: string, seconds: number): string {
  const [unit, n] = seconds < 60 ? ["second", Math.max(1, Math.ceil(seconds))] : ["minute", Math.round(seconds / 60)];
  return new Intl.NumberFormat(locale, { style: "unit", unit: unit as string, unitDisplay: "long" }).format(n as number);
}

/** "18 Dec 2027", in the language's way. */
export const longDate = (locale: string, at: number): string => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(at);

/** An email with most of its name hidden: `y•••••@example.com`. */
export function maskedEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 1 ? email : `${email[0]}•••••${email.slice(at)}`;
}

/** What went wrong with the cloud, in the user's words. */
export function cloudErrorText(c: CloudTexts, e: unknown): string {
  switch (e instanceof CloudError ? e.code : undefined) {
    case "wrong_code":
      return c.codeWrong;
    case "code_expired":
      return c.codeExpired;
    case "too_many_requests":
      return c.codeTooMany;
    case "mail_failed":
      return c.mailFailed;
    case "mail_quota":
      return c.mailQuota;
    case "mail_disabled":
      return c.mailDisabled;
    case "too_many_devices":
      return c.tooManyDevices;
    case "device_not_approved":
      return c.approveFirst;
    default:
      return c.failed.replace("{error}", e instanceof Error ? e.message : String(e));
  }
}
