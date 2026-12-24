import { and, desc, type Executor, eq, inArray, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import {
  addApprovalRules,
  coveringRules,
  decidesAgentApprovals,
  type RememberedKind,
  rememberedKindOf,
  SQL_READS,
} from "../approval-rules";
import { recordAudit } from "../audit";
import { ConflictError } from "../errors";
import { type DashboardViewer, requireWidget, widgetRights } from "./access";
import { refreshWidgetNow } from "./refresh";
import { DASHBOARD_ERRORS, type DashboardDeps, type WidgetAllowView, type WidgetRow, type WidgetView } from "./types";

const { agentRunSteps, agents, connectorConnections, customTools, dashboards, dashboardWidgetUpdates } = schema;

/*
 * "Permitir" on a widget (ADR 0135, addendum of 2026-12-23): its update was refused a connected app's tool only
 * because nobody had approved it for good. The gateway leaves what it would take on the refused call
 * (`data.widgetGrant`); here it becomes an offer to whoever decides the agent's approvals, and their press keeps the
 * same rule "Aprovar sempre" would, then redoes the widget.
 */

/** Failures an update's refused tool explains: the agent said so, gave nothing, or stopped after several of these. */
const EXPLAINED = new Set(["agent_reported", "no_update", "failing"]);
/** Most tools one widget asks for at once. */
const ALLOW_MAX = 5;

interface Refused {
  key: string;
  connectionId: string;
  kind: RememberedKind;
}
type Offer = WidgetAllowView & Refused;

/** What the widget's last failed update was refused, once each, first asked first. */
async function refusedKinds(db: Executor, widget: WidgetRow): Promise<Refused[]> {
  const [last] = await db
    .select({ runId: dashboardWidgetUpdates.agentRunId })
    .from(dashboardWidgetUpdates)
    .where(
      and(
        eq(dashboardWidgetUpdates.orgId, widget.orgId),
        eq(dashboardWidgetUpdates.widgetId, widget.id),
        eq(dashboardWidgetUpdates.status, "failed"),
        isNotNull(dashboardWidgetUpdates.agentRunId),
      ),
    )
    .orderBy(desc(dashboardWidgetUpdates.createdAt), desc(dashboardWidgetUpdates.id))
    .limit(1);
  if (!last?.runId) return [];
  const steps = await db
    .select({ grant: sql<unknown>`${agentRunSteps.data} -> 'data' -> 'widgetGrant'` })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.runId, last.runId),
        eq(agentRunSteps.kind, "tool_result"),
        sql`${agentRunSteps.data} -> 'data' ? 'widgetGrant'`,
      ),
    )
    .orderBy(agentRunSteps.seq);
  const out = new Map<string, Refused>();
  for (const { grant } of steps) {
    const kind = rememberedKindOf(grant);
    const connectionId = (grant as { connectionId?: unknown } | null)?.connectionId;
    if (!kind || typeof connectionId !== "string") continue;
    const key = [connectionId, kind.tool, ...kind.actions].join("|");
    if (!out.has(key)) out.set(key, { key, connectionId, kind });
  }
  return [...out.values()].slice(0, ALLOW_MAX);
}

/**
 * What `viewer` may allow on a failed widget: nothing unless they may edit it and decide its agent's approvals, at the
 * level that keeps rules. A person's own connection is offered to them alone (ADR 0099).
 */
async function offersFor(db: Executor, widget: WidgetRow, viewer: DashboardViewer): Promise<Offer[]> {
  if (widget.status !== "failed" || !EXPLAINED.has(widget.failureCode ?? "")) return [];
  const refused = await refusedKinds(db, widget);
  if (refused.length === 0) return [];
  const [board] = await db
    .select()
    .from(dashboards)
    .where(and(eq(dashboards.orgId, widget.orgId), eq(dashboards.id, widget.dashboardId)));
  if (!board || !widgetRights(widget, board, viewer).edit) return [];
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, widget.orgId), eq(agents.id, widget.agentId), isNull(agents.archivedAt)));
  if (agent?.approvalsLevel !== "risky") return [];
  if (!(await decidesAgentApprovals(db, widget.orgId, viewer.userId, agent))) return [];
  const ids = [...new Set(refused.map((r) => r.connectionId))];
  const connections = await db
    .select({ id: connectorConnections.id, label: connectorConnections.label, owner: connectorConnections.ownerUserId })
    .from(connectorConnections)
    .where(and(eq(connectorConnections.orgId, widget.orgId), inArray(connectorConnections.id, ids)));
  const labels = await db
    .select({ connectionId: customTools.connectionId, name: customTools.name, label: customTools.label })
    .from(customTools)
    .where(and(eq(customTools.orgId, widget.orgId), inArray(customTools.connectionId, ids)));
  const offers: Offer[] = [];
  for (const r of refused) {
    const connection = connections.find((c) => c.id === r.connectionId);
    if (!connection || (connection.owner && connection.owner !== viewer.userId)) continue;
    // Allowed since: Resolve is all it takes.
    if (await coveringRules(db, { orgId: widget.orgId, agentId: agent.id, connectionId: r.connectionId }, r.kind))
      continue;
    const reads = r.kind.actions.find((a) => a.startsWith(SQL_READS));
    offers.push({
      ...r,
      app: connection.label,
      tool: labels.find((l) => l.connectionId === r.connectionId && l.name === r.kind.tool)?.label || r.kind.tool,
      reads: reads !== undefined,
      target: reads?.slice(SQL_READS.length) || null,
    });
  }
  return offers;
}

/** What `viewer` may allow on each of these widgets, as the apps read it (`failure.allow`). */
export async function widgetAllows(
  db: Executor,
  rows: readonly WidgetRow[],
  viewer: DashboardViewer | null,
): Promise<Map<string, WidgetAllowView[]>> {
  const out = new Map<string, WidgetAllowView[]>();
  if (!viewer?.userId) return out;
  await Promise.all(
    rows.map(async (row) => {
      const offers = await offersFor(db, row, viewer);
      if (offers.length === 0) return;
      out.set(
        row.id,
        offers.map(({ key, app, tool, reads, target }) => ({ key, app, tool, reads, target })),
      );
    }),
  );
  return out;
}

/**
 * "Permitir": the agent uses these tools without asking from now on, as "Aprovar sempre" on their cards would let it,
 * and the widget is redone. `keys` are the offers the person read: any that is no longer one refuses the whole press
 * (`widget.allow_changed`), so nobody allows what they weren't shown.
 */
export async function allowWidgetTools(
  deps: DashboardDeps,
  actorId: string,
  orgId: string,
  widgetId: string,
  keys: readonly string[],
): Promise<WidgetView> {
  const { widget, viewer } = await requireWidget(deps.db, actorId, orgId, widgetId, "edit");
  await deps.db.transaction(async (tx) => {
    // Its level and its owner stay as checked until the rules are in: a handover drops every rule (`dropAgentRules`).
    await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.id, widget.agentId)))
      .for("share");
    const offers = await offersFor(tx, widget, viewer);
    const wanted = new Set(keys);
    const chosen = offers.filter((o) => wanted.has(o.key));
    if (chosen.length === 0 || chosen.length < wanted.size)
      throw new ConflictError("What this widget needs changed: look again", DASHBOARD_ERRORS.allowChanged);
    for (const { connectionId, kind } of chosen) {
      const ruleIds = await addApprovalRules(tx, { orgId, agentId: widget.agentId, connectionId }, kind, actorId);
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: actorId },
        action: "agent.approval_rule_added",
        target: { type: "agent", id: widget.agentId },
        details: { connectionId, tool: kind.tool, actions: kind.actions, ruleIds, widgetId: widget.id },
      });
    }
  });
  return refreshWidgetNow(deps, actorId, orgId, widgetId);
}
