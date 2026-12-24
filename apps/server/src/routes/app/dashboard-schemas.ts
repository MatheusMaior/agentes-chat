import { CUSTOM_LIMITS } from "@agenteschat/ui/widgets/custom";
import { WIDGET_GROUNDS, WIDGET_READING_LAYOUTS, WIDGET_TEXTURES, WIDGET_VOICES } from "@agenteschat/ui/widgets/look";
import {
  WIDGET_FORMATS,
  WIDGET_KINDS,
  WIDGET_LIMITS,
  WIDGET_SCHEDULES,
  WIDGET_SIZES,
  WIDGET_STATUSES,
} from "@agenteschat/ui/widgets/spec";
import { z } from "@hono/zod-openapi";

/**
 * Request and response bodies of the boards and widgets routes (ADR 0135), mirroring the engine's views
 * (`packages/engine/src/dashboards/types.ts`). A widget's data is checked by `validateWidgetSpec` where it is made
 * (the agents' tools, a pin), so here it only describes it.
 */

export const WidgetKind = z.enum(WIDGET_KINDS).openapi("WidgetKind");
export const WidgetFormat = z
  .enum(WIDGET_FORMATS)
  .openapi("WidgetFormat", { description: "A kind, or `auto`: the agent picks the kind that shows the ask best." });
export const WidgetSchedule = z.enum(WIDGET_SCHEDULES).openapi("WidgetSchedule", {
  description:
    "`half` every 30 minutes (the floor), `hour` on the hour, `day` at 08:00, `week` Mondays at 08:00 (in the time zone of who set it up), `manual` only when asked.",
});
export const WidgetSize = z.enum(WIDGET_SIZES).openapi("WidgetSize", {
  description:
    "Width × height in the board's cells (ADR 0135 §23): 2, 4 or 8 wide (a quarter, half or all of the 8-column board), 2, 3 or 4 rows tall.",
});
export const WidgetStatus = z.enum(WIDGET_STATUSES).openapi("WidgetStatus");
export const DashboardAudience = z.enum(["workspace", "roles", "private"]).openapi("DashboardAudience", {
  description: "Every member, whoever holds one of `roleIds` at the time, or only its owner.",
});
export const DashboardEditPolicy = z.enum(["viewers", "owner", "roles"]).openapi("DashboardEditPolicy", {
  description:
    "Whoever sees it; only its owner and admins; or, besides them, whoever sees it and holds one of `editRoleIds`.",
});

/** A widget's or tile's width in the board's cells and its height in rows (ADR 0135 §23). */
const Width = z.union([z.literal(2), z.literal(4), z.literal(8)]);
const Height = z.union([z.literal(2), z.literal(3), z.literal(4)]);
const Delta = z.object({ text: z.string(), up: z.boolean().openapi({ description: "The good direction, any sign." }) });

/** A custom widget's value of `data` (ADR 0324 §4): a number, a text, a list of names or a checklist. */
const CustomValue = z.union([
  z.number(),
  z.string(),
  z.array(z.string()),
  z.array(z.object({ text: z.string(), done: z.boolean(), who: z.string().optional() })),
]);

/** One part of a custom widget, drawn top to bottom: its own value, or one of `data` read by `key`. */
const CustomPart = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("number"),
    value: z.number().optional(),
    key: z.string().optional(),
    prefix: z.string().optional(),
    unit: z.string().optional(),
  }),
  z.object({ type: z.literal("word"), text: z.string().optional(), key: z.string().optional() }),
  z.object({ type: z.literal("caption"), text: z.string() }),
  z.object({
    type: z.literal("countdown"),
    to: z.string().optional().openapi({ description: "An ISO time." }),
    key: z.string().optional(),
    done: z.string().optional(),
  }),
  z.object({
    type: z.literal("progress"),
    value: z.number().optional(),
    key: z.string().optional(),
    max: z.number().optional(),
  }),
  z.object({ type: z.literal("bars"), values: z.array(z.number()), labels: z.array(z.string()).optional() }),
  z.object({ type: z.literal("line"), values: z.array(z.number()) }),
  z.object({
    type: z.literal("dots"),
    values: z.array(z.number()).openapi({ description: "Each 0 to 1: 1 lit, 0 off, between dimmer." }),
    columns: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("list"),
    rows: z.array(z.object({ text: z.string(), meta: z.string().optional(), tone: z.enum(["ok", "warn"]).optional() })),
  }),
  z.object({ type: z.literal("checklist"), key: z.string() }),
  z.object({
    type: z.literal("people"),
    names: z.array(z.string()).optional(),
    key: z.string().optional(),
    caption: z.string().optional(),
  }),
  z.object({ type: z.literal("stars"), value: z.number().optional(), key: z.string().optional() }),
  z.object({ type: z.literal("tape") }),
]);

/** What a custom widget's button does: the first three in the app, the others through `…/press`. */
const CustomAction = z.union([
  z.object({ open: z.string().openapi({ description: "An https address." }) }),
  z.object({
    go: z.string().openapi({ description: '"@handle", "#channel", "board:<id>", "tasks", "inbox" or "home".' }),
  }),
  z.object({ ask: z.string(), text: z.string() }).openapi({
    description: "Opens the agent's conversation with `text` ready to send: the person sends it.",
  }),
  z.object({ set: z.record(z.string(), z.union([z.number(), z.string()])) }),
  z.object({ add: z.record(z.string(), z.number()) }),
  z.object({ pick: z.string(), into: z.string() }),
]);

export const WidgetSpec = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("kpi"),
      value: z.number(),
      prefix: z.string().optional(),
      suffix: z.string().optional(),
      delta: z
        .object({ text: z.string(), up: z.boolean().openapi({ description: "The good direction, any sign." }) })
        .optional(),
      note: z.string().optional(),
      spark: z.array(z.number()).optional(),
      sparkLabels: z.array(z.string()).optional().openapi({ description: "One per `spark` number: its date, mostly." }),
    }),
    z.object({
      kind: z.literal("goal"),
      pct: z.number().openapi({ description: "0–100." }),
      line: z.string(),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("bars"),
      labels: z.array(z.string()).max(WIDGET_LIMITS.points),
      values: z.array(z.number()).max(WIDGET_LIMITS.points),
      alertIndex: z.number().int().optional(),
      unit: z.string().optional(),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("line"),
      labels: z.array(z.string()).max(WIDGET_LIMITS.points),
      values: z.array(z.number()).max(WIDGET_LIMITS.points),
      unit: z.string().optional(),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("list"),
      rows: z
        .array(z.object({ text: z.string(), meta: z.string().optional(), tone: z.enum(["ok", "warn"]).optional() }))
        .max(WIDGET_LIMITS.rows),
    }),
    z.object({ kind: z.literal("text"), items: z.array(z.string()).max(WIDGET_LIMITS.items) }),
    z.object({
      kind: z.literal("stats"),
      items: z
        .array(
          z.object({
            label: z.string(),
            value: z.number(),
            prefix: z.string().optional(),
            suffix: z.string().optional(),
            delta: Delta.optional(),
            spark: z.array(z.number()).optional(),
          }),
        )
        .min(WIDGET_LIMITS.statsMin)
        .max(WIDGET_LIMITS.statsMax),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("rank"),
      rows: z
        .array(z.object({ label: z.string(), value: z.number(), delta: Delta.optional() }))
        .max(WIDGET_LIMITS.rows),
      unit: z.string().optional(),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("days"),
      end: z.string().openapi({ description: "The last day, YYYY-MM-DD." }),
      values: z.array(z.number()).max(WIDGET_LIMITS.days).openapi({ description: "One per day, oldest first." }),
      unit: z.string().optional(),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("status"),
      rows: z
        .array(
          z.object({
            label: z.string(),
            state: z.enum(["ok", "warn", "down"]),
            value: z.string(),
            checks: z
              .array(z.number())
              .max(WIDGET_LIMITS.checks)
              .openapi({ description: "The last checks, oldest first: 1 fine, 0 down, between slow." }),
          }),
        )
        .max(WIDGET_LIMITS.statusRows),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("funnel"),
      steps: z
        .array(z.object({ label: z.string(), value: z.number() }))
        .min(WIDGET_LIMITS.stepsMin)
        .max(WIDGET_LIMITS.stepsMax),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("share"),
      parts: z
        .array(z.object({ label: z.string(), value: z.number() }))
        .min(WIDGET_LIMITS.partsMin)
        .max(WIDGET_LIMITS.partsMax),
      unit: z.string().optional(),
      note: z.string().optional(),
    }),
    z.object({
      kind: z.literal("custom"),
      parts: z.array(CustomPart).max(CUSTOM_LIMITS.parts),
      buttons: z
        .array(z.object({ label: z.string(), primary: z.boolean().optional(), action: CustomAction }))
        .max(CUSTOM_LIMITS.buttons)
        .optional(),
      data: z.record(z.string(), CustomValue).optional(),
      note: z.string().optional(),
    }),
  ])
  .openapi("WidgetSpec", { description: "What a widget draws (`@agenteschat/ui/widgets/spec`)." });

export const WidgetLook = z
  .object({
    ground: z.enum(WIDGET_GROUNDS),
    layout: z.enum(WIDGET_READING_LAYOUTS).optional(),
    voice: z.enum(WIDGET_VOICES),
    texture: z.enum(WIDGET_TEXTURES),
  })
  .openapi("WidgetLook", {
    description:
      "How a widget is drawn (ADR 0324): a ground of the palette (each with its light and dark tones), a voice for its large numbers and words, a texture and an optional layout. Only standalone readings use this layout.",
  });

/** The tool call a widget's run is in while it builds or updates (the card's foot says it in words). */
const WidgetStep = z
  .object({
    tool: z.string(),
    connector: z.string().nullable(),
    service: z.string().nullable(),
    at: z.string(),
  })
  .nullable()
  .openapi({
    description:
      "While it is building or updating: the tool call its run is in (the app says it in words). Null between calls and otherwise.",
  });

export const HomeTile = z
  .object({ key: z.enum(["waiting", "working"]), position: z.number(), w: Width, h: Height })
  .openapi("HomeTile", { description: "A home board's fixed tile (Waiting on you, Working now) among its widgets." });

const DashboardOwner = z.object({ kind: z.enum(["person", "agent"]), id: z.string(), name: z.string() });

const DashboardProposal = z
  .object({
    audience: z.enum(["workspace", "roles"]),
    roleIds: z.array(z.uuid()),
    agentId: z.uuid(),
    why: z.string(),
    at: z.string(),
    canDecide: z.boolean().openapi({ description: "The caller is the person it asks: Publish or Keep only for me." }),
  })
  .openapi("DashboardProposal", { description: "An agent asks to show the board to more people (ADR 0135 §11)." });

export const DashboardSummary = z
  .object({
    id: z.uuid(),
    kind: z.enum(["board", "home"]),
    title: z.string().openapi({ description: "Empty for a home board: the apps say “My Home”." }),
    about: z.string(),
    audience: DashboardAudience,
    roleIds: z.array(z.uuid()),
    editPolicy: DashboardEditPolicy,
    editRoleIds: z
      .array(z.uuid())
      .openapi({ description: "With `editPolicy` `roles`: the roles whose holders edit it when they see it." }),
    pinned: z.boolean(),
    position: z.number(),
    owner: DashboardOwner.nullable().openapi({ description: "The agent that made it, else the person who owns it." }),
    ownerUserId: z.string().nullable(),
    mine: z.boolean(),
    widgetCount: z.number().int(),
    thumbs: z.array(z.object({ agentId: z.uuid(), w: Width })),
    viewerCount: z.number().int(),
    canEdit: z.boolean(),
    canManage: z.boolean().openapi({ description: "Share, delete and pin: its owner and admins." }),
    proposal: DashboardProposal.nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("DashboardSummary");

export const DashboardList = z
  .object({
    home: DashboardSummary.nullable().openapi({ description: "The caller's home board; null until first opened." }),
    dashboards: z.array(DashboardSummary),
    homeDashboardId: z
      .string()
      .nullable()
      .openapi({ description: "The board Início shows instead of the caller's own home; null = their own." }),
    defaultDashboardId: z.uuid().nullable(),
    followsDefault: z.boolean().openapi({ description: "Home follows the workspace's choice, if any." }),
  })
  .openapi("DashboardList");

export const HomeChoice = z
  .object({
    homeDashboardId: z
      .uuid()
      .nullable()
      .openapi({ description: "A board the caller sees, shown on their Início; null = their own home board." }),
  })
  .openapi("HomeChoice");

export const HomeChoiceBody = z.object({
  homeDashboardId: z.union([z.uuid(), z.null(), z.literal("default")]).openapi({
    description: "A visible board, null for My Home, or 'default' to follow the workspace.",
  }),
});

export const DashboardDefault = z
  .object({
    defaultDashboardId: z.uuid().nullable().openapi({
      description: "A board already shared with the whole workspace, or null to remove the default.",
    }),
  })
  .openapi("DashboardDefault");

export const Widget = z
  .object({
    id: z.uuid(),
    dashboardId: z.uuid(),
    agentId: z.uuid(),
    title: z.string(),
    prompt: z.string(),
    format: WidgetFormat,
    kind: WidgetKind.nullable(),
    spec: WidgetSpec.nullable().openapi({ description: "Null while it is first built." }),
    look: WidgetLook.nullable().openapi({ description: "Null for the standard look." }),
    sources: z.array(z.string()),
    layout: z.object({ position: z.number(), w: Width, h: Height }),
    schedule: WidgetSchedule,
    alert: z.object({ enabled: z.boolean(), condition: z.string() }),
    status: WidgetStatus,
    failure: z
      .object({
        code: z.string().openapi({
          description:
            "`agent_reported` (show `detail` as is), `no_update`, `error`, or a routine's code (`budget_exceeded`…).",
        }),
        detail: z.string().nullable(),
        cause: z.string().optional().openapi({
          description:
            "With `failing` (it stopped after failing several times in a row): the code of the last of those failures, whose words and way out the apps show.",
        }),
        allow: z
          .array(
            z.object({
              key: z.string(),
              app: z.string(),
              tool: z.string(),
              reads: z.boolean().openapi({ description: "Only its queries proven read-only (SQL)." }),
              target: z
                .string()
                .nullable()
                .openapi({ description: "With `reads`: the project or database they read." }),
            }),
          )
          .optional()
          .openapi({
            description:
              "Connected apps' tools its last update was refused only because nobody let its agent use them without asking. Only for a viewer who may allow them (`POST …/allow`).",
          }),
      })
      .nullable(),
    wait: z
      .object({
        code: z.enum(["usage_pause", "plan_limit", "budget", "computer", "busy", "outage"]),
        source: z.enum(["plan", "budget"]).nullable(),
        resetsAt: z.string().nullable().openapi({
          description:
            "When it picks up by itself; an `outage`'s next try. Null: not known (a budget's: other runs hold it for a moment).",
        }),
        scope: z.enum(["model", "region", "off", "inactive"]).nullable().openapi({
          description:
            "A `plan_limit` on its model alone: that model's own limit, the region it needs, switched off, or no subscription.",
        }),
        model: z.string().nullable().openapi({ description: "With `scope`: that model's name." }),
        since: z.string().nullable().openapi({
          description: "`busy`: since when it waits for room on its computer (the apps say so after 10 minutes).",
        }),
        canContinue: z
          .boolean()
          .openapi({ description: "`usage_pause`: the viewer may let it go on now (Update now, Continue now)." }),
      })
      .nullable()
      .openapi({
        description:
          "While it is `building` or `updating`: what its run waits on (paused near its plan's or budget's limit, at that limit, for its computer to be back or have room, or for its AI provider).",
      }),
    refreshedAt: z.string().nullable(),
    nextRunAt: z.string().nullable(),
    routineId: z.uuid().nullable(),
    sourceMessageId: z.uuid().nullable(),
    createdBy: z.object({ kind: z.enum(["person", "agent"]), id: z.string() }).nullable(),
    draft: z.boolean().openapi({
      description: "A test not created yet (“Test” in New widget): only its creator sees it, on no board.",
    }),
    lastCostUsd: z.number().nullable().openapi({
      description: "What its latest update cost (“This test cost $0.01”); null on a plan or before it is known.",
    }),
    step: WidgetStep,
    lastRun: z
      .object({
        status: z.enum(["queued", "skipped", "superseded", "missed"]),
        code: z.string().nullable(),
        at: z.string(),
      })
      .nullable()
      .openapi({
        description:
          "Its routine's latest slot when it hasn't redone the widget since: still in line, or passed without a run, with the routine ledger's code (why).",
      }),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Widget");

export const Dashboard = DashboardSummary.extend({
  widgets: z.array(Widget),
  tiles: z.array(HomeTile),
}).openapi("Dashboard");

/** Who pressed: null once they left the workspace's people. */
const PressedBy = z.object({ id: z.string(), name: z.string() }).nullable();

export const WidgetUpdate = z
  .object({
    id: z.uuid(),
    at: z.string(),
    status: z.enum(["ok", "failed"]),
    summary: z.string(),
    alert: z.string().nullable(),
    failureCode: z.string().nullable(),
    change: z.string().nullable(),
    costUsd: z.number().nullable(),
    press: z
      .union([
        z.object({ by: PressedBy, button: z.string() }),
        z.object({ by: PressedBy, check: z.string(), done: z.boolean() }),
      ])
      .nullable()
      .openapi({
        description:
          "A person's press on a custom widget (ADR 0324 §5): a button (its label) or a checklist's item (its text, ticked now or not). Null for its agent's update.",
      }),
  })
  .openapi("WidgetUpdate");

export const WidgetDetail = Widget.extend({
  dashboard: z.object({ id: z.uuid(), kind: z.enum(["board", "home"]), title: z.string() }),
  canEdit: z.boolean(),
  history: z.array(WidgetUpdate).openapi({ description: "The latest updates, newest first." }),
}).openapi("WidgetDetail");

export const WidgetCostEstimate = z
  .object({
    agentId: z.uuid(),
    schedule: WidgetSchedule,
    runsPerDay: z.number(),
    perRunUsd: z.number().nullable(),
    perDayUsd: z.number().nullable(),
    perWeekUsd: z.number().nullable(),
    basis: z.enum(["history", "model", "none"]),
    billedTo: z.enum(["api", "plan"]),
  })
  .openapi("WidgetCostEstimate");

export const WidgetSuggestions = z
  .object({
    agentId: z.uuid(),
    sources: z.array(z.string()),
    suggestions: z.array(z.object({ title: z.string(), prompt: z.string(), kind: WidgetKind, alert: z.string() })),
  })
  .openapi("WidgetSuggestions");

export const PinnableBlock = z
  .object({
    messageId: z.uuid(),
    channelId: z.uuid(),
    threadId: z.uuid().nullable(),
    agentId: z.uuid(),
    at: z.string(),
    block: z.string().openapi({ description: "The ```chart block's JSON text: send it back as is to pin it." }),
    title: z.string(),
    spec: WidgetSpec,
    place: z.object({ kind: z.enum(["channel", "dm", "thread"]), name: z.string().nullable() }),
  })
  .openapi("PinnableBlock");

// ── Requests ─────────────────────────────────────────────────────────────────

const AlertInput = z.object({ enabled: z.boolean(), condition: z.string().max(200) });

export const CreateDashboardBody = z
  .object({
    title: z.string().trim().min(1).max(80),
    about: z.string().max(280).optional(),
    audience: DashboardAudience,
    roleIds: z.array(z.uuid()).max(100).optional(),
    editPolicy: DashboardEditPolicy,
    editRoleIds: z.array(z.uuid()).max(100).optional(),
  })
  .openapi("CreateDashboard");

export const UpdateDashboardBody = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    about: z.string().max(280).optional(),
    pinned: z.boolean().optional(),
  })
  .openapi("UpdateDashboard");

export const ShareDashboardBody = z
  .object({
    audience: DashboardAudience,
    roleIds: z.array(z.uuid()).max(100),
    editPolicy: DashboardEditPolicy,
    editRoleIds: z.array(z.uuid()).max(100).optional(),
  })
  .openapi("ShareDashboard");

export const DashboardLayoutBody = z
  .object({
    widgets: z.array(z.object({ id: z.uuid(), position: z.number(), w: Width, h: Height })).max(100),
    tiles: z.array(HomeTile).max(2).optional(),
  })
  .openapi("DashboardLayout");

export const DashboardProposalBody = z.object({ decision: z.enum(["publish", "keep"]) }).openapi("DashboardDecision");

export const CreateWidgetBody = z
  .object({
    agentId: z.uuid(),
    prompt: z.string().trim().min(1).max(2000),
    title: z.string().trim().min(1).max(80).optional(),
    format: WidgetFormat,
    schedule: WidgetSchedule,
    alert: AlertInput.optional(),
    size: WidgetSize.optional(),
  })
  .openapi("CreateWidget");

export const PinWidgetBody = z
  .object({
    messageId: z.uuid(),
    block: z.string().min(2).max(20_000),
    schedule: WidgetSchedule,
    size: WidgetSize.optional(),
    title: z.string().trim().min(1).max(80).optional(),
  })
  .openapi("PinWidget");

export const UpdateWidgetBody = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    prompt: z.string().trim().min(1).max(2000).optional(),
    schedule: WidgetSchedule.optional(),
    alert: AlertInput.optional(),
    size: WidgetSize.optional(),
    look: z
      .object({
        ground: z.enum(WIDGET_GROUNDS),
        layout: z.enum(WIDGET_READING_LAYOUTS).optional(),
        voice: z.enum(WIDGET_VOICES).optional(),
        texture: z.enum(WIDGET_TEXTURES).optional(),
      })
      .nullable()
      .optional()
      .openapi({
        description:
          "Its look (null: the standard one). Kept from then on: its agent never changes a look a person chose.",
      }),
    dashboardId: z.uuid().optional().openapi({ description: "Move it to another board the caller edits." }),
    agentId: z
      .uuid()
      .optional()
      .openapi({ description: "Hand it to another agent the caller can talk to: its updates are that agent's." }),
  })
  .openapi("UpdateWidget");

export const ConfirmWidgetBody = z
  .object({
    dashboardId: z.uuid().openapi({ description: "The board it goes on, first (one the caller edits)." }),
    title: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .openapi({ description: "A title the caller gave (kept from then on); absent: the one its agent wrote." }),
    size: WidgetSize,
    schedule: WidgetSchedule,
    alert: AlertInput,
  })
  .openapi("ConfirmWidget");

export const WidgetChangeBody = z.object({ text: z.string().trim().min(1).max(1000) }).openapi("WidgetChange");

export const WidgetPressBody = z
  .union([
    z.object({
      button: z
        .number()
        .int()
        .min(0)
        .max(CUSTOM_LIMITS.buttons - 1),
    }),
    z.object({
      check: z.object({
        key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
        index: z
          .number()
          .int()
          .min(0)
          .max(CUSTOM_LIMITS.checks - 1),
      }),
    }),
  ])
  .openapi("WidgetPress", {
    description: "A custom widget's button that changes its data (by its place), or a checklist's item to tick.",
  });

export const WidgetAllowBody = z
  .object({ keys: z.array(z.string().min(1).max(600)).min(1).max(5) })
  .openapi("WidgetAllow");

export const WidgetRefreshBody = z
  .object({
    auto: z.boolean().optional().openapi({
      description:
        "The apps' own build once the agent of a widget waiting for an AI has one: it only queues, never taking the routine over or resuming it. A routine paused or whose creator no longer fits fails the widget with that reason instead (Resolve takes it on).",
    }),
  })
  .openapi("WidgetRefresh");

export const DashboardParams = z.object({
  orgId: z.uuid().openapi({ param: { name: "orgId", in: "path" } }),
  dashboardId: z.uuid().openapi({ param: { name: "dashboardId", in: "path" } }),
});

export const WidgetParams = z.object({
  orgId: z.uuid().openapi({ param: { name: "orgId", in: "path" } }),
  widgetId: z.uuid().openapi({ param: { name: "widgetId", in: "path" } }),
});

export const WidgetAgentParams = z.object({
  orgId: z.uuid().openapi({ param: { name: "orgId", in: "path" } }),
  agentId: z.uuid().openapi({ param: { name: "agentId", in: "path" } }),
});

export const WidgetCostQuery = z.object({ agentId: z.uuid(), schedule: WidgetSchedule });

export const PinnableQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).optional() });
