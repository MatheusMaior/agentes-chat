import { createFakeMillionSend, type FakeDelivery } from "@agenteschat/adapters";
import { asc, eq, schema } from "@agenteschat/db";
import {
  type AgentMailItem,
  createAgentMailToolSource,
  currentAddress,
  drainOutbox,
  giveAddress,
  receiveMail,
  setAgentMailServer,
  type ToolContext,
  type ToolSource,
} from "../src";
import { type Fixture, setup } from "./fixtures";

export const RUI = "Rui Prado <rui@example.net>";
export const WHY = "The person asked for this email and somebody here should decide whether it goes out.";

/** A workspace "Acme" whose agent `@dev` has an address and an inbox, over a fake MillionSend. */
export async function mailWorld(options: NonNullable<Parameters<typeof setup>[0]> = {}) {
  const ms = createFakeMillionSend({ domain: "agents.example.com" });
  let f = undefined as unknown as Fixture;
  const own: ToolSource = {
    name: "agent-mail",
    tools: (ctx, run) => createAgentMailToolSource({ artifacts: f.artifactDeps }).tools(ctx, run),
  };
  f = await setup({ ...options, toolSources: [own, ...(options.toolSources ?? [])] });
  setAgentMailServer(ms.mail);
  await f.db.update(schema.users).set({ emailVerified: true });

  /** Gives an agent its address, its inbox made. */
  async function addressOf(agent: { id: string; orgId: string }) {
    await f.db.transaction((tx) => giveAddress(tx, agent));
    await drainOutbox(f.db, f.handlers);
    const address = await currentAddress(f.db, agent.id);
    if (!address?.inboxId) throw new Error("no inbox");
    return { ...address, inboxId: address.inboxId };
  }
  const address = await addressOf(f.agent);
  const items = () => f.db.select().from(schema.agentMailItems).orderBy(asc(schema.agentMailItems.at));

  /** An email that reached `to` (the agent), filed as the job of its webhook does. */
  async function arrives(email: Partial<FakeDelivery> = {}, to = address) {
    const sent = ms.deliver({ from: RUI, to: to.address, ...email });
    await receiveMail(f.db, { inboxId: to.inboxId, emailId: sent.emailId }, undefined, f.gateway);
    const item = (await items()).find((i) => i.providerEmailId === sent.emailId && i.addressId === to.id);
    return { ...sent, item: item as AgentMailItem };
  }

  async function contextOf(runId: string | null | undefined): Promise<ToolContext> {
    const [run] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, runId ?? crypto.randomUUID()));
    if (!run) throw new Error("no run");
    const { orgId, agentId, channelId, threadRootId, triggerMessageId } = run;
    return { db: f.db, orgId, agentId, runId: run.id, channelId, threadRootId, triggerMessageId };
  }

  /** One tool call, with a reason when it needs one: what it answered, or `approval` when it asks a person. */
  async function call(
    ctx: ToolContext,
    name: string,
    input: Record<string, unknown>,
    toolUseId: string = crypto.randomUUID(),
  ) {
    if (!f.tools) throw new Error("no tools");
    const first = await f.tools.invoke(ctx, { toolUseId, name, input });
    const code = first.type === "result" ? (first.output.data as { code?: string } | undefined)?.code : undefined;
    const result =
      code === "tool.why_missing"
        ? await f.tools.invoke(ctx, { toolUseId, name, input: { ...input, why: WHY } })
        : first;
    if (result.type === "approval") return { asked: true, text: "", isError: false };
    if (result.type !== "result") throw new Error(result.type);
    return { asked: false, text: result.output.content, isError: Boolean(result.output.isError) };
  }

  return { f, ms, address, addressOf, items, arrives, contextOf, call, drain: () => drainOutbox(f.db, f.handlers) };
}

export type MailWorld = Awaited<ReturnType<typeof mailWorld>>;

/** `n` emails the agent sent, as rows: `more` says what became of them. */
export async function sentBefore(
  w: MailWorld,
  n: number,
  more: Partial<typeof schema.agentMailItems.$inferInsert> = {},
) {
  if (n === 0) return;
  await w.f.db.insert(schema.agentMailItems).values(
    Array.from({ length: n }, () => ({
      orgId: w.f.org.id,
      agentId: w.f.agent.id,
      addressId: w.address.id,
      direction: "out" as const,
      state: "delivered" as const,
      toAddresses: ["known@example.org"],
      text: "Hello.",
      at: new Date(),
      ...more,
    })),
  );
}
