import { createContext } from "react";
import type { CloudFile } from "@/lib/cloud/sessionEvents";

/** Reads a file of the conversation on screen from the server, when its replies were written in
 *  another computer. Null for one of this PC: its pictures are files here. */
export const ReplyFilesReader = createContext<((fid: string) => Promise<Blob>) | null>(null);

/** What became of the pictures the reply being drawn shows, by the path it names them with. */
export const ReplyFiles = createContext<Record<string, CloudFile> | undefined>(undefined);
