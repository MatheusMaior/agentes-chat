import { beforeEach, expect, test } from "bun:test";
import { type BatchInviteResult, type InvitationWithStatus, NetworkError } from "@agenteschat/client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { hear, tell } from "../native";
import {
  ENG_ID,
  field,
  ORG_ID,
  on,
  phone,
  press,
  Stacked,
  seedState,
  settle,
  show,
  swipeBack,
  type,
  until,
} from "../render";

const { SectionSheetStack } = await import("../../src/features/dock/SectionSheet");
const { InvitePeopleScreen } = await import("../../src/features/members/InvitePeople");
const { EditInvitationScreen } = await import("../../src/features/members/InviteEdit");
const { NewIssueForm } = await import("../../src/features/issues/NewIssueForm");
const { markSignedIn, orgValueName, placeKey, setServer } = await import("../../src/lib/server");
const { writeValue } = await import("../../src/lib/storage");
const { PushProvider } = await import("../../src/providers/push");
const { useOrg } = await import("../../src/providers/org");
const { router } = await import("../../src/ui/navigation");
const { redirectSystemPath } = await import("../../app/+native-intent");
const { default: LinkScreen } = await import("../../app/(app)/(main,sheet)/link");

const OTHER = "org-other";
const CHAT = "c-other";
/** The workspace on screen. */
const Where = () => <output>{useOrg().org?.name}</output>;
const workspace = () => on().getByRole("status", { hidden: true }).textContent;

/** The section's sheet has slid away, where the app closed it or the person flicked it down (`flicked`). */
let sheetGone = async (_flicked = false) => {};
function InSheet({ children }: { children?: ReactNode }) {
  const [up, setUp] = useState(true);
  const closed = useRef(false);
  useEffect(() => {
    const { remove } = hear("sheet closed", () => {
      closed.current = true;
    });
    return remove;
  }, []);
  sheetGone = async (flicked = false) => {
    if (closed.current || flicked) await act(async () => setUp(false));
    await settle(8);
  };
  return up ? <SectionSheetStack screenOptions={() => ({})}>{children}</SectionSheetStack> : null;
}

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
    "/sheet": SheetForm,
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
/** A form with something not saved: pushed over Chats, or in a section's sheet. */
const pushedForm = async () => {
  await open(<p>Chats</p>);
  await go("/issues/new");
  sheetGone = async () => {};
};
const SheetForm = () => (
  <InSheet>
    <NewIssueForm />
  </InSheet>
);
const sheetForm = () => open(<SheetForm />);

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
  ["a notification", "a pushed form", () => tapNotification(), pushedForm],
  ["a notification", "a form in a section's sheet", () => tapNotification(), sheetForm],
  ["a link", "a pushed form", () => followLink(), pushedForm],
  ["a link", "a form in a section's sheet", () => followLink(), sheetForm],
])(
  "%s of another workspace over %s not saved asks once: kept, nothing moved; discarded, it opens",
  async (_, __, follow, form) => {
    await form();
    await type("Title", "Ship it");
    await follow();
    await press("Keep editing");
    expect([asking(), workspace(), field("Title").value]).toEqual([0, "Acme", "Ship it"]);
    await type("Title", "");
    await sheetGone(true);
    expect([workspace(), chats()]).toEqual(["Acme", []]);

    await form();
    await type("Title", "Ship it");
    await follow();
    expect([workspace(), chats()]).toEqual(["Acme", []]);
    await press("Discard");
    expect(asking()).toBe(0);
    await sheetGone();
    expect([workspace(), chats().length, phone.opened.at(-1)]).toEqual(["Globex", 1, chats()[0]]);
    // Nothing of the workspace left is under it.
    await swipeBack();
    expect(on().queryByLabelText("Title")).toBeNull();
  },
);

test("a form in a section's sheet and one under it are each asked about, the one in front first, then it opens once", async () => {
  await pushedForm();
  await type("Title", "Under");
  await go("/sheet");
  await type("Title", "In front");
  await tapNotification();
  await press("Discard");
  expect([asking(), workspace(), chats()]).toEqual([1, "Acme", []]);
  await press("Keep editing");
  await sheetGone();
  expect([asking(), workspace(), chats(), field("Title").value]).toEqual([0, "Acme", [], "In front"]);

  await pushedForm();
  await type("Title", "Under");
  await go("/sheet");
  await type("Title", "In front");
  await tapNotification();
  await press("Discard");
  await press("Discard");
  await sheetGone();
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

test("a notification of another workspace over a section's sheet opens its screen, not Chats after it", async () => {
  await open(<InSheet />);
  await tapNotification();
  await sheetGone();
  expect([workspace(), chats().length, phone.opened.at(-1)]).toEqual(["Globex", 1, chats()[0]]);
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

test("a link that is looked up first, to this workspace, leaves what isn't saved in front of the person who stays", async () => {
  await sheetForm();
  await type("Title", "Ship it");
  await followLink(ORG_ID);
  await press("Keep editing");
  expect([asking(), field("Title").value, chats()]).toEqual([0, "Ship it", []]);
  await followLink(ORG_ID);
  await press("Discard");
  expect([asking(), chats().length]).toEqual([0, 1]);

  // Over a pushed form it opens on top, and back goes to the form as it was.
  await pushedForm();
  await type("Title", "Ship it");
  await followLink(ORG_ID);
  expect([asking(), chats().length]).toEqual([0, 1]);
  await swipeBack();
  expect(field("Title").value).toBe("Ship it");
});

test("a link from outside to this workspace asks before it takes a section's sheet with what isn't saved in it", async () => {
  const path = `agenteschat:///chat/${ENG_ID}`;
  const follow = async () => {
    let to = "";
    await act(async () => {
      to = redirectSystemPath({ path, initial: false });
    });
    return to;
  };
  await sheetForm();
  expect(await follow()).toBe(`/(main)/chat/${ENG_ID}`);
  await type("Title", "Ship it");
  expect(await follow()).toBe("");
  await press("Keep editing");
  expect(phone.opened).toEqual([]);
  await follow();
  await press("Discard");
  expect([asking(), phone.opened]).toEqual([0, [`/(main)/chat/${ENG_ID}`]]);
});
