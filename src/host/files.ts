// Bytes and base64: what crosses the channel and reaches the disk is text.
import type { HostIO } from "./protocol";

const PIECE = 4 * 1024 * 1024;

export function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

export function base64Of(bytes: Uint8Array): string {
  const out: string[] = [];
  // A multiple of 3, so the pieces join into one.
  for (let at = 0; at < bytes.length; at += 0x6000) out.push(btoa(String.fromCharCode(...bytes.subarray(at, at + 0x6000))));
  return out.join("");
}

/** A kept file as text, or null when it isn't here. */
export async function readText(io: HostIO, session: string, id: string): Promise<string | null> {
  const pieces: Uint8Array[] = [];
  let offset = 0;
  for (;;) {
    const piece = await io.readFile(session, id, offset, PIECE);
    if (!piece) return null;
    const bytes = bytesOf(piece.data);
    pieces.push(bytes);
    offset += bytes.length;
    if (!bytes.length || offset >= piece.size) break;
  }
  const whole = new Uint8Array(offset);
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return new TextDecoder().decode(whole);
}
