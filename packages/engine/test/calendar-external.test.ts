import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFakeComposioClient, fakeMailAuthError, MailError } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  agentEvents,
  type CustomDeps,
  calendarRange,
  completeOAuth,
  composioToolkitUrl,
  composioUserId,
  connectCustomServer,
  enableCaches,
  externalCalendar,
  meterComposio,
  ValidationError,
  withComposio,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
let fake: ReturnType<typeof createFakeComposioClient>;
let made = 0;
beforeEach(async () => {
  f = await setup();
  fake = createFakeComposioClient({ beforeToolCall: meterComposio({ db: f.db, cap: 0 }) });
  fake.answer("GOOGLECALENDAR_EVENTS_LIST", { items: [item({})] });
});
afterEach(async () => {
  enableCaches(false);
  await f.close();
});

const FROM = "2026-10-01T03:00:00.000Z";
const TO = "2026-12-01T03:00:00.000Z";
const URL = "https://calendar.example.com/event?eid=g1";
const item = (over: Record<string, unknown>) => ({
  id: "g1",
  status: "confirmed",
  summary: "Dentist",
  start: { dateTime: "2026-10-14T08:30:00-03:00" },
  end: { dateTime: "2026-10-14T09:30:00-03:00" },
  htmlLink: URL,
  ...over,
});
const read = (userId = f.owner.id, from = FROM, to = TO) =>
  externalCalendar({ db: f.db, composio: { client: fake.client } }, userId, f.org.id, from, to);

/** Google Calendar connected by `by`: theirs alone, or the team's. */
async function connected(by: string, { personal = true, status = "active" } = {}) {
  const owner = personal ? by : null;
  const link = await fake.client.createConnectLink({
    toolkit: "googlecalendar",
    userId: composioUserId(f.org.id, owner),
    callbackUrl: "https://chat.example.com/back",
  });
  fake.activate(link.connectedAccountId, "");
  const [row] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector: `custom:calendar-${++made}`,
      label: `Google Calendar ${made}`,
      toolPrefix: `google_calendar_${made}`,
      authType: "oauth",
      serverUrl: composioToolkitUrl("googlecalendar"),
      composioAccountId: link.connectedAccountId,
      createdByUserId: by,
      signedInByUserId: by,
      ownerUserId: owner,
      status,
    })
    .returning();
  if (!row) throw new Error("no connection");
  return row;
}

describe("the viewer's own Google Calendar", () => {
  test("only who connected it sees it, and nothing of it is in the workspace's calendar", async () => {
    const bia = await addMember(f.db, f.org.id, "admin", "bia-reads");
    expect(await read()).toEqual({ events: [], reconnectId: null });
    expect(fake.state.executions).toEqual([]);
    const { composioAccountId } = await connected(f.owner.id);
    expect(await read()).toEqual({
      events: [
        {
          id: "g1",
          title: "Dentist",
          start: "2026-10-14T11:30:00.000Z",
          end: "2026-10-14T12:30:00.000Z",
          allDay: false,
          startDate: null,
          endDate: null,
          location: null,
          meetUrl: null,
          url: URL,
        },
      ],
      reconnectId: null,
    });
    expect(fake.state.executions).toEqual([
      expect.objectContaining({
        slug: "GOOGLECALENDAR_EVENTS_LIST",
        account: {
          connectedAccountId: composioAccountId ?? "",
          userId: composioUserId(f.org.id, f.owner.id),
          toolkit: "googlecalendar",
        },
        args: expect.objectContaining({ calendarId: "primary", singleEvents: true }),
      }),
    ]);
    expect((await read(bia.id)).events).toEqual([]);
    expect((await calendarRange({ db: f.db }, f.owner.id, f.org.id, FROM, TO)).events).toEqual([]);
    expect(
      await agentEvents({ db: f.db }, f.org.id, f.agent.id, [f.general.id], f.owner.id, new Date(FROM), new Date(TO)),
    ).toEqual([]);
  });

  test("a team connection shows to the one who connected it alone; their personal one comes first", async () => {
    const bia = await addMember(f.db, f.org.id, "admin", "bia-team");
    const team = await connected(f.owner.id, { personal: false });
    expect((await read()).events).toHaveLength(1);
    expect((await read(bia.id)).events).toEqual([]);
    const mine = await connected(f.owner.id);
    await read();
    expect(fake.state.executions.map((e) => e.account.connectedAccountId)).toEqual([
      team.composioAccountId ?? "",
      mine.composioAccountId ?? "",
    ]);
    // Disconnected, the other one is read.
    await f.db
      .update(schema.connectorConnections)
      .set({ revokedAt: new Date() })
      .where(eq(schema.connectorConnections.id, mine.id));
    await read();
    expect(fake.state.executions.at(-1)?.account.connectedAccountId).toBe(team.composioAccountId ?? "");
  });

  test("a team connection another admin signs in to again is their calendar from then on, never the first one's", async () => {
    const bia = await addMember(f.db, f.org.id, "admin", "bia-again");
    const composio = { client: fake.client };
    const deps: CustomDeps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      resolveHost: async () => ["93.184.216.34"],
      connect: withComposio(async () => {
        throw new Error("no server is dialed");
      }, composio),
      composio,
      composioPollMs: 0,
    };
    const signIn = async (by: string, connectionId?: string) => {
      const started = await connectCustomServer(deps, by, f.org.id, {
        serverUrl: composioToolkitUrl("googlecalendar"),
        returnTo: "/x",
        connectionId,
      });
      if (started.status !== "oauth") throw new Error("no sign-in");
      const state = new globalThis.URL(started.authorizeUrl).searchParams.get("state") ?? "";
      const code = fake.state.links.at(-1)?.connectedAccountId ?? "";
      fake.activate(code, "");
      return (await completeOAuth(deps, { id: by }, { state, code })).connection;
    };
    const first = await signIn(f.owner.id);
    expect([(await read()).events.length, (await read(bia.id)).events.length]).toEqual([1, 0]);
    const again = await signIn(bia.id, first.id);
    expect([again.id, again.createdByUserId]).toEqual([first.id, f.owner.id]);
    expect([(await read()).events.length, (await read(bia.id)).events.length]).toEqual([0, 1]);
    // A row from before sign-ins were kept: the activity log says who the last one was.
    await f.db
      .update(schema.connectorConnections)
      .set({ signedInByUserId: null })
      .where(eq(schema.connectorConnections.id, first.id));
    expect([(await read()).events.length, (await read(bia.id)).events.length]).toEqual([0, 1]);
    // Nothing says: whose account it is isn't known, so it shows to nobody.
    await f.db.delete(schema.auditLog);
    expect([(await read()).events.length, (await read(bia.id)).events.length]).toEqual([0, 0]);
  });

  test("days are inclusive, a Meet is said beside its place, and what they don't go to is left out", async () => {
    await connected(f.owner.id);
    const meet = "https://meet.google.com/abc-defg-hij";
    const teams = "https://teams.microsoft.com/meet/123456";
    fake.answer("GOOGLECALENDAR_EVENTS_LIST", {
      response_data: {
        items: [
          item({ id: "days", start: { date: "2026-10-14" }, end: { date: "2026-10-16" }, summary: undefined }),
          item({ id: "meet", hangoutLink: meet, location: "Room 2" }),
          item({ id: "teams", hangoutLink: meet, location: teams }),
          item({ id: "link", htmlLink: "javascript:alert(1)" }),
          item({ id: "cancelled", status: "cancelled" }),
          item({ id: "declined", attendees: [{ self: true, responseStatus: "declined" }] }),
          item({ id: "others", attendees: [{ responseStatus: "declined" }] }),
          item({ id: "office", eventType: "workingLocation" }),
          item({ id: "broken", start: {} }),
          null,
        ],
      },
    });
    const { events } = await read();
    expect(events.map((e) => e.id)).toEqual(["days", "meet", "teams", "link", "others"]);
    expect(events[0]).toMatchObject({ title: "", allDay: true, startDate: "2026-10-14", endDate: "2026-10-15" });
    expect(events.map((e) => e.location)).toEqual([null, "Room 2", teams, null, null]);
    expect(events.map((e) => e.meetUrl)).toEqual([null, meet, null, null, null]);
    expect(events[3]?.url).toBeNull();
  });

  test("a sign-in that stopped working is said, and not asked again; any other failure shows nothing", async () => {
    const row = await connected(f.owner.id);
    fake.state.failWith = new MailError("busy", true);
    expect(await read()).toEqual({ events: [], reconnectId: null });
    fake.state.failWith = fakeMailAuthError();
    expect(await read()).toEqual({ events: [], reconnectId: row.id });
    fake.state.failWith = null;
    expect(await read()).toEqual({ events: [], reconnectId: row.id });
    expect(fake.state.executions).toEqual([]);
  });

  test("a team's sign-in to make again is offered only to who may make it", async () => {
    const status = "needs_reconnect";
    const admin = await addMember(f.db, f.org.id, "admin", "bia-asks");
    const team = await connected(admin.id, { personal: false, status });
    expect(await read(admin.id)).toEqual({ events: [], reconnectId: team.id });
    // Signed in to it as an admin, no longer one.
    const member = await addMember(f.db, f.org.id, "member", "caio-asks");
    await connected(member.id, { personal: false, status });
    expect(await read(member.id)).toEqual({ events: [], reconnectId: null });
    const own = await connected(member.id, { status });
    expect(await read(member.id)).toEqual({ events: [], reconnectId: own.id });
  });

  test("the month and its weeks are cut from the schedule's one read, whatever the zone; other months are another", async () => {
    await connected(f.owner.id);
    enableCaches();
    const from = "2027-10-01T03:00:00.000Z";
    fake.answer("GOOGLECALENDAR_EVENTS_LIST", {
      items: [
        item({ id: "day", start: { date: "2027-10-31" }, end: { date: "2027-11-01" } }),
        item({
          id: "oct",
          start: { dateTime: "2027-10-14T08:30:00-03:00" },
          end: { dateTime: "2027-10-14T09:30:00-03:00" },
        }),
        item({
          id: "nov",
          start: { dateTime: "2027-11-20T08:00:00-03:00" },
          end: { dateTime: "2027-11-20T09:00:00-03:00" },
        }),
      ],
    });
    const ids = async (since: string, to: string) => (await read(f.owner.id, since, to)).events.map((e) => e.id);
    expect(await ids(from, "2027-12-01T03:00:00.000Z")).toEqual(["day", "oct", "nov"]);
    expect(await ids(from, "2027-11-01T03:00:00.000Z")).toEqual(["day", "oct"]);
    expect(await ids("2027-10-11T03:00:00.000Z", "2027-10-18T03:00:00.000Z")).toEqual(["oct"]);
    expect(await ids("2027-10-25T03:00:00.000Z", "2027-11-01T03:00:00.000Z")).toEqual(["day"]);
    // The same month further east starts on the last day of the one before, by UTC.
    expect(await ids("2027-09-30T11:00:00.000Z", "2027-10-31T11:00:00.000Z")).toEqual(["day", "oct"]);
    expect(fake.state.executions.map((e) => e.args)).toEqual([
      expect.objectContaining({ timeMin: "2027-09-30T00:00:00.000Z", timeMax: "2027-12-02T00:00:00.000Z" }),
    ]);
    expect(await ids("2027-11-15T03:00:00.000Z", "2027-11-22T03:00:00.000Z")).toEqual(["nov"]);
    expect(fake.state.executions).toHaveLength(2);
  });

  test("a range is read once in five minutes, a failed read never kept, and two months are the most", async () => {
    await connected(f.owner.id);
    enableCaches();
    fake.state.failWith = new MailError("busy", true);
    await read();
    fake.state.failWith = null;
    for (let i = 0; i < 3; i++) expect((await read()).events).toHaveLength(1);
    expect(fake.state.executions).toHaveLength(1);
    await expect(read(f.owner.id, FROM, "2027-01-01T03:00:00.000Z")).rejects.toThrow(ValidationError);
  });

  test("a server without Composio has none", async () => {
    await connected(f.owner.id);
    expect(await externalCalendar({ db: f.db, composio: null }, f.owner.id, f.org.id, FROM, TO)).toEqual({
      events: [],
      reconnectId: null,
    });
  });
});
