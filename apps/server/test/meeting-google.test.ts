import { afterEach, expect, test } from "bun:test";
import { createFakeMeetAccounts, createFakeVoiceService } from "@agenteschat/adapters";
import { eq, like, schema } from "@agenteschat/db";
import { desktopBackLink, forgetVoiceConfig } from "@agenteschat/engine";
import {
  type Browser,
  browser,
  createTestServer,
  GOOGLE_ENV,
  joinByInvitation,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

/** The Google account a person connects to be known by in an outside Google Meet: whose it may be, and what it never is. */

let t: TestServer;
let google: ReturnType<typeof createFakeMeetAccounts>;
/** Whose account Google says it is, and the nonce it puts in: the one it was sent, unless a test says. */
let chosen = { sub: "", email: "" };
let claims: Record<string, unknown> = {};
let nonce = "";
let traded: URLSearchParams[] = [];

afterEach(async () => {
  await t.close();
  forgetVoiceConfig();
});

const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const http = (async (input: string | URL | Request, init?: RequestInit) => {
  if (String(input) !== "https://oauth2.googleapis.com/token") throw new Error("unexpected fetch");
  traded.push(new URLSearchParams(String(init?.body)));
  const said = {
    iss: "https://accounts.google.com",
    aud: GOOGLE_ENV.GOOGLE_CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 3600,
    nonce,
    ...chosen,
    ...claims,
  };
  return Response.json({ access_token: "ya29.test", id_token: `${part({ alg: "RS256" })}.${part(said)}.sig` });
}) as typeof fetch;

async function start({ key = true } = {}) {
  forgetVoiceConfig();
  [claims, traded] = [{}, []];
  google = createFakeMeetAccounts();
  t = await createTestServer({
    http,
    env: {
      ...GOOGLE_ENV,
      ALLOW_SIGNUP: "true",
      VOICE_SERVICE_URL: "http://voice.example.com:7890",
      VOICE_SERVICE_TOKEN: "voice-service-test-token-".padEnd(48, "v"),
      VOICE_BRIDGE_TOKEN: "voice-bridge-test-token-".padEnd(48, "z"),
    },
    voice: createFakeVoiceService({ meetings: { guest: ["meet"] } }),
  });
  const { calls } = t.engine;
  if (!calls) throw new Error("no calls");
  calls.meetings = {
    keyWrappers: [t.adapters.keyWrapper],
    appUrl: "https://app.example.com",
    ...(key ? { google } : {}),
  };
  const ana = browser(t);
  await signUp(ana, "ana@example.com");
  const { orgId } = await seedOrg(ana);
  return { ana, orgId };
}
const PATH = "/api/app/me/meeting-google";
const mine = async (who: Browser) => (await who(PATH)).json();
const row = async (email: string) => {
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, email));
  return user;
};
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code];

/** Presses Connect: Google's page, and the state it carries. */
async function press(who: Browser, orgId: string, returnTo = "/settings") {
  const { authorizeUrl } = (await (await who(PATH, { json: { orgId, returnTo } })).json()) as { authorizeUrl: string };
  const url = new URL(authorizeUrl);
  nonce = url.searchParams.get("nonce") ?? "";
  return { url, state: url.searchParams.get("state") ?? "" };
}
/** Comes back from Google with that account: where the browser lands. */
async function back(who: Browser, state: string, account: { sub: string; email: string }) {
  chosen = account;
  const res = await who(`/api/app/connectors/oauth/callback?code=c&state=${encodeURIComponent(state)}`);
  return res.headers.get("location")?.replace("http://localhost:3000", "");
}
const connect = async (who: Browser, orgId: string, account: { sub: string; email: string }) =>
  back(who, (await press(who, orgId)).state, account);

const DONE = "/settings?connected=meeting-google&outcome=connected";
const failed = (reason: string, at = "/settings") => `${at}?connector_error=${reason}`;
const WORK = { sub: "g-work", email: "ana@work.example.com" };

test("connected in one press: theirs in every workspace, never a way to sign in, and no token kept", async () => {
  const { ana, orgId } = await start();
  expect(await mine(ana)).toEqual({ available: true, signsIn: false, email: null, offer: true });
  const { url, state } = await press(ana, orgId);
  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: GOOGLE_ENV.GOOGLE_CLIENT_ID,
    scope: "openid email",
    prompt: "select_account",
    redirect_uri: "http://localhost:3000/api/app/connectors/oauth/callback",
  });
  expect(await back(ana, state, WORK)).toBe(DONE);
  expect(await mine(ana)).toEqual({ available: true, signsIn: false, email: WORK.email, offer: false });
  expect((await row("ana@example.com"))?.meetingGoogleId).toBe(WORK.sub);
  expect(await t.db.select().from(schema.accounts).where(eq(schema.accounts.providerId, "google"))).toEqual([]);
  expect(await t.db.select().from(schema.connectorConnections)).toEqual([]);
  expect(JSON.stringify(await t.db.select().from(schema.users))).not.toContain("ya29");
  expect((await ana(PATH, { method: "DELETE" })).status).toBe(204);
  expect(await mine(ana)).toMatchObject({ email: null });
});

test("an answer is worth one use, to who pressed, within its ten minutes, and only with the nonce it was sent", async () => {
  const { ana, orgId } = await start();
  const eve = await joinByInvitation(t, ana, orgId, "eve@example.com");
  const { state } = await press(ana, orgId);
  // Eve opens the link Ana's browser would come back to, and Ana the one Eve sent her.
  expect(await back(eve, state, WORK)).toBe(failed("other_account"));
  const hers = await press(eve, orgId);
  expect(await back(ana, hers.state, WORK)).toBe(failed("other_account"));
  expect(traded).toEqual([]);
  const own = await press(ana, orgId);
  expect(await back(ana, own.state, WORK)).toBe(DONE);
  expect(await back(ana, own.state, WORK)).toBe(failed("used", "/"));
  const old = await press(ana, orgId);
  await t.db.update(schema.oauthStates).set({ expiresAt: new Date(Date.now() - 1000) });
  expect(await back(ana, old.state, WORK)).toBe(failed("expired", "/"));
  for (const wrong of [
    { nonce: "another" },
    { aud: "another-app" },
    { iss: "https://example.com" },
    { exp: 1 },
    { sub: "" },
  ]) {
    claims = wrong;
    expect(await connect(ana, orgId, { sub: "g-new", email: "new@example.com" })).toBe(failed("failed"));
  }
  expect((await row("ana@example.com"))?.meetingGoogleId).toBe(WORK.sub);
});

test("a colleague's account is refused, signed in with or connected; two workspaces that share nobody may have the same", async () => {
  const { ana, orgId } = await start();
  const bia = await joinByInvitation(t, ana, orgId, "bia@example.com");
  expect(await connect(bia, orgId, WORK)).toBe(DONE);
  expect(await connect(ana, orgId, WORK)).toBe(failed("meeting_google.taken"));
  const biaId = (await row("bia@example.com"))?.id ?? "";
  await t.db
    .insert(schema.accounts)
    .values({ id: "a1", userId: biaId, accountId: "g-bia", providerId: "google", updatedAt: new Date() });
  expect(await connect(ana, orgId, { sub: "g-bia", email: "bia@example.com" })).toBe(failed("meeting_google.taken"));
  expect(await mine(ana)).toMatchObject({ email: null });
  expect(await mine(bia)).toMatchObject({ signsIn: true, offer: false });
  const caio = browser(t);
  await signUp(caio, "caio@example.com");
  const other = await seedOrg(caio);
  expect(await connect(caio, other.orgId, WORK)).toBe(DONE);
  // Nor is it started for a workspace that isn't theirs.
  expect((await caio(PATH, { json: { orgId } })).status).toBe(403);
});

test("the phone app and the desktop app's window finish it with their own session", async () => {
  const { ana, orgId } = await start();
  for (const [returnTo, lands] of [
    ["app:connectors", undefined],
    ["desktop:/settings/links", "/settings/links"],
  ] as const) {
    const { state } = await press(ana, orgId, returnTo);
    chosen = WORK;
    // The system browser has no session: it hands the answer back.
    const handed = await browser(t)(`/api/app/connectors/oauth/callback?code=c&state=${encodeURIComponent(state)}`);
    expect(decodeURIComponent(handed.headers.get("location") ?? "")).toContain("agenteschat://");
    const done = await ana(`/api/app/organizations/${orgId}/connectors/oauth/complete`, { json: { state, code: "c" } });
    expect([done.status, await done.json()]).toEqual([
      200,
      { connector: "meeting-google", outcome: "connected", ...(lands ? { returnTo: lands } : {}) },
    ]);
  }
});

test("canceled in the desktop app's browser: its window hears that it was this account's", async () => {
  const { ana, orgId } = await start();
  const { state } = await press(ana, orgId, "desktop:/settings/links");
  const res = await browser(t)(
    `/api/app/connectors/oauth/callback?error=access_denied&state=${encodeURIComponent(state)}`,
  );
  const link = new URL(desktopBackLink(res.headers.get("location") ?? ""));
  expect(Object.fromEntries(link.searchParams)).toEqual({
    org: orgId,
    state: "meeting-google",
    error: "access_denied",
  });
});

test("each account connected emails the person; “This wasn't me” unlinks that one and ends every session", async () => {
  const { ana, orgId } = await start();
  expect(await connect(ana, orgId, WORK)).toBe(DONE);
  expect(await connect(ana, orgId, WORK)).toBe(DONE);
  const sent = (await t.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "email.send")))
    .map((j) => j.payload as { to: string[]; template: { kind: string; login: string; url: string } })
    .filter((p) => p.template.kind === "google_linked");
  expect(sent.map((p) => [p.to, p.template.login])).toEqual([[["ana@example.com"], WORK.email]]);
  const url = new URL(sent[0]?.template.url ?? "");
  expect(url.pathname + url.searchParams.get("kind")).toBe("/email-undogoogle");
  const undo = () => browser(t)("/api/app/github-link-undo", { json: { token: url.searchParams.get("token") } });
  const first = await undo();
  expect([first.status, await first.json()]).toEqual([200, { unlinked: true, login: WORK.email }]);
  expect((await row("ana@example.com"))?.meetingGoogleId).toBeNull();
  expect((await ana(PATH)).status).toBe(401);
  expect(await errorOf(await undo())).toEqual([404, "github_link.undo_gone"]);
  expect(
    await t.db.select().from(schema.verifications).where(like(schema.verifications.identifier, "github-undo:%")),
  ).toEqual([]);
});

test("“This wasn't me” from the first email also unlinks the account whoever did it connected after that one", async () => {
  const { ana, orgId } = await start();
  await connect(ana, orgId, { sub: "g-eve", email: "eve@example.com" });
  await connect(ana, orgId, { sub: "g-eve-2", email: "eve2@example.com" });
  const emails = await t.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "email.send"));
  const first = emails
    .map((j) => j.payload as { template: { login: string; url: string } })
    .find((p) => p.template.login === "eve@example.com");
  const token = new URL(first?.template.url ?? "").searchParams.get("token");
  const undone = await browser(t)("/api/app/github-link-undo", { json: { token } });
  expect(await undone.json()).toMatchObject({ unlinked: true });
  expect((await row("ana@example.com"))?.meetingGoogleId).toBeNull();
});

test("put off twice, it is offered no more; without the key, or signed out, nothing is", async () => {
  const { ana, orgId } = await start();
  for (const offer of [true, false, false]) {
    expect((await ana(`${PATH}/skip`, { json: {} })).status).toBe(204);
    expect(await mine(ana)).toMatchObject({ offer, available: true });
  }
  await t.db.update(schema.users).set({ meetingGoogleSkips: 0 });
  delete t.engine.calls?.meetings?.google;
  expect(await mine(ana)).toEqual({ available: false, signsIn: false, email: null, offer: false });
  expect(await errorOf(await ana(PATH, { json: { orgId } }))).toEqual([404, "meeting_google.off"]);
  expect((await browser(t)(PATH)).status).toBe(401);
});

test("after a Google Meet that refused somebody unknown: which card, and nothing else, until they connect or put it off", async () => {
  const { ana, orgId } = await start();
  const bia = await joinByInvitation(t, ana, orgId, "bia@example.com");
  const [channelId, agentId] = [crypto.randomUUID(), crypto.randomUUID()];
  const byUserId = (await row("ana@example.com"))?.id ?? "";
  await t.db.insert(schema.channels).values({ id: channelId, orgId, kind: "channel", name: "sales" });
  for (const email of ["ana@example.com", "bia@example.com"])
    await t.db.insert(schema.channelMembers).values({ orgId, channelId, userId: (await row(email))?.id ?? "" });
  await t.db
    .insert(schema.agents)
    .values({ id: agentId, orgId, name: "Lodi", handle: "lodi-there", role: "", model: "", instructions: "" });
  const ended = new Date();
  const left = async () => {
    const callId = crypto.randomUUID();
    await t.db.insert(schema.calls).values({ id: callId, orgId, channelId, state: "ended", endedAt: ended });
    await t.db.insert(schema.callMeetings).values({
      orgId,
      callId,
      agentId,
      byUserId,
      platform: "meet",
      state: "ended",
      reason: "meeting_ended",
      endedAt: ended,
      people: { total: 1, fresh: true, asked: true, items: [] },
    });
    return callId;
  };
  const [first, second, third] = [await left(), await left(), await left()];
  const after = async (who: Browser, callId: string) => {
    const res = await who(`${PATH}/offer?orgId=${orgId}&callId=${callId}`);
    return [res.status, await res.json()];
  };
  const [yes, no] = [
    [200, { on: "meeting" }],
    [200, { on: null }],
  ];
  expect(await after(ana, first)).toEqual(yes);
  expect(await after(bia, first)).toEqual(yes);
  expect(await after(ana, crypto.randomUUID())).toEqual(no);
  // Of another workspace, or signed out.
  const eve = browser(t);
  await signUp(eve, "eve@example.com");
  expect(await after(eve, first)).toEqual(no);
  expect((await browser(t)(`${PATH}/offer?orgId=${orgId}&callId=${first}`)).status).toBe(401);
  // × on this one's, on two devices, then on another's.
  const skip = (callId: string) => ana(`${PATH}/skip?orgId=${orgId}&callId=${callId}`, { json: {} });
  for (const _ of [1, 2]) expect((await skip(first)).status).toBe(204);
  expect([await after(ana, first), await after(ana, second)]).toEqual([no, yes]);
  expect((await skip(second)).status).toBe(204);
  expect(await after(ana, third)).toEqual(no);
  expect(await connect(bia, orgId, WORK)).toBe(DONE);
  expect(await after(bia, third)).toEqual(no);
  await bia(PATH, { method: "DELETE" });
  expect(await after(bia, third)).toEqual(yes);
  // This server has no longer what connecting needs.
  delete t.engine.calls?.meetings?.google;
  expect(await after(bia, third)).toEqual(no);
});
