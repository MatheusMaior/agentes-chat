import type { PubSub, RateLimiter } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { recordAudit } from "./audit";
import { inviteLinkToken, safeEqual, sha256 } from "./crypto";
import {
  emailCrew,
  emailLocale,
  emailsByLocale,
  invitationMailLink,
  modeStamp,
  queueEmail,
  queueInvitationEmail,
} from "./email";
import {
  CODE_EMAILS,
  CODE_LIMITS,
  CODE_RESEND_SECONDS,
  CODE_TRIES,
  CODE_TTL_MS,
  codeLimit,
  codeRefusal,
  codeVerdict,
  codeWait,
  codeWaitMs,
  lockCodeOrBusy,
  newCode,
} from "./email-codes";
import { ConflictError, ForbiddenError, NotFoundError, TooManyError, ValidationError } from "./errors";
import { adminIds } from "./gateway";
import {
  forgetStarted,
  invitableAgentIds,
  invitableChannelIds,
  inviteLinkFull,
  joinChannels,
  linkExpiry,
  linkMaxUses,
  neverExpires,
  startWith,
  stillInvitableAgentIds,
  stillInvitableChannelIds,
} from "./invite-choices";
import { assertMemberRoom } from "./limits";
import { mailboxOf, oneLine } from "./mail/text";
import { notify, resolveNotifications } from "./notifications";
import { recordOperatorEvent, recordSignUp } from "./operator-events";
import { orgExists } from "./operator-paging";
import {
  announceMembers,
  assertInviting,
  can,
  findInviteLink,
  getMembership,
  INVITE_LINK_TTL_DAYS,
  inviteLink,
  inviteLinkOpen,
  joinOrganization,
  lockOrgMembers,
  type Membership,
  onUserCreated,
  removeOutsideMember,
  requirePermission,
  sendInvitation,
  spentClaimHash,
} from "./organizations";
import { enqueue } from "./outbox";
import { firstIn, productEvent } from "./product-events";
import { givableRoleIds } from "./roles";
import { accountClosed, accountInUse, closedOrg } from "./standing";

const {
  accounts,
  organizationInvitations,
  organizationInviteLinks,
  organizationJoinRequests: requests,
  organizationJoinCodes: codes,
  organizationJoinCodeEvents: codeEvents,
  organizationMembers,
  organizations,
  notifications,
  outbox,
  users,
} = schema;

/** Requests nobody answers close after this (ADR 0068). */
export const JOIN_REQUEST_TTL_DAYS = 14;
/** At most this many asks through a link wait in one workspace; the next ask is refused (`join.full`). */
export const MAX_PENDING_JOIN_REQUESTS = 50;
/** At most this many outside collaborators' requests (ADR 0191) wait in one workspace, apart from the asks. */
export const MAX_PENDING_OUTSIDE_REQUESTS = 50;
/**
 * Members' suggestions waiting in one workspace (ADR 0090), counted apart from the asks so neither crowds out the
 * other; the next is refused (`join.full`).
 */
export const MAX_PENDING_SUGGESTIONS = 20;
/** One member's suggestions waiting at once (ADR 0090); the next is refused as a full workspace (`join.full`). */
export const MAX_SUGGESTIONS_PER_MEMBER = 5;
/** Answered or expired requests are deleted after this; a denial blocks asking again through a link until then. */
export const JOIN_REQUEST_KEEP_DAYS = 90;
/** What a person types: mirrored in packages/client/src/lib/join-requests.ts for the apps' fields. */
export const JOIN_NAME_MAX = 80;
export const JOIN_NOTE_MAX = 200;
export const JOIN_REASON_MAX = 300;
/** Who an outside collaborator works for (ADR 0191), shown beside their name. */
export const OUTSIDE_OF_MAX = 80;

/** The outbox job that files a request whose address isn't proven (`fileJoinRequest`). */
export const FILE_JOIN_REQUEST_JOB = "join_request.file";

/** A code typed right proves the address this long, to ask with it (the code's own rules: `email-codes.ts`). */
const JOIN_CODE_VERIFIED_MS = 30 * 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/**
 * Codes one sender (`JoinCodeInput.from`) may ask for one mailbox in a day, across workspaces. Counted per sender,
 * never per mailbox alone or for the whole server: a count everyone shares is one a stranger can use up, and then
 * the mailbox's owner gets no code on any link.
 */
const CODES_PER_SENDER = { limit: 20, windowMs: DAY_MS };
/** New requests through one link an hour (ADR 0068): enough for a team arriving, not for a flood. */
const REQUESTS_PER_LINK = { limit: 20, windowMs: HOUR_MS };
const group = (orgId: string) => `join_requests:${orgId}`;
const closedLink = () => new NotFoundError("This link no longer works", "join.link_closed");
/** A link that took all the people it may (ADR 0184): the same for every address. */
const fullLink = () => new ConflictError("This link already took all the people it may", "join.link_full");
/** Approving through that link: the approver's way out is a bigger maximum, unlike the asker's. */
const fullLinkApproval = () =>
  new ConflictError(
    "This request's link already took all the people it may. Raise its maximum to approve.",
    "join.link_full_approval",
  );
const fullError = () => new ConflictError("This workspace has many requests waiting", "join.full");
/** An outside collaborator's account blocked or waiting for its deletion (ADR 0191): it joins nowhere. */
const outsideClosed = () =>
  new ConflictError("This account is blocked or being deleted", "outside_access.account_closed");
/** A link's hour used up, by asks or by codes: everyone asking through it shares it, unlike `join.rate_limited`. */
export const linkBusy = () =>
  new TooManyError("Many people asked through this link in the last hour. Try again later.", "join.link_busy");

/** `rateLimiter` counts a link's new requests (`spendLinkRequest`): `askToJoin` requires it, the job never spends. */
type Deps = { db: Database; pubsub?: PubSub; rateLimiter?: RateLimiter };
type RequestRow = typeof requests.$inferSelect;

/** Waiting for an answer: pending and not past its 14 days. */
const isWaiting = (r: Pick<RequestRow, "status" | "expiresAt">, now: Date) =>
  r.status === "pending" && r.expiresAt > now;
/**
 * A denial still kept: the address can't ask again through a link until it is deleted. Not a member's suggestion
 * turned down (ADR 0090): nobody at the address asked, so it isn't theirs to hear, nor to be held to.
 */
const isKeptDenial = (r: Pick<RequestRow, "status" | "decidedAt" | "createdAt" | "suggestedByUserId">, now: Date) =>
  r.status === "denied" &&
  !r.suggestedByUserId &&
  (r.decidedAt ?? r.createdAt).getTime() > now.getTime() - JOIN_REQUEST_KEEP_DAYS * DAY_MS;

const base = (publicUrl: string) => publicUrl.replace(/\/$/, "");
/** Where an admin answers a request: Members, with it in view (`do` focuses Approve or opens Refuse). */
const answerUrl = (publicUrl: string, orgId: string, id: string, action: "approve" | "deny") =>
  `${base(publicUrl)}/org/${orgId}/settings/members?request=${id}&do=${action}`;

async function isMember(db: Executor, orgId: string, userId: string) {
  const [row] = await db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return row !== undefined;
}

async function addressIsMember(db: Executor, orgId: string, email: string) {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(organizationMembers, eq(organizationMembers.userId, users.id))
    .where(and(eq(users.email, email), eq(organizationMembers.orgId, orgId)));
  return row !== undefined;
}

/**
 * Members' suggestions (ADR 0090), outside collaborators' requests (ADR 0191), and the asks: every other request,
 * made through a link.
 */
const suggestions = isNotNull(requests.suggestedByUserId);
const outsideRequests = isNotNull(requests.outsideOf);
const asks = and(isNull(requests.suggestedByUserId), isNull(requests.outsideOf));

/** Requests waiting in a workspace: all of them, or only those `which` picks (`asks`, `suggestions`). */
async function waitingCount(db: Executor, orgId: string, now: Date, which?: SQL | undefined) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(requests)
    .where(and(eq(requests.orgId, orgId), eq(requests.status, "pending"), gt(requests.expiresAt, now), which));
  return Number(row?.n ?? 0);
}

/** The admins' notices close once nothing is left waiting (answered, turned off, run out, or joined). */
export async function settleJoinRequests(deps: Deps, orgId: string, now = new Date()) {
  if ((await waitingCount(deps.db, orgId, now)) > 0) return;
  await resolveNotifications({ ...deps, now: () => now }, orgId, { groupKey: group(orgId) });
}

/** Requests are filed, answered and closed one at a time per workspace, and so is turning its link off. */
const lockRequests = (tx: Executor, orgId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`join-requests:${orgId}`}))`);

/** The account's own address and whether it opened the link that confirms it, read here: a session's copy lags. */
async function accountOf(db: Executor, userId: string) {
  const [row] = await db
    .select({
      name: users.name,
      email: users.email,
      verified: users.emailVerified,
      open: accountInUse,
      locale: users.locale,
    })
    .from(users)
    .where(eq(users.id, userId));
  return row ?? null;
}

/** An open link, by its token; else `join.link_closed`, or `join.link_full` once it took all the people it may. */
async function openLink(db: Executor, token: string, now: Date) {
  const found = await findInviteLink(db, token);
  if (!found || !inviteLinkOpen(found, now)) throw closedLink();
  if (inviteLinkFull(found.link)) throw fullLink();
  return found;
}

const linkRequestKey = (linkId: string) => `join-request:link:${linkId}`;
/**
 * One of the link's new requests for the hour (`REQUESTS_PER_LINK`). Never inside a transaction: the Postgres limiter
 * takes a pooled connection of its own, and taking it while a transaction holds one can deadlock a full pool.
 */
async function spendLinkRequest(deps: Deps, linkId: string) {
  const spent = await deps.rateLimiter?.consume(linkRequestKey(linkId), REQUESTS_PER_LINK);
  return !spent || spent.allowed;
}

const codeHash = (orgId: string, email: string, code: string) => sha256(`${orgId}:${email}:${code}`);
const codeRow = (orgId: string, email: string) => and(eq(codes.orgId, orgId), eq(codes.email, email));

/** The mailbox a workspace's code limits count: every address that reaches the same inbox counts as one. */
const mailboxKey = (email: string) => sha256(mailboxOf(email));
/** A workspace's codes for one mailbox are sent and checked one at a time, so its counts hold. */
const lockCodes = (tx: Executor, orgId: string, mailbox: string) =>
  lockCodeOrBusy(tx, `join-codes:${orgId}:${mailbox}`);

/** The counts a workspace's code limits read for a mailbox, from the events of the last day. */
async function codeCounts(tx: Executor, orgId: string, mailbox: string, now: Date) {
  const hourAgo = new Date(now.getTime() - HOUR_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const sent = eq(codeEvents.kind, "sent");
  const [mine] = await tx
    .select({
      hour: sql<number>`count(*) filter (where ${and(sent, gt(codeEvents.at, hourAgo))})::int`,
      day: sql<number>`count(*) filter (where ${sent})::int`,
      wrong: sql<number>`count(*) filter (where ${eq(codeEvents.kind, "wrong")})::int`,
    })
    .from(codeEvents)
    .where(and(eq(codeEvents.orgId, orgId), eq(codeEvents.mailbox, mailbox), gt(codeEvents.at, dayAgo)));
  return { hour: 0, day: 0, wrong: 0, ...mine };
}

export interface JoinCodeInput {
  token: string;
  /** Signed in: the code goes to the account's own address (a confirmed one needs none). */
  user: { id: string } | null;
  /** Typed when signed out. */
  email?: string;
  /** The page's language (`requestLocale`), for the email. */
  locale?: string | null;
  /** Who asks, as the routes' limits name them (`requestLimitIp`): `CODES_PER_SENDER` counts by it. */
  from?: string;
}

/** The address a code is for, and the email's language. */
async function codeAddress(db: Executor, input: JoinCodeInput) {
  if (!input.user) {
    const email = (input.email ?? "").trim().toLowerCase();
    if (!email.includes("@")) throw new ValidationError("An email is needed");
    return { email, locale: emailLocale(input.locale) };
  }
  const account = await accountOf(db, input.user.id);
  if (!account?.open) throw new ForbiddenError();
  if (account.verified) throw new ConflictError("This account's email is already confirmed.", "join.verified");
  return { email: account.email.trim().toLowerCase(), locale: emailLocale(account.locale ?? input.locale) };
}

/**
 * Emails a code that proves the address asking through a link (ADR 0072). Every address gets one alike, a member's,
 * a waiting or a denied one too, since only its mailbox reads it. A new code replaces one still waiting to be
 * typed, never one already typed right. A workspace's limits for a mailbox are counted in the database
 * (`CODE_LIMITS`, and 60 s between two codes for one workspace and address), so a restart resets none; across
 * workspaces only the sender's own asks count (`CODES_PER_SENDER`), so nobody else's use up a mailbox's codes.
 */
export async function sendJoinCode(deps: Deps, publicUrl: string, input: JoinCodeInput, now = new Date()) {
  const found = await openLink(deps.db, input.token, now);
  const orgId = found.link.orgId;
  const { email, locale } = await codeAddress(deps.db, input);
  const mailbox = mailboxKey(email);
  // Spent before the transaction and given back when it refuses: the Postgres limiter takes a pooled connection of
  // its own, and taking it while the transaction holds one can deadlock a full pool.
  const senderKey = input.from && deps.rateLimiter ? `join-code:from:${input.from}:${mailbox}` : null;
  const giveBack = async () => {
    if (senderKey) await deps.rateLimiter?.release(senderKey);
  };
  if (senderKey) {
    const spent = await deps.rateLimiter?.consume(senderKey, CODES_PER_SENDER);
    if (spent && !spent.allowed) {
      await giveBack();
      throw codeLimit("join");
    }
  }
  const sent = deps.db.transaction(async (tx) => {
    await lockCodes(tx, orgId, mailbox);
    const [row] = await tx.select({ sentAt: codes.sentAt }).from(codes).where(codeRow(orgId, email));
    const wait = codeWaitMs(row?.sentAt, now);
    if (wait > 0) throw codeWait("join", wait);
    const n = await codeCounts(tx, orgId, mailbox, now);
    if (n.hour >= CODE_LIMITS.hour || n.day >= CODE_LIMITS.day || n.wrong >= CODE_LIMITS.wrongDay)
      throw codeLimit("join");
    const code = newCode();
    const waiting = {
      codeHash: codeHash(orgId, email, code),
      tries: 0,
      sentAt: now,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    };
    await tx
      .insert(codes)
      .values({ orgId, email, ...waiting })
      .onConflictDoUpdate({ target: [codes.orgId, codes.email], set: waiting });
    await tx.insert(codeEvents).values({ orgId, mailbox, kind: "sent", at: now });
    // Three tries within the code's first minute; the job deletes the row once it can't send again.
    await queueEmail(tx, {
      orgId,
      key: `join-code:${orgId}:${sha256(email)}:${now.getTime()}`,
      to: [email],
      template: {
        kind: "join_code",
        locale,
        orgName: found.orgName,
        code,
        url: base(publicUrl),
        ...(await modeStamp(tx, orgId)),
      },
      maxAttempts: 3,
      runAt: now,
    });
    return { email, resendIn: CODE_RESEND_SECONDS };
  });
  return sent.catch(async (error: unknown) => {
    await giveBack();
    throw error;
  });
}

/**
 * A code typed for an address, under the codes' lock: `verified` (typed right before, still good), `right` (the
 * code waiting), or why not. A wrong one counts against the code waiting and the day's wrong tries. With only a
 * code typed right left, it still counts against the day, or that code could be guessed for its 30 minutes. With
 * no code sent it is wrong, so nobody learns whether one went out.
 */
async function tryCode(
  tx: Executor,
  orgId: string,
  email: string,
  code: string,
  now: Date,
): Promise<"verified" | "right" | "wrong" | "expired" | "tries"> {
  const hash = codeHash(orgId, email, code);
  const [row] = await tx.select().from(codes).where(codeRow(orgId, email));
  if (row?.verifiedHash === hash) return row.verifiedUntil && row.verifiedUntil > now ? "verified" : "expired";
  const mailbox = mailboxKey(email);
  if ((await codeCounts(tx, orgId, mailbox, now)).wrong >= CODE_LIMITS.wrongDay) return "tries";
  const wrong = () => tx.insert(codeEvents).values({ orgId, mailbox, kind: "wrong", at: now });
  const verdict = codeVerdict(row && { hash: row.codeHash, tries: row.tries, expiresAt: row.expiresAt }, hash, now);
  if (verdict === "none") {
    if (row) await wrong();
    return "wrong";
  }
  if (verdict !== "miss") return verdict;
  const tries = (row?.tries ?? 0) + 1;
  await tx.update(codes).set({ tries }).where(codeRow(orgId, email));
  await wrong();
  return tries >= CODE_TRIES ? "tries" : "wrong";
}

/**
 * Checks a code typed on a link's page (ADR 0072). Right, the address is proven for 30 minutes to ask with the
 * same code, and a newer code doesn't undo it. It never confirms an account: the code proves the request only.
 */
export async function checkJoinCode(deps: Deps, input: JoinCodeInput & { code: string }, now = new Date()) {
  const found = await openLink(deps.db, input.token, now);
  const orgId = found.link.orgId;
  const { email } = await codeAddress(deps.db, input);
  const result = await deps.db.transaction(async (tx) => {
    await lockCodes(tx, orgId, mailboxKey(email));
    const tried = await tryCode(tx, orgId, email, input.code, now);
    if (tried === "right") {
      await tx
        .update(codes)
        .set({
          codeHash: null,
          tries: 0,
          verifiedHash: codeHash(orgId, email, input.code),
          verifiedUntil: new Date(now.getTime() + JOIN_CODE_VERIFIED_MS),
        })
        .where(codeRow(orgId, email));
    }
    return tried;
  });
  if (result !== "right" && result !== "verified") throw codeRefusal("join", result);
  return { verified: true as const };
}

export interface AskToJoinInput {
  token: string;
  /** The account asking, when signed in: it asks with its own name and address. */
  user: { id: string } | null;
  /** Typed when signed out. */
  name?: string;
  email?: string;
  note?: string | null;
  /** The page's language, for the answer's email when there is no account (`requestLocale`). */
  locale?: string | null;
  /** This server sends email: the address is proven with a code before it can ask (ADR 0072). */
  proofNeeded?: boolean;
  /** The code from the address's mailbox (`sendJoinCode`), checked or not. */
  code?: string;
  /**
   * Signed out, with a code: the password they chose, hashed as Better Auth does (ADR 0090). An approval makes
   * their account with it, when the address has none.
   */
  passwordHash?: string | null;
  /** sha256 of the key the page keeps to sign in once approved (`claimJoinRequest`). */
  claimHash?: string | null;
}

/** What a proven ask keeps for its approval (ADR 0090): the chosen password's hash and the page's key. */
interface Keep {
  passwordHash?: string | null;
  claimHash?: string | null;
}

/** A request as filed: the workspace and link it came through, and who asks. */
interface Ask {
  orgId: string;
  linkId: string;
  email: string;
  name: string;
  note: string | null;
  locale: string | null;
  /** The account that asked, when signed in. */
  userId: string | null;
}

/**
 * Someone who opened an invitation link asks to join (ADR 0068, 0072). Signed out, they typed a name and an
 * address; signed in, their account asks. A confirmed account asks for its own address. Anyone else, on a server
 * that sends email, first proves the address with a code from its mailbox (`code`, ADR 0072). A proven ask hears
 * where it stands and is filed at once. On a server without email, a typed address, or an account's that isn't
 * confirmed (anyone can sign up with an address that isn't theirs), gets the same answer after the same work
 * whatever it is: nothing here depends on the address, so a link never tells who works there, who waits or who was
 * turned down, not even by how long the answer takes. A job files it (`fileJoinRequest`). A link takes 20 new
 * requests an hour (`join.link_busy`): a proven ask counts only when it files one, an unproven ask whenever it
 * asks, so asks without a right code can't use up the hour for the people it was shared with. `created` is false
 * only when a request for the address already waited. Signed out with a code, the ask may carry the password the
 * person chose and the hash of the page's key (ADR 0090): `requestId` names the request they went with.
 */
export async function askToJoin(
  deps: Deps & { rateLimiter: RateLimiter },
  publicUrl: string,
  input: AskToJoinInput,
  now = new Date(),
) {
  const { db } = deps;
  const found = await openLink(db, input.token, now);
  const orgId = found.link.orgId;
  const account = input.user ? await accountOf(db, input.user.id) : null;
  if (input.user) {
    if (!account?.open) throw new ForbiddenError();
    if (await isMember(db, orgId, input.user.id))
      throw new ConflictError("You're already in this workspace", "join.member");
  }
  const email = (account?.email ?? input.email ?? "").trim().toLowerCase();
  const name =
    oneLine(account?.name ?? input.name ?? "", JOIN_NAME_MAX) || oneLine(email.split("@")[0] ?? "", JOIN_NAME_MAX);
  if (!email.includes("@") || !name) throw new ValidationError("A name and an email are needed");
  const ask: Ask = {
    orgId,
    linkId: found.link.id,
    email,
    name,
    note: oneLine(input.note ?? "", JOIN_NOTE_MAX) || null,
    locale: input.locale ?? null,
    userId: input.user?.id ?? null,
  };
  if (account?.verified) {
    const { created } = await file(deps, publicUrl, ask, true, now);
    return { status: "pending" as const, email, created };
  }
  if (input.proofNeeded) {
    if (!input.code) throw new ValidationError("Verify the email with a code first.", "join.code_needed");
    const code = input.code;
    const tried = await db.transaction(async (tx) => {
      await lockCodes(tx, orgId, mailboxKey(email));
      return tryCode(tx, orgId, email, code, now);
    });
    if (tried !== "right" && tried !== "verified") throw codeRefusal("join", tried);
    // Only someone signed out chooses a password: an account asking already has its own.
    const keep: Keep = input.user ? {} : { passwordHash: input.passwordHash, claimHash: input.claimHash };
    const filed = await file(deps, publicUrl, ask, true, now, codeHash(orgId, email, code), keep);
    return { status: "pending" as const, email, created: filed.created, requestId: filed.id };
  }
  if ((await waitingCount(db, orgId, now, asks)) >= MAX_PENDING_JOIN_REQUESTS) throw fullError();
  if (!(await spendLinkRequest(deps, found.link.id))) throw linkBusy();
  await enqueue(db, { orgId, kind: FILE_JOIN_REQUEST_JOB, payload: { ...ask, publicUrl } });
  return { status: "pending" as const, email, created: true };
}

/** Job `join_request.file`: files a request `askToJoin` queued (an unproven address); never tells anyone why not. */
export async function fileJoinRequest(deps: Deps, payload: Record<string, unknown>, now = new Date()) {
  const text = (key: string) => (typeof payload[key] === "string" ? (payload[key] as string) : null);
  const [orgId, linkId, email, name] = [text("orgId"), text("linkId"), text("email"), text("name")];
  if (!orgId || !linkId || !email || !name) return;
  const ask = { orgId, linkId, email, name, note: text("note"), locale: text("locale"), userId: text("userId") };
  await file(deps, text("publicUrl") ?? "", ask, false, now);
}

/**
 * Who to tell of a new request: the people who may answer it, as a notice merged per workspace. A suggestion names
 * who suggested it (ADR 0090), so a row of one reads "Carla suggested …", not "… asks to join"; an outside
 * collaborator's request (ADR 0191) who they work for.
 */
async function noticeAdmins(
  deps: Deps,
  orgId: string,
  admins: string[],
  orgName: string,
  name: string,
  now: Date,
  about: { suggestedBy?: string; outsideOf?: string } = {},
) {
  await notify(
    { ...deps, now: () => now },
    {
      orgId,
      userIds: admins,
      kind: "join_request",
      groupKey: group(orgId),
      waiting: true,
      source: { label: orgName },
      latest: {
        title: name,
        names: [name],
        ...(about.suggestedBy ? { suggestedBy: about.suggestedBy } : {}),
        ...(about.outsideOf ? { outsideOf: about.outsideOf } : {}),
      },
    },
  ).catch(() => []);
}

/**
 * The email that tells the people who may answer of a new request, in the transaction that files it: at most one an
 * hour per workspace and language (ADR 0068).
 */
async function emailAdmins(
  tx: Executor,
  publicUrl: string,
  request: Pick<RequestRow, "id" | "orgId" | "name" | "email" | "outsideOf">,
  orgName: string,
  admins: string[],
  now: Date,
) {
  const { orgId } = request;
  const people = admins.length
    ? await tx
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(and(inArray(users.id, admins), accountInUse))
    : [];
  const hour = now.toISOString().slice(0, 13);
  for (const g of emailsByLocale(
    people.map((p) => ({ email: p.email, locale: emailLocale(p.locale) })),
    `join-request:${orgId}:${hour}`,
  )) {
    await queueEmail(tx, {
      orgId,
      key: g.key,
      to: g.to,
      template: {
        kind: "join_request",
        locale: g.locale,
        orgName,
        name: request.name,
        email: request.email,
        url: answerUrl(publicUrl, orgId, request.id, "approve"),
        denyUrl: answerUrl(publicUrl, orgId, request.id, "deny"),
        ...(request.outsideOf ? { outsideOf: request.outsideOf } : {}),
        ...(await modeStamp(tx, orgId)),
      },
    });
  }
}

/**
 * Files a request under the workspace's lock, the link read again under it. `proven`: a confirmed account asking
 * for its own address, or an address proven with a code (`usedCode`, the code's hash, used up here). A proven ask
 * hears where it stands (`join.link_closed`, `join.member`, `join.denied`, `join.full`, which leave the code
 * good) and takes over a request still waiting for that address, unless it is an outside collaborator's
 * (`join.waiting`). An unproven ask changes nothing that exists: a
 * member's, a waiting or a denied address files nothing. Admins are told of a new request by an email at most once
 * an hour per workspace and a notice merged while unread (one push per burst). `keep` (a proven ask signed out,
 * ADR 0090) goes on the request it files or takes over. Returns whether a new request waits, and the request a
 * proven ask went with.
 */
async function file(
  deps: Deps,
  publicUrl: string,
  ask: Ask,
  proven: boolean,
  now: Date,
  usedCode?: string,
  keep: Keep = {},
): Promise<{ created: boolean; id: string | null }> {
  const { db } = deps;
  const { orgId } = ask;
  const admins = await adminIds(db, orgId, "invite_people");
  const kept = {
    ...(keep.passwordHash !== undefined ? { passwordHash: keep.passwordHash } : {}),
    ...(keep.claimHash !== undefined ? { claimHash: keep.claimHash } : {}),
  };
  let tookOver: string | null = null;
  // A proven ask spends the link's hour only when it files a new request, known only under the lock: spent here,
  // given back below when it filed none.
  const linkOpen = proven ? await spendLinkRequest(deps, ask.linkId) : true;
  const giveBack = async () => {
    if (proven) await deps.rateLimiter?.release(linkRequestKey(ask.linkId));
  };
  const filing = db.transaction(async (tx) => {
    await lockRequests(tx, orgId);
    const link = await findInviteLink(tx, { id: ask.linkId });
    if (!link || !inviteLinkOpen(link, now)) {
      if (proven) throw closedLink();
      return null;
    }
    if (inviteLinkFull(link.link)) {
      if (proven) throw fullLink();
      return null;
    }
    if (usedCode) {
      const used = await tx
        .delete(codes)
        .where(and(codeRow(orgId, ask.email), or(eq(codes.verifiedHash, usedCode), eq(codes.codeHash, usedCode))))
        .returning({ email: codes.email });
      // Another ask used it a moment ago.
      if (used.length === 0) throw codeRefusal("join", "expired");
    }
    const [latest] = await tx
      .select()
      .from(requests)
      .where(and(eq(requests.orgId, orgId), eq(requests.email, ask.email)))
      .orderBy(desc(requests.createdAt))
      .limit(1);
    const waiting = latest && isWaiting(latest, now) ? latest : null;
    const denied = latest !== undefined && isKeptDenial(latest, now);
    if (proven) {
      if (await addressIsMember(tx, orgId, ask.email))
        throw new ConflictError("You're already in this workspace", "join.member");
      if (denied) throw new ConflictError("Your request wasn't approved", "join.denied");
      // An outside collaborator's request (ADR 0191) names the account the operator vouched for: never taken over.
      if (waiting?.outsideOf != null) {
        throw new ConflictError("A request to join already waits for this address", "join.waiting");
      }
      if (waiting) {
        // A member's suggestion becomes the person's own ask (ADR 0090): through this link, answered to them,
        // and its page signs in once approved, as any ask's.
        const own = waiting.suggestedByUserId
          ? { linkId: ask.linkId, suggestedByUserId: null, locale: ask.locale ?? waiting.locale }
          : {};
        await tx
          .update(requests)
          .set({
            userId: ask.userId ?? waiting.userId,
            name: ask.name,
            note: ask.note,
            verifiedAt: now,
            ...own,
            ...kept,
          })
          .where(eq(requests.id, waiting.id));
        tookOver = waiting.id;
        return null;
      }
    } else if (waiting || denied || (await addressIsMember(tx, orgId, ask.email))) {
      return null;
    }
    if ((await waitingCount(tx, orgId, now, asks)) >= MAX_PENDING_JOIN_REQUESTS) {
      if (proven) throw fullError();
      return null;
    }
    // An unproven ask counted when it asked: its answer can't wait for the job, nor depend on the address.
    if (!linkOpen) throw linkBusy();
    const values = {
      linkId: ask.linkId,
      userId: ask.userId,
      email: ask.email,
      name: ask.name,
      note: ask.note,
      locale: ask.locale,
      status: "pending" as const,
      role: null,
      reason: null,
      decidedByUserId: null,
      decidedAt: null,
      invitationId: null,
      suggestedByUserId: null,
      passwordHash: null,
      claimHash: null,
      outsideOf: null,
      ...(proven ? kept : {}),
      verifiedAt: proven ? now : null,
      expiresAt: new Date(now.getTime() + JOIN_REQUEST_TTL_DAYS * DAY_MS),
      createdAt: now,
    };
    // A request that ran out still holds the address's one waiting slot: it starts over.
    const [row] =
      latest?.status === "pending"
        ? await tx.update(requests).set(values).where(eq(requests.id, latest.id)).returning()
        : await tx
            .insert(requests)
            .values({ orgId, ...values })
            .returning();
    if (!row) throw new Error("join request insert returned nothing");
    await emailAdmins(tx, publicUrl, row, link.orgName, admins, now);
    return { orgName: link.orgName, id: row.id };
  });
  const filed = await filing.catch(async (error: unknown) => {
    await giveBack();
    throw error;
  });
  if (!filed) {
    await giveBack();
    return { created: false, id: tookOver };
  }
  await noticeAdmins(deps, orgId, admins, filed.orgName, ask.name, now);
  return { created: true, id: filed.id };
}

/**
 * What the link's page tells a signed-in person (ADR 0068): whether they are in the workspace (its id only then),
 * and, once they confirmed their address, the latest request for it with its answer. An unconfirmed account hears
 * nothing about requests, as a typed ask: anyone can sign up with an address that isn't theirs, and even whether
 * its own ask was filed would tell that the address already waited or was turned down. A waiting request counts
 * once it is the account's own: one typed for the address becomes theirs when they ask (`file`), and until then
 * approving it would send an invitation instead of letting them in. An approval counts while it still means
 * something: they are in, or the invitation it sent still waits for them. Null for a token that isn't a link.
 */
export async function joinStatus(db: Database, user: { id: string }, token: string, now = new Date()) {
  const found = await findInviteLink(db, token);
  const account = found ? await accountOf(db, user.id) : null;
  if (!found || !account) return null;
  const orgId = found.link.orgId;
  const member = (await getMembership(db, user.id, orgId)) !== null;
  const email = account.email.toLowerCase();
  const [latest] = account.verified
    ? await db
        .select({ request: requests, invitation: organizationInvitations })
        .from(requests)
        .leftJoin(organizationInvitations, eq(organizationInvitations.id, requests.invitationId))
        .where(and(eq(requests.orgId, orgId), or(eq(requests.userId, user.id), eq(requests.email, email))))
        .orderBy(desc(requests.createdAt))
        .limit(1)
    : [];
  const row = latest?.request;
  const invitation = latest?.invitation;
  const invited = !!invitation && !invitation.acceptedAt && invitation.expiresAt > now;
  const request = !row
    ? null
    : isWaiting(row, now)
      ? row.userId === user.id
        ? { status: "pending" as const, reason: null }
        : null
      : row.status === "approved" && (member || invited)
        ? { status: "approved" as const, reason: null }
        : isKeptDenial(row, now)
          ? { status: "denied" as const, reason: row.reason }
          : null;
  return { member, ...(member ? { orgId } : {}), email, request };
}

/**
 * Requests waiting in a workspace, oldest first (`manage_members`). `verified`: a code proved the address, or a
 * confirmed account with it asked; false only on a server without email, or for a request typed before codes.
 * `confirmed` (read by phone builds from before `verified`): approving lets an account in at once, as
 * `approveJoinRequest` decides. `suggestedBy`: the member who suggested the person (ADR 0090), whose request came
 * through no link. `link`: the link it came through, who made it, what an approval starts on (ADR 0184) and whether
 * it is `full`, which refuses the approval. `outsideOf`: who an outside collaborator works for (ADR 0191); null on
 * every other request.
 */
export async function listWaitingJoinRequests(db: Database, actorId: string, orgId: string, now = new Date()) {
  await requirePermission(db, actorId, orgId, "invite_people");
  const rows = await db
    .select({
      id: requests.id,
      name: requests.name,
      email: requests.email,
      note: requests.note,
      linkId: requests.linkId,
      verified: sql<boolean>`${requests.verifiedAt} is not null or coalesce(${users.id} = ${requests.userId} and ${users.emailVerified}, false)`,
      suggestedBy: sql<string | null>`(select s.name from ${users} s where s.id = ${requests.suggestedByUserId})`,
      outsideOf: requests.outsideOf,
      createdAt: requests.createdAt,
      expiresAt: requests.expiresAt,
    })
    .from(requests)
    .leftJoin(users, eq(users.email, requests.email))
    .where(and(eq(requests.orgId, orgId), eq(requests.status, "pending"), gt(requests.expiresAt, now)))
    .orderBy(asc(requests.createdAt));
  const linkIds = [...new Set(rows.flatMap((r) => (r.linkId ? [r.linkId] : [])))];
  const links = linkIds.length
    ? await db
        .select({ link: organizationInviteLinks, createdBy: users.name })
        .from(organizationInviteLinks)
        .leftJoin(users, eq(users.id, organizationInviteLinks.createdByUserId))
        .where(and(eq(organizationInviteLinks.orgId, orgId), inArray(organizationInviteLinks.id, linkIds)))
    : [];
  return rows.map(({ linkId, ...r }) => {
    const found = links.find((l) => l.link.id === linkId);
    return {
      ...r,
      verified: Boolean(r.verified),
      suggestedBy: r.suggestedBy ?? null,
      link: found
        ? {
            id: found.link.id,
            createdBy: found.createdBy ?? null,
            roleIds: found.link.roleIds,
            channelIds: found.link.channelIds,
            agentIds: found.link.agentIds,
            full: inviteLinkFull(found.link),
          }
        : null,
    };
  });
}

/** The request, locked, while it still waits; else why not. */
async function waitingRequest(tx: Executor, orgId: string, id: string, now: Date) {
  const [row] = await tx
    .select()
    .from(requests)
    .where(and(eq(requests.orgId, orgId), eq(requests.id, id)))
    .for("update");
  if (!row) throw new NotFoundError("This request doesn't exist");
  if (row.status !== "pending") throw new ConflictError("Someone already answered this request", "join.answered");
  if (row.expiresAt <= now) throw new ConflictError("This request expired", "join.expired");
  return row;
}

/**
 * The answer email's words, and the account an approval lets in at once: the confirmed one with the address, when
 * the address was proven (a code, or that account asking). Anyone can sign up with an address that isn't theirs, and
 * on a server without email anyone can type one.
 */
async function answerContext(tx: Executor, orgId: string, actorId: string, row: RequestRow) {
  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  const [approver] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actorId));
  const [account] = await tx
    .select({ id: users.id, verified: users.emailVerified, open: accountInUse, locale: users.locale })
    .from(users)
    .where(eq(users.email, row.email));
  const proven = row.verifiedAt !== null || row.userId === account?.id;
  return {
    orgName: org?.name ?? "",
    approverName: approver?.name ?? "",
    locale: emailLocale(account?.locale ?? row.locale),
    joiner: account?.verified && account.open && proven ? account.id : null,
    /** Whether the address has an account at all: an approval makes one only when it has none (ADR 0090). */
    hasAccount: account !== undefined,
  };
}

/**
 * The account an approved request makes (ADR 0090): the address its code proved, confirmed, with the name and the
 * password the person chose, written as Better Auth writes one. The sign-up hooks' work follows the transaction
 * (`welcomeAccount`); the sign-up policy (`isSignupAllowed`) doesn't run, on purpose, as an invitation's doesn't. Null
 * when the address got an account meanwhile (a sign-up a moment ago): that one is never written over, and the
 * approval takes it as an account that was already there.
 */
async function makeAskedAccount(tx: Executor, row: RequestRow, passwordHash: string) {
  const id = crypto.randomUUID();
  const [made] = await tx
    .insert(users)
    .values({
      id,
      name: row.name,
      email: row.email,
      emailVerified: true,
      ...(row.locale ? { locale: row.locale } : {}),
    })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  if (!made) return null;
  await tx.insert(accounts).values({
    id: crypto.randomUUID(),
    accountId: id,
    providerId: "credential",
    userId: id,
    password: passwordHash,
  });
  return id;
}

/** What the sign-up hooks do for any new account, for one an approval made (best effort, as theirs). */
async function welcomeAccount(db: Database, userId: string) {
  await onUserCreated(db, userId).catch(() => {});
  await recordSignUp(db, { userId, providerId: "credential" }).catch(() => {});
}

export type JoinApproval = { outcome: "joined" } | { outcome: "invited"; url: string };

/**
 * Approves a request with a role (member or admin, ADR 0068, 0072). Only whoever controls the address gets in: a
 * confirmed account with it joins at once when the address was proven; a proven ask with no account made with the
 * password it chose (ADR 0090) is made and joins at once; any other request gets an email invitation to it
 * (7 days), which opens sign-up for that address. A person who asked is told by email either way; a member's
 * suggestion gets the invitation email itself, since nobody at that address asked (ADR 0090). The channels and agents
 * they start with (ADR 0184): `start`'s, checked as an invitation's, else the link's, as far as the approver may give
 * them at that moment. A link that took all its people takes no more approvals (`join.link_full_approval`). An
 * outside collaborator's request (ADR 0191) lets in the account it names at once, even into a full workspace; once
 * that account is blocked or waits for its deletion, the request closes instead (`outside_access.ended`) and the
 * approval is refused (`outside_access.account_closed`).
 */
export async function approveJoinRequest(
  /** `secret`: `AGENTES_SECRET`, so an invitation an approval sends has a link that can be copied again. */
  deps: Deps & { secret?: string },
  publicUrl: string,
  actorId: string,
  orgId: string,
  id: string,
  /** Roles (`org_roles`) the person gets, below the approver's own (ADR 0085). */
  roleIds: string[] = [],
  now = new Date(),
  start: { channelIds?: string[]; agentIds?: string[] } = {},
): Promise<JoinApproval> {
  const actor = await requirePermission(deps.db, actorId, orgId, "invite_people");
  assertInviting(actor);
  const role = "member" as const;
  const given = await givableRoleIds(deps.db, actor, orgId, roleIds);
  const chosen = {
    channelIds: start.channelIds && (await invitableChannelIds(deps.db, actorId, orgId, start.channelIds, given)),
    agentIds: start.agentIds && (await invitableAgentIds(deps.db, actor, actorId, orgId, start.agentIds, given)),
  };
  let made: string | null = null;
  let opened: string[] = [];
  const result = await deps.db.transaction(async (tx): Promise<JoinApproval | "closed"> => {
    // Two approvals through one link take turns, so its uses never pass its maximum.
    await lockRequests(tx, orgId);
    const row = await waitingRequest(tx, orgId, id, now);
    const [link] = row.linkId
      ? await tx.select().from(organizationInviteLinks).where(eq(organizationInviteLinks.id, row.linkId))
      : [];
    // A request filed before its link filled waits for a bigger maximum, or a no.
    if (link && inviteLinkFull(link)) throw fullLinkApproval();
    const channelIds =
      chosen.channelIds ?? (await stillInvitableChannelIds(tx, actorId, orgId, link?.channelIds ?? [], given));
    const agentIds = chosen.agentIds ?? (await stillInvitableAgentIds(tx, actorId, orgId, link?.agentIds ?? [], given));
    let context = await answerContext(tx, orgId, actorId, row);
    // An outside collaborator (ADR 0191): the account the operator named, whatever its address is now.
    const outside =
      row.outsideOf !== null && row.userId !== null ? { userId: row.userId, outsideOf: row.outsideOf } : null;
    // Someone with this address got in meanwhile: nothing to send.
    const already = outside ? await isMember(tx, orgId, outside.userId) : await addressIsMember(tx, orgId, row.email);
    // Blocked or being deleted since the operator asked: the request closes, as every other way in refuses them.
    if (outside && !already && (await accountClosed(tx, outside.userId))) {
      await tx
        .update(requests)
        .set({
          status: "closed",
          reason: "account_closed",
          decidedByUserId: actorId,
          decidedAt: now,
          passwordHash: null,
        })
        .where(eq(requests.id, row.id));
      await recordOperatorEvent(tx, { type: "outside_access.ended", orgId, data: { userId: outside.userId } });
      return "closed";
    }
    // Full: nobody joins, and no invitation goes out that couldn't be accepted. An outside collaborator takes no seat.
    if (!already && !outside) await assertMemberRoom(tx, orgId);
    if (!already && !outside && !context.hasAccount && row.passwordHash && row.verifiedAt) {
      made = await makeAskedAccount(tx, row, row.passwordHash);
      // Someone signed up with the address a moment ago: theirs is read again, as an account already there.
      if (!made) context = await answerContext(tx, orgId, actorId, row);
    }
    const joining = outside?.userId ?? made ?? context.joiner;
    let approval: JoinApproval = { outcome: "joined" };
    let invitationId: string | null = null;
    if (!already && joining) {
      await joinOrganization(tx, orgId, joining, role, given, { outsideOf: outside?.outsideOf });
      if (outside) {
        await recordOperatorEvent(tx, { type: "outside_access.granted", orgId, data: { userId: outside.userId } });
      }
      await joinChannels(tx, orgId, joining, channelIds);
      opened = await startWith(tx, { orgId, userId: joining, giverId: actorId, agentIds });
    } else if (!already) {
      const sent = await sendInvitation(tx, {
        orgId,
        email: row.email,
        role,
        roleIds: given,
        channelIds,
        agentIds,
        invitedBy: actorId,
        ownersOk: can(actor, "manage_owners"),
        secret: deps.secret,
        now,
        fromRequest: true,
      });
      invitationId = sent.invitation.id;
      approval = { outcome: "invited", url: `${base(publicUrl)}/invite/${sent.token}` };
    }
    await tx
      .update(requests)
      .set({
        status: "approved",
        role,
        roleIds: given,
        decidedByUserId: actorId,
        decidedAt: now,
        invitationId,
        // The page that asked signs in only to an account this approval made (`claimJoinRequest`). An invitation to an
        // account that was already there keeps the key live too: the page that proved the mailbox opens the
        // invitation as its email would, and the account signs in as it always does there. Any other approval spends
        // it, so the page reads `closed`. The password went into the new account, or nowhere.
        ...(made
          ? { userId: made, claimHash: row.claimHash }
          : invitationId
            ? {}
            : { claimHash: row.claimHash === null ? null : spentClaimHash(row.claimHash) }),
        passwordHash: null,
      })
      .where(eq(requests.id, row.id));
    if (row.linkId) {
      await tx
        .update(organizationInviteLinks)
        .set({ uses: sql`${organizationInviteLinks.uses} + 1` })
        .where(eq(organizationInviteLinks.id, row.linkId));
    }
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "join_request.approved",
      target: { type: "join_request", id: row.id },
      details: {
        roleIds: given,
        channelIds,
        agentIds,
        joined: approval.outcome === "joined",
        ...(outside ? { outsideOf: outside.outsideOf } : {}),
      },
    });
    if (!already && row.suggestedByUserId) {
      // Nobody at the address asked (ADR 0090): no answer, only the invitation, as anyone invited gets it.
      if (approval.outcome === "invited" && invitationId) {
        await queueInvitationEmail(tx, {
          orgId,
          invitationId,
          email: row.email,
          role,
          url: approval.url,
          inviterId: actorId,
          secret: deps.secret,
        });
      }
    } else if (!already) {
      await queueEmail(tx, {
        orgId,
        key: `join-answer:${row.id}`,
        to: [row.email],
        template: {
          kind: "join_answer",
          locale: context.locale,
          outcome: approval.outcome,
          orgName: context.orgName,
          approverName: context.approverName,
          role,
          crew: await emailCrew(tx, orgId, agentIds),
          // The invitation as its own email would carry it: accepted from here, the address counts as confirmed.
          url:
            approval.outcome !== "invited"
              ? `${base(publicUrl)}/org/${orgId}`
              : deps.secret && invitationId
                ? invitationMailLink(deps.secret, invitationId, approval.url)
                : approval.url,
          ...(await modeStamp(tx, orgId)),
        },
      });
    }
    return approval;
  });
  if (result === "closed") {
    await settleJoinRequests(deps, orgId, now);
    throw outsideClosed();
  }
  if (made) await welcomeAccount(deps.db, made);
  forgetStarted(orgId, opened);
  if (result.outcome === "joined") await announceMembers(deps.pubsub, orgId, opened);
  await settleJoinRequests(deps, orgId, now);
  return result;
}

/**
 * Denies a request (`manage_members`), with an optional reason the person reads in the email (ADR 0068). Allowed
 * while the workspace is on hold too: it lets nobody in. A member's suggestion is denied quietly: nobody at that
 * address asked, so nothing is sent to it (ADR 0090).
 */
export async function denyJoinRequest(
  deps: Deps,
  actorId: string,
  orgId: string,
  id: string,
  reason: string | null | undefined,
  now = new Date(),
) {
  await requirePermission(deps.db, actorId, orgId, "invite_people");
  const why = oneLine(reason ?? "", JOIN_REASON_MAX) || null;
  await deps.db.transaction(async (tx) => {
    const row = await waitingRequest(tx, orgId, id, now);
    const context = await answerContext(tx, orgId, actorId, row);
    // Nothing of what they chose stays (ADR 0090): the page that asked only hears the answer.
    await tx
      .update(requests)
      .set({ status: "denied", reason: why, decidedByUserId: actorId, decidedAt: now, passwordHash: null })
      .where(eq(requests.id, row.id));
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "join_request.denied",
      target: { type: "join_request", id: row.id },
      details: { withReason: why !== null },
    });
    if (row.outsideOf !== null && row.userId) {
      await recordOperatorEvent(tx, { type: "outside_access.denied", orgId, data: { userId: row.userId } });
    }
    if (row.suggestedByUserId) return;
    await queueEmail(tx, {
      orgId,
      key: `join-answer:${row.id}`,
      to: [row.email],
      template: {
        kind: "join_answer",
        locale: context.locale,
        outcome: "denied",
        orgName: context.orgName,
        approverName: context.approverName,
        reason: why,
        ...(await modeStamp(tx, orgId)),
      },
    });
  });
  await settleJoinRequests(deps, orgId, now);
}

/**
 * The workspace's active invitation links (`manage_members`), newest first: `token` when it can be shown again
 * (`inviteLinkToken`), null for a link made before that; who made it, how many requests through it wait, and what it
 * gives (ADR 0184): its cargos, channels and agents, its maximum and the people approved through it so far.
 */
export async function listInviteLinks(db: Database, secret: string, actorId: string, orgId: string, now = new Date()) {
  await requirePermission(db, actorId, orgId, "invite_people");
  const links = await db
    .select({ link: organizationInviteLinks, createdBy: users.name })
    .from(organizationInviteLinks)
    .leftJoin(users, eq(users.id, organizationInviteLinks.createdByUserId))
    .where(
      and(
        eq(organizationInviteLinks.orgId, orgId),
        isNull(organizationInviteLinks.revokedAt),
        gt(organizationInviteLinks.expiresAt, now),
      ),
    )
    .orderBy(desc(organizationInviteLinks.createdAt));
  const counts = links.length
    ? await db
        .select({ linkId: requests.linkId, n: sql<number>`count(*)::int` })
        .from(requests)
        .where(
          and(
            inArray(
              requests.linkId,
              links.map((l) => l.link.id),
            ),
            eq(requests.status, "pending"),
            gt(requests.expiresAt, now),
          ),
        )
        .groupBy(requests.linkId)
    : [];
  const waiting = new Map(counts.map((c) => [c.linkId, Number(c.n)]));
  return links.map(({ link, createdBy }) => {
    const token = inviteLinkToken(secret, link.id);
    return {
      id: link.id,
      token: sha256(token) === link.tokenHash ? token : null,
      expiresAt: link.expiresAt,
      neverExpires: neverExpires(link.expiresAt),
      createdAt: link.createdAt,
      createdBy: createdBy ?? null,
      createdByUserId: link.createdByUserId,
      waiting: waiting.get(link.id) ?? 0,
      plain: link.plain,
      roleIds: link.roleIds,
      channelIds: link.channelIds,
      agentIds: link.agentIds,
      maxUses: link.maxUses,
      uses: link.uses,
    };
  });
}

/** What a link gives and how long it works (ADR 0184): each part optional, an omitted one left as it is. */
export interface InviteLinkChoices {
  roleIds?: string[];
  channelIds?: string[];
  agentIds?: string[];
  /** One of `INVITE_LINK_MAX_USES`, or null for no limit. */
  maxUses?: number | null;
  /** One of `INVITE_LINK_TTLS`' keys, counted from now. */
  expiresIn?: string;
}

/** The choices a link starts with when none are given: what the plain workspace link is. */
const atDefaults = (c: InviteLinkChoices) =>
  !c.roleIds?.length &&
  !c.channelIds?.length &&
  !c.agentIds?.length &&
  (c.maxUses ?? null) === null &&
  (c.expiresIn ?? "30d") === "30d";

/** Each choice checked for the actor as an invitation's (`givableRoleIds`, `invitableChannelIds`, `invitableAgentIds`). */
async function checkedChoices(
  db: Database,
  actor: Membership,
  actorId: string,
  orgId: string,
  c: InviteLinkChoices,
  current: { roleIds: string[] },
  now: Date,
) {
  const roleIds = c.roleIds ? await givableRoleIds(db, actor, orgId, c.roleIds) : current.roleIds;
  return {
    ...(c.roleIds ? { roleIds } : {}),
    ...(c.channelIds ? { channelIds: await invitableChannelIds(db, actorId, orgId, c.channelIds, roleIds) } : {}),
    ...(c.agentIds ? { agentIds: await invitableAgentIds(db, actor, actorId, orgId, c.agentIds, roleIds) } : {}),
    ...(c.maxUses !== undefined ? { maxUses: linkMaxUses(c.maxUses) } : {}),
    ...(c.expiresIn !== undefined ? { expiresAt: linkExpiry(c.expiresIn, now) } : {}),
  };
}

/**
 * A link with choices (ADR 0184): the cargos, channels and agents an approval starts on, how long it works and how
 * many people it takes, each checked for whoever makes it as an invitation's. Many links can be live at once, each
 * listed. Choices at the defaults are the workspace's plain link (`inviteLink`), which then works 30 days from now.
 * Whoever opens any of them still only asks to join (ADR 0068).
 */
export async function createInviteLink(
  db: Database,
  secret: string,
  actorId: string,
  orgId: string,
  choices: InviteLinkChoices,
  now = new Date(),
) {
  if (atDefaults(choices)) return inviteLink(db, secret, actorId, orgId, now, { renew: true });
  const actor = await requirePermission(db, actorId, orgId, "invite_people");
  assertInviting(actor);
  const checked = await checkedChoices(db, actor, actorId, orgId, choices, { roleIds: [] }, now);
  const id = crypto.randomUUID();
  const token = inviteLinkToken(secret, id);
  const [link] = await db
    .insert(organizationInviteLinks)
    .values({
      id,
      orgId,
      tokenHash: sha256(token),
      createdByUserId: actorId,
      expiresAt: new Date(now.getTime() + INVITE_LINK_TTL_DAYS * DAY_MS),
      plain: false,
      ...checked,
    })
    .returning();
  if (!link) throw new Error("invite link insert returned nothing");
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "invite_link.created",
    target: { type: "invite_link", id },
    details: linkDetails(link),
  });
  await recordOperatorEvent(db, { type: "invitation.created", orgId, userId: actorId, data: { link: true } });
  await productEvent(db, {
    orgId,
    userId: actorId,
    event: "invitation_sent",
    props: { via: "link" },
    first: { event: "first_invitation_sent", is: firstIn.invitation(orgId) },
  });
  return { link, token, made: true };
}

const linkDetails = (link: typeof organizationInviteLinks.$inferSelect) => ({
  roleIds: link.roleIds,
  channelIds: link.channelIds,
  agentIds: link.agentIds,
  maxUses: link.maxUses,
  expiresAt: link.expiresAt.toISOString(),
});

/**
 * Changes what an active link gives (ADR 0184), each given choice checked as when making one; its address stays the
 * same. `expiresIn` counts from now. A link changed this way is no longer the workspace's plain one.
 */
export async function editInviteLink(
  db: Database,
  actorId: string,
  orgId: string,
  linkId: string,
  choices: InviteLinkChoices,
  now = new Date(),
) {
  const actor = await requirePermission(db, actorId, orgId, "invite_people");
  assertInviting(actor);
  const [current] = await db
    .select()
    .from(organizationInviteLinks)
    .where(
      and(
        eq(organizationInviteLinks.orgId, orgId),
        eq(organizationInviteLinks.id, linkId),
        isNull(organizationInviteLinks.revokedAt),
      ),
    );
  // An expired link can still change: a full one's maximum grows so its waiting requests can be approved. It stays
  // expired unless `expiresIn` is sent, as renewing it would.
  if (!current) throw new NotFoundError("Invitation link not found");
  const checked = await checkedChoices(db, actor, actorId, orgId, choices, current, now);
  const [link] = await db
    .update(organizationInviteLinks)
    .set({ ...checked, plain: false })
    .where(eq(organizationInviteLinks.id, linkId))
    .returning();
  if (!link) throw new NotFoundError("Invitation link not found");
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "invite_link.changed",
    target: { type: "invite_link", id: linkId },
    details: linkDetails(link),
  });
  return link;
}

/** Gives an active invitation link 30 more days from now (ADR 0090): the same link, so whoever has it keeps it. */
export async function renewInviteLink(db: Database, actorId: string, orgId: string, linkId: string, now = new Date()) {
  assertInviting(await requirePermission(db, actorId, orgId, "invite_people"));
  const expiresAt = new Date(now.getTime() + INVITE_LINK_TTL_DAYS * DAY_MS);
  const [link] = await db
    .update(organizationInviteLinks)
    .set({ expiresAt })
    .where(
      and(
        eq(organizationInviteLinks.orgId, orgId),
        eq(organizationInviteLinks.id, linkId),
        isNull(organizationInviteLinks.revokedAt),
      ),
    )
    .returning({ id: organizationInviteLinks.id });
  if (!link) throw new NotFoundError("Invitation link not found");
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "invite_link.renewed",
    target: { type: "invite_link", id: linkId },
    details: { expiresAt: expiresAt.toISOString() },
  });
  return { expiresAt };
}

/**
 * Where the page that asked stands (ADR 0090), by the key it kept (`{requestId}.{secret}`), through the link it
 * asked with: waiting; `in` once, for an account the approval made (the caller signs that page in, and the key is
 * spent); `invited` once, for an approval that invited an account already there (the caller hands the page the
 * invitation as its email carries it); denied, with the reason; or closed (run out, turned off, joined another way,
 * or its key already traded). A spent key (`spentClaimHash`) still finds its request and
 * reads `closed`, never `in`; anything else answers 404, as a key that matches nothing.
 */
export async function claimJoinRequest(db: Database, token: string, key: string, now = new Date()) {
  const [id, secret] = key.split(".");
  const nothing = () => new NotFoundError("Nothing waits for this page");
  if (!id || !secret || !UUID.test(id)) throw nothing();
  const link = await findInviteLink(db, token);
  const [row] = await db.select().from(requests).where(eq(requests.id, id));
  if (!link || !row || row.linkId !== link.link.id || !row.claimHash) throw nothing();
  const live = sha256(secret);
  if (!safeEqual(row.claimHash, live)) {
    if (safeEqual(row.claimHash, spentClaimHash(live))) return { status: "closed" as const };
    throw nothing();
  }
  if (isWaiting(row, now)) return { status: "pending" as const };
  // The page checks every 15 s while open: a key nobody came back with for a day signs in no one.
  if ((row.decidedAt?.getTime() ?? 0) < now.getTime() - DAY_MS) return { status: "closed" as const };
  // Another page with the same key may have traded it a moment ago.
  const trade = async () =>
    (
      await db
        .update(requests)
        .set({ claimHash: spentClaimHash(live) })
        .where(and(eq(requests.id, row.id), eq(requests.claimHash, live)))
        .returning({ id: requests.id })
    ).length > 0;
  // Live after an approval only when it made the account or invited one already there (`approveJoinRequest` spends
  // it otherwise). The invitation comes first: a request can name an account it didn't make.
  if (row.status === "approved" && row.invitationId) {
    const [invitation] = await db
      .select({ acceptedAt: organizationInvitations.acceptedAt, expiresAt: organizationInvitations.expiresAt })
      .from(organizationInvitations)
      .where(eq(organizationInvitations.id, row.invitationId));
    if (!invitation || invitation.acceptedAt || invitation.expiresAt <= now || !(await trade())) {
      return { status: "closed" as const };
    }
    return { status: "invited" as const, invitationId: row.invitationId };
  }
  if (row.status === "approved" && row.userId) {
    if (!(await trade())) return { status: "closed" as const };
    return { status: "in" as const, userId: row.userId, orgId: row.orgId };
  }
  if (row.status === "denied") return { status: "denied" as const, reason: row.reason };
  return { status: "closed" as const };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A member who may not invite suggests someone (ADR 0090): a request with no link and no proof, from them, which the
 * people who may invite answer as any other. Approving it sends an email invitation: nobody proved the address. At
 * most 20 suggestions wait in a workspace and 5 from one member (`join.full`), apart from the asks through a link.
 */
export async function suggestPerson(
  deps: Deps,
  actorId: string,
  orgId: string,
  input: { email: string; note?: string | null },
  now = new Date(),
) {
  const { db } = deps;
  const actor = await getMembership(db, actorId, orgId);
  if (!actor) throw new ForbiddenError();
  assertInviting(actor);
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@,;:<>()[\]"]+@[^\s@,;:<>()[\]"]+\.[^\s@,;:<>()[\]"]+$/.test(email)) {
    throw new ValidationError("That doesn't look like an email address", "join.invalid_email");
  }
  const name = oneLine(email.split("@")[0] ?? "", JOIN_NAME_MAX) || email;
  const note = oneLine(input.note ?? "", JOIN_NOTE_MAX) || null;
  const admins = (await adminIds(db, orgId, "invite_people")).filter((id) => id !== actorId);
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  const [me] = await db.select({ name: users.name, locale: users.locale }).from(users).where(eq(users.id, actorId));
  const row = await db.transaction(async (tx) => {
    await lockRequests(tx, orgId);
    if (await addressIsMember(tx, orgId, email)) throw new ConflictError("Already in this workspace", "join.member");
    const [invited] = await tx
      .select({ id: organizationInvitations.id })
      .from(organizationInvitations)
      .where(
        and(
          eq(organizationInvitations.orgId, orgId),
          eq(organizationInvitations.email, email),
          isNull(organizationInvitations.acceptedAt),
          gt(organizationInvitations.expiresAt, now),
        ),
      );
    if (invited) throw new ConflictError("This person already has an invitation", "join.invited");
    const [latest] = await tx
      .select()
      .from(requests)
      .where(and(eq(requests.orgId, orgId), eq(requests.email, email)))
      .orderBy(desc(requests.createdAt))
      .limit(1);
    if (latest && isWaiting(latest, now)) {
      throw new ConflictError("Someone already asked for this person", "join.waiting");
    }
    // Suggestions have room of their own, apart from the asks, and one member fills only part of it.
    if ((await waitingCount(tx, orgId, now, suggestions)) >= MAX_PENDING_SUGGESTIONS) throw fullError();
    if ((await waitingCount(tx, orgId, now, eq(requests.suggestedByUserId, actorId))) >= MAX_SUGGESTIONS_PER_MEMBER) {
      throw new ConflictError("You have many suggestions waiting. Try again once some are answered.", "join.full");
    }
    const values = {
      linkId: null,
      userId: null,
      email,
      name,
      note,
      locale: me?.locale ?? null,
      status: "pending" as const,
      role: null,
      reason: null,
      decidedByUserId: null,
      decidedAt: null,
      invitationId: null,
      suggestedByUserId: actorId,
      passwordHash: null,
      claimHash: null,
      outsideOf: null,
      verifiedAt: null,
      expiresAt: new Date(now.getTime() + JOIN_REQUEST_TTL_DAYS * DAY_MS),
      createdAt: now,
    };
    // A request that ran out still holds the address's one waiting slot: it starts over.
    const [saved] =
      latest?.status === "pending"
        ? await tx.update(requests).set(values).where(eq(requests.id, latest.id)).returning()
        : await tx
            .insert(requests)
            .values({ orgId, ...values })
            .returning();
    if (!saved) throw new Error("join request insert returned nothing");
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "join_request.suggested",
      target: { type: "join_request", id: saved.id },
      details: { emailDomain: email.split("@")[1] ?? "" },
    });
    return saved;
  });
  await noticeAdmins(deps, orgId, admins, org?.name ?? "", email, now, me?.name ? { suggestedBy: me.name } : {});
  return { id: row.id };
}

/** The suggestions a member made that still wait (ADR 0090), newest first. */
export async function listMySuggestions(db: Database, actorId: string, orgId: string, now = new Date()) {
  if (!(await getMembership(db, actorId, orgId))) throw new ForbiddenError();
  return db
    .select({ id: requests.id, email: requests.email, note: requests.note, createdAt: requests.createdAt })
    .from(requests)
    .where(
      and(
        eq(requests.orgId, orgId),
        eq(requests.suggestedByUserId, actorId),
        eq(requests.status, "pending"),
        gt(requests.expiresAt, now),
      ),
    )
    .orderBy(desc(requests.createdAt));
}

/** Takes back a suggestion that still waits (its author only, ADR 0090): it closes, telling nobody. */
export async function cancelSuggestion(deps: Deps, actorId: string, orgId: string, id: string, now = new Date()) {
  const [row] = await deps.db
    .update(requests)
    .set({ status: "closed", decidedByUserId: actorId, decidedAt: now })
    .where(
      and(
        eq(requests.orgId, orgId),
        eq(requests.id, id),
        eq(requests.suggestedByUserId, actorId),
        eq(requests.status, "pending"),
      ),
    )
    .returning({ id: requests.id });
  if (!row) throw new NotFoundError("This suggestion doesn't wait anymore");
  await settleJoinRequests(deps, orgId, now);
}

/**
 * The operator API asks to let an account in as an outside collaborator (ADR 0191): someone working for the workspace
 * from outside it (`outsideOf`: who they work for), who takes no seat. It files a request the people who may invite
 * answer as any other, and tells them the way `askToJoin` does. Asking again while it waits returns the request as it
 * is. Refused for someone already in (`join.member`), while another request waits for their address
 * (`join.waiting`): that one is answered first, for an account blocked or waiting for its deletion
 * (`outside_access.account_closed`), and once 50 outside requests wait in the workspace (`join.full`), counted apart
 * from the asks through a link.
 */
export async function requestOutsideAccess(
  /** `publicUrl`: this server's address, for the links in the email to the people who answer. */
  deps: Deps & { publicUrl: string },
  input: { orgId: string; userId: string; outsideOf: string; note?: string | null },
  now = new Date(),
) {
  const { db } = deps;
  const { orgId, userId } = input;
  const outsideOf = input.outsideOf.trim();
  if (outsideOf.length < 1 || outsideOf.length > OUTSIDE_OF_MAX) {
    throw new ValidationError(`Who they work for takes 1 to ${OUTSIDE_OF_MAX} characters`);
  }
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId));
  if (!org) throw new NotFoundError("No workspace with this id");
  const account = await accountOf(db, userId);
  if (!account) throw new NotFoundError("No account with this id");
  if (!account.open) throw outsideClosed();
  const email = account.email.toLowerCase();
  const name = oneLine(account.name, JOIN_NAME_MAX) || oneLine(email.split("@")[0] ?? "", JOIN_NAME_MAX);
  const admins = await adminIds(db, orgId, "invite_people");
  const filed = await db.transaction(async (tx) => {
    await lockRequests(tx, orgId);
    if (await isMember(tx, orgId, userId)) {
      throw new ConflictError("This person is already in this workspace", "join.member");
    }
    const [latest] = await tx
      .select()
      .from(requests)
      .where(and(eq(requests.orgId, orgId), eq(requests.email, email)))
      .orderBy(desc(requests.createdAt))
      .limit(1);
    if (latest && isWaiting(latest, now)) {
      if (latest.outsideOf === null) {
        throw new ConflictError("A request to join already waits for this address", "join.waiting");
      }
      return { row: latest, created: false };
    }
    if ((await waitingCount(tx, orgId, now, outsideRequests)) >= MAX_PENDING_OUTSIDE_REQUESTS) throw fullError();
    const values = {
      linkId: null,
      userId,
      email,
      name,
      note: oneLine(input.note ?? "", JOIN_NOTE_MAX) || null,
      locale: account.locale,
      status: "pending" as const,
      role: null,
      reason: null,
      decidedByUserId: null,
      decidedAt: null,
      invitationId: null,
      suggestedByUserId: null,
      passwordHash: null,
      claimHash: null,
      outsideOf,
      // The operator vouches for who they are: nothing is left for the address to prove.
      verifiedAt: now,
      expiresAt: new Date(now.getTime() + JOIN_REQUEST_TTL_DAYS * DAY_MS),
      createdAt: now,
    };
    // A request that ran out still holds the address's one waiting slot: it starts over.
    const [row] =
      latest?.status === "pending"
        ? await tx.update(requests).set(values).where(eq(requests.id, latest.id)).returning()
        : await tx
            .insert(requests)
            .values({ orgId, ...values })
            .returning();
    if (!row) throw new Error("join request insert returned nothing");
    await emailAdmins(tx, deps.publicUrl, row, org.name, admins, now);
    return { row, created: true };
  });
  if (filed.created) await noticeAdmins(deps, orgId, admins, org.name, name, now, { outsideOf });
  return filed.row;
}

/**
 * The operator API ends an account's outside access to a workspace (ADR 0191): its request still waiting closes, and
 * an outside collaborator is taken out as anyone removed is (`removeOutsideMember`). Never an ordinary member
 * (`outside_access.member`), refused before anything changes. With neither, nothing changes.
 */
export async function endOutsideAccess(deps: Deps, orgId: string, userId: string, now = new Date()) {
  if (!(await orgExists(deps.db, orgId))) throw new NotFoundError("No workspace with this id");
  const closed = await deps.db.transaction(async (tx) => {
    await lockRequests(tx, orgId);
    await lockOrgMembers(tx, orgId);
    const [member] = await tx
      .select({ outsideOf: organizationMembers.outsideOf })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
    if (member && member.outsideOf === null) {
      throw new ConflictError(
        "This person is a member of the workspace, not an outside collaborator: someone in the workspace removes them.",
        "outside_access.member",
      );
    }
    const rows = await tx
      .update(requests)
      .set({ status: "closed", decidedAt: now, passwordHash: null })
      .where(
        and(
          eq(requests.orgId, orgId),
          eq(requests.userId, userId),
          eq(requests.status, "pending"),
          gt(requests.expiresAt, now),
          isNotNull(requests.outsideOf),
        ),
      )
      .returning({ id: requests.id });
    if (rows.length > 0) await recordOperatorEvent(tx, { type: "outside_access.ended", orgId, data: { userId } });
    return rows.length > 0;
  });
  if (closed) await settleJoinRequests(deps, orgId, now);
  const removed = await removeOutsideMember(deps.db, orgId, userId, { pubsub: deps.pubsub });
  return { closed, removed };
}

/**
 * A workspace's outside collaborators (ADR 0191), for the operator API: the requests still waiting for an answer, then
 * the people in, each oldest first. Null: no such workspace.
 */
export async function listOutsideAccess(db: Database, orgId: string, now = new Date()) {
  if (!(await orgExists(db, orgId))) return null;
  // ponytail: one page, a workspace has a handful; keyset pages like the members' read if one ever has hundreds.
  const [waiting, members] = await Promise.all([
    db
      .select({ userId: requests.userId, outsideOf: requests.outsideOf, since: requests.createdAt })
      .from(requests)
      .where(
        and(
          eq(requests.orgId, orgId),
          eq(requests.status, "pending"),
          gt(requests.expiresAt, now),
          isNotNull(requests.outsideOf),
        ),
      )
      .orderBy(asc(requests.createdAt)),
    db
      .select({
        userId: organizationMembers.userId,
        outsideOf: organizationMembers.outsideOf,
        since: organizationMembers.createdAt,
      })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.orgId, orgId), isNotNull(organizationMembers.outsideOf)))
      .orderBy(asc(organizationMembers.createdAt)),
  ]);
  const people = (rows: typeof waiting, state: "pending" | "member") =>
    rows.flatMap((r) =>
      r.userId && r.outsideOf ? [{ userId: r.userId, outsideOf: r.outsideOf, state, since: r.since }] : [],
    );
  return [...people(waiting, "pending"), ...people(members, "member")];
}

/**
 * Tells whoever sent an email invitation that it was accepted (ADR 0090): one notice in their inbox per person who
 * joined, never a push.
 */
export async function noticeInvitationAccepted(
  deps: Deps,
  input: { orgId: string; inviterId: string | null; userId: string },
  now = new Date(),
) {
  if (!input.inviterId || input.inviterId === input.userId) return;
  const [person] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, input.userId));
  const [org] = await deps.db
    .select({ name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.orgId));
  await notify(
    { ...deps, now: () => now },
    {
      orgId: input.orgId,
      userIds: [input.inviterId],
      kind: "invitation_accepted",
      groupKey: `invitation_accepted:${input.userId}`,
      actor: { type: "user", id: input.userId },
      source: { label: org?.name ?? "" },
      latest: { title: person?.name ?? "" },
    },
  ).catch(() => []);
}

/**
 * Turns an invitation link off (`manage_members`): nobody new can ask with it, and the requests made through it
 * close without emailing anyone, which is how an admin cleans up after a link leaked.
 */
export async function turnOffInviteLink(deps: Deps, actorId: string, orgId: string, linkId: string, now = new Date()) {
  await requirePermission(deps.db, actorId, orgId, "invite_people");
  const closed = await deps.db.transaction(async (tx) => {
    // The lock a request is filed under: one filed meanwhile either sees the link off or is closed here.
    await lockRequests(tx, orgId);
    const [link] = await tx
      .select({ id: organizationInviteLinks.id, revokedAt: organizationInviteLinks.revokedAt })
      .from(organizationInviteLinks)
      .where(and(eq(organizationInviteLinks.orgId, orgId), eq(organizationInviteLinks.id, linkId)))
      .for("update");
    if (!link) throw new NotFoundError("Invitation link not found");
    if (link.revokedAt) return 0;
    await tx.update(organizationInviteLinks).set({ revokedAt: now }).where(eq(organizationInviteLinks.id, linkId));
    const rows = await tx
      .update(requests)
      .set({ status: "closed", decidedByUserId: actorId, decidedAt: now, passwordHash: null })
      .where(and(eq(requests.orgId, orgId), eq(requests.linkId, linkId), eq(requests.status, "pending")))
      .returning({ id: requests.id });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "invite_link.turned_off",
      target: { type: "invite_link", id: linkId },
      details: { closed: rows.length },
    });
    return rows.length;
  });
  await settleJoinRequests(deps, orgId, now);
  return { closed };
}

/**
 * Daily: closes the outside collaborators' requests that ran out, each told once to the operator
 * (`outside_access.ended`, ADR 0191), deletes requests answered, closed or run out more than 90 days ago, and closes
 * the admins' notices of workspaces where nothing waits anymore (requests that ran out). Codes go a day after both their times pass, their
 * counts after a day, and so does a code's email the job couldn't delete (a worker that died sending it). Returns
 * how many requests were deleted.
 */
export async function pruneJoinRequests(deps: Deps, now = new Date()) {
  const dayAgo = new Date(now.getTime() - DAY_MS);
  await deps.db
    .delete(codes)
    .where(and(lt(codes.expiresAt, dayAgo), or(isNull(codes.verifiedUntil), lt(codes.verifiedUntil, dayAgo))));
  await deps.db.delete(codeEvents).where(lt(codeEvents.at, dayAgo));
  await deps.db
    .delete(outbox)
    .where(
      and(
        eq(outbox.kind, "email.send"),
        or(...Object.values(CODE_EMAILS).map((key) => like(outbox.dedupeKey, `email:${key}:%`))),
        lt(outbox.createdAt, dayAgo),
      ),
    );
  // What a request kept for its approval goes once nothing can use it (ADR 0090): a password nobody approved in time
  // the day its request runs out, with the page's key; an answered request's password at once, and its key a day
  // after the answer (the page checks every 15 s while open).
  const pending = eq(requests.status, "pending");
  const keyGoes = or(pending, lt(requests.decidedAt, dayAgo));
  await deps.db
    .update(requests)
    .set({ passwordHash: null, claimHash: sql`case when ${keyGoes} then null else ${requests.claimHash} end` })
    .where(
      or(
        and(pending, lt(requests.expiresAt, now), or(isNotNull(requests.passwordHash), isNotNull(requests.claimHash))),
        and(ne(requests.status, "pending"), isNotNull(requests.passwordHash)),
        and(ne(requests.status, "pending"), lt(requests.decidedAt, dayAgo), isNotNull(requests.claimHash)),
      ),
    );
  await deps.db.transaction(async (tx) => {
    const ranOut = await tx
      .update(requests)
      .set({ status: "closed", decidedAt: requests.expiresAt, passwordHash: null })
      .where(and(pending, lt(requests.expiresAt, now), isNotNull(requests.outsideOf), isNotNull(requests.userId)))
      .returning({ orgId: requests.orgId, userId: requests.userId });
    await recordOperatorEvent(
      tx,
      ...ranOut.map((r) => ({ type: "outside_access.ended" as const, orgId: r.orgId, data: { userId: r.userId } })),
    );
  });
  const cutoff = new Date(now.getTime() - JOIN_REQUEST_KEEP_DAYS * DAY_MS);
  const gone = await deps.db
    .delete(requests)
    .where(
      or(
        and(ne(requests.status, "pending"), lt(requests.decidedAt, cutoff)),
        and(eq(requests.status, "pending"), lt(requests.expiresAt, cutoff)),
      ),
    )
    .returning({ id: requests.id });
  const open = await deps.db
    .selectDistinct({ orgId: notifications.orgId })
    .from(notifications)
    .where(and(eq(notifications.kind, "join_request"), isNull(notifications.doneAt)));
  for (const { orgId } of open) await settleJoinRequests(deps, orgId, now);
  return gone.length;
}

/**
 * Someone opened an expired email invitation and asks for a new one (public: the token is the proof). The person
 * who invited them is told by email; if they can no longer invite, the org's admins are. Once per invitation, and
 * never from a workspace closed to its people (suspended or being deleted). An invitation link has no such request:
 * whoever holds one asks to join instead (ADR 0068).
 */
export async function requestNewInvitation(db: Database, publicUrl: string, token: string, now = new Date()) {
  const [invitation] = await db
    .select()
    .from(organizationInvitations)
    .where(eq(organizationInvitations.tokenHash, sha256(token)));
  if (!invitation) throw new NotFoundError("Invitation not found");
  if (invitation.acceptedAt) throw new ConflictError("This invitation was already accepted");
  if (invitation.expiresAt > now) throw new ConflictError("This invitation is still valid");
  const inviterId = invitation.invitedByUserId;
  const inviter = inviterId ? await getMembership(db, inviterId, invitation.orgId) : null;
  const recipientIds =
    inviter && inviterId && can(inviter, "invite_people")
      ? [inviterId]
      : await adminIds(db, invitation.orgId, "invite_people");
  const [org] = await db
    .select({ name: organizations.name, closed: closedOrg })
    .from(organizations)
    .where(eq(organizations.id, invitation.orgId));
  if (!org || org.closed || recipientIds.length === 0) return;
  const people = await db
    .select({ email: users.email, locale: users.locale })
    .from(users)
    .where(inArray(users.id, recipientIds));
  const groups = emailsByLocale(
    people.map((p) => ({ email: p.email, locale: emailLocale(p.locale) })),
    `invite-request:${invitation.id}`,
  );
  for (const { locale, to, key } of groups) {
    await queueEmail(db, {
      orgId: invitation.orgId,
      key,
      to,
      template: {
        kind: "invite_request",
        locale,
        orgName: org.name,
        email: invitation.email,
        url: `${base(publicUrl)}/org/${invitation.orgId}/settings/members`,
        ...(await modeStamp(db, invitation.orgId)),
      },
    });
  }
}
