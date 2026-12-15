import { and, eq, isNull, schema } from "@agenteschat/db";
import { validateWidgetSpec } from "@agenteschat/ui/widgets/spec";
import { cutText } from "../format";
import type { Judge } from "../judge";
import type { RoutineBrief } from "../routine-brief";
import { addRunStep } from "../runs";
import { type ToolGateway, unwrappedToolText } from "../tools/gateway";
import type { ToolContext } from "../tools/types";
import { widgetAlertDecision } from "./recipe-alert";
import { readNumber, simpleKpi } from "./recipe-field";
import { alertKey, storedRead } from "./recipe-store";

const { dashboardWidgets, dashboardWidgetRecipes, dashboards, routines, routineRuns } = schema;
const DAY = 86_400_000;

/** Review the source weekly for busy widgets. Even a weekly widget gets three cheap reads between reviews. */
function reviewAfter(schedule: string) {
  return (schedule === "week" ? 28 : schedule === "day" ? 14 : 7) * DAY;
}

/**
 * The normal routine has fired, checked the creator and started the run. Only repeat its verified read here,
 * before a model or computer is picked. Returning false continues this very run with the agent.
 */
export async function tryWidgetRead(ctx: ToolContext, tools: ToolGateway, brief: RoutineBrief, judge?: Judge) {
  if (!brief.widget || brief.trigger !== "schedule" || !ctx.background || ctx.confidential) return false;
  const { db, orgId, agentId, runId } = ctx;
  const [row] = await db
    .select({ widget: dashboardWidgets, recipe: dashboardWidgetRecipes, timezone: routines.timezone })
    .from(dashboardWidgets)
    .innerJoin(dashboardWidgetRecipes, eq(dashboardWidgetRecipes.widgetId, dashboardWidgets.id))
    .innerJoin(dashboards, eq(dashboards.id, dashboardWidgets.dashboardId))
    .innerJoin(routines, eq(routines.id, dashboardWidgets.routineId))
    .innerJoin(routineRuns, eq(routineRuns.routineId, routines.id))
    .where(
      and(
        eq(dashboardWidgets.id, brief.widget.widgetId),
        eq(dashboardWidgets.orgId, orgId),
        eq(dashboardWidgetRecipes.orgId, orgId),
        eq(dashboardWidgets.agentId, agentId),
        eq(dashboardWidgets.draft, false),
        eq(dashboardWidgets.status, "updating"),
        eq(dashboards.orgId, orgId),
        eq(dashboards.id, brief.widget.dashboardId),
        isNull(dashboards.deletedAt),
        eq(routines.id, brief.routineId),
        eq(routines.orgId, orgId),
        eq(routines.agentId, agentId),
        isNull(routines.deletedAt),
        eq(routines.active, true),
        eq(routineRuns.id, brief.routineRunId),
        eq(routineRuns.orgId, orgId),
        eq(routineRuns.agentRunId, runId),
        eq(routineRuns.trigger, "schedule"),
        eq(routineRuns.status, "started"),
        isNull(routineRuns.event),
      ),
    );
  if (!row) return false;
  const { widget, recipe } = row;
  if (widget.schedule === "manual" || Date.now() - recipe.reviewedAt.getTime() >= reviewAfter(widget.schedule))
    return false;
  const check = validateWidgetSpec(widget.spec);
  if (!check.ok || !simpleKpi(check.spec)) return false;
  const spec = check.spec;
  const call = await storedRead(db, widget, spec, recipe);
  if (!call || ctx.signal?.aborted) return false;
  const read = await tools.invoke(
    ctx,
    {
      toolUseId: Bun.randomUUIDv7(),
      name: call.name,
      input: call.input,
    },
    call.key,
  );
  if (read.type !== "result" || read.output.isError || ctx.confidential || ctx.signal?.aborted) return false;
  const value = readNumber(
    call.kind,
    call.input,
    { ...read.output, content: unwrappedToolText(read.output.content) },
    recipe.field,
  );
  if (value === null) return false;
  const verdict = await widgetAlertDecision(db, judge, {
    widget,
    spec,
    value,
    runId,
    at: new Date(),
    zone: row.timezone || "UTC",
    activeAlert: recipe.activeAlert,
  });
  if (ctx.signal?.aborted) return false;
  if (verdict.decision === "review") {
    await addRunStep(db, { id: runId, orgId }, "context", { widgetReview: { value, ...verdict.review } });
    return false;
  }
  const alerting = verdict.decision === "alert";
  const format = (n: number) => [spec.prefix, n, spec.suffix].filter((x) => x !== undefined).join(" ");
  const summary = format(value);
  const change = value === spec.value ? summary : `${format(spec.value)} → ${summary}`;
  const alert =
    alerting && recipe.activeAlert !== alertKey(widget)
      ? cutText([change, widget.alertCondition.trim()].filter(Boolean).join(" · "), 280)
      : undefined;
  const saved = await tools.invoke(
    {
      ...ctx,
      widgetReplay: { fingerprint: recipe.fingerprint, updatedAt: widget.updatedAt, alerting },
    },
    {
      toolUseId: Bun.randomUUIDv7(),
      name: "update_widget",
      input: { data: { ...spec, value }, summary, ...(alert ? { alert } : {}) },
    },
  );
  if (saved.type !== "result" || saved.output.isError) return false;
  // Facts only. The query, page and MCP arguments stay in the ordinary private tool steps.
  await addRunStep(db, { id: runId, orgId }, "context", { widgetRead: call.kind, widgetAlert: verdict.by }).catch(
    () => {},
  );
  return true;
}
