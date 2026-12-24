import { afterEach, expect, test } from "bun:test";
import { asc, schema } from "@agenteschat/db";
import { decideApproval, drainOutbox, postPersonMessage, type ToolSource } from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const EMAIL = "3f2a9c1e-5b7d-4e8f-a1c2-d3e4f5a6b7c8";
const OTHER = "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f";

const sent: string[] = [];
const mail: ToolSource = {
  name: "mail",
  tools: async () => [
    {
      name: "reply_to_received_email",
      description: "Reply to a received email",
      scope: "",
      sensitive: true,
      inputSchema: {
        type: "object",
        properties: { email_id: { type: "string" }, text: { type: "string" } },
      },
      execute: async (input) => {
        sent.push((input as { text: string }).text);
        return { content: "sent" };
      },
    },
    {
      // Only the person who asked may approve it, like a request made in their name.
      name: "send_in_my_name",
      description: "Send a note in the asking person's name",
      scope: "",
      sensitive: true,
      inputSchema: { type: "object", properties: { email_id: { type: "string" }, text: { type: "string" } } },
      approvers: async (_input, _ctx, requestedBy) => ({
        ok: true,
        approvers: {
          userIds: requestedBy ? [requestedBy] : [],
          label: "the person who asked",
          requestedBy: null,
          requesterDecides: false,
          required: true,
        },
      }),
      execute: async () => ({ content: "sent" }),
    },
  ],
};

const reply = (emailId: string, why: string, name = "reply_to_received_email") => ({
  name,
  input: { email_id: emailId, text: "Thanks, we got it.", why },
});

/** Two runs of one agent in two conversations: the first asks to reply to EMAIL, the second to `second`. */
async function twoRuns(
  second: string,
  between?: (id: string) => Promise<void>,
  opts: { tool?: string; secondPerson?: boolean } = {},
) {
  sent.length = 0;
  const prompts: string[] = [];
  const asks = [
    reply(EMAIL, "The routine answers each new feedback email that comes in.", opts.tool),
    reply(second, "Following up: the feedback email still has no answer.", opts.tool),
  ];
  f = await setup({
    toolSources: [mail],
    reply: (req) => {
      prompts.push(JSON.stringify(req));
      const text = JSON.stringify(req.messages.at(-1));
      const ask = text.includes("first feedback") ? asks[0] : text.includes("second feedback") ? asks[1] : null;
      return ask ? { chunks: ["On it."], toolUses: [ask] } : { chunks: [] };
    },
  });
  let other = f.owner.id;
  if (opts.secondPerson) {
    other = (await addMember(f.db, f.org.id, "member", "bia")).id;
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: other });
  }
  const post = (body: string, by = f.owner.id) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, by, f.org.id, f.general.id, { body });
  await post("@dev answer the first feedback");
  await drainOutbox(f.db, f.handlers);
  const [firstRow] = await f.db.select().from(schema.approvals);
  if (!firstRow) throw new Error("first request expected");
  await between?.(firstRow.id);
  await post("@dev answer the second feedback", other);
  await drainOutbox(f.db, f.handlers);
  const rows = await f.db.select().from(schema.approvals).orderBy(asc(schema.approvals.createdAt));
  return { rows, prompts };
}

test("two runs asking for the same action: one card, the second run told to wait for it", async () => {
  const { rows, prompts } = await twoRuns(EMAIL);
  expect(rows).toHaveLength(1);
  const [card] = rows;
  if (!card) throw new Error("one request expected");
  expect(card.status).toBe("pending");
  expect(prompts.some((p) => p.includes(`A card for this is already pending: ${card.id}`))).toBe(true);
  const runs = await f.db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt));
  expect(runs.map((r) => r.status)).toEqual(["waiting_approval", "done"]);
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, card.id, { decision: "approve" });
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual(["Thanks, we got it."]);
});

test("different params are another action: two cards", async () => {
  const { rows } = await twoRuns(OTHER);
  expect(rows.map((r) => r.status)).toEqual(["pending", "pending"]);
});

test("a decided card doesn't hold back a new request for the same action", async () => {
  const { rows } = await twoRuns(EMAIL, async (id) => {
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id, { decision: "refuse" });
    await drainOutbox(f.db, f.handlers);
  });
  expect(rows.map((r) => r.status)).toEqual(["refused", "pending"]);
});

test("the same action others decide (each person's own request): each person gets their card", async () => {
  const { rows } = await twoRuns(EMAIL, undefined, { tool: "send_in_my_name", secondPerson: true });
  expect(rows.map((r) => r.status)).toEqual(["pending", "pending"]);
  expect(new Set(rows.map((r) => r.approvers?.userIds[0])).size).toBe(2);
});
