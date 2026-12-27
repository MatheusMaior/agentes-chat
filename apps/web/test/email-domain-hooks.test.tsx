import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  ApiProvider,
  useAgentEmailSettings,
  useEmailDomain,
  useEmailDomainMutations,
  useMe,
  useWorkspaceEmail,
} from "@agenteschat/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createFakeApi, fakeAgentEmailOf, seedState } from "./fake-api";
import { EMAIL_HEALTH } from "./fakes/agent-email";
import { type EmailDomainShown, emailDomainRefusals } from "./fakes/email-domain";

const world = () => {
  const state = seedState();
  const api = createFakeApi(state);
  const fake = fakeAgentEmailOf.get(api);
  const orgId = state.me?.organizations[0]?.id ?? "";
  const agentId = state.agents[0]?.id ?? "";
  if (!fake || !api.emailDomain || !api.agentEmail) throw new Error("no fake");
  return { api, fake, orgId, agentId, domain: api.emailDomain, email: api.agentEmail };
};

test("a workspace that may have no domain of its own says so, and one without agents' email has no route", async () => {
  const { api, fake, orgId, domain } = world();
  await expect(domain.get(orgId)).rejects.toMatchObject({ status: 404, code: "agent_mail.off" });
  fake.on();
  expect((await api.account.me())?.organizations[0]?.agentMail?.ownDomain).toBe(false);
  await expect(domain.add(orgId, "example.org")).rejects.toMatchObject({ code: "agent_mail.off" });
  fake.on(undefined, true);
  expect((await api.account.me())?.organizations[0]?.agentMail?.ownDomain).toBe(true);
  expect(await domain.get(orgId)).toBeNull();
  await expect(domain.add(orgId, "nonsense")).rejects.toMatchObject({ code: "agent_mail.domain_invalid" });
  fake.domain.refuse = emailDomainRefusals.hasEmail("example.edu");
  await expect(domain.add(orgId, "example.edu")).rejects.toMatchObject({
    params: { suggestion: "agents.example.edu" },
  });
  expect(await domain.add(orgId, "Example.org")).toMatchObject({ domain: "example.org", state: "pending" });
  await expect(domain.use(orgId, true)).rejects.toMatchObject({ code: "agent_mail.domain_not_ready" });
});

test("each state a domain's screen draws can be shown", async () => {
  const { fake, orgId, domain } = world();
  fake.on(undefined, true);
  const seen = async (shown: EmailDomainShown) => {
    fake.domain.show(shown);
    const now = await domain.get(orgId);
    const missing = now?.records?.filter((r) => !r.found && !r.optional).map((r) => r.purpose) ?? null;
    return [now?.state, now?.inUse, now?.moving, missing, now?.records?.find((r) => r.conflict)?.purpose ?? null];
  };
  expect(await seen("making")).toEqual(["pending", false, 0, null, null]);
  expect(await seen("pending")).toEqual(["pending", false, 0, ["return", "return", "receive"], null]);
  expect(await seen("proof")).toEqual(["pending", false, 0, ["proof"], null]);
  // Ours is there too: only the other server's has to go.
  expect(await seen("conflict")).toEqual(["pending", false, 0, [], "receive"]);
  expect(await seen("conflictMissing")).toEqual(["pending", false, 0, ["return", "return", "receive"], "receive"]);
  expect(await seen("ready")).toEqual(["ready", false, 0, [], null]);
  expect(await seen("moving")).toEqual(["ready", true, 3, [], null]);
  expect(await seen("used")).toEqual(["ready", true, 0, [], null]);
  expect(await seen("broken")).toEqual(["broken", true, 0, ["receive"], null]);
  expect(await seen("lost")).toEqual(["broken", true, 0, null, null]);
  expect(await seen("expired")).toEqual(["expired", false, 0, null, null]);
});

test("the agents' addresses are read again as they move to the domain, and back when it goes", async () => {
  const { api, fake, orgId, agentId } = world();
  fake.on(undefined, true);
  fake.domain.show("ready");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result } = renderHook(
    () => ({
      me: useMe(),
      domain: useEmailDomain(orgId),
      workspace: useWorkspaceEmail(orgId),
      settings: useAgentEmailSettings(orgId, agentId),
      change: useEmailDomainMutations(orgId),
    }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={qc}>
          <ApiProvider client={api}>{children}</ApiProvider>
        </QueryClientProvider>
      ),
    },
  );
  /** Where new agents go, then where this one is on each screen. */
  const at = () => [
    result.current.me.data?.organizations[0]?.agentMail?.suffix,
    result.current.workspace.data?.agents.find((a) => a.agentId === agentId)?.address?.replace(/.*@/, "@"),
    result.current.settings.data?.address?.replace(/.*@/, "@"),
  ];
  const [home, own] = ["@acme.agents.example.com", "@example.org"];
  await waitFor(() => expect(at()).toEqual([home, home, home]));
  await waitFor(() => expect(result.current.domain.data?.state).toBe("ready"));

  fake.domain.moving = 2;
  await act(() => result.current.change.use.mutateAsync(true));
  await waitFor(() => expect(at()).toEqual([own, home, home]));
  fake.domain.show("used");
  await act(() => result.current.domain.refetch());
  await waitFor(() => expect(at()).toEqual([own, own, own]));
  await act(() => result.current.change.remove.mutateAsync());
  await waitFor(() => expect(at()).toEqual([home, home, home]));
});

test("how the workspace's emails fare comes with each read of them, and not at all from a server that doesn't say", async () => {
  const { fake, orgId, agentId, email } = world();
  fake.on();
  const reads = () => Promise.all([email.list(orgId, agentId), email.settings(orgId, agentId), email.workspace(orgId)]);
  for (const read of await reads()) expect(read).not.toHaveProperty("health");
  for (const health of Object.values(EMAIL_HEALTH)) {
    fake.health = health;
    for (const read of await reads()) expect(read.health).toEqual(health);
  }
});
