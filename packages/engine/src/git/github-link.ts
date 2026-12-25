import { randomBytes, randomUUID } from "node:crypto";
import type { PubSub } from "@agenteschat/adapters";
import { and, asc, type Database, type Executor, eq, ne, schema, sql } from "@agenteschat/db";
import { caches } from "../cache";
import { dropMeetingGoogle } from "../calls/meeting-proof";
import { sha256 } from "../crypto";
import { emailLocale, queueEmail } from "../email";
import { ConflictError, NotFoundError } from "../errors";
import { recordGitHubLinked } from "../notification-producers";
import { appRegistration, type GitHubHttp, githubAppCallbackUri } from "./github-app";
import { type GitHubAppInstallDeps, githubAppUserToken, githubUserOf } from "./github-app-installs";
import type { GitHubAppSettings } from "./github-app-settings";
import { githubLogin, rememberGitHubLogin } from "./signature";

/**
 * A person's GitHub account, linked through the server's GitHub App's own sign-in (its client id and secret), so a
 * self-hosted server needs no OAuth app of its own for it. It is kept as the account's `github` sign-in row (GitHub's
 * user id), which is what maps a comment on GitHub to its member (`github-events.ts`) and credits commits
 * (`signature.ts`); where the server also signs in with GitHub, the same row signs in.
 */

const { accounts, users, sessions, verifications, organizationMembers, organizationSettings } = schema;

/** How long the "linked" email's "This wasn't me" works, a Google account's for meetings too (`calls/google-link.ts`). */
export const GITHUB_UNDO_MS = 7 * 86_400_000;
const undoId = (token: string) => `github-undo:${sha256(token)}`;
const lockAccount = (tx: Executor, accountId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`github-link:${accountId}`}))`);

/**
 * Who hears of a new link: `publicUrl` on a server that sends email, where it goes by email with "This wasn't me";
 * null where it sends none, where it goes to the inbox.
 */
export interface GitHubLinkNotice {
  publicUrl: string | null;
  pubsub?: PubSub;
}

/** GitHub's page where the person lets the app know who they are; it comes back to `redirectUri` (`linkRedirectUri`). */
export function githubLinkAuthorizeUrl(clientId: string, redirectUri: string, state: string) {
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  return url.toString();
}

/**
 * The callback URLs the server's app has on GitHub (`GitHubAppConfig.callbackUrls`); null: unknown (`GITHUB_APP_*`,
 * or GitHub didn't answer). An app made before they were kept gets its manifest's, from its homepage on GitHub (the
 * manifest set it to the same `PUBLIC_URL`), kept from then on.
 */
export async function githubAppCallbacks(holder: GitHubAppSettings | undefined, http: GitHubHttp) {
  const app = holder?.current();
  if (!holder || !app) return null;
  if (app.callbackUrls) return app.callbackUrls;
  if ((await holder.view()).source !== "settings") return null;
  const homepage = (await appRegistration(app, http))?.externalUrl;
  if (!homepage?.startsWith("http")) return null;
  const urls = [githubAppCallbackUri(homepage)];
  await holder.addCallbacks(urls, null);
  return urls;
}

/**
 * Where GitHub sends a person back from linking: this server's callback when the app has it (or nobody knows), else,
 * on a native server (`otherPortsLeadHere`), one it has on this host name at another https port, which its old port
 * sends here (`native-hosts.ts`); elsewhere another port may be another service, which would get the code. Null when
 * GitHub would refuse every address it could use (its owner adds this one in the app's settings).
 */
export function linkRedirectUri(publicUrl: string, registered: string[] | null, otherPortsLeadHere: boolean) {
  const current = githubAppCallbackUri(publicUrl);
  if (!registered || registered.includes(current)) return current;
  if (!otherPortsLeadHere) return null;
  const here = new URL(current);
  const otherPort = (url: string) => {
    try {
      const there = new URL(url);
      return (
        here.protocol === "https:" &&
        there.protocol === "https:" &&
        there.hostname === here.hostname &&
        there.port !== here.port &&
        there.pathname === here.pathname
      );
    } catch {
      return false;
    }
  };
  return registered.find(otherPort) ?? null;
}

/**
 * Links the GitHub account behind an authorization code to the person. One GitHub account maps to one person here
 * (`github_link.other_user`); a person linked to another GitHub account moves to this one, which they just proved.
 */
export async function linkGitHubAccount(
  deps: { db: Database; notice: GitHubLinkNotice } & Pick<GitHubAppInstallDeps, "http">,
  app: { clientId: string; clientSecret: string },
  userId: string,
  code: string,
) {
  const github = await githubUserOf(deps, await githubAppUserToken(deps, app, code));
  const accountId = String(github.id);
  rememberGitHubLogin(accountId, github.login);
  const linked = await deps.db.transaction(async (tx) => {
    // No unique index on (provider, account id): two people linking the same GitHub account at once wait in turn.
    await lockAccount(tx, accountId);
    const [taken] = await tx
      .select({ userId: accounts.userId })
      .from(accounts)
      .where(and(eq(accounts.providerId, "github"), eq(accounts.accountId, accountId)))
      .limit(1);
    if (taken?.userId === userId) return false;
    if (taken) {
      throw new ConflictError("This GitHub account is linked to another account here", "github_link.other_user");
    }
    const now = new Date();
    const [before] = await tx
      .select({ accountId: accounts.accountId })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "github")))
      .limit(1);
    if (before) {
      await tx
        .update(accounts)
        .set({ accountId, accessToken: null, refreshToken: null, idToken: null, scope: null, updatedAt: now })
        .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "github")));
    } else {
      await tx
        .insert(accounts)
        .values({ id: randomUUID(), accountId, providerId: "github", userId, createdAt: now, updatedAt: now });
    }
    const { publicUrl } = deps.notice;
    if (publicUrl) {
      const undo: Undo = { userId, accountId, previous: before?.accountId ?? null, login: github.login };
      await queueLinkedEmail(tx, publicUrl, "github", undo, now);
    }
    return true;
  });
  // The email commits with the link; the inbox row is best effort and never undoes it.
  if (linked && !deps.notice.publicUrl) {
    await recordGitHubLinked(
      { db: deps.db, pubsub: deps.notice.pubsub },
      { userId, accountId, login: github.login },
    ).catch(() => null);
  }
  return github;
}

/**
 * The link's undo: `previous` is the GitHub account the person had before, which comes back, since a stolen session
 * that links another one moves the person's own (`linkGitHubAccount`).
 */
interface Undo {
  /** A Google account the person is known by in meetings; absent: a GitHub one. `login` is its address. */
  google?: true;
  userId: string;
  accountId: string;
  previous: string | null;
  login: string;
}

function undoValue(value: string): Undo | null {
  try {
    const v = JSON.parse(value) as Record<string, unknown>;
    return typeof v.userId === "string" &&
      typeof v.accountId === "string" &&
      typeof v.login === "string" &&
      (v.previous === null || typeof v.previous === "string")
      ? {
          userId: v.userId,
          accountId: v.accountId,
          previous: v.previous,
          login: v.login,
          ...(v.google === true ? { google: true } : {}),
        }
      : null;
  } catch {
    return null;
  }
}

/** The "linked" email, in the person's language and time zone (their first workspace's), with its undo token. */
export async function queueLinkedEmail(
  tx: Executor,
  publicUrl: string,
  kind: "github" | "google",
  undo: Undo,
  now = new Date(),
) {
  const [person] = await tx
    .select({
      email: users.email,
      locale: users.locale,
      timeZone: sql<string>`coalesce(${organizationMembers.timezone}, ${organizationSettings.timezone}, 'UTC')`,
    })
    .from(users)
    .leftJoin(organizationMembers, eq(organizationMembers.userId, users.id))
    .leftJoin(organizationSettings, eq(organizationSettings.orgId, organizationMembers.orgId))
    .where(eq(users.id, undo.userId))
    .orderBy(asc(organizationMembers.createdAt))
    .limit(1);
  if (!person) return;
  const token = randomBytes(32).toString("base64url");
  await tx.insert(verifications).values({
    id: randomUUID(),
    identifier: undoId(token),
    value: JSON.stringify(kind === "google" ? { ...undo, google: true } : undo),
    expiresAt: new Date(now.getTime() + GITHUB_UNDO_MS),
    createdAt: now,
    updatedAt: now,
  });
  await queueEmail(tx, {
    orgId: null,
    key: `${kind}-linked:${sha256(token)}`,
    to: [person.email],
    template: {
      kind: `${kind}_linked`,
      locale: emailLocale(person.locale),
      login: undo.login,
      at: now.toISOString(),
      timeZone: person.timeZone,
      url: `${publicUrl.replace(/\/$/, "")}/email-undo?kind=${kind}&token=${token}`,
    },
  });
}

/**
 * "This wasn't me" from the "linked" email, through the undo page: once, within `GITHUB_UNDO_MS`. The GitHub account
 * it named is unlinked (the one the person had before comes back, unless someone else has it now) and every session
 * of the person ends, the one that linked it too. A Google account connected for meetings the same way. `unlinked`
 * false: it was already unlinked. Throws `github_link.undo_gone` when used, run out or unknown.
 */
export async function undoGitHubLink(db: Database, token: string, now = new Date()) {
  const done = await db.transaction(async (tx) => {
    // The delete is the single use: a second one at the same moment waits for this one and finds nothing.
    const [row] = await tx
      .delete(verifications)
      .where(eq(verifications.identifier, undoId(token)))
      .returning();
    const undo = row && row.expiresAt > now ? undoValue(row.value) : null;
    if (!undo) throw new NotFoundError("This link expired or was already used", "github_link.undo_gone");
    if (undo.google) {
      const [now] = await tx
        .select({ id: users.meetingGoogleId })
        .from(users)
        .where(eq(users.id, undo.userId))
        .for("update");
      // Whichever is connected now: who connected this one may have put another in its place since.
      const linked = Boolean(now?.id);
      if (linked) await dropMeetingGoogle(tx, undo.userId);
      await tx.delete(sessions).where(eq(sessions.userId, undo.userId));
      return { unlinked: linked, login: undo.login };
    }
    await lockAccount(tx, undo.accountId);
    const mine = and(
      eq(accounts.userId, undo.userId),
      eq(accounts.providerId, "github"),
      eq(accounts.accountId, undo.accountId),
    );
    let back = undo.previous;
    if (back) {
      await lockAccount(tx, back);
      const [taken] = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.providerId, "github"), eq(accounts.accountId, back), ne(accounts.userId, undo.userId)))
        .limit(1);
      if (taken) back = null;
    }
    const gone = back
      ? await tx.update(accounts).set({ accountId: back, updatedAt: now }).where(mine).returning({ id: accounts.id })
      : await tx.delete(accounts).where(mine).returning({ id: accounts.id });
    await tx.delete(sessions).where(eq(sessions.userId, undo.userId));
    return { unlinked: gone.length > 0, login: undo.login };
  });
  // Its sessions ended above: no process serves a kept one (`caches.sessions`).
  caches.sessions.clear();
  return done;
}

/** How long a page waits for GitHub to name a linked account; the lookup goes on and is cached for the next read. */
const LOGIN_WAIT_MS = 1500;

/** The person's linked GitHub account: whether there is one, and its login now (null when GitHub didn't say in time). */
export async function linkedGitHub(db: Database, http: GitHubHttp, userId: string) {
  const [row] = await db
    .select({ accountId: accounts.accountId })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "github")))
    .limit(1);
  if (!row) return { linked: false, login: null };
  if (!/^\d{1,20}$/.test(row.accountId)) return { linked: true, login: null };
  const login = await Promise.race([githubLogin(http, row.accountId), Bun.sleep(LOGIN_WAIT_MS).then(() => null)]);
  return { linked: true, login };
}
