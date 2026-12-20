/** A participant row of a call, as the server and the phone's own types both carry it. */
interface Participant {
  kind: string;
  id: string;
  state: string;
}

/** Ringing, joining or in: inviting them again would do nothing. */
const BUSY = new Set(["in", "ringing", "joining"]);

/**
 * Who "Invite" in a call offers (ADR 0298), on the web and the phone: the conversation's people, or everyone when I
 * may add people to it (`joins`: inviting adds them), and the agents, all but me and who is in the call or ringing.
 * The server checks it all again.
 */
export function callInvitees<P extends { userId: string }, A extends { id: string }>(input: {
  me: string;
  people: readonly P[];
  agents: readonly A[];
  /** The conversation's members (`{ type, id }`), or null while they load. */
  members: readonly { type: string; id: string }[] | null | undefined;
  /** I may add people to it: its creator or an admin (never a DM). */
  mayAdd: boolean;
  participants: readonly Participant[];
  /** Agents already in the call's media (before the call's row says so). */
  present?: ReadonlySet<string>;
}): { people: (P & { joins: boolean })[]; agents: A[] } {
  const busy = new Set(input.participants.filter((p) => BUSY.has(p.state)).map((p) => `${p.kind}:${p.id}`));
  const members = new Set((input.members ?? []).filter((m) => m.type === "person").map((m) => m.id));
  const people = input.people
    .filter((p) => p.userId !== input.me && !busy.has(`person:${p.userId}`))
    .filter((p) => members.has(p.userId) || input.mayAdd)
    .map((p) => ({ ...p, joins: !members.has(p.userId) }));
  const agents = input.agents.filter((a) => !busy.has(`agent:${a.id}`) && !input.present?.has(a.id));
  return { people, agents };
}
