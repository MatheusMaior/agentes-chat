import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { type PubSub, type RateLimiter, retryInSeconds } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  inArray,
  lte,
  ne,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { maskEmail } from "@agenteschat/i18n/format";
import { dropMeetingGoogle } from "../calls/meeting-proof";
import { CODE_ALPHABET, newConfirmationCode } from "../codes";
import { sha256 } from "../crypto";
import { emailAssistant, emailLocale, queueEmail } from "../email";
import { ConflictError, ForbiddenError, NotFoundError, TooManyError } from "../errors";
import { publishUserEvent } from "../events";
import { firstName } from "../format";
import { isEmailAddress, mailboxOf } from "../mail/text";
import { recordOperatorEvent } from "../operator-events";
import { getMembership, listMemberships, requestLocale, type SignupPolicy } from "../organizations";
import { personLocale } from "../requester";
import { lodiFor, postFromLodi } from "../right-hand-proactive";
import { accountClosed, orgStanding, workRefusal } from "../standing";
import { allSurfaces, replyInApp, type SurfaceConfig, surfaceAllowed, surfaceById, surfaceOn } from "./config";
import { type NudgeSettings, nudgeOf, unreadFor } from "./nudge";
import { sendSignUpCode, spendSignUpCode, surfaceSignUpOpen } from "./sign-up-codes";

/**
 * Links between a sender on the outside chat surface and an account (ADR 0187): a code minted in the app, typed on
 * the surface and claimed by its service (a `pending` link), then confirmed in the app (`active`). A sender may also
 * ask from the surface to link the account of an email address (`requestLink`): the same pending link, confirmed in
 * the app with two digits only the chat shows. Ended links are deleted. A pending link older than `PENDING_LINK_MS`
 * counts as gone wherever it is read; no job sweeps it.
 *
 * An account has one active link. A sender may hold one to each of up to `ACCOUNTS_PER_SENDER` accounts, each
 * confirmed in its own account's app, and talks to one of them at a time: the one link they chose (`senderLinks`).
 * An account added beside another is never chosen for them: whoever got a sender to type one code would otherwise
 * read what they write from then on.
 */

const { surfaceLinks, surfaceDeliveries, verifications, organizations, users } = schema;

export const LINK_CODE_TTL_MS = 10 * 60_000;
export const PENDING_LINK_MS = 10 * 60_000;
/** How long the "linked" email's "Not you? Unlink it" works. */
export const SURFACE_UNDO_MS = 7 * 24 * 3_600_000;

/** How many accounts one sender may be linked to at once. */
export const ACCOUNTS_PER_SENDER = 5;
/**
 * Requests from the surface that may wait for one account at once. Typed digits are checked against all of them, so
 * each one waiting is a chance in 90 that the person's digits are a stranger's: past this many, a new sender's request
 * is not recorded until one ends, and strangers may hold the account's places for their 10 minutes.
 */
export const REQUESTS_PER_ACCOUNT = 3;

export type SurfaceLinkRow = typeof surfaceLinks.$inferSelect;
/** A sender's active link with what names its account. */
export type SenderLink = SurfaceLinkRow & { email: string; name: string };
/** How an account is told apart from the sender's others: its address masked, and its name when it has one. */
export interface SurfaceAccount {
  email: string;
  name: string | null;
}
/** The account something on the surface is from: `current` when the sender talks to it now. */
export type SurfaceSpeaker = SurfaceAccount & { current: boolean };
export const surfaceAccountOf = (link: Pick<SenderLink, "email" | "name">): SurfaceAccount => ({
  email: maskEmail(link.email),
  name: link.name.trim() || null,
});
export type SurfaceLinkStatus = "pending" | "active" | "gone";

export interface SurfaceLinkView {
  id: string;
  status: "pending" | "active";
  display: string | null;
  profileName: string | null;
  /** The sender's picture on the surface (`https://`), when its service sent one. */
  avatarUrl: string | null;
  orgId: string | null;
  orgName: string | null;
  createdAt: string;
  confirmedAt: string | null;
  /** Pending only: when it stops counting. */
  expiresAt: string | null;
  /** Pending only: asked for from the surface, so confirming takes the two digits its chat shows, in one try. */
  asked: boolean;
  /** The same sender is linked to another account too. Never which one. */
  shared: boolean;
  /** The unread nudge's settings (ADR 0234). */
  nudge: NudgeSettings;
}

/** `publicUrl`: where the emails link to; absent or null on a server that sends no email, which sends none. */
type LinkDeps = { db: Database; pubsub?: PubSub; publicUrl?: string | null };

const CODE_LENGTH = 8;
const CODE_SHAPE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);
const codeId = (normalised: string) => `surface-link:${sha256(normalised)}`;
const undoId = (token: string) => `surface-undo:${sha256(token)}`;
/** What marks a pending link as asked for from the surface, and holds the hash of its digits. */
const REQUEST_PREFIX = "surface-request:";
const requestId = (linkId: string) => `${REQUEST_PREFIX}${linkId}`;
const digitsHash = (linkId: string, digits: string) => sha256(`${linkId}:${digits}`);
/**
 * How long a request's row outlives its link. The link's own 10 minutes end the request; the row must still be there
 * for all of them, or the link would confirm with no digits. Sign-in sweeps every expired row of the table on its own
 * clock, so a row that ran out with its link could go a moment before the link stops counting.
 */
const REQUEST_ROW_MARGIN_MS = 24 * 3_600_000;
/** Joins a link to its request's row. */
const requestOfLink = eq(verifications.identifier, sql`${REQUEST_PREFIX} || ${surfaceLinks.id}::text`);
const pendingSince = () => new Date(Date.now() - PENDING_LINK_MS);
const pendingExpiry = (createdAt: Date) => new Date(createdAt.getTime() + PENDING_LINK_MS);

/** A typed code as stored: upper-cased, without spaces or dashes, 8 letters of the alphabet; anything else is null. */
export function normalizeLinkCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  return CODE_SHAPE.test(code) ? code : null;
}

/**
 * The surface `id` names (`allSurfaces`), or with no `id` the one replies are read on (`surfaceOn`). `surface.off`
 * (404) when there is none.
 */
export function requireSurface(id?: string | null): SurfaceConfig {
  const surface = id === undefined ? surfaceOn() : surfaceById(id);
  if (!surface) throw new NotFoundError("Outside chat surfaces are off on this server", "surface.off");
  return surface;
}

const changed = (deps: LinkDeps, link: Pick<SurfaceLinkRow, "id" | "orgId" | "userId">, status: SurfaceLinkStatus) =>
  link.orgId
    ? publishUserEvent(deps.pubsub, link.orgId, link.userId, { type: "surface_link.changed", linkId: link.id, status })
    : Promise.resolve();

/** Pending links of the account that no longer count: deleted by its next mint or claim. */
const dropStalePending = (db: Executor, userId: string) =>
  db
    .delete(surfaceLinks)
    .where(
      and(
        eq(surfaceLinks.userId, userId),
        eq(surfaceLinks.status, "pending"),
        lte(surfaceLinks.createdAt, pendingSince()),
      ),
    );

/**
 * A code the person types on the surface to link it to their account, answering in `orgId`. Earlier codes keep
 * working until they expire. `forbidden` when not a member; `surface.no_assistant` when the right hand there may not
 * talk to them.
 */
export async function mintLinkCode(db: Database, userId: string, orgId: string, surface = requireSurface()) {
  if (!(await getMembership(db, userId, orgId))) throw new ForbiddenError();
  if (!(await lodiFor(db, orgId, userId))) {
    throw new ConflictError("The assistant of this workspace can't talk to you", "surface.no_assistant");
  }
  await dropStalePending(db, userId);
  const code = newConfirmationCode();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS);
  await db.insert(verifications).values({
    id: randomUUID(),
    identifier: codeId(normalizeLinkCode(code) ?? code),
    value: JSON.stringify({ userId, orgId, surface: surface.id }),
    expiresAt,
    createdAt: now,
    updatedAt: now,
  });
  return { code, openUrl: surface.openUrl.replace("{text}", encodeURIComponent(code)), expiresAt };
}

function codeValue(value: string): { userId: string; orgId: string } | null {
  try {
    const v = JSON.parse(value) as Record<string, unknown>;
    return typeof v.userId === "string" && typeof v.orgId === "string" ? { userId: v.userId, orgId: v.orgId } : null;
  } catch {
    return null;
  }
}

/**
 * A code arrived from a sender on the surface: spent at once, it makes a pending link the person confirms in the app.
 * A wrong, used or expired code is the same `surface.code_gone`. A sender linked to other accounts may add this one;
 * `surface.accounts_full` when they already have `ACCOUNTS_PER_SENDER`, which leaves the code unspent. The caller
 * counts claims before (wrong codes count too).
 */
export async function claimLink(
  deps: LinkDeps,
  input: {
    externalId: string;
    display: string | null;
    profileName: string | null;
    avatarUrl?: string | null;
    code: string;
  },
  surface = requireSurface(),
) {
  const normalised = normalizeLinkCode(input.code);
  // A code is for the surface it was minted for: one minted before codes named theirs is the chat surface's.
  const codeSurface = sql`coalesce((${verifications.value})::jsonb ->> 'surface', ${surfaceOn()?.id ?? ""})`;
  const link = await deps.db.transaction(async (tx) => {
    // The delete is the single use: a second claim of the same code waits for this one and finds nothing.
    const [row] = normalised
      ? await tx
          .delete(verifications)
          .where(
            and(
              eq(verifications.identifier, codeId(normalised)),
              gt(verifications.expiresAt, new Date()),
              eq(codeSurface, surface.id),
            ),
          )
          .returning()
      : [];
    const owner = row ? codeValue(row.value) : null;
    if (!owner) throw new NotFoundError("This code is wrong, used or expired", "surface.code_gone");
    // Thrown inside the transaction, so the code is not spent. Confirming checks it again, under the sender's lock.
    if (await senderFull(tx, input.externalId, owner.userId, surface)) throw accountsFull();
    await dropStalePending(tx, owner.userId);
    const [inserted] = await tx
      .insert(surfaceLinks)
      .values({
        userId: owner.userId,
        surface: surface.id,
        externalId: input.externalId,
        display: input.display,
        profileName: input.profileName,
        avatarUrl: input.avatarUrl ?? null,
        status: "pending",
        orgId: owner.orgId,
      })
      .returning();
    if (!inserted) throw new Error("surface link not written");
    return inserted;
  });
  await changed(deps, link, "pending");
  return { link, expiresAt: pendingExpiry(link.createdAt), locale: await personLocale(deps.db, link.userId) };
}

/** One sender's tries to reach an account in an hour, codes typed and links asked for together. */
export const SURFACE_TRIES_PER_SENDER = { limit: 5, windowMs: 3_600_000 };
export const senderTriesKey = (externalId: string) => `surface:claim:${sha256(externalId)}`;
/** In a day: the links a sender may ask for, and apart from it the request emails an address gets. */
export const LINK_REQUESTS_PER_DAY = { limit: 3, windowMs: 24 * 3_600_000 };

/**
 * A sender asks, from the surface's own form, to link the account of `email`. The answer is the same whatever the
 * address: two digits for the service to show in the chat, and when they stop working. Whether anything was recorded
 * shows nowhere in it: not for an address with no account, an account that may not link, an account with
 * `REQUESTS_PER_ACCOUNT` requests waiting, a sender already linked to `ACCOUNTS_PER_SENDER` other accounts, or a limit
 * reached (5 tries an hour and 3 requests a day per sender). Only the cap shared by every sender refuses
 * (`surface.busy`), before the address is read. A sender asking again while its own request waits gets new digits
 * for it, and its earlier ones stop working: the digits its chat shows last always work.
 *
 * Recorded, it is a pending link in the account's oldest workspace the surface can answer in, with the hash of the
 * digits beside it, and an email to the account that opens the app's settings on the confirm step (3 emails a day
 * per address, whoever asks). Nothing makes it active but `confirmLink` with the right digits, from that account's
 * signed-in session.
 *
 * Nothing a sender does for an address keeps another sender's request for it from being recorded: each sender's
 * request waits apart, and a spent day of emails stops only the email. Only a request that is recorded takes one of
 * the day's emails, so a sender asking again while its own waits takes none. Who asks is never known to be the
 * account's person, so a stranger asking first, or often, must cost that person as little as a limit allows: at most
 * `REQUESTS_PER_ACCOUNT` places, each for its 10 minutes.
 *
 * With `signUp`, on a server that sends email, an address with no account gets a code instead, from the same day's
 * emails, when anyone may sign up (`surfaceSignUpOpen`): `confirmSignUp` takes it. So does the proven address of an
 * account with no workspace at all, whoever may sign up, and typing the code makes its personal workspace. An account
 * whose workspaces' assistants may not talk to it gets an email that says so, from the same day's emails, and nothing
 * is recorded. The answer is no different.
 *
 * The address is kept nowhere but in the email on its way: the limits' keys are hashes, and a failure is rethrown
 * without the query that names it. `link` is for the caller's audit row and `mailed` for its wake of the workers:
 * neither goes in the answer.
 */
export async function requestLink(
  deps: LinkDeps & {
    rateLimiter: RateLimiter;
    warn?: (message: string, data: Record<string, unknown>) => void;
    signUp?: SignupPolicy;
  },
  input: { externalId: string; display: string | null; profileName: string | null; email: string; locale?: string },
): Promise<{ digits: string; expiresAt: Date; link: SurfaceLinkRow | null; mailed: boolean }> {
  const surface = requireSurface();
  const now = new Date();
  // Never a leading zero, so the number reads the same typed or said aloud.
  const digits = String(randomInt(10, 100));
  const unrecorded = { digits, expiresAt: new Date(now.getTime() + PENDING_LINK_MS), link: null, mailed: false };
  const { rateLimiter } = deps;
  if (!(await rateLimiter.consume(senderTriesKey(input.externalId), SURFACE_TRIES_PER_SENDER)).allowed) {
    return unrecorded;
  }
  await takeSurfaceCap({ db: deps.db, rateLimiter, warn: deps.warn }, "claims");
  const sender = `surface:request:sender:${sha256(input.externalId)}`;
  if (!(await rateLimiter.consume(sender, LINK_REQUESTS_PER_DAY)).allowed) return unrecorded;
  const email = input.email.trim().toLowerCase();
  if (!surfaceAllowed(email)) return unrecorded;
  // Counted by mailbox: an address with a tag or other dots reaches the same person.
  const emailsKey = `surface:request:address:${sha256(mailboxOf(email))}`;
  let mailed = false;
  const record = async () => {
    const user = await accountOf(deps.db, email);
    if (!user) {
      const { signUp, publicUrl, db } = deps;
      if (!signUp || !publicUrl || !isEmailAddress(email) || !(await surfaceSignUpOpen(db, email, signUp))) return null;
      if ((await linksOfSender(db, input.externalId)).length >= ACCOUNTS_PER_SENDER) return null;
      mailed = await sendSignUpCode(
        { db, rateLimiter, publicUrl },
        {
          externalId: input.externalId,
          email,
          surface: surface.name,
          display: shownAs(input),
          locale: requestLocale(input.locale),
        },
        { key: emailsKey, ...LINK_REQUESTS_PER_DAY },
        now,
      );
      return null;
    }
    const [home] = await surfaceWorkspaces(deps.db, user.id);
    if (!home) {
      const { publicUrl, db } = deps;
      if (!publicUrl) return null;
      if ((await listMemberships(db, user.id)).length === 0) {
        // An account never set up (a sign-in that left the onboarding) proves its address with a code, as a new one
        // does: typing it makes its personal workspace (`confirmSignUp`). Only an address it proved: one it never did
        // may be a stranger's account waiting for its owner.
        // A blocked or deletion-pending account also lists no workspace: it is closed, not new.
        if (
          !user.emailVerified ||
          (await accountClosed(db, user.id)) ||
          (await linksOfSender(db, input.externalId)).length >= ACCOUNTS_PER_SENDER
        ) {
          return null;
        }
        mailed = await sendSignUpCode(
          { db, rateLimiter, publicUrl },
          {
            externalId: input.externalId,
            email,
            surface: surface.name,
            display: shownAs(input),
            locale: user.locale,
            account: true,
          },
          { key: emailsKey, ...LINK_REQUESTS_PER_DAY },
          now,
        );
      } else if ((await rateLimiter.consume(emailsKey, LINK_REQUESTS_PER_DAY)).allowed) {
        // Its workspaces' assistants may not talk to it: the person hears why, never the sender.
        mailed = true;
        await queueEmail(db, {
          orgId: null,
          key: `surface-unavailable:${sha256(input.externalId)}:${now.getTime()}`,
          to: [user.email],
          template: {
            kind: "surface_unavailable",
            locale: emailLocale(user.locale),
            surface: surface.name,
            display: shownAs(input),
            url: publicUrl,
          },
        });
      }
      return null;
    }
    if (await senderFull(deps.db, input.externalId, user.id)) return null;
    // Every request waiting for the account on the surface, this sender's among them when it asks again.
    const waiting = async (db: Executor) => {
      const rows = await db
        .select({ id: surfaceLinks.id, externalId: surfaceLinks.externalId })
        .from(surfaceLinks)
        .innerJoin(verifications, requestOfLink)
        .where(
          and(
            eq(surfaceLinks.userId, user.id),
            eq(surfaceLinks.surface, surface.id),
            eq(surfaceLinks.status, "pending"),
            gt(surfaceLinks.createdAt, pendingSince()),
          ),
        );
      return {
        own: rows.find((r) => r.externalId === input.externalId)?.id ?? null,
        full: rows.length >= REQUESTS_PER_ACCOUNT,
      };
    };
    const before = await waiting(deps.db);
    if (!before.own && before.full) return null;
    // Before the transaction: the limiter takes a connection of its own, never while this holds the lock below. Two
    // requests of one sender at the same moment may each take an email here and record one.
    const mailFrom =
      !before.own && deps.publicUrl && (await rateLimiter.consume(emailsKey, LINK_REQUESTS_PER_DAY)).allowed
        ? deps.publicUrl
        : null;
    return deps.db.transaction(async (tx) => {
      // One request recorded for an account at a time: a second one waits here, then counts the first.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`surface-request:${user.id}`}))`);
      const { own, full } = await waiting(tx);
      if (own) {
        // Asked again: the digits the chat shows last are the ones that work, from now, with no second email.
        const [link] = await tx
          .update(surfaceLinks)
          .set({ display: input.display, profileName: input.profileName, createdAt: now })
          // A confirm that just made it active, or ended it, leaves nothing to ask again for.
          .where(and(eq(surfaceLinks.id, own), eq(surfaceLinks.status, "pending")))
          .returning();
        if (!link) return null;
        await tx
          .update(verifications)
          .set({
            value: digitsHash(own, digits),
            expiresAt: new Date(unrecorded.expiresAt.getTime() + REQUEST_ROW_MARGIN_MS),
            updatedAt: now,
          })
          .where(eq(verifications.identifier, requestId(own)));
        return link;
      }
      if (full) return null;
      await dropStalePending(tx, user.id);
      const [link] = await tx
        .insert(surfaceLinks)
        .values({
          userId: user.id,
          surface: surface.id,
          externalId: input.externalId,
          display: input.display,
          profileName: input.profileName,
          status: "pending",
          orgId: home.orgId,
          createdAt: now,
        })
        .returning();
      if (!link) throw new Error("surface link not written");
      await tx.insert(verifications).values({
        id: randomUUID(),
        identifier: requestId(link.id),
        value: digitsHash(link.id, digits),
        expiresAt: new Date(unrecorded.expiresAt.getTime() + REQUEST_ROW_MARGIN_MS),
        createdAt: now,
        updatedAt: now,
      });
      if (mailFrom) {
        mailed = true;
        await queueEmail(tx, {
          orgId: null,
          key: requestId(link.id),
          to: [user.email],
          template: {
            assistant: await emailAssistant(tx, home.orgId),
            kind: "surface_request",
            locale: emailLocale(user.locale),
            surface: surface.name,
            display: shownAs(link),
            url: `${mailFrom.replace(/\/$/, "")}/org/${home.orgId}/settings/links?link=asked`,
          },
        });
      }
      return link;
    });
  };
  const link = await record().catch((error: unknown) => {
    // A failed query's message carries its parameters, the address among them: only its kind is passed on.
    throw new Error(`link request not recorded (${error instanceof Error ? error.name : "error"})`);
  });
  if (link) await changed(deps, link, "pending");
  return { ...unrecorded, link, mailed };
}

/**
 * The account of a typed address. Stored addresses are lower-case, as the sign-up writes them, but one written before
 * may not be: compared without case, an exact match first. Never widened to the mailbox's other spellings.
 */
async function accountOf(db: Executor, email: string) {
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      locale: users.locale,
      emailVerified: users.emailVerified,
    })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .orderBy(desc(sql`${users.email} = ${email}`))
    .limit(1);
  return user ?? null;
}

/** What `confirmSignUp` makes an account and its workspace with: the server's own sign-up and onboarding. */
export interface SurfaceSignUp {
  policy: SignupPolicy;
  /** An account with this proven address, as a sign-up makes one; null when it may not be made or the address has one. */
  createAccount: (input: { email: string; name: string; locale: string | null }) => Promise<string | null>;
  createWorkspace: (userId: string, name: string) => Promise<{ id: string; name: string }>;
}

/** Codes one sender may type in an hour. Each code also ends after 5 wrong tries. */
export const SIGN_UP_TRIES_PER_SENDER = { limit: 10, windowMs: 3_600_000 };

/**
 * The code a new address was emailed (`requestLink`), typed on the surface by the sender who asked: the account is
 * made as the app's own sign-up makes one, with a workspace of its own as the onboarding makes it, and the sender is
 * linked to it. An account the code went to because it has no workspace (`requestLink`) gets only the workspace.
 * `ready` is false while the workspace waits for its plan: its assistant answers only once its owner set it up in the
 * app.
 *
 * Until the right code, every refusal is one `surface.code_gone`: wrong, expired, out of tries, never sent, an address
 * whose account has a workspace or never proved it, sign-up closed. `surface.accounts_full`, only for the right code,
 * leaves it unspent.
 */
export async function confirmSignUp(
  deps: LinkDeps & {
    rateLimiter: RateLimiter;
    warn?: (message: string, data: Record<string, unknown>) => void;
    signUp: SurfaceSignUp;
  },
  input: {
    externalId: string;
    display: string | null;
    profileName: string | null;
    email: string;
    code: string;
    locale?: string;
  },
) {
  requireSurface();
  const { db, rateLimiter, signUp } = deps;
  const { externalId, display, profileName } = input;
  const tries = await rateLimiter.consume(`surface:code:${sha256(externalId)}`, SIGN_UP_TRIES_PER_SENDER);
  if (!tries.allowed) {
    throw new TooManyError("Too many codes from this sender", "surface.claim_limit", {
      retryIn: retryInSeconds(tries.resetAt),
    });
  }
  await takeSurfaceCap({ db, rateLimiter, warn: deps.warn }, "claims");
  const email = input.email.trim().toLowerCase();
  const gone = () => new NotFoundError("This code is wrong, used or expired", "surface.code_gone");
  const make = async () => {
    const proven = await db.transaction(async (tx) => {
      const right = await spendSignUpCode(tx, { externalId, email, code: input.code.replace(/\s/g, "") });
      // Thrown inside the transaction, so the code is not spent.
      if (right && (await linksOfSender(tx, externalId)).length >= ACCOUNTS_PER_SENDER) throw accountsFull();
      return right;
    });
    if (!proven || !surfaceAllowed(email)) throw gone();
    const known = await accountOf(db, email);
    const name = known?.name.trim() || profileName?.trim() || (email.split("@")[0] ?? email);
    let userId: string | null;
    if (known) {
      // An account the code went to as one never set up (`requestLink`), still with no workspace.
      if (
        !known.emailVerified ||
        (await accountClosed(db, known.id)) ||
        (await listMemberships(db, known.id)).length > 0
      )
        throw gone();
      userId = known.id;
    } else {
      if (!(await surfaceSignUpOpen(db, email, signUp.policy))) throw gone();
      userId = await signUp.createAccount({ email, name, locale: requestLocale(input.locale) });
    }
    if (!userId) throw gone();
    // The app names a personal workspace after the name its person gave. A chat profile's name is none they gave
    // here, and a workspace called by it reads as anyone's of that name: the app's word for one with no name instead.
    // An account an earlier chat sign-up made before its workspace failed carries that profile's name: none given.
    const given = known && known.name.trim() !== profileName?.trim() ? known.name.trim() : undefined;
    const workspaceName =
      (given && firstName(given)) || serverText(await personLocale(db, userId), "onboarding.personal.name");
    const workspace = await signUp.createWorkspace(userId, workspaceName);
    const link = await linkProvenAccount(deps, {
      userId,
      orgId: workspace.id,
      externalId,
      display,
      profileName,
    });
    return { link, orgName: workspace.name };
  };
  const { link, orgName } = await make().catch((error: unknown) => {
    if (error instanceof NotFoundError || error instanceof ConflictError || error instanceof ForbiddenError)
      throw error;
    // A failed query's message carries its parameters, the address among them: only its kind is passed on.
    throw new Error(`account not made from the surface (${error instanceof Error ? error.name : "error"})`);
  });
  return {
    link,
    orgName,
    locale: await personLocale(db, link.userId),
    ready: workRefusal(await orgStanding(db, link.orgId)) === null,
    ...(await accountAmong(db, link)),
  };
}

/**
 * What stays the person's when their sender's link moves to another workspace on a new row (a new code confirmed):
 * their nudge settings and the day's nudge (ADR 0234), and when they last wrote.
 */
const keptOf = (old: SurfaceLinkRow) => ({
  nudgeOn: old.nudgeOn,
  nudgeAfterHours: old.nudgeAfterHours,
  quietFrom: old.quietFrom,
  quietTo: old.quietTo,
  nudgedAt: old.nudgedAt,
  lastSeenAt: old.lastSeenAt,
});

/**
 * The person confirms a pending link in the app: it becomes the account's one active link on the surface, replacing
 * the old one (or moving this sender's link to another workspace), and the service is told to say so (`linked`). The
 * rest is `activate`'s.
 * A link asked for from the surface takes the `digits` its chat showed, in one try. Anyone may ask for the person's
 * address, so the app's prompt may name another sender's request than the one the person made: the digits are checked
 * against every request of theirs still waiting, and each request checked is spent. The one request whose digits they
 * are is confirmed, whichever `linkId` named. None: every request ends (`surface.digits_wrong`). Several, which a
 * guess must never pick between: every request ends too (`surface.digits_shared`), and the person asks again. No
 * digits spends nothing (`surface.digits_needed`). Digits for a link that was not asked for are refused
 * (`surface.link_gone`).
 */
export async function confirmLink(
  deps: LinkDeps,
  userId: string,
  linkId: string,
  digits?: string | null,
): Promise<SurfaceLinkView> {
  const surface = await linkSurface(deps.db, userId, linkId);
  if (!surface) throw new NotFoundError("This link is no longer waiting", "surface.link_gone");
  const waitingOf = and(
    eq(surfaceLinks.userId, userId),
    eq(surfaceLinks.surface, surface.id),
    eq(surfaceLinks.status, "pending"),
    gt(surfaceLinks.createdAt, pendingSince()),
  );
  // The right hand is asked before the transaction: its reads take a `Database`, not the transaction's handle. Typed
  // digits may confirm another waiting link than `linkId`, so each of their workspaces is asked.
  const orgIds = await deps.db.selectDistinct({ orgId: surfaceLinks.orgId }).from(surfaceLinks).where(waitingOf);
  const answersIn = new Map<string, string | null>();
  for (const { orgId } of orgIds) {
    if (orgId) answersIn.set(orgId, (await lodiFor(deps.db, orgId, userId))?.orgId ?? null);
  }
  const done = await deps.db.transaction(async (tx) => {
    // Every waiting link of the person, locked in one order so two confirms never deadlock.
    const waiting = await tx
      .select({ link: surfaceLinks, request: verifications.value })
      .from(surfaceLinks)
      .leftJoin(verifications, requestOfLink)
      .where(waitingOf)
      .orderBy(asc(surfaceLinks.id))
      .for("update", { of: surfaceLinks });
    const named = waiting.find((w) => w.link.id === linkId);
    if (!named) throw new NotFoundError("This link is no longer waiting", "surface.link_gone");
    if (named.request && !digits) {
      throw new ConflictError("This link takes the two digits shown on the surface", "surface.digits_needed");
    }
    // Digits typed for a link with no request on record: its row is gone, so nothing can vouch for them.
    if (!named.request && digits) throw new NotFoundError("This link is no longer waiting", "surface.link_gone");
    let chosen = named.link;
    let spent: SurfaceLinkRow[] = [];
    if (digits) {
      const asked = waiting.filter((w) => w.request !== null);
      // Deleting the requests is their one try. A refusal thrown below rolls it back, so only typed digits spend it.
      await tx.delete(verifications).where(
        inArray(
          verifications.identifier,
          asked.map((w) => requestId(w.link.id)),
        ),
      );
      const right = asked.filter((w) => w.request === digitsHash(w.link.id, digits));
      const [only] = right.length === 1 ? right : [];
      spent = asked.map((w) => w.link).filter((l) => l.id !== only?.link.id);
      if (spent.length) {
        await tx.delete(surfaceLinks).where(
          inArray(
            surfaceLinks.id,
            spent.map((l) => l.id),
          ),
        );
      }
      if (!only) return { refused: right.length ? ("shared" as const) : ("wrong" as const), spent };
      chosen = only.link;
    }
    const made = await activate(deps, tx, chosen, chosen.orgId ? (answersIn.get(chosen.orgId) ?? null) : null);
    // A surface whose replies stay in the app is never sent anything, this notice included.
    if (!replyInApp(surface)) {
      await tx.insert(surfaceDeliveries).values({ orgId: made.link.orgId, linkId: made.link.id, kind: "linked" });
    }
    return { ...made, spent };
  });
  for (const link of done.spent) await changed(deps, link, "gone");
  if ("refused" in done) {
    if (done.refused === "shared") {
      throw new ConflictError(
        "Two waiting requests share these digits: the requests are canceled",
        "surface.digits_shared",
      );
    }
    throw new ForbiddenError("Wrong digits: the request is canceled", "surface.digits_wrong");
  }
  await tellActivated(deps, done);
  const [view] = await viewsOf(deps.db, eq(surfaceLinks.id, done.link.id));
  if (!view) throw new NotFoundError("This link is no longer waiting", "surface.link_gone");
  return view;
}

type Activated = { link: SurfaceLinkRow & { orgId: string }; replaced: SurfaceLinkRow[]; told: SenderLink[] };

/** One change at a time to which accounts a sender is linked to and which of them they chose. Held to the commit. */
const lockSender = (tx: Executor, externalId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`surface-sender:${externalId}`}))`);

/**
 * `link` was just chosen: no other link of its sender stays chosen. With at most one chosen, whatever ends it leaves
 * none, so an older choice never takes over by itself what the sender meant for the account that ended.
 */
const forgetOtherChoices = (tx: Executor, link: SurfaceLinkRow) =>
  tx
    .update(surfaceLinks)
    .set({ chosenAt: null })
    .where(
      and(
        eq(surfaceLinks.surface, link.surface),
        eq(surfaceLinks.externalId, link.externalId),
        eq(surfaceLinks.status, "active"),
        ne(surfaceLinks.id, link.id),
      ),
    );

/**
 * Makes a pending link, whose account was proven, the account's one active link. The sender's links to other accounts
 * stay, up to `ACCOUNTS_PER_SENDER` in all (`surface.accounts_full`), and each of those accounts is emailed that
 * another one was linked to the same sender, never which (`tellActivated` says it in their apps). With another
 * account there, the sender goes on talking to the one they chose: only their own choice moves them
 * (`switchSenderWorkspace`); on a surface whose replies stay in the app, the latest confirm moves them. `answersIn`: the
 * pending link's workspace, when its right hand may talk to the account.
 */
async function activate(
  deps: LinkDeps,
  tx: Executor,
  pending: SurfaceLinkRow,
  answersIn: string | null,
): Promise<Activated> {
  const { userId } = pending;
  // One confirm at a time for a sender and for an account: the cap holds, and the account's old link goes once.
  await lockSender(tx, pending.externalId);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`surface-account:${userId}`}))`);
  const surface = surfaceById(pending.surface);
  const links = await linksOfSender(tx, pending.externalId, surface);
  const others = links.filter((l) => l.userId !== userId);
  if (others.length >= ACCOUNTS_PER_SENDER) throw accountsFull();
  if (!pending.orgId || !(await getMembership(tx, userId, pending.orgId))) {
    throw new ConflictError("You are not in this workspace", "surface.no_workspace");
  }
  if (answersIn !== pending.orgId) {
    throw new ConflictError("The assistant of this workspace can't talk to you", "surface.no_assistant");
  }
  // The account's old link, which is also this sender's when it only moves to another workspace.
  const replaced = await tx
    .delete(surfaceLinks)
    .where(
      and(
        eq(surfaceLinks.userId, userId),
        eq(surfaceLinks.surface, pending.surface),
        eq(surfaceLinks.status, "active"),
      ),
    )
    .returning();
  // The same sender moving to another workspace keeps their settings; a new sender starts with the defaults.
  const moved = replaced.find((old) => old.externalId === pending.externalId);
  const now = new Date();
  const [current] = links.filter((l) => l.chosenAt && surfaceAllowed(l.email, surface));
  const alone = !others.some((l) => surfaceAllowed(l.email, surface));
  const chosenAt = replyInApp(surface) || alone || current?.userId === userId ? now : null;
  const [active] = await tx
    .update(surfaceLinks)
    .set({ status: "active", confirmedAt: now, ...(moved ? keptOf(moved) : {}), chosenAt })
    .where(eq(surfaceLinks.id, pending.id))
    .returning();
  if (!active?.orgId) throw new Error("surface link not confirmed");
  if (chosenAt) await forgetOtherChoices(tx, active);
  if (deps.publicUrl) await queueLinkedEmail(tx, deps.publicUrl, active);
  // A link that only moves to another workspace adds no account: the others have nothing new to hear.
  const told = moved ? [] : others;
  if (deps.publicUrl) for (const other of told) await queueSharedEmail(tx, deps.publicUrl, other);
  return { link: { ...active, orgId: active.orgId }, replaced, told };
}

/** Once `activate` is committed: the account's open apps, and the sender's other accounts in their own (`tellShared`). */
async function tellActivated(deps: LinkDeps, { link, replaced, told }: Activated) {
  for (const old of replaced) await changed(deps, old, "gone");
  await changed(deps, link, "active");
  for (const other of told) await tellShared(deps, other);
}

/**
 * The sender's link to an account they just proved on the surface itself (`confirmSignUp`), answering in `orgId`: no
 * step in the app is left to wait for, and the service says it in its own answer, so nothing is queued for it to say.
 */
async function linkProvenAccount(
  deps: LinkDeps,
  input: { userId: string; orgId: string; externalId: string; display: string | null; profileName: string | null },
): Promise<SurfaceLinkRow & { orgId: string }> {
  const surface = requireSurface();
  const assistant = await lodiFor(deps.db, input.orgId, input.userId);
  const done = await deps.db.transaction(async (tx) => {
    const [pending] = await tx
      .insert(surfaceLinks)
      .values({ ...input, surface: surface.id, status: "pending" })
      .returning();
    if (!pending) throw new Error("surface link not written");
    return activate(deps, tx, pending, assistant?.orgId ?? null);
  });
  await tellActivated(deps, done);
  return done.link;
}

/**
 * Moves an active link to another workspace of its account, in place: the row stays, so its nudge settings and the
 * replies already tied to it stand. `who` says whose link it must be: the signed-in account's in the app, the sender's
 * on the surface. From the surface it is also the sender's choice of place: of their linked accounts, this link's
 * becomes the one they talk to (on `surface`, the chat surface when not given). Checked as a new code is: a member there (`surface.no_workspace`) whose right hand may
 * talk to them (`surface.no_assistant`). `surface.link_gone` when the link isn't theirs or active.
 */
export async function switchLinkWorkspace(
  deps: LinkDeps,
  who: { userId: string } | { externalId: string; surface?: SurfaceConfig },
  linkId: string,
  orgId: string,
): Promise<{ link: SurfaceLinkRow; view: SurfaceLinkView }> {
  // From the surface, its own links alone; in the app, the person's link on any surface the server bridges.
  const surfaces = "externalId" in who ? [(who.surface ?? requireSurface()).id] : allSurfaces().map((s) => s.id);
  if (surfaces.length === 0) requireSurface();
  const gone = () => new NotFoundError("This link is gone", "surface.link_gone");
  const mine = and(
    eq(surfaceLinks.id, linkId),
    inArray(surfaceLinks.surface, surfaces),
    eq(surfaceLinks.status, "active"),
    "userId" in who ? eq(surfaceLinks.userId, who.userId) : eq(surfaceLinks.externalId, who.externalId),
  );
  const [before] = await deps.db.select().from(surfaceLinks).where(mine);
  if (!before) throw gone();
  if (!(await getMembership(deps.db, before.userId, orgId))) {
    throw new ConflictError("You are not in this workspace", "surface.no_workspace");
  }
  if (!(await lodiFor(deps.db, orgId, before.userId))) {
    throw new ConflictError("The assistant of this workspace can't talk to you", "surface.no_assistant");
  }
  const link = await deps.db.transaction(async (tx) => {
    const choosing = "externalId" in who;
    if (choosing) await lockSender(tx, who.externalId);
    const [link] = await tx
      .update(surfaceLinks)
      .set({ orgId, ...(choosing ? { chosenAt: new Date() } : {}) })
      .where(mine)
      .returning();
    if (link && choosing) await forgetOtherChoices(tx, link);
    return link;
  });
  if (!link) throw gone();
  // Each workspace's open app hears it: the one left and the one that answers now.
  if (before.orgId !== orgId) await changed(deps, before, "active");
  await changed(deps, link, "active");
  const [view] = await viewsOf(deps.db, eq(surfaceLinks.id, link.id));
  if (!view) throw gone();
  return { link, view };
}

/** Cancels the person's pending link or ends their active one. `surface.link_gone` when it isn't theirs (or ran out). */
export async function removeLink(deps: LinkDeps, userId: string, linkId: string): Promise<void> {
  const [gone] = await deps.db
    .delete(surfaceLinks)
    .where(and(eq(surfaceLinks.id, linkId), eq(surfaceLinks.userId, userId)))
    .returning();
  if (!gone || (gone.status === "pending" && gone.createdAt <= pendingSince())) {
    throw new NotFoundError("This link is gone", "surface.link_gone");
  }
  await changed(deps, gone, "gone");
}

/**
 * The surface ends a sender's links: they asked, or their identity there changed. Every account's link and the
 * pending ones go, or only `linkId`'s when the sender asked to leave one account. A changed identity always ends them
 * all, and each account hears of it in its app and by email. `none` when no active link ended, so a second call
 * changes nothing.
 */
export async function unlinkExternal(
  deps: LinkDeps,
  externalId: string,
  reason: "asked" | "identity_changed",
  linkId?: string | null,
  surface = requireSurface(),
): Promise<"unlinked" | "none"> {
  const one = reason === "asked" ? linkId : null;
  // The delete and the emails commit together, so a retry that finds nothing left has nothing left to send.
  const { gone, active } = await deps.db.transaction(async (tx) => {
    await lockSender(tx, externalId);
    const gone = await tx
      .delete(surfaceLinks)
      .where(
        and(
          eq(surfaceLinks.surface, surface.id),
          eq(surfaceLinks.externalId, externalId),
          one ? eq(surfaceLinks.id, one) : undefined,
        ),
      )
      .returning();
    const active = gone.filter((l) => l.status === "active");
    // The person didn't ask: they hear it in the app and by email, since the surface no longer reaches them.
    if (reason === "identity_changed" && deps.publicUrl) {
      for (const link of active) {
        const [user] = await tx
          .select({ email: users.email, locale: users.locale })
          .from(users)
          .where(eq(users.id, link.userId));
        if (!user) continue;
        await queueEmail(tx, {
          orgId: null,
          key: `surface-unlinked:${link.id}`,
          to: [user.email],
          template: {
            assistant: await emailAssistant(tx, link.orgId),
            kind: "surface_unlinked",
            locale: emailLocale(user.locale),
            surface: surface.name,
            display: shownAs(link),
            url: link.orgId ? `${deps.publicUrl.replace(/\/$/, "")}/org/${link.orgId}/settings/links` : deps.publicUrl,
          },
        });
      }
    }
    return { gone, active };
  });
  for (const link of gone) await changed(deps, link, "gone");
  if (reason === "identity_changed") {
    for (const link of active) {
      if (!link.orgId) continue;
      // The unlink and its email stand even when this line can't be posted now; a retry would find no link.
      await postFromLodi(deps, link.orgId, link.userId, {
        bodyCode: "surfaceUnlinked",
        bodyParams: { surface: surface.name },
        push: true,
      }).catch(() => null);
    }
  }
  return active.length > 0 ? "unlinked" : "none";
}

/**
 * "Not you? Unlink it" from the "linked" email, through the undo page: once, within `SURFACE_UNDO_MS`, it ends that
 * link if it is still active. `surface.undo_gone` when used or run out.
 */
export async function undoSurfaceLink(
  deps: LinkDeps,
  token: string,
): Promise<{ unlinked: boolean; surface: string; display: string | null }> {
  // The delete is the single use: a second one at the same moment waits for this one and finds nothing.
  const [row] = await deps.db
    .delete(verifications)
    .where(eq(verifications.identifier, undoId(token)))
    .returning();
  const undo = row && row.expiresAt > new Date() ? undoValue(row.value) : null;
  if (!undo) throw new NotFoundError("This link expired or was already used", "surface.undo_gone");
  const gone = await deps.db
    .delete(surfaceLinks)
    .where(
      and(eq(surfaceLinks.id, undo.linkId), eq(surfaceLinks.userId, undo.userId), eq(surfaceLinks.status, "active")),
    )
    .returning();
  for (const link of gone) await changed(deps, link, "gone");
  // What the email named, kept with the token: the link may have ended before the undo.
  const surface = surfaceById(undo.surface ?? surfaceOn()?.id);
  return { unlinked: gone.length > 0, surface: surface?.name ?? "", display: undo.display };
}

function undoValue(
  value: string,
): { userId: string; linkId: string; display: string | null; surface: string | null } | null {
  try {
    const v = JSON.parse(value) as Record<string, unknown>;
    return typeof v.userId === "string" && typeof v.linkId === "string"
      ? {
          userId: v.userId,
          linkId: v.linkId,
          display: typeof v.display === "string" ? v.display : null,
          // A token minted before tokens named their surface is the chat surface's.
          surface: typeof v.surface === "string" ? v.surface : null,
        }
      : null;
  } catch {
    return null;
  }
}

/** How the emails name the sender: what the surface shows of them. */
const shownAs = (link: Pick<SurfaceLinkRow, "display" | "profileName" | "externalId">) =>
  link.display ?? link.profileName ?? link.externalId;

/** A single-use token that ends `link` from the undo page (`undoSurfaceLink`), and the page's address with it. */
async function mintUndo(tx: Executor, publicUrl: string, link: SurfaceLinkRow) {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  await tx.insert(verifications).values({
    id: randomUUID(),
    identifier: undoId(token),
    value: JSON.stringify({ userId: link.userId, linkId: link.id, display: shownAs(link), surface: link.surface }),
    expiresAt: new Date(now.getTime() + SURFACE_UNDO_MS),
    createdAt: now,
    updatedAt: now,
  });
  return { token, url: `${publicUrl.replace(/\/$/, "")}/email-undo?kind=surface&token=${token}` };
}

/** The "linked" email with its single-use undo token, in the confirming transaction. */
async function queueLinkedEmail(tx: Executor, publicUrl: string, link: SurfaceLinkRow) {
  const surface = requireSurface(link.surface);
  const [row] = await tx
    .select({ email: users.email, locale: users.locale, orgName: organizations.name })
    .from(users)
    .innerJoin(organizations, eq(organizations.id, link.orgId ?? ""))
    .where(eq(users.id, link.userId));
  if (!row) return;
  const { token, url } = await mintUndo(tx, publicUrl, link);
  await queueEmail(tx, {
    orgId: null,
    key: `surface-linked:${sha256(token)}`,
    to: [row.email],
    template: {
      assistant: await emailAssistant(tx, link.orgId),
      kind: "surface_linked",
      locale: emailLocale(row.locale),
      surface: surface.name,
      display: shownAs(link),
      orgName: row.orgName,
      url,
    },
  });
}

/**
 * The email to an account whose sender was just linked to another account too, in the confirming transaction. It
 * never says which account: only that there is one, and a button that ends this account's own link.
 */
async function queueSharedEmail(tx: Executor, publicUrl: string, link: SenderLink) {
  const surface = requireSurface(link.surface);
  const [row] = await tx.select({ locale: users.locale }).from(users).where(eq(users.id, link.userId));
  const { token, url } = await mintUndo(tx, publicUrl, link);
  await queueEmail(tx, {
    orgId: null,
    key: `surface-shared:${sha256(token)}`,
    to: [link.email],
    template: {
      assistant: await emailAssistant(tx, link.orgId),
      kind: "surface_shared",
      locale: emailLocale(row?.locale),
      surface: surface.name,
      display: shownAs(link),
      url,
    },
  });
}

/**
 * The same, in the app: a line from the right hand in the person's DM, with its notification, and their open settings
 * read the link again. The link and its email stand even when the line can't be posted now.
 */
async function tellShared(deps: LinkDeps, link: SenderLink) {
  await changed(deps, link, "active");
  if (!link.orgId) return;
  await postFromLodi(deps, link.orgId, link.userId, {
    bodyCode: "surfaceShared",
    bodyParams: { surface: surfaceById(link.surface)?.name ?? "" },
    push: true,
  }).catch(() => null);
}

/**
 * Every link of the account, on every surface, and the Google account it is known by in meetings: what cuts off its AI
 * apps (a new password, "This wasn't me") and a block cut these off too. Inside the caller's transaction; the apps are
 * told by the sign-out that comes with it.
 */
export async function unlinkAllFor(db: Executor, userId: string): Promise<void> {
  await db.delete(surfaceLinks).where(eq(surfaceLinks.userId, userId));
  await dropMeetingGoogle(db, userId);
}

async function viewsOf(db: Executor, where: SQL | undefined): Promise<SurfaceLinkView[]> {
  const rows = await db
    .select({
      link: surfaceLinks,
      orgName: organizations.name,
      request: verifications.id,
      shared: sql<boolean>`exists (select 1 from surface_links o where o.surface = ${surfaceLinks.surface}
        and o.external_id = ${surfaceLinks.externalId} and o.status = 'active' and o.user_id <> ${surfaceLinks.userId})`,
    })
    .from(surfaceLinks)
    .leftJoin(organizations, eq(organizations.id, surfaceLinks.orgId))
    .leftJoin(verifications, requestOfLink)
    .where(and(where, or(eq(surfaceLinks.status, "active"), gt(surfaceLinks.createdAt, pendingSince()))))
    .orderBy(asc(sql`${surfaceLinks.status} = 'pending'`), desc(surfaceLinks.createdAt));
  return rows.map(({ link, orgName, request, shared }) => ({
    id: link.id,
    status: link.status,
    display: link.display,
    profileName: link.profileName,
    avatarUrl: link.avatarUrl,
    orgId: link.orgId,
    orgName: link.orgId ? orgName : null,
    createdAt: link.createdAt.toISOString(),
    confirmedAt: link.confirmedAt?.toISOString() ?? null,
    expiresAt: link.status === "pending" ? pendingExpiry(link.createdAt).toISOString() : null,
    asked: link.status === "pending" && request !== null,
    shared,
    nudge: nudgeOf(link),
  }));
}

/** The account's links on `surface`: active first, then pending ones that still count. */
export async function listLinks(db: Database, userId: string, surface = surfaceOn()): Promise<SurfaceLinkView[]> {
  if (!surface) return [];
  return viewsOf(db, and(eq(surfaceLinks.userId, userId), eq(surfaceLinks.surface, surface.id)));
}

/**
 * Every active link of the sender on `surface`, one per account, the current one first: the link they chose, then the
 * others, oldest first.
 */
async function linksOfSender(db: Executor, externalId: string, surface = surfaceOn()): Promise<SenderLink[]> {
  if (!surface) return [];
  const rows = await db
    .select({ link: surfaceLinks, email: users.email, name: users.name })
    .from(surfaceLinks)
    .innerJoin(users, eq(users.id, surfaceLinks.userId))
    .where(
      and(
        eq(surfaceLinks.surface, surface.id),
        eq(surfaceLinks.externalId, externalId),
        eq(surfaceLinks.status, "active"),
      ),
    )
    .orderBy(sql`${surfaceLinks.chosenAt} desc nulls last`, asc(surfaceLinks.confirmedAt), asc(surfaceLinks.id));
  return rows.map(({ link, email, name }) => ({ ...link, email, name }));
}

/**
 * The sender talks to this link's account now, given their links in `linksOfSender`'s order. On a surface whose
 * replies stay in the app the first one is, chosen or not: nothing there lets the sender choose (ADR 0322).
 */
const isCurrent = (links: SenderLink[], link: Pick<SurfaceLinkRow, "id">) =>
  links[0]?.id === link.id && (links[0].chosenAt !== null || replyInApp(surfaceById(links[0].surface)));

/** Whether the sender is linked to `ACCOUNTS_PER_SENDER` accounts already, `userId`'s not counted: it may link again. */
const senderFull = async (db: Executor, externalId: string, userId: string, surface = surfaceOn()) =>
  (await linksOfSender(db, externalId, surface)).filter((l) => l.userId !== userId).length >= ACCOUNTS_PER_SENDER;

const accountsFull = () =>
  new ConflictError(
    `This sender is linked to ${ACCOUNTS_PER_SENDER} accounts already: one is unlinked first`,
    "surface.accounts_full",
  );

/** The first of the sender's links (`linksOfSender`): whom a bridge call touches, for its audit row. */
export async function activeLink(
  db: Executor,
  externalId: string,
  surface = surfaceOn(),
): Promise<SurfaceLinkRow | null> {
  return (await linksOfSender(db, externalId, surface))[0] ?? null;
}

/** The surface of a link of the account, while the server bridges it; null otherwise. */
export async function linkSurface(db: Executor, userId: string, linkId: string): Promise<SurfaceConfig | null> {
  const [row] = await db
    .select({ surface: surfaceLinks.surface })
    .from(surfaceLinks)
    .where(and(eq(surfaceLinks.id, linkId), eq(surfaceLinks.userId, userId)));
  return surfaceById(row?.surface);
}

/** The account's active link on the surface replies are read on (`surfaceOn`). */
export async function activeLinkOf(db: Executor, userId: string): Promise<SurfaceLinkRow | null> {
  const surface = surfaceOn();
  if (!surface) return null;
  const [row] = await db
    .select()
    .from(surfaceLinks)
    .where(
      and(eq(surfaceLinks.surface, surface.id), eq(surfaceLinks.userId, userId), eq(surfaceLinks.status, "active")),
    );
  return row ?? null;
}

const unlinked = () => new NotFoundError("This sender is not linked", "surface.unlinked");

/**
 * The sender's links that carry something, the current one first (`linksOfSender`): those whose account may use the
 * surface. An account taken off the list of who may use it while it is tried keeps its link, which no longer carries
 * anything.
 */
export async function senderLinks(db: Executor, externalId: string, surface = surfaceOn()): Promise<SenderLink[]> {
  return (await linksOfSender(db, externalId, surface)).filter((link) => surfaceAllowed(link.email, surface));
}

/**
 * The sender's current link (`senderLinks`), else `surface.unlinked`. `surface.choose_place` when the account they
 * talked to is gone and others are left: what they write was meant for the one that ended, so it goes nowhere until
 * they choose again. Never on a surface whose replies stay in the app (`isCurrent`).
 */
export async function requireSenderLink(db: Executor, externalId: string, surface = surfaceOn()): Promise<SenderLink> {
  const links = await senderLinks(db, externalId, surface);
  const [link] = links;
  if (!link) throw unlinked();
  if (!isCurrent(links, link)) {
    throw new ConflictError("The sender has yet to choose which account they talk to", "surface.choose_place");
  }
  return link;
}

/**
 * How many accounts the link's sender is linked to, and the link's own account as the person tells theirs apart, with
 * one account too: lines that confirm a link or a sign-up name it. What a post's answer, a delivery and a switch's
 * answer carry.
 */
export async function accountAmong(
  db: Executor,
  link: Pick<SurfaceLinkRow, "id" | "externalId" | "surface">,
): Promise<{ accounts: number; account: SurfaceSpeaker | null }> {
  const links = await senderLinks(db, link.externalId, surfaceById(link.surface));
  const own = links.find((l) => l.id === link.id);
  return {
    accounts: Math.max(links.length, 1),
    account: own ? { ...surfaceAccountOf(own), current: isCurrent(links, own) } : null,
  };
}

/**
 * The workspaces of an account the surface can answer in, oldest first: those it is a member of whose right hand may
 * talk to it, as a new code checks. Their number tells the service when its messages must name the workspace.
 */
export async function surfaceWorkspaces(db: Database, userId: string): Promise<{ orgId: string; name: string }[]> {
  const out: { orgId: string; name: string }[] = [];
  // A few reads per workspace each time it is asked: enough for the handful a person has, one joined query past that.
  for (const m of await listMemberships(db, userId)) {
    if (await lodiFor(db, m.orgId, userId)) out.push({ orgId: m.orgId, name: m.orgName });
  }
  return out;
}

/**
 * What the surface's service lists for a sender to pick from: every place they can talk to. Each linked account, the
 * current one first, with the workspaces it can be answered in and what waits unread there. Names, masked addresses
 * and counts only, never content. `link`, `locale` and `workspaces` are the current account's (the first one's while
 * none is current). `surface.unlinked` without a link.
 */
export async function senderWorkspaces(db: Database, externalId: string) {
  const links = await senderLinks(db, externalId);
  const [link] = links;
  if (!link) throw unlinked();
  const now = new Date();
  const accounts = [];
  for (const one of links) {
    const workspaces = [];
    for (const w of await surfaceWorkspaces(db, one.userId)) {
      workspaces.push({ ...w, current: w.orgId === one.orgId, ...(await unreadFor(db, w.orgId, one.userId, now)) });
    }
    accounts.push({
      linkId: one.id,
      ...surfaceAccountOf(one),
      current: isCurrent(links, one),
      locale: await personLocale(db, one.userId),
      workspaces,
    });
  }
  const [current] = accounts;
  return { link, locale: current?.locale ?? "en", workspaces: current?.workspaces ?? [], accounts };
}

/**
 * What a turn on `linkId` tells the assistant of where else its sender talks: the account the link is of, and the
 * sender's other linked accounts with the names of the workspaces each can be answered in. Null when the link is
 * gone.
 */
export async function placesBeside(db: Database, linkId: string) {
  const [row] = await db
    .select({ externalId: surfaceLinks.externalId })
    .from(surfaceLinks)
    .where(and(eq(surfaceLinks.id, linkId), eq(surfaceLinks.status, "active")));
  const links = row ? await senderLinks(db, row.externalId) : [];
  const own = links.find((l) => l.id === linkId);
  if (!own) return null;
  const others = [];
  for (const other of links) {
    if (other.id === linkId) continue;
    const workspaces = (await surfaceWorkspaces(db, other.userId)).map((w) => w.name);
    others.push({ ...surfaceAccountOf(other), workspaces });
  }
  return { account: surfaceAccountOf(own), others };
}

/**
 * The sender chooses a place from the surface: one of their linked accounts (`linkId`) and a workspace of it. That
 * account becomes the one they talk to, answering in that workspace (`switchLinkWorkspace`'s checks,
 * `surface.unlinked` without a link, `surface.link_gone` for a link that isn't theirs): what the service then says,
 * in its own words.
 */
export async function switchSenderWorkspace(
  deps: LinkDeps,
  input: { externalId: string; linkId: string; orgId: string },
) {
  const links = await senderLinks(deps.db, input.externalId);
  if (links.length === 0) throw unlinked();
  if (!links.some((l) => l.id === input.linkId)) throw new NotFoundError("This link is gone", "surface.link_gone");
  const { link, view } = await switchLinkWorkspace(deps, { externalId: input.externalId }, input.linkId, input.orgId);
  return {
    link,
    orgName: view.orgName ?? "",
    locale: await personLocale(deps.db, link.userId),
    workspaces: (await surfaceWorkspaces(deps.db, link.userId)).length,
    ...(await accountAmong(deps.db, link)),
  };
}

/** Caps across every sender on the surface (ADR 0187): past one, the bridge answers `surface.busy`. */
export const SURFACE_CAPS = {
  claims: { limit: 120, windowMs: 3_600_000 },
  posts: { limit: 600, windowMs: 60_000 },
} as const;
const ALERT_EVERY = { limit: 1, windowMs: 3_600_000 };

/**
 * Counts one call against a cap across every sender. Past it, operators get one `surface.cap_reached` event an hour
 * (and `warn`), and the call is refused with `surface.busy`.
 */
export async function takeSurfaceCap(
  deps: { db: Executor; rateLimiter: RateLimiter; warn?: (message: string, data: Record<string, unknown>) => void },
  cap: keyof typeof SURFACE_CAPS,
  surface: SurfaceConfig | null = surfaceOn(),
) {
  // Each surface whose replies stay in the app has caps of its own: a busy social network never holds the chat's
  // messages back. The chat surface keeps the keys it always had.
  const own = surface && replyInApp(surface) ? `:${surface.id}` : "";
  const taken = await deps.rateLimiter.consume(`surface:all:${cap}${own}`, SURFACE_CAPS[cap]);
  if (taken.allowed) return;
  if ((await deps.rateLimiter.consume(`surface:alert:${cap}${own}`, ALERT_EVERY)).allowed) {
    await recordOperatorEvent(deps.db, { type: "surface.cap_reached", data: { cap, surface: surface?.id ?? null } });
    deps.warn?.("surface cap reached", { cap, surface: surface?.id ?? null });
  }
  throw new TooManyError("The surface bridge is busy", "surface.busy", { retryIn: retryInSeconds(taken.resetAt) });
}
