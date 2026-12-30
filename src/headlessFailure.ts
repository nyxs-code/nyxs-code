import { invoke } from "@/lib/ipc";

/** A failed run's reason. Not everything thrown is an Error: a provider's error payload printed as
 *  "[object Object]" told nothing. */
export function describeFailure(err: unknown): string {
  // An API error whose payload the SDK couldn't read has "[object Object]" as its message; what
  // the provider said is in the response body.
  const body = (err as { responseBody?: unknown } | null)?.responseBody;
  const withBody = (message: string) =>
    typeof body === "string" && body && !message.includes(body) ? `${message} (${body.slice(0, 500)})` : message;
  if (err instanceof Error) return withBody(err.message);
  if (err && typeof err === "object") {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
    try {
      return JSON.stringify(err);
    } catch {
      // A cyclic object: fall through to its tag.
    }
  }
  return String(err);
}

/** Whether this is a run without a window, which then ends with `error`: anything that fails outside
 *  its turn (the settings, the start of the page) left it running for good, with nobody to see it. */
export async function endFailedHeadless(error: unknown): Promise<boolean> {
  const args = await invoke<{ format?: string } | null>("nyxs_headless_args").catch(() => null);
  if (!args) return false;
  const message = describeFailure(error);
  const write = (text: string, stderr: boolean) => invoke("nyxs_headless_write", { text, stderr }).catch(() => undefined);
  if (args.format === "json") await write(`${JSON.stringify({ type: "error", message })}\n`, false);
  else await write(`nyxs: ${message}\n`, true);
  await invoke("nyxs_headless_exit", { code: 1 });
  return true;
}
