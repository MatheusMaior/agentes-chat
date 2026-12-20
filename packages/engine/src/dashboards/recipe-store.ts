import { and, type Executor, eq, gte, inArray, lt, schema, sql } from "@agenteschat/db";
import type { KpiWidgetSpec, WidgetSpec } from "@agenteschat/ui/widgets/spec";
import { sha256 } from "../crypto";
import { ConflictError } from "../errors";
import { isJsonObject } from "../format";
import { canonicalJson } from "../tools/json-schema";
import type { ToolContext } from "../tools/types";
import { type ReadKind, simpleKpi, verifiedField, type WidgetRecipeRequest } from "./recipe-field";
import type { WidgetRow } from "./types";

const { agentRuns, agentRunSteps: steps, dashboardWidgetRecipes: recipes, dashboardWidgetSamples: samples } = schema;
type Recipe = typeof recipes.$inferSelect;
type Replay = NonNullable<ToolContext["widgetReplay"]>;
export const HALF_HOUR = 30 * 60 * 1000;
// Keep the extra hour for the same clock time eight weeks before a fall-back.
export const SAMPLE_WINDOW = (8 * 7 * 24 + 1) * 60 * 60 * 1000;

interface ReadCall {
  name: string;
  input: Record<string, unknown>;
  key: string;
  kind: ReadKind;
}

function readCall(data: Record<string, unknown>): ReadCall | null {
  const { name, input, widgetRead } = data;
  if (typeof name !== "string" || !isJsonObject(input) || !isJsonObject(widgetRead)) return null;
  const { kind, key } = widgetRead;
  if (typeof key !== "string" || (kind !== "postgres" && kind !== "web" && kind !== "mcp")) return null;
  return { name, input, key, kind };
}

// Keep a reading series only for the same measurement. Step ids and the current number change on a review.
function fingerprint(widget: WidgetRow, spec: KpiWidgetSpec, call: ReadCall, field: schema.WidgetReadField) {
  const { orgId, id, agentId, prompt } = widget;
  return sha256(canonicalJson({ orgId, id, agentId, prompt, prefix: spec.prefix, suffix: spec.suffix, call, field }));
}

export const alertKey = (widget: WidgetRow) => sha256(canonicalJson([widget.alertCondition, widget.alertUserId]));

/** Do not let the model supply a query, account or tool arguments to run later. Find its one successful read here. */
async function prove(
  db: Executor,
  widget: WidgetRow,
  spec: KpiWidgetSpec,
  runId: string,
  request: WidgetRecipeRequest,
) {
  const recorded = await db
    .select({ id: steps.id, kind: steps.kind, data: steps.data })
    .from(steps)
    .innerJoin(agentRuns, eq(agentRuns.id, steps.runId))
    .where(
      and(
        // An edit while the agent worked must not teach the old measurement under the new instructions.
        eq(agentRuns.orgId, widget.orgId),
        eq(agentRuns.agentId, widget.agentId),
        gte(agentRuns.startedAt, widget.updatedAt),
        eq(steps.orgId, widget.orgId),
        eq(steps.runId, runId),
        inArray(steps.kind, ["tool_call", "tool_result"]),
        sql`${steps.data}->>'widgetRepeat' is null`,
        // A routine's script read beside the agent (ADR 0317): its calls are its own, never the agent's proof.
        sql`${steps.data}->>'byScript' is null`,
        sql`${steps.data}->>'name' = ${request.tool}`,
      ),
    )
    .orderBy(steps.seq)
    .limit(3);
  const [start, end] = recorded;
  if (
    recorded.length !== 2 ||
    start?.kind !== "tool_call" ||
    end?.kind !== "tool_result" ||
    !start.data.toolUseId ||
    start.data.toolUseId !== end.data.toolUseId
  )
    return null;
  const call = readCall(start.data);
  const result = end.data;
  if (!call || result.isError !== false || result.incompleteRead || typeof result.content !== "string") return null;
  const output = { content: result.content, data: isJsonObject(result.data) ? result.data : undefined };
  const field = verifiedField(call.kind, call.input, output, request, spec.value);
  if (!field) return null;
  return { stepId: start.id, field, fingerprint: fingerprint(widget, spec, call, field) };
}

export async function storedRead(db: Executor, widget: WidgetRow, spec: KpiWidgetSpec, recipe: Recipe) {
  const [step] = await db
    .select({ data: steps.data })
    .from(steps)
    .where(and(eq(steps.orgId, widget.orgId), eq(steps.id, recipe.stepId), eq(steps.kind, "tool_call")));
  const call = step && readCall(step.data);
  return call && fingerprint(widget, spec, call, recipe.field) === recipe.fingerprint ? call : null;
}

export async function forgetWidgetRecipe(db: Executor, widget: Pick<WidgetRow, "id" | "orgId">) {
  await db.delete(recipes).where(and(eq(recipes.orgId, widget.orgId), eq(recipes.widgetId, widget.id)));
}

/** The widget still has its pre-update timestamp. Failed readings never enter the series. */
export async function saveWidgetReading(
  tx: Executor,
  widget: WidgetRow,
  spec: WidgetSpec,
  runId: string,
  at: Date,
  alert: boolean,
  request?: WidgetRecipeRequest,
  replay?: Replay,
) {
  const { orgId, id: widgetId } = widget;
  if (!simpleKpi(spec) || (!request && !replay)) return forgetWidgetRecipe(tx, widget);
  const where = and(eq(recipes.orgId, orgId), eq(recipes.widgetId, widgetId));
  if (replay) {
    const [kept] = await tx
      .update(recipes)
      .set({ activeAlert: replay.alerting ? alertKey(widget) : null })
      .where(and(where, eq(recipes.fingerprint, replay.fingerprint)))
      .returning({ id: recipes.widgetId });
    if (!kept) throw new ConflictError("The widget's read changed", "widget.read_changed");
  } else {
    const proof = request && (await prove(tx, widget, spec, runId, request));
    if (!proof) return forgetWidgetRecipe(tx, widget);
    // A different source, unit or question starts over. The old samples cascade away.
    await tx.delete(recipes).where(and(where, sql`${recipes.fingerprint} <> ${proof.fingerprint}`));
    const next = { ...proof, reviewedAt: at, activeAlert: alert ? alertKey(widget) : null };
    await tx
      .insert(recipes)
      .values({ orgId, widgetId, ...next })
      .onConflictDoUpdate({ target: recipes.widgetId, set: next });
  }
  const slot = new Date(Math.floor(at.getTime() / HALF_HOUR) * HALF_HOUR);
  await tx
    .insert(samples)
    .values({ orgId, widgetId, at: slot, value: spec.value })
    .onConflictDoUpdate({ target: [samples.widgetId, samples.at], set: { value: spec.value } });
  await tx
    .delete(samples)
    .where(
      and(
        eq(samples.orgId, orgId),
        eq(samples.widgetId, widgetId),
        lt(samples.at, new Date(slot.getTime() - SAMPLE_WINDOW)),
      ),
    );
}
