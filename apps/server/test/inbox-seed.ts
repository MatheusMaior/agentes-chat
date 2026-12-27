/** A real, disposable inbox for the browser test. Only the agent's model and its external tool are fakes. */
import { grantScopes, insertMessage, notify, type ToolSource } from "@agenteschat/engine";
import { browser, createTestServer, lastCode, signUp, type TestServer } from "./harness";

const github: ToolSource = {
  name: "test-github",
  tools: async () => [
    {
      name: "github_merge_pull_request",
      description: "Merge a pull request",
      scope: "github:pr.merge",
      inputSchema: { type: "object", properties: { pullNumber: { type: "integer" } }, required: ["pullNumber"] },
      describe: (p) => ({ title: `Merge PR #${p.pullNumber}` }),
      execute: async () => ({ content: "merged" }),
    },
  ],
};

export const inboxServer = (webDir: string, origin: string) =>
  createTestServer({
    webDir,
    signedBlobs: false,
    env: { PUBLIC_URL: origin },
    toolSources: [github],
    reply(req) {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Tudo certo."] };
      return {
        chunks: [],
        toolUses: [
          last.includes("@atlas")
            ? {
                name: "github_merge_pull_request",
                input: {
                  pullNumber: 42,
                  why: "A página de inscrições do Aurora passou nos testes e está pronta para publicar.",
                },
              }
            : {
                name: "ask_user",
                input: {
                  why: "Preciso confirmar o público antes de preparar os convites para o lançamento.",
                  question: "Quem recebe o convite do Aurora?",
                  choices: ["Só a lista de espera", "Todos os inscritos"],
                },
              },
        ],
      };
    },
  });

async function json<T>(res: Promise<Response>) {
  const r = await res;
  if (!r.ok) throw new Error(`seed: ${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

export async function seedInbox(t: TestServer, origin: string) {
  const owner = browser(t, origin);
  await signUp(owner, "bia@example.com");
  const { user } = await json<{ user: { id: string } }>(owner("/api/app/me"));
  const { organization } = await json<{ organization: { id: string } }>(
    owner("/api/app/organizations", { json: { name: "Estúdio Aurora", context: "Uma equipe de design e produto." } }),
  );
  const orgId = organization.id;
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const credential = await json<{ id: string }>(
    api("/credentials", { json: { provider: "anthropic", label: "main", apiKey: "sk-ant-api-not-a-real-key" } }),
  );
  const channel = await json<{ id: string }>(api("/channels", { json: { name: "lancamento", visibility: "public" } }));
  const channelId = channel.id;
  async function agent(name: string) {
    const { id } = await json<{ id: string }>(
      api("/agents", {
        json: {
          name,
          handle: name.toLowerCase(),
          model: "claude-sonnet-5-5",
          credentialId: credential.id,
          monthlyBudgetUsd: 50,
          audience: { mode: "everyone", userIds: [] },
        },
      }),
    );
    const appearance =
      name === "Ada"
        ? { color: "violet", eyes: "happy", accessory: "flower" }
        : { color: "sky", eyes: "round", accessory: "headphones" };
    await json(api(`/agents/${id}`, { method: "PATCH", json: { appearance } }));
    await api(`/channels/${channelId}/members`, { json: { agentId: id } });
    return id;
  }
  const ada = await agent("Ada");
  const atlas = await agent("Atlas");
  await grantScopes(t.db, orgId, atlas, [{ connectionId: null, scope: "github:pr.merge" }]);
  await json(api("/onboarding", { method: "PATCH", json: { finished: true } }));
  for (const body of ["@ada Prepare os convites do Aurora.", "@atlas Publique a página de inscrições com o PR 42."]) {
    await json(api(`/channels/${channelId}/messages`, { json: { body } }));
    await t.drain();
  }

  const link = await json<{ url: string }>(api("/invite-links", { json: {} }));
  const path = `/api/app/invitations/${link.url.split("/invite/")[1]}`;
  const visitor = browser(t, origin);
  const email = "marina@example.com";
  await json(visitor(`${path}/code`, { json: { email } }));
  await t.drain();
  await json(visitor(`${path}/requests`, { json: { name: "Marina Luz", email, code: lastCode(t) } }));
  await t.drain();

  for (const [agentId, body] of [
    [atlas, "O e-mail de confirmação das inscrições já foi corrigido."],
    [ada, "As artes da campanha estão no Drive."],
    [atlas, "A equipe fechou 18 contratos nesta semana, três a mais que na anterior."],
  ] as const) {
    const message = await insertMessage(t.db, {
      orgId,
      channelId,
      threadId: null,
      author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
      body,
    });
    await notify(
      { db: t.db, pubsub: t.adapters.pubsub },
      {
        orgId,
        userIds: [user.id],
        kind: "mention",
        groupKey: `mention:${message.id}`,
        actor: { type: "agent", id: agentId },
        source: { channelId, messageId: message.id, label: "lancamento" },
        latest: { text: body },
      },
    );
  }
  return { orgId, cookie: owner.cookie(), api };
}
