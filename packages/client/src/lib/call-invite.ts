import { callIdentity } from "./call-card";
import type { CallSeatState } from "./call-seat";

/** What the list says of who has a seat already, being called too: inviting them again would do nothing. */
export const INVITE_BUSY_KEY = {
  calling: "call.ringing",
  connecting: "call.connecting",
  back: "call.inviteIn",
  in: "call.inviteIn",
} as const satisfies Record<CallSeatState, string>;

/**
 * Who "Invite" in a call offers (ADR 0298), on the web and the phone: the conversation's people, or everyone when I
 * may add people to it (`joins`: inviting adds them), and the agents, all but me and who is in the call or ringing. A
 * direct conversation adds nobody: anyone else of the workspace comes to its call alone (`guest`), after its people.
 * Those are `here`, for the list to say why they can't be picked rather than leave someone out in silence. The server
 * checks it all again.
 */
export function callInvitees<P extends { userId: string }, A extends { id: string }>(input: {
  me: string;
  people: readonly P[];
  agents: readonly A[];
  /** The conversation's members (`{ type, id }`), or null while they load. */
  members: readonly { type: string; id: string }[] | null | undefined;
  /** I may add people to it: its creator or an admin (never a DM). */
  mayAdd: boolean;
  /** It is a direct conversation's call. */
  dm: boolean;
  /** This server takes guests in a direct call (`CallsAvailability.guests`). */
  guests: boolean;
  /** Everyone's seat in the call (`callSeats`). */
  seats: ReadonlyMap<string, CallSeatState>;
}): {
  people: (P & { joins: boolean; guest: boolean })[];
  agents: A[];
  here: { people: (P & { busy: CallSeatState })[]; agents: (A & { busy: CallSeatState })[] };
} {
  const personBusy = (id: string) => input.seats.get(callIdentity("person", id));
  const agentBusy = (id: string) => input.seats.get(callIdentity("agent", id));
  const members = new Set((input.members ?? []).filter((m) => m.type === "person").map((m) => m.id));
  const guests = input.dm && input.guests && input.members != null;
  const others = input.people.filter((p) => p.userId !== input.me && !personBusy(p.userId));
  const outside = others.filter((p) => !members.has(p.userId));
  const people = [
    ...others.filter((p) => members.has(p.userId)).map((p) => ({ ...p, joins: false, guest: false })),
    ...(guests || input.mayAdd ? outside.map((p) => ({ ...p, joins: !guests, guest: guests })) : []),
  ];
  const agents = input.agents.filter((a) => !agentBusy(a.id));
  const here = <T>(list: readonly T[], of: (one: T) => CallSeatState | undefined) =>
    list.flatMap((one) => {
      const state = of(one);
      return state ? [{ ...one, busy: state }] : [];
    });
  return {
    people,
    agents,
    here: {
      people: here(input.people, (p) => (p.userId === input.me ? undefined : personBusy(p.userId))),
      agents: here(input.agents, (a) => agentBusy(a.id)),
    },
  };
}
