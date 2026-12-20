import type { Translations } from "@/locales/types";

/** What a program said about its failure goes after the sentence, whatever the language. */
const withDetail = (text: string, detail: string | undefined) => (!detail ? text : /[.。।]$/.test(text) ? `${text} (${detail})` : `${text}: ${detail}`);

/**
 * An error the UI shows from the locales (`pluginErrors[key]`, its `{param}`s filled in), while
 * `message` stays the English text the agent and the logs read. `localizedError` picks it up.
 * What decides by the error reads `key`, never the text. `detail`: what a program said, as it is.
 */
export class LocalizedError extends Error {
  readonly key: keyof Translations["pluginErrors"];
  readonly params: Record<string, string>;
  readonly detail?: string;

  constructor(
    key: keyof Translations["pluginErrors"],
    params: Record<string, string>,
    message: string,
    options?: ErrorOptions & { detail?: string },
  ) {
    super(withDetail(message, options?.detail), options);
    this.key = key;
    this.params = params;
    this.detail = options?.detail || undefined;
  }

  /** The text in the language of `t`, or the English message when it has no template. */
  text(t: Pick<Translations, "pluginErrors">): string {
    const template = t.pluginErrors[this.key];
    if (!template) return this.message;
    return withDetail(template.replace(/\{(\w+)\}/g, (whole, name: string) => this.params[name] ?? whole), this.detail);
  }
}
