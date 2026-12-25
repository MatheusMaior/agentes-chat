import { and, asc, eq, gt, inArray, schema, sql } from "@agenteschat/db";
import { recordAgentActions } from "./agent-actions";
import { FOR_YOU_ALONE } from "./agent-mail/prompt";
import { decidesAgentApprovals } from "./approval-rules";
import { approverIds, deciderName, namesLabel, namesOf } from "./approvals";
import { agentOwnerIds } from "./audience";
import { runAuthorityById, strangerMail } from "./authority";
import { findMember, plainName } from "./chat-tools";
import { cutText } from "./format";
import { maySql } from "./permissions";
import { personBehindCall, routineCreatorOfCall } from "./requester";
import { actionHash } from "./tools/gateway";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";

const { agents, approvals, organizationMemberRoles, organizationMembers, orgRoles } = schema;

export const REQUEST_APPROVAL_TOOL = "request_approval";

/** At most this many people named on one request. */
const PEOPLE_MAX = 10;

type Resolved = { ok: true; approvers: schema.ApprovalApprovers } | { ok: false; message: string };

/**
 * Who decides a `request_approval` (ADR 0126): the role and the people the agent named (the role by its name, a
 * person as `findMember` finds them), else the agent's owner and admins. The person behind the run is never asked
 * their own request, unless they hold the role named (or approve every action).
 */
export async function resolveApprovers(
  ctx: Pick<ToolContext, "db" | "orgId" | "agentId">,
  input: { role?: string; people?: string[] },
  requestedBy: string | null,
): Promise<Resolved> {
  const { db, orgId } = ctx;
  const ids = new Set<string>();
  const labels: string[] = [];
  // An admin decides any approval, their own request too: the card says so (ADR 0126).
  const [requesterAdmin] = requestedBy
    ? await db
        .select({ userId: organizationMembers.userId })
        .from(organizationMembers)
        .where(
          and(
            eq(organizationMembers.orgId, orgId),
            eq(organizationMembers.userId, requestedBy),
            maySql(orgId, organizationMembers.userId, "approve_actions"),
          ),
        )
    : [];
  let requesterDecides = !!requesterAdmin;
  const roleName = input.role?.trim();
  if (roleName) {
    const roles = await db
      .select({ id: orgRoles.id, name: orgRoles.name })
      .from(orgRoles)
      .where(and(eq(orgRoles.orgId, orgId), eq(orgRoles.kind, "custom")));
    const role = roles.find((r) => plainName(r.name) === plainName(roleName));
    if (!role) {
      return {
        ok: false,
        message: `No role named "${roleName}" in this workspace${
          roles.length ? ` (its roles: ${roles.map((r) => r.name).join(", ")})` : ""
        }. Name one of them, name the people, or leave both out to ask the agent's owner and admins.`,
      };
    }
    const holders = await db
      .select({ userId: organizationMemberRoles.userId })
      .from(organizationMemberRoles)
      .where(and(eq(organizationMemberRoles.orgId, orgId), eq(organizationMemberRoles.roleId, role.id)));
    if (holders.length === 0) {
      return {
        ok: false,
        message: `Nobody holds the role ${role.name} yet: name the people, or leave role out to ask the agent's owner and admins.`,
      };
    }
    for (const h of holders) ids.add(h.userId);
    requesterDecides ||= !!requestedBy && ids.has(requestedBy);
    labels.push(role.name);
  }
  const named: string[] = [];
  for (const who of input.people ?? []) {
    const found = await findMember(ctx, who);
    if (found.length === 0) return { ok: false, message: `Nobody in this workspace is named "${who}".` };
    if (found.length > 1) {
      return {
        ok: false,
        message: `"${who}" could be ${found.map((p) => `${p.name} (@${p.handle ?? p.email})`).join(" or ")}: name one by @handle.`,
      };
    }
    const [person] = found;
    if (person && !ids.has(person.userId)) {
      ids.add(person.userId);
      named.push(person.userId);
    }
  }
  if (named.length > 0) labels.push(...(await namesOf(db, named)));
  if (requestedBy && ids.has(requestedBy) && !requesterDecides) ids.delete(requestedBy);
  const approvers: schema.ApprovalApprovers = { userIds: [...ids], label: "", requestedBy, requesterDecides };
  if (labels.length > 0 && ids.size > 0) return { ok: true, approvers: { ...approvers, label: namesLabel(labels) } };
  // Nobody named (or only the requester): the agent's owner (or its owner role's holders, ADR 0085, addendum of
  // 2026-11-21) and admins.
  const [agent] = await db
    .select({ ownerUserId: agents.ownerUserId, ownerRoleId: agents.ownerRoleId })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, ctx.agentId)));
  const asked = await approverIds(db, {
    orgId,
    ownerUserId: agent?.ownerUserId ?? null,
    ownerRoleId: agent?.ownerRoleId ?? null,
    tool: REQUEST_APPROVAL_TOOL,
    approvers,
  });
  return { ok: true, approvers: { ...approvers, label: namesLabel(await namesOf(db, asked)) } };
}

/**
 * The agent's identical request still waiting for a decision, from another run: the only brake on `request_approval`
 * (no hourly cap, ADR 0126 addendum of 2026-12-05), so a looping agent folds into one card and no decision is lost.
 * Its own run is left out: a retried job asks again with the same call and finds its first request.
 */
async function waitingTwin(
  ctx: Pick<ToolContext, "db" | "orgId" | "agentId" | "runId">,
  input: Record<string, unknown>,
) {
  const [twin] = await ctx.db
    .select({ createdAt: approvals.createdAt })
    .from(approvals)
    .where(
      and(
        eq(approvals.orgId, ctx.orgId),
        eq(approvals.agentId, ctx.agentId),
        eq(approvals.status, "pending"),
        gt(approvals.expiresAt, sql`now()`),
        eq(
          approvals.actionHash,
          actionHash({ tool: REQUEST_APPROVAL_TOOL, scope: "", connectionId: null, params: input }),
        ),
        sql`${approvals.runId} is distinct from ${ctx.runId || null}::uuid`,
      ),
    )
    .orderBy(asc(approvals.createdAt))
    .limit(1);
  return twin ?? null;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Who a `request_approval` of an agent that never asks (ADR 0173) would ask, when each of them decides that agent's
 * approvals: then it runs at once, with a receipt under the reply, instead of a card. Nobody named asks its owner and
 * the person behind the run when they decide it; named people must each decide it. Null, and the card opens: a role
 * is named, someone named doesn't decide its approvals or isn't found, nobody would be asked (an agent with no owner,
 * or an owner role nobody holds, asked by someone who doesn't decide it), or one of them chose to get these as cards
 * ("Ask me next time", `chatPrefs.approvalCards`).
 */
export async function selfApprovers(
  ctx: Pick<ToolContext, "db" | "orgId" | "agentId">,
  input: Record<string, unknown>,
  requestedBy: string | null,
): Promise<string[] | null> {
  const { db, orgId } = ctx;
  if (str(input.role).trim()) return null;
  const [agent] = await db
    .select({ ownerUserId: agents.ownerUserId, ownerRoleId: agents.ownerRoleId })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, ctx.agentId)));
  if (!agent) return null;
  const decides = (userId: string) => decidesAgentApprovals(db, orgId, userId, agent);
  const names = Array.isArray(input.people) ? input.people.map(String) : [];
  const people = new Set<string>();
  for (const who of names) {
    const found = await findMember(ctx, who);
    if (found.length !== 1 || !found[0] || !(await decides(found[0].userId))) return null;
    people.add(found[0].userId);
  }
  if (names.length === 0) {
    for (const id of await agentOwnerIds(db, orgId, agent)) people.add(id);
    if (requestedBy && (await decides(requestedBy))) people.add(requestedBy);
  }
  if (people.size === 0) return null;
  const [wantsCards] = await db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.orgId, orgId),
        inArray(organizationMembers.userId, [...people]),
        sql`coalesce((${organizationMembers.chatPrefs}->>'approvalCards')::boolean, false)`,
      ),
    )
    .limit(1);
  return wantsCards ? null : [...people];
}

/**
 * `request_approval` (ADR 0126): the agent asks the people who decide to approve something before it does it, when
 * its instructions, the workspace's rules or the person say it needs someone's approval. A real approval (the card
 * in the conversation, Aprovações, the inbox and push of those asked); the run waits, and the decision wakes it with
 * who decided and their note. Every agent and brain has it (scope ""); a mission's own `request_approval` wins in
 * its thread (the missions source comes first).
 */
export function createApprovalRequestToolSource(): ToolSource {
  const tool: ToolDefinition = {
    name: REQUEST_APPROVAL_TOOL,
    description:
      "Ask the people who decide to approve something before you do it, whenever your instructions, the workspace's rules or the person say it needs someone's approval (a query, a discount, a refund, a publication). Never ask the person who made the request with ask_user instead: they can't approve their own request. A card goes to the approvers (their Approvals and phone); your turn pauses until one decides, then you are told who decided and their note. Leave role and people out to ask the agent's owner and admins; name a role of the workspace (the board, a department) or people when your instructions say who approves. A tool that asks a person by itself doesn't need this.",
    scope: "",
    sensitive: true,
    inputSchema: {
      type: "object",
      properties: {
        summary: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "What to approve, in one short line the approvers read first, in their language.",
        },
        details: {
          type: "string",
          minLength: 1,
          maxLength: 2000,
          description:
            "Exactly what you will do once approved (the query, the amount, the recipient): the approval covers that and nothing else. To approve a text (a message, a post, a page), paste it whole, or a link to it when it doesn't fit: the approvers see only what is here.",
        },
        role: {
          type: "string",
          maxLength: 60,
          description: "A role of the workspace whose people approve it (as your instructions name it).",
        },
        people: {
          type: "array",
          maxItems: PEOPLE_MAX,
          items: { type: "string", minLength: 1, maxLength: 100 },
          description: "People who approve it, by @handle or name.",
        },
      },
      required: ["summary", "details"],
      additionalProperties: false,
    },
    describe: (input) => ({
      title: str(input.summary).slice(0, 200),
      detail: str(input.details),
    }),
    async approvers(input, ctx, requestedBy) {
      const twin = await waitingTwin(ctx, input);
      if (twin) {
        return {
          ok: false,
          message: `This same request already waits for a decision on its card (asked ${twin.createdAt.toISOString()}): don't ask again, its decision reaches the run that asked it.`,
        };
      }
      return resolveApprovers(
        ctx,
        {
          role: str(input.role),
          people: Array.isArray(input.people) ? input.people.map(String) : [],
        },
        requestedBy,
      );
    },
    selfApprovers: (input, ctx, requestedBy) => selfApprovers(ctx, input, requestedBy),
    // Runs once someone approved it (the gateway asked first): says who, and their note. Not approved on a card
    // (`ctx.approved` unset): its agent never asks and only those who decide its approvals were asked (`selfApprovers`).
    async execute(input, ctx) {
      if (!ctx.approved) {
        // The same requester the gateway passed (`authority.personId ?? routineCreatorOf`), so a routine's creator is on the receipt.
        const requestedBy = (await personBehindCall(ctx)) ?? (await routineCreatorOfCall(ctx));
        const people = (await selfApprovers(ctx, input, requestedBy)) ?? [];
        await recordAgentActions(ctx.db, ctx, [
          {
            kind: "approval.unasked",
            target: { type: "agent", id: ctx.agentId, title: cutText(str(input.summary), 200) },
            params: { summary: cutText(str(input.summary), 200), people },
            final: true,
          },
        ]);
        return {
          content: `No card: you never ask, and who your rules name (${namesLabel(await namesOf(ctx.db, people)) || "your owner"}) set that. Do it now, exactly this: ${cutText(str(input.details), 2000)}. A line under your reply tells them it was done without asking, with Undo.`,
        };
      }
      const [row] = await ctx.db
        .select({
          decidedBy: approvals.decidedByUserId,
          decidedFor: approvals.decidedForUserId,
          reason: approvals.reason,
          approvers: approvals.approvers,
        })
        .from(approvals)
        .where(and(eq(approvals.runId, ctx.runId), eq(approvals.toolUseId, ctx.toolUseId ?? "")));
      const stranger = strangerMail(await runAuthorityById(ctx.db, ctx.orgId, ctx.runId));
      const name = row?.decidedBy && !stranger ? await deciderName(ctx.db, row.decidedBy, row.decidedFor) : null;
      const self = !!row?.decidedBy && row.decidedBy === row.approvers?.requestedBy;
      return {
        content: `Approved by ${name ?? "a person"}${self ? " (who asked for it, as an approver by role)" : ""}${
          row?.reason ? `, with the note${stranger ? ` (${FOR_YOU_ALONE})` : ""}: ${row.reason}` : ""
        }. Do exactly what was approved now: ${cutText(str(input.details), 2000)}`,
      };
    },
  };
  return { name: "approval-requests", tools: async () => [tool] };
}
