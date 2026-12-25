import { expect, test } from "bun:test";
import { act } from "../../../packages/ui/node_modules/@testing-library/react";
import { show } from "./render";

// As in a build people use: expo-router reads it as it loads.
Object.assign(globalThis, { __DEV__: false });
const { internalNavigationEvents } = await import("expo-router/build/global-state/internalNavigationEvents");
const { navigationRef } = await import("expo-router/build/global-state/navigationRef");
const { RoutingQueueApiContext } = await import("expo-router/build/global-state/routingQueueContext");
const { usePreviewActivationPath } = await import("expo-router/build/link/preview/usePreviewActivationPath");
const { StackRouter } = await import("expo-router/build/react-navigation/routers/StackRouter");

/** expo-router's own stack (with our patch), on the conversation Geral over the tabs, and a row there to be held. */
async function onGeral() {
  const routeNames = ["(tabs)", "chat/[channelId]", "widget/[id]"];
  const router = StackRouter({ initialRouteName: "(tabs)" });
  const options = { routeNames, routeParamList: {}, routeGetIdList: {} };
  // biome-ignore lint/suspicious/noExplicitAny: a navigator's state and actions, as expo-router keeps them
  type Any = any;
  let state: Any = {
    key: "main",
    type: "stack",
    stale: false,
    routeKeySeq: 0,
    index: 0,
    routeNames,
    routes: [{ key: "tabs", name: "(tabs)" }],
  };
  const go = (action: Any) => {
    const next = router.getStateForAction(state, action, options) as Any;
    state = next.state;
    return next.affectedRouteKey as string;
  };
  const open = (channelId: string) =>
    go({ type: "NAVIGATE", payload: { name: "chat/[channelId]", params: { channelId } } });
  open("geral");
  // Another conversation is opened over it from its header, never in its place.
  const push = (channelId: string) =>
    go({ type: "PUSH", payload: { name: "chat/[channelId]", params: { channelId } } });
  navigationRef.current = { getRootState: () => state, dispatchSync: go } as Any;
  const late: (() => void)[] = [];
  let slow = false;
  // What the app's routes make of a row's address, without the app's routes: `widget/w1`, `chat/dm`.
  const enqueue = ({ payload: { href, options: how } }: Any) => {
    const ready = () => {
      const [kind, id] = String(href).split("/");
      const name = kind === "widget" ? "widget/[id]" : "chat/[channelId]";
      const params = { id, channelId: id, __internal_expo_router_preview_id: how.__internal__previewId };
      const routeKey = go({ type: "PRELOAD", payload: { name, params } });
      internalNavigationEvents.emit("routePreloaded", { routeKey, state });
    };
    if (slow) late.push(ready);
    else ready();
  };
  const row: { hold: (href: string) => void; leave: () => void } = { hold: () => {}, leave: () => {} };
  function Row() {
    const [, prefetch, cancel] = usePreviewActivationPath();
    row.hold = prefetch as (href: string) => void;
    row.leave = cancel;
    return null;
  }
  await show(
    <RoutingQueueApiContext.Provider value={{ enqueue } as Any}>
      <Row />
    </RoutingQueueApiContext.Provider>,
  );
  return {
    hold: (href: string) => act(async () => row.hold(href)),
    /** The preview goes back into its row, or the finger left before it showed. */
    leave: () => act(async () => row.leave()),
    push,
    /** Its screen is made ready only when `finish` says so. */
    slowly: () => {
      slow = true;
    },
    finish: () =>
      act(async () => {
        for (const ready of late.splice(0)) ready();
      }),
    over: () => act(() => new Promise<void>((done) => setTimeout(done, 650))),
    kept: () => state.routes.map((r: Any) => r.params?.channelId ?? r.name),
    front: () => state.routes[state.index].params?.channelId,
  };
}

test("a preview that nobody tapped leaves nothing after the screen in front, and what is open stays", async () => {
  const stack = await onGeral();
  await stack.hold("chat/dm");
  expect(stack.kept()).toEqual(["(tabs)", "geral", "dm"]);
  await stack.leave();
  // The next one's screen, of another kind, is its own to leave.
  await stack.hold("widget/w1");
  await stack.over();
  expect(stack.kept()).toEqual(["(tabs)", "geral", "w1"]);
  await stack.leave();
  await stack.over();
  expect(stack.kept()).toEqual(["(tabs)", "geral"]);
  // A slow phone, the screen ready only once the finger had gone.
  stack.slowly();
  await stack.hold("chat/dm");
  await stack.leave();
  await stack.over();
  await stack.finish();
  expect(stack.kept()).toEqual(["(tabs)", "geral", "dm"]);
  await stack.over();
  expect(stack.kept()).toEqual(["(tabs)", "geral"]);
});

test("a conversation opened from its preview stays, whatever the preview does as it goes", async () => {
  const stack = await onGeral();
  await stack.hold("chat/dm");
  stack.push("dm");
  await stack.leave();
  await stack.over();
  expect({ kept: stack.kept(), front: stack.front() }).toEqual({ kept: ["(tabs)", "geral", "dm"], front: "dm" });
});
