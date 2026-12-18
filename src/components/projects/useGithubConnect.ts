import { useState } from "react";
import { connectGithub } from "@/lib/githubAuth";
import { useTranslations } from "@/lib/i18n";

/** Signing in to GitHub from a button: whether it waits for the browser, and what went wrong. */
export function useGithubConnect(): { waiting: boolean; error: string; connect: () => Promise<void> } {
  const t = useTranslations().github;
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const connect = async () => {
    setError("");
    setWaiting(true);
    // A second press starts over: the sign-in still open is called off, as on the Connectors page.
    const failed = await connectGithub(t.notConfigured).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    setWaiting(false);
    if (failed) setError(failed);
  };
  return { waiting, error, connect };
}
