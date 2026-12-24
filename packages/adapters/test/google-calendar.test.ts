import { expect, test } from "bun:test";
import {
  type CalendarEvent,
  createGoogleCalendar,
  GOOGLE_CALENDAR_SCOPE,
  GOOGLE_CALENDAR_URL,
  GOOGLE_TOKEN_URL,
} from "../src";

const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
const account = {
  clientEmail: "calendar@example-project.iam.gserviceaccount.com",
  privateKey: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`,
};

function google(answer: (url: URL, init: RequestInit) => Response) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const tokens: URLSearchParams[] = [];
  const http = (async (url: string, init: RequestInit) => {
    if (url === GOOGLE_TOKEN_URL) {
      tokens.push(new URLSearchParams(String(init.body)));
      return Response.json({ access_token: "access", expires_in: 3600 });
    }
    const call = { url: new URL(url), init };
    calls.push(call);
    return answer(call.url, init);
  }) as unknown as typeof fetch;
  return { calls, tokens, calendar: createGoogleCalendar({ address: "lodi@example.com", account, fetch: http }) };
}
const FROM = new Date("2026-12-10T12:00:00Z");
const UNTIL = new Date("2027-01-09T12:00:00Z");
/** What a read gives: its dates, page by page, and how far it got. */
async function list({ calendar }: ReturnType<typeof google>) {
  const pages: string[][] = [];
  const until = await calendar.list(FROM, UNTIL, async (events: CalendarEvent[]) => {
    pages.push(events.map((e) => e.id));
  });
  return { pages, until };
}
const event = (n: number) => ({ id: `e${n}`, iCalUID: `e${n}`, start: { dateTime: "2026-12-11T12:00:00Z" } });

test("reads every page as the invited account; a page that fails fails the read", async () => {
  const g = google((url) =>
    url.searchParams.get("pageToken")
      ? Response.json({ items: [event(2)] })
      : Response.json({ items: [event(1)], nextPageToken: "p2" }),
  );
  expect(await list(g)).toEqual({ pages: [["e1"], ["e2"]], until: UNTIL });
  expect(Object.fromEntries(g.calls[1]?.url.searchParams ?? [])).toMatchObject({
    singleEvents: "true",
    orderBy: "startTime",
    timeMin: FROM.toISOString(),
    pageToken: "p2",
  });
  const claims = (g.tokens[0]?.get("assertion") ?? "").split(".")[1] ?? "";
  expect(g.tokens).toHaveLength(1);
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({
    iss: account.clientEmail,
    sub: "lodi@example.com",
    scope: GOOGLE_CALENDAR_SCOPE,
  });

  const broken = google((url) =>
    url.searchParams.get("pageToken")
      ? Response.json({}, { status: 503 })
      : Response.json({ items: [event(1)], nextPageToken: "p2" }),
  );
  await expect(list(broken)).rejects.toThrow("Google Calendar answered 503");
});

test("too many to read: the read covers only up to the last one it got", async () => {
  const g = google(() => Response.json({ items: [event(1)], nextPageToken: "more" }));
  expect((await list(g)).until).toEqual(new Date("2026-12-11T12:00:00Z"));
  expect(g.calls).toHaveLength(10);
});

test("one event: as it is, gone, and answered with no mail to anybody", async () => {
  const g = google((url) => {
    if (url.pathname.endsWith("/gone")) return Response.json({}, { status: 404 });
    if (url.pathname.endsWith("/off")) return Response.json({ ...event(1), status: "cancelled" });
    return Response.json(event(1));
  });
  expect(await g.calendar.get("e1")).toMatchObject({ id: "e1" });
  expect([await g.calendar.get("gone"), await g.calendar.get("off")]).toEqual([null, null]);
  await g.calendar.respond("e1", "accepted");
  const patch = g.calls.at(-1);
  expect(patch?.url.href).toBe(`${GOOGLE_CALENDAR_URL}/e1?sendUpdates=none`);
  expect(JSON.parse(String(patch?.init.body))).toEqual({
    attendeesOmitted: true,
    attendees: [{ email: "lodi@example.com", responseStatus: "accepted" }],
  });
});
