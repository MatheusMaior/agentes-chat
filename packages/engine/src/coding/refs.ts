import { UUID } from "../authority";
import type { SessionApp } from "./source";

/** A session a message names: its id, and the title and app it had then, to show while the session itself is read. */
export interface CodingRef {
  id: string;
  title: string;
  app: SessionApp;
}

/** `meta.codingRefs` of a message: the session each `#handle` meant when it was written. */
export function codingRefsOf(meta: unknown): Record<string, CodingRef> {
  const refs = (meta as { codingRefs?: unknown } | null | undefined)?.codingRefs;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) return {};
  return Object.fromEntries(
    Object.entries(refs).filter(
      (e): e is [string, CodingRef] => /^[a-z0-9-]{2,32}$/.test(e[0]) && UUID.test(String(e[1]?.id)),
    ),
  );
}

/** Under a message that names sessions, for the agent that reads it: which, and how to look. */
export function codingRefsLine(meta: unknown): string {
  const refs = Object.entries(codingRefsOf(meta)).map(([handle, { id }]) => `#${handle} (session ${id})`);
  if (!refs.length) return "";
  return `\n(coding sessions named here, not channels: ${refs.join(", ")}. Read one with read_coding_session before you answer about it. What they ask of one goes to it with write_to_coding_session)`;
}
