import { expect, test } from "bun:test";
import { createMeetAccounts, GOOGLE_MEET_SCOPE, GOOGLE_TOKEN_URL, GoogleMeetError } from "../src";
import { serviceAccount } from "./service-account";

const account = await serviceAccount("meet@example-project.iam.gserviceaccount.com");
const CONFERENCE = "conferenceRecords/c1";

function meet(answer: (url: URL) => Response, token: () => Response = () => Response.json({ access_token: "access" })) {
  const calls: URL[] = [];
  let assertion = "";
  const http = (async (url: string, init: RequestInit) => {
    if (url === GOOGLE_TOKEN_URL) {
      assertion = new URLSearchParams(String(init.body)).get("assertion") ?? "";
      return token();
    }
    calls.push(new URL(url));
    return answer(new URL(url));
  }) as unknown as typeof fetch;
  const claims = () => JSON.parse(Buffer.from(assertion.split(".")[1] ?? "", "base64url").toString());
  return { calls, claims, meet: createMeetAccounts({ address: "lodi@example.com", account, fetch: http }) };
}
const space = () => Response.json({ activeConference: { conferenceRecord: CONFERENCE } });
const person = (n: number) => ({ name: `${CONFERENCE}/participants/p${n}`, signedinUser: { user: `users/${n}` } });
const failed = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => [e instanceof GoogleMeetError, e.status, e.message],
  );

test("who is in a meeting with a Google account, every page of them, and nobody without one", async () => {
  const g = meet((url) => {
    if (url.pathname.endsWith("/spaces/abc-defg-hij")) return space();
    return url.searchParams.get("pageToken")
      ? Response.json({ participants: [person(2)] })
      : Response.json({
          participants: [person(1), { name: `${CONFERENCE}/participants/x`, anonymousUser: { displayName: "Rui" } }],
          nextPageToken: "p2",
        });
  });
  expect(await g.meet.signedIn("abc-defg-hij")).toEqual([
    { participant: `${CONFERENCE}/participants/p1`, accountId: "1" },
    { participant: `${CONFERENCE}/participants/p2`, accountId: "2" },
  ]);
  expect(g.calls[1]?.searchParams.get("filter")).toBe("latest_end_time IS NULL");
  expect(g.claims()).toMatchObject({ sub: "lodi@example.com", scope: GOOGLE_MEET_SCOPE });
});

test("a second page answered badly is no answer at all, and the error says a status and nothing else", async () => {
  const second = (answer: () => Response) =>
    meet((url) => {
      if (url.pathname.includes("/spaces/")) return space();
      return url.searchParams.get("pageToken")
        ? answer()
        : Response.json({ participants: [person(1)], nextPageToken: "p2" });
    }).meet.signedIn("abc-defg-hij");
  const words = { error: { message: "Bia Souza is not in abc-defg-hij" } };
  expect(await failed(second(() => Response.json(words, { status: 403 })))).toEqual([
    true,
    403,
    "Google Meet answered 403",
  ]);
  expect(await failed(second(() => new Response("<html>")))).toEqual([true, 0, "Google Meet answered 0"]);
  const refused = meet(space, () =>
    Response.json({ error: "unauthorized_client", error_description: "lodi@example.com" }, { status: 401 }),
  );
  expect(await failed(refused.meet.signedIn("abc-defg-hij"))).toEqual([true, 401, "Google Meet answered 401"]);
});

test("nobody is in a meeting that isn't going on", async () => {
  const g = meet(() => Response.json({}));
  expect(await g.meet.signedIn("abc-defg-hij")).toEqual([]);
});

test("the devices one person is in with now, by their number: not one that left, nor a name without a number", async () => {
  const at = `${CONFERENCE}/participants/p1/participantSessions`;
  const g = meet(() =>
    Response.json({
      participantSessions: [
        { name: `${at}/417` },
        { name: `${at}/52`, endTime: "2026-12-11T12:00:00Z" },
        { name: `${at}/12a` },
        { name: `${at}/1234567890` },
      ],
    }),
  );
  expect(await g.meet.devices(`${CONFERENCE}/participants/p1`)).toEqual([417]);
  expect(g.calls[0]?.pathname).toBe(`/v2/${at}`);
  expect(g.calls[0]?.searchParams.get("filter")).toBe("end_time IS NULL");
});
