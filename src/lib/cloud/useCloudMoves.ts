import { useEffect, useRef } from "react";
import type { Chat } from "@/lib/chatStore";
import type { SessionSummary } from "@/lib/sessionStorage";
import { useStableHandlers } from "@/lib/stableProps";
import { bringHere, continueInCloud, holdTurns, startMoves, type MovesEnv } from "./cloudMoves";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The sessions that pass from this PC to the cloud and back, while the app is open. */
export function useCloudMoves({ ready, read, sessions, archived, chats, setChats }: {
  /** The sessions of the last time are in. */
  ready: boolean;
  read: () => MovesEnv;
  sessions: SessionSummary[];
  archived: SessionSummary[];
  chats: Chat[];
  setChats: MovesEnv["actions"]["setChats"];
}) {
  "use no memo"; // Called from App, which isn't compiled either.
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  useEffect(() => {
    if (!isTauri) return;
    if (ready) startMoves(() => latest.current());
    else holdTurns();
  }, [ready]);
  // A copy in memory from before its session left (Nyxs closed at that moment, or it left from
  // another PC that shares the folder) learns it from the disk.
  useEffect(() => {
    const gone = new Map([...sessions, ...archived].flatMap((s) => (s.cloudLink?.to ? [[s.id, s.cloudLink] as const] : [])));
    if (!gone.size || !chats.some((c) => gone.has(c.id) && !c.cloudLink?.to)) return;
    setChats((prev) => prev.map((c) => (gone.has(c.id) && !c.cloudLink?.to ? { ...c, cloudLink: gone.get(c.id) } : c)));
  }, [sessions, archived, chats, setChats]);
  return useStableHandlers({
    cross: (id: string, to: "cloud" | "here") => void (to === "cloud" ? continueInCloud(id) : bringHere(id)),
  }).cross;
}
