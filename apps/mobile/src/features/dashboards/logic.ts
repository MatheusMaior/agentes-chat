import {
  type AppNotification,
  type Dashboard,
  type DashboardAudience,
  type DashboardEditPolicy,
  type DashboardList,
  type DashboardSummary,
  editorsInput,
  fitEditRoles,
  type Member,
  type NotificationKind,
  type OrgRole,
  type ShareDashboardInput,
  type Widget,
  type WidgetFormat,
  type WidgetKind,
  type WidgetSpec,
} from "@agenteschat/client";
import type { AgentColorName, SkyPair } from "@agenteschat/ui/agent/engine";
import { chartAreaTones, chartInk } from "@agenteschat/ui/sky/chart";
import { bayerAt, parseColor } from "@agenteschat/ui/sky/math";
import type { CustomAction, CustomButton, CustomWidgetSpec } from "@agenteschat/ui/widgets/custom";
import {
  figurePieces,
  type GroundTones,
  groundTones,
  isDarkGround,
  restTone,
  WIDGET_GROUNDS,
  type WidgetGround,
  type WidgetLook,
  type WidgetVoice,
} from "@agenteschat/ui/widgets/look";
import {
  defaultSize,
  type ExampleWords,
  exampleWidgetSpec,
  kpiText,
  phoneSpan,
  sizeToLayout,
  type WidgetHeight,
  type WidgetSize,
  type WidgetWidth,
} from "@agenteschat/ui/widgets/spec";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";

/**
 * Dashboards and widgets on the phone (ADR 0135), without React: the agent's tones and the dither the widgets are
 * drawn with, the 2-column board, the thumbnails, the New widget preview, Share's draft, and the notices.
 */

// ── Notices ──────────────────────────────────────────────────────────────────

/** The inbox kinds dashboards produce: a widget's alert, a widget that stopped updating, an agent asking to publish. */
export const DASHBOARD_NOTICES = ["widget_alert", "widget_failed", "dashboard_proposal"] as const;
export type DashboardNotice = (typeof DASHBOARD_NOTICES)[number];

export const isDashboardNotice = (kind: NotificationKind | string): kind is DashboardNotice =>
  (DASHBOARD_NOTICES as readonly string[]).includes(kind);

/**
 * A dashboard notice waiting on you, as Activity's card says it: the kind's word ("Alert", "Dashboard"), the line
 * (the alert in the agent's words; for a proposal, the board and who it would show to) and the one button ("Open").
 * Null for any other notice. `say(key, values)` reads the words.
 */
export function dashboardWaitingCard(
  n: Pick<AppNotification, "kind" | "source" | "latest">,
  say: (key: string, values?: Record<string, unknown>) => string,
): { kind: string; title: string } | null {
  if (!isDashboardNotice(n.kind)) return null;
  const title = n.source.label ?? "";
  if (n.kind === "dashboard_proposal") {
    const roles = n.latest.names ?? [];
    const line =
      n.latest.statusTo === "roles" && roles.length > 0
        ? say("widgets.notice.proposalRoles", { title, roles: roles.join(", ") })
        : say("widgets.notice.proposalWorkspace", { title });
    return { kind: say("mobile.dashboards.notice.card.proposal"), title: line };
  }
  if (n.kind === "widget_failed")
    return { kind: say("mobile.dashboards.notice.card.failed"), title: n.latest.text || title };
  return { kind: say("mobile.dashboards.notice.card.alert"), title: n.latest.text || title };
}

// ── Tones and dither ─────────────────────────────────────────────────────────

/**
 * A widget's two tones from its agent's color, the same as the web's widgets and the chat's charts: the clean stroke
 * in the deep tone (its light one on a dark page) and the dither fill in the area's near tone.
 */
export function widgetTones(color: WidgetTone | string, dark: boolean): { stroke: string; fill: string } {
  const c = color as WidgetTone;
  return { stroke: chartInk(c, dark), fill: chartAreaTones(c, dark)[0] };
}

/**
 * A widget's tone: its agent's color, or the pair a look gives its charts, drawn as is (ADR 0324: its ground's accent
 * once lit, the tone it keeps at rest on a board).
 */
export type WidgetTone = AgentColorName | SkyPair;

/** Points per dither cell in a widget's fill: the 1px Bayer tile, as the web's (ADR 0135 §22). */
export const WIDGET_CELL = 1;

/** A `cols` × `rows` field of dither cells: 1 where the 4×4 Bayer threshold is under `density`, else 0. */
export function ditherCells(cols: number, rows: number, density: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, cols * rows));
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (bayerAt(x, y) < density) out[y * cols + x] = 1;
    }
  }
  return out;
}

/**
 * A field of cells as RGBA bytes, one pixel per cell (ADR 0135 §22): each cell in `tones[value]`, clear where that is
 * missing (and below 0, as `cellPaths` skips them). The phone draws it as one image with nearest sampling
 * (`CellImage`): at 1-point cells a path of rects took thousands of them per chart, the image is one texture.
 */
export function cellPixels(
  cells: ArrayLike<number>,
  cols: number,
  rows: number,
  tones: readonly (string | null | undefined)[],
): Uint8Array {
  const n = Math.max(0, cols * rows);
  const out = new Uint8Array(n * 4);
  const rgb = tones.map((t) => (t ? parseColor(t) : null));
  for (let i = 0; i < n; i++) {
    const v = cells[i] ?? -1;
    const c = v >= 0 ? rgb[v] : null;
    if (!c) continue;
    out[i * 4] = c[0];
    out[i * 4 + 1] = c[1];
    out[i * 4 + 2] = c[2];
    out[i * 4 + 3] = 255;
  }
  return out;
}

const n2 = (v: number) => Number(v.toFixed(2));

/**
 * A rectangle with its top corners rounded, as SVG path data: a bar. Closed, it is the bar's clip; open (no bottom
 * edge), its outline sitting on the axis.
 */
export function topRoundedPath(x: number, y: number, w: number, h: number, r: number, closed = true): string {
  const k = Math.max(0, Math.min(r, w / 2, h));
  const d = [
    `M${n2(x)} ${n2(y + h)}`,
    `V${n2(y + k)}`,
    `Q${n2(x)} ${n2(y)} ${n2(x + k)} ${n2(y)}`,
    `H${n2(x + w - k)}`,
    `Q${n2(x + w)} ${n2(y)} ${n2(x + w)} ${n2(y + k)}`,
    `V${n2(y + h)}`,
  ].join("");
  return closed ? `${d}Z` : d;
}

/** A rectangle with every corner rounded, as SVG path data (a goal's fill, a thumbnail's tile). */
export function roundRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  return [
    `M${n2(x + k)} ${n2(y)}`,
    `H${n2(x + w - k)}`,
    `Q${n2(x + w)} ${n2(y)} ${n2(x + w)} ${n2(y + k)}`,
    `V${n2(y + h - k)}`,
    `Q${n2(x + w)} ${n2(y + h)} ${n2(x + w - k)} ${n2(y + h)}`,
    `H${n2(x + k)}`,
    `Q${n2(x)} ${n2(y + h)} ${n2(x)} ${n2(y + h - k)}`,
    `V${n2(y + k)}`,
    `Q${n2(x)} ${n2(y)} ${n2(x + k)} ${n2(y)}`,
    "Z",
  ].join("");
}

// ── The board on the phone ───────────────────────────────────────────────────

/**
 * The 2-column board: in order, a widget half the board wide or more (`phoneSpan`) takes a row of its own; the ones a
 * quarter wide pair up, and one left alone (its next is wider, or it is the last) takes half a row. Heights follow the
 * content.
 */
export function phoneRows<T extends { w: number }>(items: readonly T[]): T[][] {
  const rows: T[][] = [];
  let open: T[] | null = null;
  for (const item of items) {
    if (phoneSpan(item.w) === 2) {
      open = null;
      rows.push([item]);
    } else if (open && open.length === 1) {
      open.push(item);
      open = null;
    } else {
      open = [item];
      rows.push(open);
    }
  }
  return rows;
}

/** The widgets of a board in their order. */
export const widgetsInOrder = <T extends { layout: { position: number } }>(widgets: readonly T[]): T[] =>
  [...widgets].sort((a, b) => a.layout.position - b.layout.position);

/**
 * A board's thumbnail: its first widgets as small tiles on a 2-column grid (`w` 4 or more takes the row), rows `rowH`
 * tall, in a `width` × `height` box with `pad` around and `gap` between. Tiles past the box are left out.
 */
export function thumbRects<T extends { agentId: string; w: number }>(
  thumbs: readonly T[],
  width: number,
  height: number,
  { pad = 5, gap = 3, rowH = 12 }: { pad?: number; gap?: number; rowH?: number } = {},
): { x: number; y: number; w: number; h: number; agentId: string }[] {
  const col = (width - pad * 2 - gap) / 2;
  const out: { x: number; y: number; w: number; h: number; agentId: string }[] = [];
  let row = 0;
  let at = 0;
  for (const t of thumbs) {
    const span = phoneSpan(t.w);
    if (at + span > 2) {
      row += 1;
      at = 0;
    }
    const y = pad + row * (rowH + gap);
    if (y >= height - pad) break;
    out.push({
      x: pad + at * (col + gap),
      y,
      w: span === 2 ? col * 2 + gap : col,
      h: Math.min(rowH, height - pad - y),
      agentId: t.agentId,
    });
    at += span;
  }
  return out;
}

/**
 * Number formatters by language and shape, made once: a chart writes a number per bar and tick, and building a
 * formatter costs far more than using one.
 */
const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(locale: string, digits: number, compact: boolean): Intl.NumberFormat {
  const key = `${locale}|${digits}|${compact ? "c" : ""}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(
      locale,
      compact ? { notation: "compact", maximumFractionDigits: digits } : { maximumFractionDigits: digits },
    );
    numberFormats.set(key, format);
  }
  return format;
}

/** A widget's number as people read it: "18,420", "4.5", "0.25" in English (more decimals the smaller it is). */
export function formatWidgetNumber(value: number, locale: string): string {
  const abs = Math.abs(value);
  const digits = abs < 10 ? 2 : abs < 1000 ? 1 : 0;
  return numberFormat(locale, digits, false).format(value);
}

/** A value with its unit, as a chat chart writes it ("$9,200", "42%", "6 min"). */
export function formatWithUnit(value: number, unit: string | undefined, locale: string): string {
  const n = formatWidgetNumber(value, locale);
  if (!unit) return n;
  if (unit === "%") return `${n}%`;
  return ["R$", "US$", "$", "€", "£"].includes(unit) ? `${unit} ${n}` : `${n} ${unit}`;
}

/**
 * What point `i` of a series says when tapped, as the chat's tapped points read: its label and the value with its
 * unit ("Nov 12 · R$ 18,420"), the value alone when the point has no label.
 */
export const pointTip =
  (labels: readonly string[] | undefined, values: readonly number[], text: (value: number) => string) =>
  (i: number): string => {
    const value = text(values[i] ?? 0);
    const label = labels?.[i];
    return label ? `${label} · ${value}` : value;
  };

/**
 * Which bars keep their words in a box `width` wide: every label while each bar has room for one (`minWidth`
 * points), else every n-th (the last always). The values over the bars show only with room.
 */
export function barWords(count: number, width: number, minWidth = 26): { every: number; values: boolean } {
  if (count <= 0 || width <= 0) return { every: 1, values: false };
  const per = width / count;
  return { every: per >= minWidth ? 1 : Math.ceil(minWidth / per), values: per >= 22 };
}

/** A goal's fill: 0 to 1. */
export const goalShare = (pct: number) => Math.max(0, Math.min(1, pct / 100));

// ── Organize ─────────────────────────────────────────────────────────────────

/**
 * Organize on the phone: a widget moved one place up (`-1`) or down (`1`) among the board's widgets. A home board's
 * tiles stay where they are (the phone doesn't show them): the widget trades places with the widget next to it.
 */
export function moveWidgetItem<T extends { id: string; type: "widget" | "tile" }>(
  items: readonly T[],
  id: string,
  step: -1 | 1,
): T[] {
  const slots = items.flatMap((item, i) => (item.type === "widget" ? [i] : []));
  const at = slots.findIndex((i) => items[i]?.id === id);
  const from = slots[at];
  const to = slots[at + step];
  if (at < 0 || from === undefined || to === undefined) return [...items];
  const next = [...items];
  const a = next[from];
  const b = next[to];
  if (!a || !b) return next;
  next[from] = b;
  next[to] = a;
  return next;
}

/** Where a widget stands among the board's widgets (1-based), and how many there are: "2 of 5". */
export function widgetPlace(items: readonly { id: string; type: "widget" | "tile" }[], id: string) {
  const widgets = items.filter((item) => item.type === "widget");
  return { at: widgets.findIndex((item) => item.id === id) + 1, count: widgets.length };
}

/** Whether Organize changed anything: the order, or a size. */
export function layoutChanged(
  before: readonly { id: string; w: number; h: number }[],
  after: readonly { id: string; w: number; h: number }[],
): boolean {
  const key = (items: readonly { id: string; w: number; h: number }[]) =>
    items.map((item) => `${item.id}:${item.w}x${item.h}`).join(",");
  return key(before) !== key(after);
}

/** A widget 4 rows tall on the board (ADR 0135 §23) draws its data big on the phone, and stands taller. */
export const isTall = (h: number) => h >= 4;

/** What a board's "…" offers (ADR 0135). */
export type BoardMenuKey = "home" | "unhome" | "organize" | "share" | "edit" | "pin" | "unpin" | "delete";

/**
 * A board's "…", only what the viewer may do. First "Use on Home" or "Remove from Home" (ADR 0135 §18): anyone who
 * sees a board may show it on their Início; `onHome` says Início shows it now (for My Home: no other board is
 * chosen, and then it has nothing to offer there). My Home is otherwise only organized.
 */
export function boardMenuKeys(
  board: Pick<DashboardSummary, "kind" | "canEdit" | "canManage" | "audience" | "pinned">,
  onHome = false,
): BoardMenuKey[] {
  const keys: BoardMenuKey[] = [];
  if (board.kind === "home") {
    if (!onHome) keys.push("home");
    if (board.canEdit) keys.push("organize");
    return keys;
  }
  keys.push(onHome ? "unhome" : "home");
  if (board.canEdit) keys.push("organize");
  if (board.canManage) keys.push("share");
  if (board.canEdit) keys.push("edit");
  // Only a workspace board is featured at the top of everyone's list.
  if (board.canManage && board.audience === "workspace") keys.push(board.pinned ? "unpin" : "pin");
  if (board.canManage) keys.push("delete");
  return keys;
}

// ── New widget ───────────────────────────────────────────────────────────────

/** The example words of a preview, in the reader's language (`widgets.example.*`). */
export function exampleWordsOf(say: (key: string) => string): ExampleWords {
  return {
    days: [1, 2, 3, 4, 5, 6, 7].map((i) => say(`widgets.example.days.d${i}`)),
    vsYesterday: say("widgets.example.vsYesterday"),
    goalLine: say("widgets.example.goalLine"),
    goalNote: say("widgets.example.goalNote"),
    lineNote: say("widgets.example.lineNote"),
    rows: [say("widgets.example.row1"), say("widgets.example.row2"), say("widgets.example.row3")],
    rowMeta: [say("widgets.example.meta1"), say("widgets.example.meta2"), say("widgets.example.meta3")],
    items: [say("widgets.example.item1"), say("widgets.example.item2")],
    // The newer kinds' names, the phone's own words (`mobile.dashboards.example.*`).
    stats: [1, 2, 3].map((i) => say(`mobile.dashboards.example.stats${i}`)) as [string, string, string],
    rank: [1, 2, 3, 4, 5].map((i) => say(`mobile.dashboards.example.rank${i}`)) as [
      string,
      string,
      string,
      string,
      string,
    ],
    status: [1, 2, 3].map((i) => say(`mobile.dashboards.example.status${i}`)) as [string, string, string],
    statusSlow: say("mobile.dashboards.example.statusSlow"),
    funnel: [1, 2, 3, 4].map((i) => say(`mobile.dashboards.example.funnel${i}`)) as [string, string, string, string],
    share: [1, 2, 3, 4].map((i) => say(`mobile.dashboards.example.share${i}`)) as [string, string, string, string],
    // The custom kind's count: its unit, its caption (`{record}` is the spec's own, filled by the card) and its button.
    custom: [
      say("mobile.dashboards.example.customUnit"),
      say("mobile.dashboards.example.customCaption"),
      say("mobile.dashboards.example.customButton"),
    ],
  };
}

/** The kind a preview shows: the format asked for, or with `auto` the suggestion's kind (a number without one). */
export const previewKind = (format: WidgetFormat, suggested: WidgetKind | null): WidgetKind =>
  format === "auto" ? (suggested ?? "kpi") : format;

/**
 * The title a widget shows: its own (the agent writes it on the first build, a person may rename it), else, while it is
 * still being built, the kind's word ("Line") or "New widget". Never the ask: a prompt is not a title.
 */
export function shownWidgetTitle(
  title: string | null | undefined,
  kind: WidgetFormat | null | undefined,
  say: (key: string) => string,
): string {
  const own = (title ?? "").trim();
  if (own) return own;
  return kind && kind !== "auto" ? say(`widgets.kinds.${kind}`) : say("dashboards.newWidget.title");
}

/** A new widget's size: the one picked, else the web's default for its kind (`defaultSize`). */
export const sizeFor = (kind: WidgetKind, picked: WidgetSize | null): WidgetSize => picked ?? defaultSize(kind);

/**
 * What "New widget" shows on top while the person types, before a test: the widget with example data of the kind it
 * will be, at the size it will take on the phone. Null until something is asked. Its title is the caller's (a picked
 * suggestion's, else the kind's word): the ask is not a title.
 */
export function widgetPreview(
  text: string,
  format: WidgetFormat,
  suggested: WidgetKind | null,
  words: ExampleWords,
  size: WidgetSize | null = null,
): { kind: WidgetKind; spec: WidgetSpec; size: WidgetSize; w: WidgetWidth; h: WidgetHeight } | null {
  if (!text.trim()) return null;
  const kind = previewKind(format, suggested);
  const picked = sizeFor(kind, size);
  return {
    kind,
    spec: exampleWidgetSpec(kind, words),
    size: picked,
    ...sizeToLayout(picked),
  };
}

/** Where a new widget can go: My Home first (`home`), then the boards the person edits, in the list's order. */
export function destinationsOf(list: DashboardList | undefined): { id: string; title: string | null; home: boolean }[] {
  const boards = (list?.dashboards ?? []).filter((d) => d.kind === "board" && d.canEdit).sort(byOrder);
  return [{ id: HOME, title: null, home: true }, ...boards.map((d) => ({ id: d.id, title: d.title, home: false }))];
}

/** Pinned first, then by position, then by title (the Dashboards list's order). */
const byOrder = (a: DashboardSummary, b: DashboardSummary) =>
  Number(b.pinned) - Number(a.pinned) || a.position - b.position || a.title.localeCompare(b.title);

/** The id that stands for My Home in the phone's routes (`/board/home`) and pickers, until its board is known. */
export const HOME = "home";

/** A board id from a route or a picker: My Home's real id when `HOME` and the home board is loaded. */
export const realBoardId = (id: string, homeId: string | null | undefined): string | null =>
  id === HOME ? (homeId ?? null) : id;

// ── Test before creating ─────────────────────────────────────────────────────

/**
 * What a test covers (ADR 0135): the ask, the agent and the format. Changing any of them makes the test stale; the
 * schedule, the alert, the size and the destination don't (Create sends them).
 */
export const testKeyOf = (prompt: string, agentId: string | null, format: WidgetFormat): string =>
  JSON.stringify([prompt.trim(), agentId ?? "", format]);

/**
 * Where "New widget"'s test stands: not tested yet, the draft being built with real data, built (Create can confirm
 * it), failed (Try again), or stale (the ask, the agent or the format changed since: Test again).
 */
export type TestPhase = "untested" | "testing" | "ok" | "failed" | "stale";

export function testPhase({
  pending,
  draft,
  testedKey,
  currentKey,
}: {
  /** The test was asked for and the draft hasn't come back yet. */
  pending: boolean;
  draft: Pick<Widget, "status"> | null | undefined;
  testedKey: string | null;
  currentKey: string;
}): TestPhase {
  if (pending) return "testing";
  if (!draft || testedKey === null) return "untested";
  if (testedKey !== currentKey) return "stale";
  if (draft.status === "ok") return "ok";
  if (draft.status === "failed") return "failed";
  return "testing";
}

/** The primary word of "New widget": Create only after a successful test of what is asked now, else Test. */
export const newWidgetAction = (phase: TestPhase): "create" | "test" => (phase === "ok" ? "create" : "test");

/**
 * The title Create sends: the person's edit, trimmed, when it differs from the agent's tested title; else nothing
 * (the agent's stays, and stays the agent's to fix).
 */
export function confirmTitle(edited: string | null, tested: string): string | undefined {
  const next = edited?.trim() ?? "";
  return next && next !== tested.trim() ? next : undefined;
}

/** An item of a pick menu as the system's action sheet writes it (one line): "Theo · Sales analyst". */
export const pickMenuLabel = (label: string, hint?: string | null): string => (hint ? `${label} · ${hint}` : label);

// ── Who sees, who edits ──────────────────────────────────────────────────────

export interface AudienceDraft {
  audience: DashboardAudience;
  roleIds: string[];
  editPolicy: DashboardEditPolicy;
  /** With `editPolicy` `roles`. */
  editRoleIds: string[];
}

/** Share's starting point: the board as it is (a new board starts for the whole workspace, edited by who sees it). */
export function audienceDraftOf(
  board?: Pick<DashboardSummary, "audience" | "roleIds" | "editPolicy" | "editRoleIds"> | null,
): AudienceDraft {
  if (!board) return { audience: "workspace", roleIds: [], editPolicy: "viewers", editRoleIds: [] };
  return {
    audience: board.audience,
    roleIds: [...board.roleIds],
    editPolicy: board.editPolicy,
    editRoleIds: board.editPolicy === "roles" ? [...(board.editRoleIds ?? [])] : [],
  };
}

/** Who sees changed: edit roles whose people no longer see the board leave who edits too (`fitEditRoles`). */
export const withAudience = (draft: AudienceDraft, audience: DashboardAudience): AudienceDraft =>
  fitEditRoles({ ...draft, audience });

/** The roles that see it, picked on their screen (one taken out also leaves who edits it). */
export const withRoles = (draft: AudienceDraft, roleIds: readonly string[]): AudienceDraft =>
  fitEditRoles({ ...draft, roleIds: [...roleIds] });

/** The "Who edits" menu: anyone who sees it, only you and admins, and (with roles to pick) "Some roles". */
export type EditorsChoice = "viewers" | "owner" | "roles";
export const editorsChoices = (roleCount: number): EditorsChoice[] =>
  roleCount > 0 ? ["viewers", "owner", "roles"] : ["viewers", "owner"];

/** A role checked or unchecked on the "Some roles" screen. */
export const toggledEditRoles = (editRoleIds: readonly string[], roleId: string): string[] =>
  editRoleIds.includes(roleId) ? editRoleIds.filter((id) => id !== roleId) : [...editRoleIds, roleId];

/** A choice of the "Who edits" menu other than "Some roles" (which opens the roles' screen). */
export const withEditors = (draft: AudienceDraft, choice: "viewers" | "owner"): AudienceDraft => ({
  ...draft,
  editPolicy: choice,
  editRoleIds: [],
});

/** Roles need at least one picked. */
export const audienceReady = (draft: AudienceDraft) => draft.audience !== "roles" || draft.roleIds.length > 0;

/** What Share sends: the roles only for a `roles` audience. */
export const shareInputOf = (draft: AudienceDraft): ShareDashboardInput => ({
  audience: draft.audience,
  roleIds: draft.audience === "roles" ? draft.roleIds : [],
  ...editorsInput(draft),
});

/** Whether the draft changes who sees or edits the board. */
export function audienceChanged(
  board: Pick<Dashboard, "audience" | "roleIds" | "editPolicy" | "editRoleIds">,
  draft: AudienceDraft,
): boolean {
  const roles = (ids: readonly string[]) => [...ids].sort().join(",");
  return (
    board.audience !== draft.audience ||
    board.editPolicy !== draft.editPolicy ||
    (draft.audience === "roles" && roles(board.roleIds) !== roles(draft.roleIds)) ||
    (draft.editPolicy === "roles" && roles(board.editRoleIds ?? []) !== roles(draft.editRoleIds))
  );
}

/** A member as Share's access rule needs them: an owner, or someone with an `administrator` role, is an admin. */
export function accessPerson(
  member: Pick<Member, "userId" | "role" | "roleIds">,
  roles: readonly Pick<OrgRole, "id" | "permissions">[],
): { userId: string; roleIds: string[]; admin: boolean } {
  const roleIds = member.roleIds ?? [];
  const admin =
    member.role === "owner" || roles.some((r) => roleIds.includes(r.id) && r.permissions.includes("administrator"));
  return { userId: member.userId, roleIds, admin };
}

/** The names of a board's roles, in the workspace's order (unknown ones left out). */
export function roleNamesOf(roleIds: readonly string[], roles: readonly Pick<OrgRole, "id" | "name">[]): string[] {
  return roles.filter((r) => roleIds.includes(r.id)).map((r) => r.name);
}

// ── Pin from a message ───────────────────────────────────────────────────────

/** A message's charts handed to "Pin to a dashboard" (a route can't carry them in its URL). */
export interface PinDraft {
  messageId: string;
  agentId: string;
  /** The ```chart blocks' JSON, in order. */
  blocks: string[];
}

let pinDraft: PinDraft | null = null;

export const setPinDraft = (draft: PinDraft | null) => {
  pinDraft = draft;
};
export const pinDraftNow = (): PinDraft | null => pinDraft;

// ── The widget card ──────────────────────────────────────────────────────────

/**
 * How tall a card on the home's strip is, the same for every widget there: 176, growing with the person's text size as
 * far as the words in it do (`CHROME_MAX_SCALE`). At one height, larger words pushed the chart at its foot out of it.
 */
export const stripCardHeight = (fontScale: number): number =>
  Math.round(176 * Math.min(Math.max(1, fontScale), CHROME_MAX_SCALE));

/**
 * A widget card's soft surface (ADR 0135): no border and no shadow, only a background a step off the board's
 * (`board`). On the light grouped gray that is the raised white; on the dark board, 78% of the raised tone over it (a
 * quieter card). Opaque `#rrggbb`, so marks drawn on the card can be ringed in it.
 */
export function softCardColor(raised: string, board: string, dark: boolean): string {
  if (!dark) return raised;
  return mixHex(raised, board, 0.78);
}

/** `a` at `share` (0–1) over `b`, both `#rrggbb` (anything else gives `a` back). */
export function mixHex(a: string, b: string, share: number): string {
  const parse = (hex: string) =>
    /^#[0-9a-f]{6}/i.test(hex) ? [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) : null;
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return a;
  return `#${x
    .map((v, i) =>
      Math.round(v * share + (y[i] ?? 0) * (1 - share))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** A refresh notice takes the agent's line. A new run or failure supersedes an older missed run. */
export function widgetHasNotice(widget: Pick<Widget, "status" | "lastRun">, waits: boolean): boolean {
  return waits || (widget.status === "ok" && Boolean(widget.lastRun));
}

/** Keep the agent by the board title. A refresh notice still needs room below the trend for its reason. */
export function widgetAgentLayout({
  showAgent,
  byTitle,
  hasLook,
  waiting,
  speaking,
}: {
  showAgent: boolean;
  byTitle: boolean;
  hasLook: boolean;
  waiting: boolean;
  speaking: boolean;
}) {
  const anchored = showAgent && byTitle;
  return {
    anchored,
    rests: showAgent && !speaking && (waiting || (!anchored && !hasLook)),
    trendLast: !showAgent || speaking || (anchored && !waiting),
  };
}

/**
 * The series a card draws edge to edge along its bottom: a number's trend, a line on the home's strip (`compact`: its
 * last value and note stand above it), or a line with no note on a board (no axis to keep inside the padding). Null
 * when it draws its chart inside (a big line with its labels, a board's line with a note).
 */
export function bleedSeries(spec: WidgetSpec | null | undefined, big: boolean, compact = false): number[] | null {
  if (!spec) return null;
  if (spec.kind === "kpi") return (spec.spark?.length ?? 0) > 1 ? (spec.spark ?? null) : null;
  if (spec.kind === "line" && spec.values.length > 1 && (compact || (!big && !spec.note))) return spec.values;
  return null;
}

/** What a tapped point of the trend along a card's foot (`bleedSeries`) says: a number's or a line's; null else. */
export function bleedTip(spec: WidgetSpec | null | undefined, locale: string): ((i: number) => string) | null {
  if (spec?.kind === "kpi")
    return pointTip(spec.sparkLabels, spec.spark ?? [], (v) => kpiText(spec, formatWidgetNumber(v, locale)));
  if (spec?.kind === "line") return pointTip(spec.labels, spec.values, (v) => formatWithUnit(v, spec.unit, locale));
  return null;
}

/**
 * Where an edge-to-edge line's points sit in a `width` × `height` box: from the left edge to `edge` points short of the
 * right one (room for the last point's square), the line in the upper part so the dither under it has room to fade
 * out before the bottom.
 */
export function bleedPoints(values: readonly number[], width: number, height: number, edge = 6): [number, number][] {
  if (values.length === 0 || width <= 0 || height <= 0) return [];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const top = edge;
  const bottom = Math.max(top + 1, Math.round(height * 0.62));
  const step = values.length > 1 ? (width - edge) / (values.length - 1) : 0;
  return values.map((v, i) => [
    Math.round(i * step * 10) / 10,
    Math.round((bottom - ((v - lo) / span) * (bottom - top)) * 10) / 10,
  ]);
}

/**
 * The number over a bar: the whole number when it fits the bar's `slot` (points wide), else the short form ("18K"),
 * never cut with an ellipsis. Only the number: the unit is the chart's tag.
 */
export function barValueText(value: number, locale: string, slot: number): string {
  const full = formatWidgetNumber(value, locale);
  // About 7 points per character at the caption size, weight 700.
  if (full.length * 7 <= slot) return full;
  return shortNumber(value, locale);
}

/** A number in its short form, one decimal at most ("18K", "9,7 mil"). */
export const shortNumber = (value: number, locale: string) => numberFormat(locale, 1, true).format(value);

// ── New widget: the card is the form ─────────────────────────────────────────

/**
 * Whether New widget's card shows the ask as a field: before the first test, and while the person edits it after one.
 * Otherwise the ask folds into one line on the card that opens the field again.
 */
export const asksInCard = (phase: TestPhase, editing: boolean): boolean => editing || phase === "untested";

/** The bar's action word on New widget: Create after a good test, Test again after one, else Test. */
export function newWidgetBarLabel(phase: TestPhase): "create" | "testAgain" | "test" {
  if (phase === "ok") return "create";
  return phase === "stale" || phase === "failed" ? "testAgain" : "test";
}

// ── Agent picker ─────────────────────────────────────────────────────────────

/** Past this many agents the picker gets a search field. */
export const AGENT_SEARCH_FROM = 7;

const foldWords = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

/** The agents a typed search keeps, by name or role (accents and case aside), in their order. */
export function agentsMatching<T extends { name: string; role?: string | null }>(
  agents: readonly T[],
  query: string,
): T[] {
  const q = foldWords(query);
  if (!q) return [...agents];
  return agents.filter((a) => foldWords(a.name).includes(q) || foldWords(a.role ?? "").includes(q));
}

// ── A widget's look (ADR 0324) ───────────────────────────────────────────────

/**
 * What a look gives the card now (ADR 0324 §3), as the web's card reads it: its ground's tones in the reader's theme,
 * whether what is drawn on it draws as on a dark card, and its charts' tone, the ground's accent once lit and the tone
 * it keeps on the standard card at rest.
 */
export function lookShade(
  look: WidgetLook,
  lit: boolean,
  dark: boolean,
): { tones: GroundTones; dark: boolean; chart: SkyPair } {
  const tones = groundTones(look.ground, dark);
  const chart = lit ? tones.accent : restTone(look.ground, dark);
  return { tones, dark: lit ? isDarkGround(look.ground, dark) : dark, chart: [chart, chart] };
}

/**
 * The app's colors on a lit ground (ADR 0324 §1), as the web's lit card remaps the kit's: the ground under everything,
 * its ink and muted words, its lines, its plates, the status pair, and its main button's fill and words (`go`).
 */
export function lookColors<C extends object>(base: C, t: GroundTones): C {
  return {
    ...base,
    bg: t.ground,
    raised: t.ground,
    raised2: t.ground,
    surface: t.ground,
    surfaceRaised: t.ground,
    ink: t.ink,
    ink2: t.ink,
    muted: t.muted,
    faint: t.muted,
    inkMuted: t.muted,
    label2: t.muted,
    label3: t.muted,
    line: t.line,
    line2: t.line,
    lineStrong: t.line,
    separator: t.line,
    outline: t.line,
    plate: t.plate,
    plateSoft: t.plate,
    sunken: t.plate,
    surfaceSunken: t.plate,
    // Secondary actions share the speech bubble’s tint.
    tonal: mixHex(t.ink, t.ground, 0.11),
    chip: t.plate,
    ok: t.good,
    success: t.good,
    warn: t.bad,
    danger: t.bad,
    action: t.go,
    onAction: t.goInk,
  };
}

/**
 * A large number in the dots voice: Doto's own comma reads as a cross at its weight, so every separator is its round
 * dot, as the web draws them (`figurePieces`); a screen reader still hears the number as written.
 */
export const dotsFigure = (text: string): string =>
  figurePieces(text)
    .map((piece) => (piece.sep ? "." : piece.text))
    .join("");

/** A look as the picker offers it: Standard (no look of its own) or a ground. */
export type LookChoice = WidgetGround | "standard";

/**
 * The look picker's choices in rows of `columns` (ADR 0324 §1): Standard first, then the grounds, the last row filled
 * with empty places so its swatches keep the others' width.
 */
export function lookChoices(columns: number): (LookChoice | null)[][] {
  const all: LookChoice[] = ["standard", ...WIDGET_GROUNDS];
  const rows: (LookChoice | null)[][] = [];
  for (let i = 0; i < all.length; i += columns) {
    const row: (LookChoice | null)[] = all.slice(i, i + columns);
    while (row.length < columns) row.push(null);
    rows.push(row);
  }
  return rows;
}

/**
 * The picker's names of the types not taken step back to a quieter ink, but Doto's dots are sparse at a label's size:
 * the dots name not taken stays in full ink, so its dots weigh what the other names' solid strokes do. The chosen one
 * and a turned-off row keep the row's own colours.
 */
export const voiceNameInFullInk = (voice: WidgetVoice, chosen: WidgetVoice, disabled: boolean): boolean =>
  voice === "dots" && voice !== chosen && !disabled;

/** Whether a custom widget draws its warning tape along its card's foot (ADR 0324 §4). */
export const hasTape = (spec: WidgetSpec | null | undefined): boolean =>
  spec?.kind === "custom" && spec.parts.some((part) => part.type === "tape");

/**
 * A custom widget's buttons this person can carry out here, each with its place in the widget's own list (what a press
 * names): one they can't (`can` says no) isn't drawn (ADR 0324 §5).
 */
export function shownButtons(
  spec: CustomWidgetSpec,
  can?: (action: CustomAction) => boolean,
): { button: CustomButton; index: number }[] {
  return (spec.buttons ?? [])
    .map((button, index) => ({ button, index }))
    .filter(({ button }) => can?.(button.action) !== false);
}

/** A tape's stripes, 7 wide every 14 and slanting as the web's, as SVG path data over a `width` × `height` band. */
export function tapeStripes(width: number, height: number): string {
  if (width <= 0 || height <= 0) return "";
  const ink = 7 * Math.SQRT2;
  const period = 14 * Math.SQRT2;
  const d: string[] = [];
  for (let x = -height; x < width; x += period)
    d.push(`M${n2(x)} ${height}L${n2(x + ink)} ${height}L${n2(x + ink + height)} 0L${n2(x + height)} 0Z`);
  return d.join("");
}
