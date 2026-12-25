import { GOOGLE_TOKEN_URL } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, ne, or, schema, sql } from "@agenteschat/db";
import { claimOAuthState, OAUTH_STATE_TTL_MS, oauthRedirectUri } from "../connectors/connections";
import { oauthReturnTo } from "../connectors/oauth-return";
import { randomToken, sha256 } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { queueLinkedEmail } from "../git/github-link";
import { getMembership } from "../organizations";
import type { CallsEngine } from "./bridge";
import { callFor } from "./calls";
import { watchForPerson } from "./meeting-google";
import { mayAsk } from "./meeting-people";
import { unproveInMeetings } from "./meeting-proof";

const { accounts, agents, callMeetings, oauthStates, organizationMembers, users } = schema;

/** `oauth_states.connector` of a Google account being connected for meetings: no connector is made of it. */
export const MEETING_GOOGLE_STATE = "meeting-google";
/** Put off this many times, connecting one is offered only in the settings. */
const SKIPS = 2;
/** How long the card a Google Meet left may offer it. */
const AFTER_MS = 7 * 24 * 3600_000;

/** An outside meeting, by its call. */
type MeetingAt = { orgId: string; callId: string };

/** Connecting a Google account for meetings (ADR 0298): only with the server's Google sign-in and Google Meet's answers. */
export interface MeetingGoogleDeps {
  db: Database;
  calls: CallsEngine;
  /** The server's own Google sign-in app. */
  client: { id: string; secret: string };
  publicUrl: string;
  /** Whether this server sends email: the "linked" one goes only then. */
  emails: boolean;
  http?: typeof fetch;
}

/** How a person is known in a Google Meet. `offer`: nothing tells who they are there, and they may still be asked. */
export async function meetingGoogle(db: Database, userId: string) {
  const [row] = await db
    .select({
      email: users.meetingGoogleEmail,
      skips: users.meetingGoogleSkips,
      google: accounts.id,
    })
    .from(users)
    .leftJoin(accounts, and(eq(accounts.userId, users.id), eq(accounts.providerId, "google")))
    .where(eq(users.id, userId))
    .limit(1);
  const { email = null, skips = 0 } = row ?? {};
  const signsIn = Boolean(row?.google);
  return { email, signsIn, offer: !signsIn && email === null && skips < SKIPS };
}

/**
 * Which card of a Google Meet offers it to this person, who reads its conversation. While Lodi is on it: its own, to who
 * sent the link. For a week after: the one it left (its recap, else its own), when somebody nobody recognised was
 * refused something there, which may have been them, as they may ask the agent. Why not is never told apart.
 */
export async function meetingGoogleOffer(
  deps: Pick<CallsEngine, "db" | "now">,
  userId: string,
  { orgId, callId }: MeetingAt,
): Promise<"meeting" | "recap" | null> {
  const { db } = deps;
  const [row] = await db
    .select({ meeting: callMeetings, agent: agents })
    .from(callMeetings)
    .innerJoin(agents, eq(agents.id, callMeetings.agentId))
    .where(and(eq(callMeetings.orgId, orgId), eq(callMeetings.callId, callId), eq(callMeetings.platform, "meet")));
  if (!row) return null;
  const { people, state, byUserId, endedAt } = row.meeting;
  if (people?.closed?.includes(userId)) return null;
  const reads = await callFor(deps, userId, orgId, callId).catch((error) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!reads || !(await meetingGoogle(db, userId)).offer) return null;
  if (state !== "ended") return byUserId === userId ? "meeting" : null;
  // Somebody refused and recognised since was the one who asked.
  const refused = people?.asked || people?.items.some((p) => p.told === "asked" && !p.userId);
  const recent = Number(endedAt) > (deps.now?.() ?? new Date()).getTime() - AFTER_MS;
  // The call ends a little after its meeting, and only then has its recap.
  if (!refused || !recent || reads.call.state !== "ended" || !(await mayAsk(db, orgId, row.agent, userId))) return null;
  return reads.call.recapMessageId ? "recap" : "meeting";
}

/** Not now. `at`: the meeting whose offer it was, closed for them on every device and counted once. */
export async function skipMeetingGoogle(db: Database, userId: string, at?: MeetingAt): Promise<void> {
  if (at) {
    await callFor({ db }, userId, at.orgId, at.callId);
    const theirs = and(eq(callMeetings.orgId, at.orgId), eq(callMeetings.callId, at.callId));
    const counted = await db.transaction(async (tx) => {
      const [row] = await tx.select({ people: callMeetings.people }).from(callMeetings).where(theirs).for("update");
      if (!row) return false;
      // Closed before the meeting's page said who is there, too.
      const { closed = [], ...people } = row.people ?? { items: [] };
      if (closed.includes(userId)) return true;
      await tx
        .update(callMeetings)
        .set({ people: { ...people, closed: [...closed, userId] } })
        .where(theirs);
      return false;
    });
    if (counted) return;
  }
  await db
    .update(users)
    .set({ meetingGoogleSkips: sql`least(${users.meetingGoogleSkips} + 1, ${SKIPS})` })
    .where(eq(users.id, userId));
}

/** Google's page where the person chooses the account. The state is theirs alone, for one use, as a connector's. */
export async function startMeetingGoogle(
  deps: MeetingGoogleDeps,
  userId: string,
  input: { orgId: string; returnTo?: string | undefined },
): Promise<{ authorizeUrl: string }> {
  if (!(await getMembership(deps.db, userId, input.orgId))) throw new ForbiddenError("Not a member of this workspace");
  const state = randomToken(32);
  await deps.db.insert(oauthStates).values({
    orgId: input.orgId,
    connector: MEETING_GOOGLE_STATE,
    userId,
    stateHash: sha256(state),
    returnTo: oauthReturnTo(input.returnTo),
    expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: deps.client.id,
    redirect_uri: oauthRedirectUri(deps.publicUrl),
    response_type: "code",
    scope: "openid email",
    prompt: "select_account",
    state,
    nonce: nonceOf(state),
  }).toString();
  return { authorizeUrl: url.toString() };
}

/** Ties Google's answer to this one state: a code of another sign-in is worth nothing here. */
const nonceOf = (state: string) => sha256(`nonce:${state}`);

/**
 * The account they chose is theirs in meetings from here on, in every workspace of theirs: never a way to sign in, and
 * nothing of Google's is kept but its id and address. Refused when it is somebody's they share a workspace with.
 */
export async function finishMeetingGoogle(
  deps: MeetingGoogleDeps,
  user: { id: string },
  input: { state: string; code: string },
): Promise<{ returnTo: string }> {
  const { db } = deps;
  const { returnTo } = await claimOAuthState({ db }, user, input.state);
  const google = await googleAccount(deps, input);
  const linked = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`meeting-google:${google.id}`}))`);
    const mine = tx
      .select({ id: organizationMembers.orgId })
      .from(organizationMembers)
      .where(eq(organizationMembers.userId, user.id));
    const [taken] = await tx
      .select({ id: users.id })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .leftJoin(accounts, and(eq(accounts.userId, users.id), eq(accounts.providerId, "google")))
      .where(
        and(
          inArray(organizationMembers.orgId, mine),
          ne(users.id, user.id),
          or(eq(users.meetingGoogleId, google.id), eq(accounts.accountId, google.id)),
        ),
      )
      .limit(1);
    if (taken) throw new ConflictError("That Google account belongs to somebody else here", "meeting_google.taken");
    const [before] = await tx.select({ id: users.meetingGoogleId }).from(users).where(eq(users.id, user.id));
    if (before?.id === google.id) return false;
    await tx
      .update(users)
      .set({ meetingGoogleId: google.id, meetingGoogleEmail: google.email })
      .where(eq(users.id, user.id));
    if (before?.id) await unproveInMeetings(tx, user.id);
    if (deps.emails)
      await queueLinkedEmail(tx, deps.publicUrl, "google", {
        userId: user.id,
        accountId: google.id,
        previous: null,
        login: google.email,
      });
    return true;
  });
  if (linked) void watchForPerson(deps.calls, user.id).catch(() => {});
  return { returnTo };
}

/** Whose code this is. The token comes straight from Google over TLS, which stands for its signature (OpenID §3.1.3.7). */
async function googleAccount(deps: MeetingGoogleDeps, { state, code }: { state: string; code: string }) {
  const res = await (deps.http ?? fetch)(GOOGLE_TOKEN_URL, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: deps.client.id,
      client_secret: deps.client.secret,
      redirect_uri: oauthRedirectUri(deps.publicUrl),
    }),
  });
  const { id_token } = (await res.json().catch(() => ({}))) as { id_token?: unknown };
  const claims = res.ok && typeof id_token === "string" ? claimsOf(id_token) : null;
  if (
    !claims ||
    !["https://accounts.google.com", "accounts.google.com"].includes(String(claims.iss)) ||
    claims.aud !== deps.client.id ||
    claims.nonce !== nonceOf(state) ||
    !(Number(claims.exp) * 1000 > Date.now()) ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    typeof claims.email !== "string"
  )
    throw new ValidationError(`Google didn't say whose account it is (${res.status})`);
  return { id: claims.sub, email: claims.email };
}

function claimsOf(token: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString());
  } catch {
    return null;
  }
}
