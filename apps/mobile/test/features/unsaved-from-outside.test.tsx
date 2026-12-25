import { beforeEach, expect, test } from "bun:test";
import { type BatchInviteResult, type InvitationWithStatus, NetworkError } from "@agenteschat/client";
import type { ReactNode } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { tell } from "../native";
import { field, ORG_ID, on, phone, press, Stacked, seedState, settle, show, swipeBack, type, until } from "../render";

const { markShown } = await import("../../src/features/launch/launched");
const { InvitePeopleScreen } = await import("../../src/features/members/InvitePeople");
const { EditInvitationScreen } = await import("../../src/features/members/InviteEdit");
const { NewIssueForm } = await import("../../src/features/issues/NewIssueForm");
const { markSignedIn, orgValueName, placeKey, setServer } = await import("../../src/lib/server");
const { writeValue } = await import("../../src/lib/storage");
const { PushProvider } = await import("../../src/providers/push");
const { useOrg } = await import("../../src/providers/org");
const { router } = await import("../../src/ui/navigation");
const { default: LinkScreen } = await import("../../app/(app)/(main)/link");

// The app is open, its screens drawn.
markShown();

const OTHER = "org-other";
const CHAT = "c-other";
/** The workspace on screen. */
const Where = () => <output>{useOrg().org?.name}</output>;
const workspace = () => on().getByRole("status", { hidden: true }).textContent;

beforeEach(() => writeValue(orgValueName(placeKey()), ORG_ID));
async function open(first: ReactNode, server: NonNullable<Parameters<typeof show>[1]>["server"] = () => {}) {
  const state = seedState();
  const [own] = state.me?.organizations ?? [];
  if (own) state.me?.organizations.push({ ...own, id: OTHER, name: "Globex" });
  const screens = {
    "/issues/new": NewIssueForm,
    "/invite-edit": EditInvitationScreen,
    "/invite-people": InvitePeopleScreen,
    "/link": LinkScreen,
    "/issues/new-agent": NewIssueForm,
    "/chat/[channelId]": () => <p>A conversation</p>,
  };
  await show(
    <PushProvider>
      <Where />
      <Stacked first={first} screens={screens} />
    </PushProvider>,
    { state, server },
  );
}
const go = async (href: string) => {
  await act(async () => router.push(href as never));
  await settle(8);
};
/** A form over Chats. */
const pushedForm = async () => {
  await open(<p>Chats</p>);
  await go("/issues/new");
};

let taps = 0;
/** Taps a notification about a conversation of the other workspace, on this server or another one. */
async function tapNotification(server?: string) {
  const data = { server, orgId: OTHER, kind: "mention", channelId: CHAT };
  const request = { identifier: `n${taps++}`, content: { data } };
  await act(async () => tell("notification tapped", { actionIdentifier: "open", notification: { request } }));
  await settle(8);
}
/** Opens a link to that conversation, from another app: another tap each time. */
const followLink = (org = OTHER) => go(`/link?org=${org}&tap=${taps++}&to=${encodeURIComponent(`/chat/${CHAT}`)}`);

const asking = () => on().queryAllByRole("alertdialog").length;
/** The screens opened that are the conversation asked for. */
const chats = () => phone.opened.filter((to) => String(to).includes(`/chat/${CHAT}`));

test.each([
  ["a notification", () => tapNotification()],
  ["a link", () => followLink()],
])(
  "%s of another workspace over a form not saved asks once: kept, nothing moved; discarded, it opens",
  async (_, follow) => {
    await pushedForm();
    await type("Title", "Ship it");
    await follow();
    await press("Keep editing");
    expect([asking(), workspace(), field("Title").value]).toEqual([0, "Acme", "Ship it"]);
    await type("Title", "");
    await settle(8);
    expect([workspace(), chats()]).toEqual(["Acme", []]);

    await pushedForm();
    await type("Title", "Ship it");
    await follow();
    expect([workspace(), chats()]).toEqual(["Acme", []]);
    await press("Discard");
    expect(asking()).toBe(0);
    expect([workspace(), chats().length, phone.opened.at(-1)]).toEqual(["Globex", 1, chats()[0]]);
    // Nothing of the workspace left is under it.
    await swipeBack();
    expect(on().queryByLabelText("Title")).toBeNull();
  },
);

test("two forms not saved, one over the other, are each asked about, the one in front first, then it opens once", async () => {
  const both = async () => {
    await pushedForm();
    await type("Title", "Under");
    await go("/issues/new-agent");
    await type("Title", "In front");
    await tapNotification();
    await press("Discard");
  };
  await both();
  expect([asking(), workspace(), chats()]).toEqual([1, "Acme", []]);
  await press("Keep editing");
  await settle(8);
  expect([asking(), workspace(), chats(), field("Title").value]).toEqual([0, "Acme", [], "In front"]);

  await both();
  await press("Discard");
  expect([asking(), workspace(), chats().length]).toEqual([0, "Globex", 1]);
});

test.each([
  ["went through, it opens once, in place of the way back", true],
  ["failed, the invitation stays to send again and nothing opens later", false],
])("a notification of another workspace while an invitation is sent waits for it: %s", async (_, sends) => {
  let answers = Promise.withResolvers<BatchInviteResult[]>();
  await open(<p>Chats</p>, (api) => {
    api.orgs.inviteMany = async () => answers.promise;
  });
  await go("/invite-people");
  await type("To", "ana@example.com");
  await press("Invite 1 person");
  await tapNotification();
  expect([workspace(), chats()]).toEqual(["Acme", []]);
  const went = () => answers.resolve([{ email: "ana@example.com", status: "invited" }] as BatchInviteResult[]);
  if (sends) went();
  else answers.reject(new NetworkError(new Error("offline")));
  await settle(8);
  const { back } = phone;
  if (sends) return expect([workspace(), chats().length, back]).toEqual(["Globex", 1, 0]);
  expect([workspace(), chats(), back]).toEqual(["Acme", [], 0]);
  // Sent again, it only goes back.
  answers = Promise.withResolvers();
  await press("Invite 1 person");
  went();
  await settle(8);
  expect([workspace(), chats(), phone.back]).toEqual(["Acme", [], 1]);
});

test("a notification of another workspace while an expired invitation is renewed opens once it is", async () => {
  const renewed = Promise.withResolvers<{ url: string; expiresAt: string }>();
  const invitation = { id: "i1", email: "ana@example.com", expiresAt: "2026-01-05T12:00:00.000Z" };
  await open(<p>Chats</p>, (api) => {
    api.orgs.allInvitations = async () => [invitation as InvitationWithStatus];
    api.orgs.resendInvitation = () => renewed.promise;
  });
  await go("/invite-edit?id=i1");
  await press("Renew");
  await tapNotification();
  expect([workspace(), chats()]).toEqual(["Acme", []]);
  renewed.resolve({ url: "https://chat.example.com/i/1", expiresAt: "2099-01-05T12:00:00.000Z" });
  await settle(8);
  expect([workspace(), chats().length]).toEqual(["Globex", 1]);
});

test("a notification from another server over a form not saved asks before the app moves there", async () => {
  const here = placeKey();
  const there = "https://chat.example.com";
  markSignedIn(there);
  await pushedForm();
  await type("Title", "Ship it");
  await tapNotification(there);
  await press("Keep editing");
  await act(() => new Promise((r) => setTimeout(r, 500)));
  expect([placeKey(), field("Title").value]).toEqual([here, "Ship it"]);
  await tapNotification(there);
  await press("Discard");
  await until(() => expect(placeKey()).toBe(there));
  expect([asking(), chats()]).toEqual([0, []]);
  // The app is drawn anew on that server, and the notification opens there, once.
  for (const opens of [1, 0]) {
    await open(<p>Chats</p>);
    await settle(8);
    expect([workspace(), chats().length]).toEqual(["Globex", opens]);
  }
  await act(() => setServer(here));
});

test("a link that is looked up first, to this workspace, opens over what isn't saved, or asks before it takes it", async () => {
  await pushedForm();
  await type("Title", "Ship it");
  await followLink(ORG_ID);
  expect([asking(), chats().length]).toEqual([0, 1]);
  await swipeBack();
  expect(field("Title").value).toBe("Ship it");

  // To a place of the app, which the form stands over: the form asks, with itself in front.
  const drive = () => go(`/link?org=${ORG_ID}&tap=${taps++}&to=${encodeURIComponent("/drive")}`);
  await drive();
  await press("Keep editing");
  expect([asking(), field("Title").value]).toEqual([0, "Ship it"]);
  await drive();
  await press("Discard");
  expect([asking(), phone.opened.at(-1)]).toEqual([0, "/drive"]);
  expect(on().queryByLabelText("Title")).toBeNull();
});
