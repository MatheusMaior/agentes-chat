import type { schema } from "@agenteschat/db";
import type { KpiWidgetSpec, WidgetSpec } from "@agenteschat/ui/widgets/spec";
import type { ToolOutput } from "../tools/types";

/** What the agent may specify on update_widget. No arguments, code or credentials. */
export interface WidgetRecipeRequest {
  tool: string;
  path?: string[];
  line?: string;
  decimal?: "." | ",";
}

export const recipeSchema = {
  type: "object",
  description:
    'For a repeatable plain kpi only. Name ONE read you made once this run. Postgres one cell: tool alone. JSON from MCP or web_fetch: add path (object keys). Web text: use web_fetch with find set to an exact stable label and add the whole unique line with {value} in place of the number and decimal "." or ",".',
  properties: {
    tool: { type: "string", minLength: 1, maxLength: 64 },
    path: { type: "array", maxItems: 8, items: { type: "string", minLength: 1, maxLength: 100 } },
    line: { type: "string", minLength: 8, maxLength: 180 },
    decimal: { type: "string", enum: [".", ","] },
  },
  required: ["tool"],
  additionalProperties: false,
};

export type ReadKind = "postgres" | "web" | "mcp";
type Field = schema.WidgetReadField;

/** A stale delta, trend or note would mislead even if the number was right. */
export function simpleKpi(spec: WidgetSpec | null): spec is KpiWidgetSpec {
  return spec?.kind === "kpi" && !spec.delta && !spec.spark && !spec.sparkLabels && !spec.note;
}

function numeric(raw: unknown): number | null {
  // PostgreSQL COUNT and NUMERIC often reach the driver as strings. Empty, null and booleans never mean zero.
  if (typeof raw === "string" && raw.length <= 64 && /^-?\d+(?:\.\d+)?$/.test(raw)) raw = Number(raw);
  return typeof raw === "number" && Number.isFinite(raw) && Math.abs(raw) <= Number.MAX_SAFE_INTEGER ? raw : null;
}

function jsonNumber(text: string, path: string[]): number | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  for (const key of path) {
    // The first item of a ranking can be a different product on the next read.
    if (!data || typeof data !== "object" || Array.isArray(data) || !Object.hasOwn(data, key)) return null;
    data = (data as Record<string, unknown>)[key];
  }
  return numeric(data);
}

const spaces = (s: string) => s.trim().replace(/\s+/g, " ");

/** Literal matching only. The metric, currency and period around the slot have to stay the same. */
function lineNumber(text: string, field: Extract<Field, { kind: "text" }>): number | null {
  const parts = spaces(field.line).split("{value}");
  const [left, right] = parts;
  if (parts.length !== 2 || !left || right === undefined || !/\p{L}/u.test(left + right)) return null;
  // The slot must include the whole number. A literal digit or sign could make a different price look valid.
  if (/[\d.,+−-]$/.test(left) || /^[\d.,+−-]/.test(right)) return null;
  const lines = text
    .split("\n")
    .map(spaces)
    .filter((s) => s.startsWith(left) && s.endsWith(right));
  if (lines.length !== 1) return null;
  const token = lines[0]?.slice(left.length, lines[0].length - right.length);
  if (!token || token.length > 64) return null;
  const comma = field.decimal === ",";
  const format = comma ? /^-?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/ : /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
  if (!format.test(token)) return null;
  return numeric(comma ? token.replaceAll(".", "").replace(",", ".") : token.replaceAll(",", ""));
}

/** Use the very same extraction to prove a recipe and to repeat it. */
export function readNumber(
  kind: ReadKind,
  input: Record<string, unknown>,
  output: ToolOutput,
  field: Field,
): number | null {
  if (output.isError || output.confidential || output.data?.confidential || output.images?.length) return null;
  if (kind === "postgres") {
    const data = output.data;
    return field.kind === "column" && data?.rows === 1 && data.cut === false && data.column === field.name
      ? numeric(data.scalar)
      : null;
  }
  let text = output.content;
  if (kind === "web") {
    if (typeof input.url !== "string" || !input.url.startsWith("https://") || input.offset) return null;
    // The URL guard follows redirects on ordinary reads. Never follow a change of source silently on a recipe.
    if (
      !URL.canParse(input.url) ||
      output.data?.status !== 200 ||
      output.data.url !== new URL(input.url).href ||
      output.data.partial
    )
      return null;
    const header = `Page: ${output.data.url}\n`;
    if (!text.startsWith(header)) return null;
    if (input.find) {
      const line = output.data.widgetLine;
      return field.kind === "text" && typeof line === "string" && text.includes(spaces(line))
        ? lineNumber(line, field)
        : null;
    }
    text = text.slice(header.length);
    if (field.kind === "text") return lineNumber(text, field);
  }
  return field.kind === "json" ? jsonNumber(text, field.path) : null;
}

export function verifiedField(
  kind: ReadKind,
  input: Record<string, unknown>,
  output: ToolOutput,
  request: WidgetRecipeRequest,
  value: number,
): Field | null {
  let field: Field;
  if (
    kind === "postgres" &&
    typeof output.data?.column === "string" &&
    !request.path &&
    !request.line &&
    !request.decimal
  )
    field = { kind: "column", name: output.data.column };
  else if (kind === "web" && request.line && !request.path && request.decimal)
    field = { kind: "text", line: request.line, decimal: request.decimal };
  else if (kind !== "postgres" && request.path && !request.line && !request.decimal)
    field = { kind: "json", path: request.path };
  else return null;
  return readNumber(kind, input, output, field) === value ? field : null;
}
