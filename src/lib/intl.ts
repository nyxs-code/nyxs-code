/**
 * The system's formatters, each made once. Making one costs a hundred times what using it does, and a
 * chat asked for a new one per message and per number: a tenth of a second of the start on a slow PC
 * (dashboard #119).
 */
const made = new Map<string, unknown>();

function once<T>(kind: string, locale: string | undefined, options: object | undefined, make: () => T): T {
  const key = `${kind}|${locale ?? ""}|${options ? JSON.stringify(options) : ""}`;
  let one = made.get(key) as T | undefined;
  if (!one) made.set(key, (one = make()));
  return one;
}

/** One for each offset from UTC: it keeps the time zone it was made in, and a laptop travels. */
export const dateFormat = (locale?: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat =>
  once(`date${new Date().getTimezoneOffset()}`, locale, options, () => new Intl.DateTimeFormat(locale, options));

export const numberFormat = (locale?: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat =>
  once("number", locale, options, () => new Intl.NumberFormat(locale, options));

export const relativeTimeFormat = (locale?: string, options?: Intl.RelativeTimeFormatOptions): Intl.RelativeTimeFormat =>
  once("relative", locale, options, () => new Intl.RelativeTimeFormat(locale, options));
