import type { OrgSummary } from "@agenteschat/client";
import { CLOUD_SERVER, serverHost } from "@agenteschat/client/lib/server";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";

/** A personal workspace of yours (ADR 0159): you, by your face and your name. One shared with you is someone else's. */
export const isMine = (o: Pick<OrgSummary, "mode" | "role">) => isPersonal(o) && o.role === "owner";

/**
 * What a workspace is called where the phone lists or names it (pure): your personal one is you, by your name, while it
 * is your only one among `beside` (its server's); with more than one the same name on each would tell them apart by
 * nothing, so each keeps its own.
 */
export function workspaceLabel(
  o: Pick<OrgSummary, "mode" | "role" | "name">,
  beside: readonly Pick<OrgSummary, "mode" | "role">[],
  myName: string,
): string {
  return isMine(o) && myName && beside.filter(isMine).length <= 1 ? myName : o.name;
}

/** A server's workspaces in Workspaces (ADR 0154), or one of its accounts' (ADR 0183), each with its unread count. */
export interface ServerWorkspaces {
  /** The place these are read from and opened in: a server, or one of its accounts (ADR 0183). */
  place: string;
  /** Its server's address. */
  server: string;
  /** Whose account it is, when known. */
  email: string | null;
  /** Who that is there, as the place last said: a personal workspace of theirs is them (`meIn`). */
  person: { name: string; photo: string | null } | null;
  /** The phone is signed in to this server with more than one account: each group says whose it is. */
  several: boolean;
  /** Its header: "agentes.chat" for the Cloud, the address for any other. */
  host: string;
  /** The server the app is on now. */
  current: boolean;
  orgs: (OrgSummary & { unread: number })[];
  /** Another account of yours that answered with no workspace yet: its own line is the way to it. */
  none: boolean;
  /** It didn't answer and nothing is known of it. */
  failed: boolean;
  /** It didn't answer this time, but its workspaces are known: they stay in the list, faded. */
  quiet: boolean;
  /** It is being asked right now. */
  asking: boolean;
}

/**
 * Who you are in a group of workspaces (pure): on the place the app is on, `here`, the name the directory has now; on
 * another, the account you have there, whose name and photo may be others.
 */
export const meIn = (g: Pick<ServerWorkspaces, "current" | "person">, here: string): string =>
  g.current ? here : (g.person?.name ?? "");

/** The servers Workspaces lists (pure): the ones signed in to, in the order added, and the current one if it isn't yet. */
export const orderedServers = (signedIn: readonly string[], current: string): string[] =>
  signedIn.includes(current) ? [...signedIn] : [current, ...signedIn];

/** One server's group (pure): its workspaces with their unread counts (0 when the server didn't say). */
export function workspacesOf(input: {
  server: string;
  /** The server's own address when left out (its first account). */
  place?: string;
  email?: string | null;
  person?: { name: string; photo: string | null } | null;
  several?: boolean;
  current: boolean;
  orgs: readonly OrgSummary[];
  unread: readonly { orgId: string; unread: number }[];
  failed: boolean;
  asking?: boolean;
  /** It hasn't answered yet: with nothing known of it, that isn't the same as having none. */
  unknown?: boolean;
}): ServerWorkspaces {
  const counts = new Map(input.unread.map((u) => [u.orgId, u.unread]));
  return {
    place: input.place ?? input.server,
    server: input.server,
    email: input.email ?? null,
    person: input.person ?? null,
    several: input.several === true,
    host: input.server === CLOUD_SERVER ? "agentes.chat" : serverHost(input.server),
    current: input.current,
    orgs: input.orgs.map((o) => ({ ...o, unread: counts.get(o.id) ?? 0 })),
    none: input.several === true && !input.current && !input.failed && !input.unknown && input.orgs.length === 0,
    failed: input.failed && input.orgs.length === 0,
    quiet: input.failed && input.orgs.length > 0,
    asking: input.asking === true,
  };
}

/** What's unread outside the workspace open now (pure): Você's "Workspaces · N". */
export const unreadElsewhere = (groups: readonly ServerWorkspaces[], openOrgId: string | null): number =>
  groups.reduce((sum, g) => sum + g.orgs.reduce((n, o) => n + (g.current && o.id === openOrgId ? 0 : o.unread), 0), 0);
