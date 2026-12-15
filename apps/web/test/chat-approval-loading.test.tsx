import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiProvider, type Approval, keys, useChatApproval, useChatApprovalCard } from "@agenteschat/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";

afterEach(cleanup);

/** The oldest visible request drops out of the recent list. Hold both lookups so each intermediate render is tested. */
async function leaveRecentList() {
  const state = seedState();
  const first = state.approvals.find((a) => a.messageId === "msg-card");
  if (!first) throw new Error("Missing approval");
  const second = { ...first, id: "second" };
  const api = createFakeApi(state);
  const one = Promise.withResolvers<Approval>();
  const group = Promise.withResolvers<Approval[]>();
  api.approvals.get = () => one.promise;
  api.approvals.list = () => group.promise;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const recent = keys.approvals(ORG_ID);
  qc.setQueryData(recent, [first, second]);
  const frames: string[][] = [];
  const hook = renderHook(
    (orgId: string) => {
      const card = useChatApprovalCard(orgId, first.id, "msg-card");
      const probe = useChatApproval(orgId, first.id);
      frames.push(card.items.map((a) => a.id));
      return { card, probe };
    },
    {
      initialProps: ORG_ID,
      wrapper: ({ children }) => (
        <QueryClientProvider client={qc}>
          <ApiProvider client={api}>{children}</ApiProvider>
        </QueryClientProvider>
      ),
    },
  );
  await act(async () => {
    qc.setQueryData(recent, []);
  });
  await waitFor(() => expect(hook.result.current.probe.outside).toBe(true));
  expect(hook.result.current.probe.approval?.id).toBe(first.id);
  expect(hook.result.current.card.approval?.id).toBe(first.id);
  expect(hook.result.current.card.items).toHaveLength(2);
  return { ...hook, first, second, one, group, frames, qc };
}

for (const earlier of ["one", "group"]) {
  test(`the same approval group stays visible when ${earlier} returns first`, async () => {
    const { result, first, second, one, group, frames } = await leaveRecentList();
    const decided = { ...first, status: "refused" as const, canDecide: false };
    if (earlier === "one") one.resolve(decided);
    else group.resolve([decided, second]);
    await waitFor(() => expect(result.current.card.approval?.status).toBe("refused"));
    expect(result.current.card.items).toHaveLength(2);
    one.resolve(decided);
    group.resolve([decided, second]);
    await waitFor(() => expect(result.current.probe.approval?.status).toBe("refused"));
    expect(frames.every((ids) => ids.join() === [first.id, second.id].sort().join())).toBe(true);
  });
}

test("an inaccessible request disappears when the new reads finish", async () => {
  const { result, one, group } = await leaveRecentList();
  one.reject(new Error("No longer visible"));
  group.resolve([]);
  await waitFor(() => expect(result.current.card.approval).toBeUndefined());
  expect(result.current.card.items).toHaveLength(0);
  expect(result.current.probe.approval).toBeUndefined();
});

test("the loading copy never crosses workspaces", async () => {
  const { result, rerender, qc } = await leaveRecentList();
  qc.setQueryData(keys.approvals("another-org"), []);
  rerender("another-org");
  expect(result.current.card.items).toHaveLength(0);
  expect(result.current.probe.approval).toBeUndefined();
});
