// Apart from `session.ts`: sending a message needs only this, and the web app loads whatever sending needs as it opens.
import { CHANNEL_REF, channelRefNames } from "@agenteschat/tokens/channel-refs";
import type { SessionApp } from "./coding";
import type { OwnCodingSession } from "./session";

/** The sessions the `#` menu showed, by handle: a message names one by it, and the server needs to know which it was. */
const offered = new Map<string, OwnCodingSession>();
/** The handle each session was shown under: the same one for as long as the app is open. */
const handles = new Map<string, string>();

/** The sessions with a handle of their own each: two of one title are told apart by a number. */
export function offerCodingSessions(orgId: string, sessions: readonly OwnCodingSession[]): OwnCodingSession[] {
  return sessions.map((s) => {
    const key = `${orgId}:${s.connectionId}:${s.id}`;
    let handle = handles.get(key);
    if (!handle) {
      handle = s.handle;
      for (let n = 2; offered.has(`${orgId}:${handle}`); n++) handle = `${s.handle.slice(0, 28)}-${n}`;
      handles.set(key, handle);
    }
    const own = { ...s, handle };
    offered.set(`${orgId}:${handle}`, own);
    return own;
  });
}

export interface CodingPick {
  handle: string;
  connectionId: string;
  sessionId: string;
  title: string;
  app: SessionApp;
}

/** The sessions a text being sent names. They wait on the message's own copy (`meta.codingPicks`), so one sent
 * later, from the outbox, still says which they were. */
export function codingPicks(orgId: string, body: string): CodingPick[] {
  if (offered.size === 0) return [];
  const names = new Set(Array.from(body.matchAll(CHANNEL_REF), (m) => channelRefNames(m[2] ?? "")).flat());
  return [...names]
    .flatMap((handle) => offered.get(`${orgId}:${handle}`) ?? [])
    .slice(0, 5)
    .map(({ handle, connectionId, id, title, app }) => ({ handle, connectionId, sessionId: id, title, app }));
}

export function codingPicksOf(meta: Record<string, unknown> | null | undefined): CodingPick[] {
  return Array.isArray(meta?.codingPicks) ? (meta.codingPicks as CodingPick[]) : [];
}
