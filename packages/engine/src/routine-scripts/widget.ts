import { and, desc, type Executor, eq, isNull, ne, or, schema } from "@agenteschat/db";
import { noteLimitFor, validateWidgetSpec, type WidgetSpec } from "@agenteschat/ui/widgets/spec";
import { sha256 } from "../crypto";
import type { WidgetRow } from "../dashboards/types";
import type { RoutineBrief } from "../routine-brief";
import { canonicalJson } from "../tools/json-schema";

/**
 * A widget's routine as a script (ADR 0317, its widgets addendum): which widgets a script may redo, what a script was
 * proved against (`widgetFingerprint`), its data checked as `update_widget` checks an agent's plain update, and the
 * comparison with the agent's own update that proves it: the same structure and words, numbers within
 * `NUMBER_TOLERANCE`.
 */

const { dashboards, dashboardWidgets, dashboardWidgetRecipes, dashboardWidgetUpdates } = schema;

/** How far apart two numbers of the same data may be and still agree: the script and the agent read seconds apart. */
export const NUMBER_TOLERANCE = 0.005;

/** A widget routine's widget, as its script sees it. */
export interface ScriptWidget {
  row: WidgetRow;
  /** A widget a script may redo now (`scriptableWidget`). */
  eligible: boolean;
  /** What it is now, hashed (`widgetFingerprint`). */
  fingerprint: string;
}

/**
 * A widget a script may redo: one that shows data already and isn't a draft; its alert off (whether something deserves
 * an alert is its agent's call on every update); not text (its sentences are the agent's each time); and no verified
 * read repeating its number already (`recipe`, ADR 0308 keeps those).
 */
export function scriptableWidget(
  w: Pick<WidgetRow, "draft" | "alertEnabled" | "spec" | "kind" | "format">,
  recipe: boolean,
): boolean {
  return (
    !w.draft &&
    !w.alertEnabled &&
    w.spec !== null &&
    w.kind !== null &&
    w.kind !== "text" &&
    w.format !== "text" &&
    !recipe
  );
}

/**
 * What a widget's script was proved against: its agent, instructions, format and kind, alert, board, draft and the
 * width that sets its note's length. Any of it changing retires the script ("edited"): at once when its routine
 * follows the change (`widgetChanged`), else at its next firing (`runRoutineScript`).
 */
export function widgetFingerprint(
  w: Pick<WidgetRow, "agentId" | "dashboardId" | "prompt" | "format" | "kind" | "alertEnabled" | "draft" | "w">,
): string {
  return sha256(
    canonicalJson({
      agentId: w.agentId,
      dashboardId: w.dashboardId,
      prompt: w.prompt.trim(),
      format: w.format,
      kind: w.kind,
      alert: w.alertEnabled,
      draft: w.draft,
      noteMax: noteLimitFor(w.w),
    }),
  );
}

/**
 * A firing's widget: null for a routine of a conversation, its widget for a widget's routine, `false` when the routine
 * and its firing disagree on that or the widget is gone (no script then).
 */
export async function firingWidget(
  db: Executor,
  orgId: string,
  routine: { id: string; target: unknown },
  brief: Pick<RoutineBrief, "widget">,
): Promise<ScriptWidget | null | false> {
  const ofWidget = (routine.target as { type?: unknown } | null)?.type === "widget";
  if (!brief.widget) return ofWidget ? false : null;
  if (!ofWidget) return false;
  const [row] = await db
    .select({ widget: dashboardWidgets, recipe: dashboardWidgetRecipes.widgetId })
    .from(dashboardWidgets)
    .innerJoin(dashboards, eq(dashboards.id, dashboardWidgets.dashboardId))
    .leftJoin(dashboardWidgetRecipes, eq(dashboardWidgetRecipes.widgetId, dashboardWidgets.id))
    .where(
      and(
        eq(dashboardWidgets.orgId, orgId),
        eq(dashboardWidgets.id, brief.widget.widgetId),
        eq(dashboardWidgets.routineId, routine.id),
        isNull(dashboards.deletedAt),
      ),
    );
  if (!row) return false;
  return {
    row: row.widget,
    eligible: scriptableWidget(row.widget, row.recipe !== null),
    fingerprint: widgetFingerprint(row.widget),
  };
}

/**
 * A script's data, checked as `update_widget` checks an agent's plain update (`applyWidgetUpdate`, neither a first
 * build nor a change): its shape, its note's length, its fixed format and the kind it shows.
 */
export function widgetData(
  w: Pick<WidgetRow, "w" | "format" | "kind">,
  raw: unknown,
): { ok: true; spec: WidgetSpec } | { ok: false; error: string } {
  const check = validateWidgetSpec(raw, { noteMax: noteLimitFor(w.w) });
  if (!check.ok) return check;
  for (const kind of [w.format !== "auto" ? w.format : null, w.kind])
    if (kind && check.spec.kind !== kind)
      return { ok: false, error: `This widget shows a ${kind}: its data must be of kind "${kind}".` };
  return { ok: true, spec: check.spec };
}

/** Text as compared: the same words whatever the spacing, the case or a closing period. */
export const words = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().replace(/\.$/, "").toLowerCase();

/** Its words with every number as `#`: two texts that differ in their numbers alone read the same. */
const unnumbered = (s: string) => words(s).replace(/\d[\d.,]*/g, "#");

/** Two numbers that agree: equal, or within `NUMBER_TOLERANCE` of the larger. */
export const near = (a: number, b: number) =>
  a === b || Math.abs(a - b) <= NUMBER_TOLERANCE * Math.max(Math.abs(a), Math.abs(b));

/** A value as a difference shows it, short. */
function shownValue(v: unknown) {
  if (v === undefined) return "none";
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 80 ? `${s.slice(0, 79)}…` : s;
}

/**
 * Where a script's data differ from the agent's, as `path: script's vs the agent's` (at most `max`); none when they
 * agree: the same kind and structure (the same fields, the same number of items), every text the same words (spacing,
 * case and a closing period aside), every number within `NUMBER_TOLERANCE` of the other, every flag the same.
 */
export function widgetDataDiff(mine: unknown, theirs: unknown, max = 5): string[] {
  return compareWidgetData(mine, theirs, max).map((d) => d.detail);
}

/**
 * What two updates differ in, the gravest first: a number may only have moved between their reads. Only the category
 * survives settlement; a trial may show the differences to the agent that just made the update. `sameNote`: their
 * notes say the same in other words (`firingNoteVerdict`).
 */
export function widgetMismatch(mine: unknown, theirs: unknown, sameNote = false) {
  const kinds = (
    sameNote ? compareWidgetData(unnoted(mine), unnoted(theirs), 50) : compareWidgetData(mine, theirs, 50)
  ).map((d) => d.kind);
  return kinds.find((k) => k !== "widget_number") ?? kinds[0];
}

/** A widget's data without its note. */
const unnoted = (data: unknown) => ({ ...(data as Record<string, unknown>), note: undefined });

/**
 * Two updates' notes, where both have one and nothing but their wording sets the updates apart: the one text of a
 * widget's data an agent words afresh each time. Null otherwise: nothing for the judge to weigh.
 */
export function notesApart(
  mine: Record<string, unknown>,
  theirs: Record<string, unknown>,
): { mine: string; theirs: string } | null {
  const [a, b] = [mine.note, theirs.note];
  if (typeof a !== "string" || typeof b !== "string" || words(a) === words(b)) return null;
  return widgetMismatch(mine, theirs, true) ? null : { mine: a, theirs: b };
}

type WidgetMismatch = "widget_number" | "widget_text" | "widget_structure" | "widget_note";

function compareWidgetData(mine: unknown, theirs: unknown, max: number) {
  const out: { kind: WidgetMismatch; detail: string }[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (out.length >= max) return;
    const at = path || "data";
    const differ = (kind: WidgetMismatch) => {
      out.push({
        kind: path === "note" && kind !== "widget_number" ? "widget_note" : kind,
        detail: `${at}: ${shownValue(a)} vs ${shownValue(b)}`,
      });
    };
    if (typeof a === "number" && typeof b === "number") {
      if (!near(a, b)) differ("widget_number");
      return;
    }
    if (typeof a === "string" && typeof b === "string") {
      if (words(a) !== words(b)) differ(unnumbered(a) === unnumbered(b) ? "widget_number" : "widget_text");
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) {
        out.push({ kind: "widget_structure", detail: `${at}: ${a.length} items vs ${b.length}` });
        return;
      }
      for (const [i, x] of a.entries()) walk(x, b[i], `${path}[${i}]`);
      return;
    }
    const objectA = a !== null && typeof a === "object" && !Array.isArray(a);
    const objectB = b !== null && typeof b === "object" && !Array.isArray(b);
    if (objectA && objectB) {
      const x = a as Record<string, unknown>;
      const y = b as Record<string, unknown>;
      for (const key of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
        if (x[key] === undefined && y[key] === undefined) continue;
        walk(x[key], y[key], path ? `${path}.${key}` : key);
      }
      return;
    }
    if (a !== b) differ("widget_structure");
  };
  walk(mine, theirs, "");
  return out;
}

/**
 * The data the agent's own update of this routine run gave (`ok`; by this agent run when given), or null: its last,
 * what the widget was left showing, when it updated more than once. Read by the widget's index of its updates.
 */
export async function ownUpdate(
  db: Executor,
  orgId: string,
  widgetId: string,
  routineRunId: string,
  agentRunId?: string,
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select({ spec: dashboardWidgetUpdates.spec })
    .from(dashboardWidgetUpdates)
    .where(
      and(
        eq(dashboardWidgetUpdates.orgId, orgId),
        eq(dashboardWidgetUpdates.widgetId, widgetId),
        eq(dashboardWidgetUpdates.routineRunId, routineRunId),
        eq(dashboardWidgetUpdates.status, "ok"),
        ...(agentRunId ? [eq(dashboardWidgetUpdates.agentRunId, agentRunId)] : []),
      ),
    )
    .orderBy(desc(dashboardWidgetUpdates.createdAt))
    .limit(1);
  return row?.spec ?? null;
}

/** What the widget showed before this routine run's update: the good update before it, or null. */
export async function shownBefore(
  db: Executor,
  orgId: string,
  widgetId: string,
  routineRunId: string,
): Promise<Record<string, unknown> | null> {
  const [row] = await db
    .select({ spec: dashboardWidgetUpdates.spec })
    .from(dashboardWidgetUpdates)
    .where(
      and(
        eq(dashboardWidgetUpdates.orgId, orgId),
        eq(dashboardWidgetUpdates.widgetId, widgetId),
        eq(dashboardWidgetUpdates.status, "ok"),
        or(isNull(dashboardWidgetUpdates.routineRunId), ne(dashboardWidgetUpdates.routineRunId, routineRunId)),
      ),
    )
    .orderBy(desc(dashboardWidgetUpdates.createdAt))
    .limit(1);
  return row?.spec ?? null;
}
