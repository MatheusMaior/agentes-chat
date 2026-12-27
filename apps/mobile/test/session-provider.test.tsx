import { expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { session } from "./native";
import { settle } from "./render";

const { keys } = await import("@agenteschat/client");
const { QueryClient, QueryClientProvider, useQuery } = await import("@tanstack/react-query");
const { render } = await import("../../../packages/ui/node_modules/@testing-library/react");
const shown = new Map<string, string>();
const notifications = await import("expo-notifications");
mock.module("expo-notifications", () => ({
  ...notifications,
  getPresentedNotificationsAsync: async () =>
    [...shown].map(([identifier, user]) => ({
      request: { identifier, content: { data: { server: HOME, user, notificationId: identifier } } },
    })),
  dismissNotificationAsync: async (id: string) => void shown.delete(id),
}));
const { SessionProvider, useSession } = await import("../src/providers/session");
const { forgetAccount, markSignedIn, markSignedOut, rememberAccount, setServer } = await import("../src/lib/server");
const { createApi } = await import("../src/lib/api");
const { drafts } = await import("../src/lib/drafts");

const ANA = { id: "ana", name: "Ana", email: "ana@example.com" };
const BIA = { id: "bia", name: "Bia", email: "bia@example.com" };
const HOME = "https://chat.example.com";

/** The app opened with this person's data saved on the phone, and what the session says, changed by `says`. */
async function opened(saved: typeof ANA | null, remembered: typeof ANA | null, also: () => ReactNode = () => null) {
  const now = { data: null as { user: typeof ANA } | null, isPending: true, refetch: async () => {} };
  const auth = { useSession: () => now, signOut: async () => {} } as never;
  forgetAccount(HOME);
  markSignedOut(HOME);
  if (remembered) {
    markSignedIn(HOME);
    rememberAccount(HOME, remembered);
  }
  const client = new QueryClient();
  if (saved) client.setQueryData(keys.me, { user: saved });
  client.setQueryData(["chats"], ["a private word"]);
  let seen = "";
  const Who = () => {
    const { user, pending } = useSession();
    seen = pending ? "checking" : (user?.id ?? "nobody");
    return null;
  };
  const ui = () => (
    <QueryClientProvider client={client}>
      <SessionProvider auth={auth} server={HOME}>
        <Who />
        {also()}
      </SessionProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(ui());
  const says = async (user: typeof ANA | null, isPending = false) => {
    Object.assign(now, { data: user && { user }, isPending });
    rerender(ui());
    await settle();
  };
  await settle();
  const chats = () => {
    const query = client.getQueryState(["chats"]);
    return query === undefined ? "gone" : query.isInvalidated ? "read again" : "kept";
  };
  return { says, seen: () => seen, chats };
}

test("what the phone kept stays while the session is read, and only its own person goes on with it", async () => {
  const ana = await opened(ANA, null);
  expect([ana.seen(), ana.chats()]).toEqual(["checking", "kept"]);
  await ana.says(ANA);
  expect([ana.seen(), ana.chats()]).toEqual(["ana", "kept"]);
  await ana.says(BIA);
  expect([ana.seen(), ana.chats()]).toEqual(["bia", "gone"]);

  const other = await opened(ANA, null);
  await other.says(BIA);
  expect([other.seen(), other.chats()]).toEqual(["bia", "gone"]);
});

test("who was last signed in opens the app at once, and is signed out with nothing left once the session says it ended", async () => {
  const app = await opened(ANA, ANA);
  expect([app.seen(), app.chats()]).toEqual(["ana", "kept"]);
  // Bia is signed in there too, as another of its accounts.
  markSignedIn(`${HOME}#bia`);
  rememberAccount(`${HOME}#bia`, BIA);
  shown.set("to Ana", ANA.id).set("to Bia", BIA.id);
  await app.says(null);
  expect([app.seen(), app.chats()]).toEqual(["nobody", "gone"]);
  expect([...shown.keys()]).toEqual(["to Bia"]);
  // Signed out, a later check of the session names nobody again.
  await app.says(null, true);
  expect(app.seen()).toBe("nobody");
});

test("words left unsent wait for the person who wrote them, and whoever signs in there next finds none", async () => {
  await setServer(HOME);
  const app = await opened(ANA, ANA);
  drafts.set("channel:eng", "from Ana");
  await app.says(null);
  await app.says(ANA);
  expect(drafts.get("channel:eng")).toBe("from Ana");
  await app.says(null);
  await app.says(BIA);
  expect(drafts.get("channel:eng")).toBe("");
});

test("signed in, what was read signed out is read again, with the new session", async () => {
  const cookies: (string | null)[] = [];
  globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
    cookies.push(new Headers(init?.headers).get("cookie"));
    return Response.json(null);
  }) as never;
  const api = createApi(HOME);
  const Reads = () => {
    useQuery({ queryKey: ["reads"], queryFn: () => api.account.me() });
    return null;
  };
  session.cookies[HOME] = "";
  let signIn = false;
  const app = await opened(null, null, () => signIn && <Reads />);
  await app.says(null);
  signIn = true;
  await app.says(null);
  session.cookies[HOME] = "session=ana";
  await app.says(ANA);
  expect(cookies.map((cookie) => cookie || null)).toEqual([null, "session=ana"]);
});

test("the first request waits for the session kept on the phone, and goes with it", async () => {
  const sent: (string | null)[] = [];
  globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get("cookie"));
    return Response.json(null);
  }) as never;
  const server = "https://first.example.com";
  session.cookies[server] = "session=example";
  const api = createApi(server);
  await api.account.me();
  await api.account.me();
  expect(sent).toEqual(["session=example", "session=example"]);
});
