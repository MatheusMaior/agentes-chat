import { afterEach, expect, test } from "bun:test";
import { createFakeVoiceService, type MeetingCalendar } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import { forgetVoiceConfig, type MeetingInviteCard, runMeetingInvites } from "@agenteschat/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** The routes of the calendar events people put Lodi on, and which servers read that calendar. */

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
  forgetVoiceConfig();
});

const CALENDAR = {
  MEETING_CALENDAR_ADDRESS: "lodi@example.com",
  MEETING_CALENDAR_KEY: JSON.stringify({
    type: "service_account",
    project_id: "example-project",
    private_key: "-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n",
    client_email: "calendar@example-project.iam.gserviceaccount.com",
  }),
};

async function start(env: Record<string, string> = {}) {
  forgetVoiceConfig();
  const server = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      VOICE_SERVICE_URL: "http://voice.example.com:7890",
      VOICE_SERVICE_TOKEN: "voice-service-test-token-".padEnd(48, "v"),
      VOICE_BRIDGE_TOKEN: "voice-bridge-test-token-".padEnd(48, "z"),
      ...env,
    },
    voice: createFakeVoiceService({ meetings: { guest: ["meet"] } }),
  });
  t = server;
  const calls = server.engine.calls;
  if (!calls) throw new Error("no calls");
  return { server, calls };
}

test("only the person asked reads and answers an invitation, and one that no longer fits is a 409", async () => {
  const { server, calls } = await start();
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const inTwoDays = Date.now() + 48 * 3600_000;
  const calendar: MeetingCalendar = {
    address: "lodi@example.com",
    list: async (_, until, page) => {
      await page([
        {
          id: "event1",
          iCalUID: "event1@example.com",
          summary: "Weekly catch-up",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
          organizer: { email: "owner@example.com" },
          attendees: [{ email: "lodi@example.com", self: true }],
          start: { dateTime: new Date(inTwoDays).toISOString() },
          end: { dateTime: new Date(inTwoDays + 3600_000).toISOString() },
        },
      ]);
      return until;
    },
    get: async () => null,
    respond: async () => {},
  };
  calls.meetings = { keyWrappers: [server.adapters.keyWrapper], appUrl: "https://app.example.com", calendar };
  await runMeetingInvites(calls);
  const [invite] = await server.db.select().from(schema.meetingInvites);
  const path = `/api/app/organizations/${orgId}/meeting-invites/${invite?.id}`;

  const said = async (who: typeof owner, answer: string) => {
    const res = await who(path, { json: { answer } });
    const body = (await res.json()) as { state?: string; error?: { code: string } };
    return [res.status, body.state ?? body.error?.code];
  };
  const other = await joinByInvitation(server, owner, orgId, "ana@example.com", { role: "admin" });
  expect(await said(other, "yes")).toEqual([404, "meeting.not_found"]);
  expect((await said(browser(server), "yes"))[0]).toBe(401);

  expect((await said(owner, "maybe"))[0]).toBe(400);
  const yes = await owner(path, { json: { answer: "yes" } });
  expect(yes.status).toBe(200);
  const card = (await yes.json()) as MeetingInviteCard;
  expect(card).toMatchObject({ inviteId: invite?.id, title: "Weekly catch-up", state: "going", role: "organizer" });
  expect(JSON.stringify(card)).not.toContain("abc-defg-hij");
  expect(await said(owner, "yes")).toEqual([409, "meeting.invite_changed"]);
  expect(await said(owner, "undo")).toEqual([200, "asked"]);
});

test("the calendar is read on Agentes Cloud with its two settings, and nowhere else", async () => {
  const cloud = { PUBLIC_URL: "https://app.agentes.chat" };
  const { calls } = await start({ ...cloud, ...CALENDAR });
  expect(calls.meetings?.calendar?.address).toBe("lodi@example.com");
  await t?.close();
  const unset = await start(cloud);
  expect(unset.calls.meetings).toBeDefined();
  expect(unset.calls.meetings?.calendar).toBeUndefined();
  await t?.close();
  const selfHosted = await start(CALENDAR);
  expect(selfHosted.calls.meetings).toBeUndefined();
  await runMeetingInvites(selfHosted.calls);
  expect(await selfHosted.server.db.select().from(schema.meetingInvites)).toEqual([]);
});
