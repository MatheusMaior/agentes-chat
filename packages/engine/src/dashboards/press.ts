import { and, eq, schema } from "@agenteschat/db";
import { type CustomPress, checksOf, pressCustom } from "@agenteschat/ui/widgets/custom";
import { specHeadline, widgetSpecOf } from "@agenteschat/ui/widgets/spec";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { requireWidget } from "./access";
import { publishWidgetChanged, widgetEvent } from "./events";
import { trimWidgetHistory } from "./refresh-ledger";
import { widgetView } from "./service";
import { DASHBOARD_ERRORS, type DashboardDeps, type WidgetStatus, type WidgetView } from "./types";

const { dashboardWidgets, dashboardWidgetUpdates } = schema;

/**
 * A person presses a custom widget's button or ticks its checklist (ADR 0324 §5), like answering a poll: whoever sees
 * its board, in one transaction under the widget's lock, changing only the widget's own data by the rule its spec
 * states, kept in its history with who pressed. Opening an address, going to a place of the app or asking an agent
 * are the apps' own and never come here. `random` picks a name for a `pick` button (tests pass their own).
 */
export async function pressWidget(
  deps: DashboardDeps,
  actorId: string,
  orgId: string,
  widgetId: string,
  press: CustomPress,
  random: () => number = Math.random,
): Promise<WidgetView> {
  const { widget, board, viewer } = await requireWidget(deps.db, actorId, orgId, widgetId, "see");
  const at = deps.now?.() ?? new Date();
  const row = await deps.db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(dashboardWidgets)
      .where(and(eq(dashboardWidgets.orgId, orgId), eq(dashboardWidgets.id, widget.id)))
      .for("update");
    if (!locked) throw new NotFoundError("Widget not found", DASHBOARD_ERRORS.widgetNotFound);
    const spec = locked.status === "building" || !locked.spec ? null : widgetSpecOf(locked.spec);
    if (spec?.kind !== "custom") {
      throw new ConflictError("This widget has nothing to press yet", DASHBOARD_ERRORS.pressNotReady);
    }
    const out = pressCustom(spec, press, random);
    if (!out.ok)
      throw new ValidationError(`This widget doesn't take that press (${out.error})`, DASHBOARD_ERRORS.pressInvalid);
    const what =
      "check" in press
        ? {
            check: checksOf(press.check.key, spec.data)[press.check.index]?.text ?? "",
            done: checksOf(press.check.key, out.spec.data)[press.check.index]?.done === true,
          }
        : { button: spec.buttons?.[press.button]?.label ?? "" };
    const [updated] = await tx
      .update(dashboardWidgets)
      .set({ spec: out.spec as unknown as Record<string, unknown>, updatedAt: at })
      .where(and(eq(dashboardWidgets.orgId, orgId), eq(dashboardWidgets.id, widget.id)))
      .returning();
    await tx.insert(dashboardWidgetUpdates).values({
      orgId,
      widgetId: widget.id,
      status: "ok",
      summary: specHeadline(out.spec),
      spec: out.spec as unknown as Record<string, unknown>,
      pressedByUserId: actorId,
      press: what,
      createdAt: at,
    });
    await trimWidgetHistory(tx, orgId, widget.id);
    return updated ?? locked;
  });
  await publishWidgetChanged(deps.pubsub, board, widgetEvent(row, row.status as WidgetStatus)).catch(() => {});
  return widgetView(deps.db, row, viewer);
}
