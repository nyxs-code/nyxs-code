import { CloudError } from "@/lib/cloud/cloudApi";
import type { SseFrame } from "@/lib/cloud/sse";
import type { ArtifactType } from "../../types";
import type { SharingApi, RawIncomingInvite } from "../api";
import type { RemoteSummary, ShareLock, ShareRole, ShareUser } from "../types";

// An in-memory server with the spec's rules for versions (409 with the current content), roles and
// streams, for the sharing tests. No network.

export const ME: ShareUser = { id: 7, email: "me@x.dev", name: "Me" };
export const ANA: ShareUser = { id: 9, email: "ana@x.dev", name: "Ana" };

interface Stored {
  id: string;
  name: string;
  kind: ArtifactType;
  owner: ShareUser;
  role: ShareRole;
  rev: number;
  parts: Map<string, { version: number; content: string }>;
  locks: ShareLock[];
  members: { userId: number; email: string; name?: string; role: ShareRole }[];
  deletedAt: string | null;
}

export class FakeServer {
  artifacts = new Map<string, Stored>();
  invites: RawIncomingInvite[] = [];
  calls: { name: string; args: unknown[] }[] = [];
  streams = new Map<string, (frames: SseFrame[]) => void>();
  /** Runs before a PUT is applied: a test writes someone else's change there. */
  beforePut: ((id: string, part: string) => void) | null = null;
  private seq = 0;

  add(input: { id?: string; name?: string; kind?: ArtifactType; owner?: ShareUser; role?: ShareRole; parts?: Record<string, string>; locks?: ShareLock[] }): Stored {
    const id = input.id ?? `00000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    const s: Stored = {
      id,
      name: input.name ?? "Plan",
      kind: input.kind ?? "document",
      owner: input.owner ?? ME,
      role: input.role ?? "owner",
      rev: 1,
      parts: new Map(Object.entries(input.parts ?? {}).map(([k, v]) => [k, { version: 1, content: v }])),
      locks: input.locks ?? [],
      members: [],
      deletedAt: null,
    };
    this.artifacts.set(id, s);
    return s;
  }

  /** Someone else writes a part (and the stream says so). */
  write(id: string, part: string, content: string, by = ANA): number {
    const s = this.must(id);
    const p = s.parts.get(part);
    const version = (p?.version ?? 0) + 1;
    s.parts.set(part, { version, content });
    s.rev++;
    this.push(id, "part", { part, version, by: { id: by.id, name: by.name } });
    return version;
  }

  push(id: string, event: string, data: unknown): void {
    this.streams.get(id)?.([{ event, data: JSON.stringify(data) }]);
  }

  summary(s: Stored): RemoteSummary {
    return { id: s.id, name: s.name, kind: s.kind, role: s.role, owner: s.owner, members: s.members.length + 1, rev: s.rev, createdAt: "2026-12-20T10:00:00Z", updatedAt: "2026-12-20T10:00:00Z", deletedAt: s.deletedAt };
  }

  named(name: string) {
    return this.calls.filter((c) => c.name === name);
  }

  private must(id: string): Stored {
    const s = this.artifacts.get(id);
    if (!s) throw new CloudError("not_found", 404, "not_found");
    return s;
  }

  private log(name: string, ...args: unknown[]) {
    this.calls.push({ name, args });
  }

  api(): SharingApi {
    const ok = async () => ({ ok: true });
    return {
      create: async (input) => {
        this.log("create", input);
        const s = this.add({ name: input.name, kind: input.kind, parts: Object.fromEntries(input.parts.map((p) => [p.part, p.content])) });
        return { artifact: this.summary(s) };
      },
      list: async () => {
        this.log("list");
        return { artifacts: [...this.artifacts.values()].map((s) => this.summary(s)) };
      },
      get: async (id) => {
        this.log("get", id);
        const s = this.must(id);
        return {
          artifact: this.summary(s),
          members: s.members,
          invites: [],
          locks: s.locks,
          parts: [...s.parts].map(([part, p]) => ({ part, version: p.version })),
        };
      },
      content: async (id) => {
        this.log("content", id);
        return { parts: [...this.must(id).parts].map(([part, p]) => ({ part, ...p })) };
      },
      part: async (id, part) => {
        this.log("part", id, part);
        const p = this.must(id).parts.get(part);
        if (!p) throw new CloudError("not_found", 404, "not_found");
        return { part, ...p };
      },
      putPart: async (id, part, baseVersion, content) => {
        this.log("putPart", id, part, baseVersion, content);
        this.beforePut?.(id, part);
        const s = this.must(id);
        if (s.role === "viewer") throw new CloudError("read_only", 403, "read_only");
        const cur = s.parts.get(part);
        if ((cur?.version ?? 0) !== baseVersion) throw new CloudError("conflict", 409, "conflict", { error: "conflict", version: cur?.version ?? 0, content: cur?.content ?? "" });
        const version = baseVersion + 1;
        s.parts.set(part, { version, content });
        s.rev++;
        return { version };
      },
      deletePart: async (id, part) => (this.log("deletePart", id, part), ok()),
      rename: async (id, name) => {
        this.log("rename", id, name);
        this.must(id).name = name;
        return ok();
      },
      remove: async (id) => {
        this.log("remove", id);
        this.artifacts.delete(id);
        return ok();
      },
      leave: async (id) => {
        this.log("leave", id);
        this.artifacts.delete(id);
        return ok();
      },
      setRole: async (...a) => (this.log("setRole", ...a), ok()),
      removeMember: async (...a) => (this.log("removeMember", ...a), ok()),
      invite: async (id, input) => {
        this.log("invite", id, input);
        return { invites: [], mailed: true };
      },
      resendInvite: async (...a) => (this.log("resendInvite", ...a), ok()),
      revokeInvite: async (...a) => (this.log("revokeInvite", ...a), ok()),
      incoming: async () => ({ invites: this.invites }),
      preview: async (inviteId) => {
        this.log("preview", inviteId);
        return { kind: "document", parts: [], locks: [] };
      },
      accept: async (inviteId) => {
        this.log("accept", inviteId);
        const inv = this.invites.find((i) => i.id === inviteId);
        if (!inv) throw new CloudError("invite_gone", 410, "invite_gone");
        this.invites = this.invites.filter((i) => i !== inv);
        const s = this.must(inv.artifact.id);
        s.role = inv.role;
        return { artifact: this.summary(s) };
      },
      decline: async (inviteId) => (this.log("decline", inviteId), ok()),
      setLock: async (id, lock) => {
        this.log("setLock", id, lock);
        const s = this.must(id);
        s.locks = [...s.locks.filter((l) => l.target !== lock.target), lock];
        return ok();
      },
      removeLock: async (id, target) => {
        this.log("removeLock", id, target);
        const s = this.must(id);
        s.locks = s.locks.filter((l) => l.target !== target);
        return ok();
      },
      presence: async (id, input) => (this.log("presence", id, input), ok()),
      stream: (path, onFrames, signal) => {
        this.log("stream", path);
        const id = decodeURIComponent(path.split("/")[1] ?? "");
        this.streams.set(path === "/stream" ? "#account" : id, onFrames);
        return new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      },
    };
  }
}
