import { ACCOUNT_KINDS, BRAIN_EFFORTS, BRAIN_SPEEDS } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import {
  AGENT_ACTION_KINDS,
  AGENT_EMAIL_STATES,
  AGENT_STYLES,
  CHAT_AGENT_LISTS,
  CHAT_LIST_STYLES,
  CHAT_OPEN_AT,
  CHAT_STYLES,
  CHAT_TEXT_SIZES,
  CHAT_TONES,
  CHAT_WIDTHS,
  MAX_PHOTO_DIM,
  ONBOARDING_STEPS,
  SHOWN_MAINTENANCE_KINDS,
  STANDING_STATES,
  START_PAGES,
  WALLPAPER_HUES,
  WALLPAPER_NEUTRALS,
  WALLPAPER_PHOTO_PATH,
  WIKI_VIEWS,
  WORKSPACE_MODES,
} from "@agenteschat/engine";
import { CONTEXT_LIMITS, ENDPOINT_STYLES, MODEL_TIERS, PROVIDER_IDS } from "@agenteschat/providers";
import { z } from "@hono/zod-openapi";
import { CallPace } from "./call-schemas";

/** What we do to the workspace's own computer (`shownMaintenance`, ADR 0257), which the apps say instead of offline. */
export const MaintenanceView = z
  .object({
    kind: z.enum(SHOWN_MAINTENANCE_KINDS).openapi({
      description:
        "`moving` to another server, `restarting`, `updating` its software, `converting` its disk, `host_maintenance` of the server it runs on, or `reconnecting`: it just dropped and comes back by itself. An app that doesn't know a kind says it is being worked on.",
    }),
    since: z.string().openapi({ description: "ISO time this began." }),
    eta: z.string().nullable().openapi({ description: "ISO time it should be back (away) or done; null: unknown." }),
    detail: z.enum(schema.MAINTENANCE_DETAILS).nullable().openapi({
      description:
        "A move's `copying` (it works, maybe slower) or `handover`, a restart's `unresponsive` (it stopped answering, so it was restarted).",
    }),
    away: z.boolean().openapi({ description: "Away for it, said instead of offline. False: it works, maybe slower." }),
  })
  .openapi("ComputerMaintenance");

/** Who a task or a wiki page is for (ADR 0151): "only me" is a list of one. Administrators always see it. */
export const AudienceChoice = z
  .discriminatedUnion("mode", [
    z.object({ mode: z.literal("everyone") }),
    z.object({ mode: z.literal("people"), userIds: z.array(z.string().min(1).max(200)).max(200) }),
  ])
  .openapi("AudienceChoice");

/**
 * What a person had selected in a live file (ADR 0196 §6, ADR 0199): a sheet's range, a slide, canvas shapes, a
 * canvas comment's pin (world units), a document's quoted words and block; on a picture, a video or a PDF (ADR 0208)
 * the comment's mark, moment, page, the version it was made on and the app's two pictures of it.
 */
export const LiveSelection = z
  .object({
    label: z.string().min(1).max(200).openapi({ description: 'How the person sees it: "Sheet 1!B2:E9", "slide 3".' }),
    sheet: z.string().max(100).optional(),
    range: z.string().max(100).optional(),
    slide: z.string().max(100).optional(),
    shapes: z.array(z.string().max(100)).max(200).optional(),
    point: z
      .object({ x: z.number(), y: z.number() })
      .optional()
      .openapi({ description: "A comment pinned on a canvas, in its world units." }),
    text: z
      .string()
      .max(400)
      .optional()
      .openapi({ description: "A document's quoted words (kept to 200 characters)." }),
    block: z.string().max(64).optional().openapi({ description: "A document's block id." }),
    mark: z
      .object({
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        w: z.number().min(0).max(1).optional(),
        h: z.number().min(0).max(1).optional(),
      })
      .optional()
      .openapi({ description: "A point (no `w`, `h`) or an area of the picture, frame or page, in fractions." }),
    time: z.number().min(0).max(86_400).optional().openapi({ description: "A video's moment, in seconds." }),
    page: z.number().int().min(1).optional().openapi({ description: "A PDF's page, from 1." }),
    version: z.number().int().min(1).optional().openapi({ description: "The file's version the mark was made on." }),
    crop: z.uuid().optional().openapi({ description: "The app's picture of what was marked (`…/marks`)." }),
    frame: z
      .uuid()
      .optional()
      .openapi({ description: "The app's picture of the whole picture, frame or page with the mark drawn." }),
    element: z.string().max(600).optional().openapi({
      description: "A page's element, as a CSS selector (kept to 300 characters); its words go in `text`.",
    }),
    snippet: z
      .string()
      .max(4000)
      .optional()
      .openapi({ description: "That element's markup as the browser had it (kept to 1,000 characters)." }),
  })
  .openapi("LiveSelection");

/** `meta.liveRef` as the chat reads it (ADR 0199): the live file a message is about and what was selected in it. */
export const LiveRef = z
  .object({
    artifactId: z.string(),
    kind: z.string().openapi({
      description:
        "What the file is: a live file's kind (`spreadsheet`, `slides`, `canvas`, `document`) or an uploaded `image`, `video` or `pdf` (ADR 0208).",
    }),
    title: z.string(),
    selection: LiveSelection.optional(),
  })
  .openapi("LiveRef");

/** How an agent's run stands for the reader (ADR 0084 addendum): an agent's line (`work`), a task manager's row. */
export const WorkState = z.enum(["you", "working", "approval", "answer", "computer", "outage", "queued", "later"]);

/** Where a return lands (a `follow_up` line's conversation). */
const ReturnPlace = {
  messageId: z.uuid().openapi({ description: "The return's line (`meta.notice.kind` `follow_up`)." }),
  agentId: z.uuid(),
  channelId: z.uuid(),
  channelKind: z.enum(["channel", "dm", "task", "file", "code"]),
  channelName: z.string().nullable().openapi({ description: "A channel's name; null for a DM or a task's." }),
  threadId: z.uuid().nullable().openapi({ description: "Null: the conversation's main timeline." }),
  at: z.string().openapi({ description: "When it comes (ISO)." }),
  about: z.string().openapi({ description: "The agent's words for it, in the people's language: shown as written." }),
};

/** A return an agent set, still to come (ADR 0037, amended 2026-11-13): "Ada retorna às 00:32 · …". */
export const PendingReturn = z
  .object({
    ...ReturnPlace,
    runId: z.uuid().openapi({ description: "The run that set it." }),
    replyMessageId: z
      .uuid()
      .nullable()
      .openapi({ description: 'That run\'s reply, once posted: where "Ver a mensagem" lands.' }),
    held: z.boolean().openapi({
      description:
        "Its wake found what the agent asked there unanswered, and it waits for the answer (work nobody asked for, ADR 0131 §1). A wake that is only late isn't held.",
    }),
    canCancel: z
      .boolean()
      .openapi({ description: "You may cancel it: the person it is for, the agent's owner or an admin." }),
  })
  .openapi("PendingReturn");

/** A return canceled ("Terminadas hoje"). */
export const CanceledReturn = z
  .object({
    ...ReturnPlace,
    canceledAt: z.string(),
    canceledBy: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("person"), userId: z.string(), name: z.string() }),
        z.object({ kind: z.literal("agent"), agentId: z.uuid() }),
      ])
      .nullable()
      .openapi({ description: "Null: its time found it couldn't come (the agent or the person left)." }),
  })
  .openapi("CanceledReturn");

/** A last message that was only a GIF or a sticker (ADR 0091): the apps say which, translated, in its preview. */
export const MediaKind = z.enum(["gif", "sticker", "voice"]).nullable().openapi({
  description:
    "A voice message (ADR 0100), whose preview has no text, or a message of only a GIF or a sticker (ADR 0091): show `GIF` or `Sticker` in the reader's language where its text would be. Null for a message with text.",
});

/** A last-message preview's `meta`: what the app needs to show a server-written body in the reader's language. */
export const PreviewMeta = z.record(z.string(), z.unknown()).nullable().openapi({
  description:
    "For a body the server wrote (`bodyCode` + `bodyParams`, a cut-off run's notes, memory lines): show it in the reader's language, like the message itself. `media`: the message's GIF or sticker (ADR 0091), as `meta.media`, for a preview with no text. Null for a plain message.",
});

export const Role = z.enum(["owner", "member"]).openapi("Role", {
  description:
    "Whether the person owns the workspace (ADR 0085). What a member may do comes from their roles (`roleIds`, `GET …/roles`) and is sent resolved as `permissions`.",
});

/** One person's resolved permissions in a workspace (ADR 0085): the apps hide what's not there. */
const Permissions = z.array(z.string()).openapi({
  description:
    "Everything this person may do here: their roles' keys and `everyone`'s, every key with `administrator`, all of them for an owner, plus `read` (any member) and `manage_owners` (owners).",
});
const Rank = z.number().int().nullable().openapi({
  description: "Their highest role's position (0 the top), null with none. They manage roles and people below it.",
});
const RoleIds = z.array(z.string()).openapi({ description: "Their roles (`org_roles` ids), not `everyone`." });
export const OutsideOf = z.string().nullable().optional().openapi({
  description:
    "Who the person works for, when they come from outside the workspace (ADR 0191): shown beside their name, and they never count toward its limit of people. Null for everyone else.",
});

/** A "#rrggbb" color, any case (stored in lower case). */
export const AccentColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .openapi("AccentColor", { description: "A `#rrggbb` color.", example: "#7c3aed" });

export const ProviderId = z.enum(PROVIDER_IDS).openapi("ProviderId");

export const ModelTier = z.enum(MODEL_TIERS as ["small", "medium", "large"]);

export const StartChoice = z
  .object({
    page: z.enum(START_PAGES),
    channelId: z.uuid().nullable().openapi({ description: "With `channel`, else null." }),
  })
  .openapi("StartChoice", {
    description:
      "What opens when the app starts here (ADR 0108): `home` (Início, Conversas on the phone), `last` (where the person was, kept on each device) or `channel` (open the home when they are no longer in it).",
  });

const WallpaperHue = z.enum(WALLPAPER_HUES);
const WallpaperNeutral = z.enum(WALLPAPER_NEUTRALS);
/** A conversation's background: packages/client/src/lib/wallpaper.ts says what each kind is. */
export const Wallpaper = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }),
    z.object({ kind: z.literal("sky"), color: z.union([z.literal("auto"), WallpaperHue]) }),
    z.object({ kind: z.literal("drawings"), color: z.union([z.literal("auto"), WallpaperNeutral, WallpaperHue]) }),
    z.object({ kind: z.literal("agents") }),
    z.object({ kind: z.literal("color"), color: z.union([WallpaperNeutral, WallpaperHue]) }),
    z.object({
      kind: z.literal("photo"),
      url: z.string().regex(WALLPAPER_PHOTO_PATH).openapi({ description: "From `PUT …/me/wallpaper-photo`." }),
      dim: z.number().min(0).max(MAX_PHOTO_DIM).openapi({ description: "How dark it goes in the dark theme." }),
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
    }),
  ])
  .openapi("Wallpaper", {
    description:
      "`auto` is the conversation's own color: the agent's in a DM with it, the workspace's sky elsewhere. `none`: no background.",
  });

export const ChatPrefs = z
  .object({
    channelStyle: z.enum(CHAT_STYLES).optional(),
    dmStyle: z.enum(CHAT_STYLES).optional(),
    channelTone: z.enum(CHAT_TONES).optional(),
    dmTone: z.enum(CHAT_TONES).optional(),
    openAt: z.enum(CHAT_OPEN_AT).optional(),
    textSize: z
      .enum(CHAT_TEXT_SIZES)
      .optional()
      .openapi({ description: "Tamanho do texto of the messages, smallest first; absent: `md`." }),
    listStyle: z.enum(CHAT_LIST_STYLES).optional().openapi({
      description:
        "The sidebar's list of people and agents: `detailed` (the last message under each) or `compact` (one line); absent: `detailed`.",
    }),
    agentList: z.enum(CHAT_AGENT_LISTS).optional().openapi({
      description:
        "Where the sidebar lists agents: `dms` (with the people in Mensagens diretas) or `sections` (in Agentes and a part per sector); absent: `dms`.",
    }),
    width: z.enum(CHAT_WIDTHS).optional().openapi({
      description:
        "How wide the messages and the composer get on a large screen, in one centered column; absent: `full` (no limit).",
    }),
    fullMessages: z.boolean().optional().openapi({
      description: "Show messages in full without See more; absent: long messages are folded.",
    }),
    dockRequests: z.boolean().optional().openapi({
      description:
        "Requests waiting for the person sit over the composer, a line in their message; absent: they do. `false`: the cards stay in the messages.",
    }),
    feedbackAuto: z.boolean().optional().openapi({
      description:
        "Always send: a report an agent offers about the app goes with its reply, without asking; absent: it asks.",
    }),
    approvalCards: z.boolean().optional().openapi({
      description:
        "Ask me next time: an agent that never asks still opens a card for an approval its own rules send to this person; absent: it is done at once, with a receipt.",
    }),
    wallpaper: Wallpaper.optional().openapi({ description: "The background behind every conversation; absent: none." }),
    wallpapers: z.record(z.uuid(), Wallpaper).optional().openapi({
      description:
        "A conversation's own background, by channel id (`PUT`/`DELETE …/channels/{channelId}/wallpaper`); ignored in `PUT …/me/chat`.",
    }),
    wikiView: z.enum(WIKI_VIEWS).optional().openapi({
      description: "The wiki map's last view, restored next time on every device; absent: `brain`.",
    }),
  })
  .openapi("ChatPrefs");

export const Organization = z
  .object({
    id: z.uuid(),
    name: z.string(),
    role: Role,
    permissions: Permissions,
    rank: Rank,
    context: z
      .string()
      .optional()
      .openapi({ description: "What the agents know of it: only for who may `configure`." }),
    logo: z.string().nullable().optional().openapi({
      description:
        "The workspace logo (`/api/app/org-logos/…`), ending with `#ink=light` when its ink is light; null = the agent mark.",
    }),
    accent: AccentColor.nullable()
      .optional()
      .openapi({ description: "The workspace's accent color (ADR 0193); null = the default." }),
    createdAt: z
      .string()
      .optional()
      .openapi({ description: "In `GET /me`: when it was made, which tells apart two workspaces with the same name." }),
    standing: z
      .object({
        state: z.enum(STANDING_STATES),
        reason: z.string().nullable().openapi({ description: "Only when the workspace is told why; else null." }),
        cloud: z.literal(true).optional().openapi({
          description:
            "agentes.chat Cloud: the apps read `review` as the automatic review hold's line (`review.<category>` naming what was flagged), and add how to contest a reason.",
        }),
      })
      .optional()
      .openapi({ description: "In `GET /me` (ADR 0056 §8). Changes come as `org.standing` org events." }),
    onboarding: z
      .object({
        step: z.enum(ONBOARDING_STEPS).openapi({ description: "The furthest step reached: where it resumes." }),
        generalChannelId: z
          .uuid()
          .openapi({ description: "#general, where the onboarding puts the agents and posts the first message." }),
      })
      .optional()
      .openapi({
        description:
          "In `GET /me`, to its owner only, while the workspace's onboarding isn't finished: the apps open the onboarding, which resumes it, instead of the workspace (`PATCH …/onboarding` saves it). Absent: finished, or not theirs to set up.",
      }),
    deletion: z
      .object({
        dueAt: z.string().nullable().openapi({
          description: "When it goes for good; null once that date passed, when it is only being deleted.",
        }),
        requestedAt: z.string().nullable(),
        requestedBy: z
          .object({ id: z.string(), name: z.string() })
          .nullable()
          .openapi({ description: "Who deleted it; null once their account is gone." }),
      })
      .optional()
      .openapi({
        description:
          "In `GET /me`, while an owner's deletion is pending: the workspace is read-only (its changes answer `org.deleting`), and any owner can restore it until `dueAt` (`DELETE …/deletion`). Absent: not being deleted.",
      }),
    start: StartChoice.optional().openapi({
      description: "In `GET /me`: what opens when the app starts here (`PUT …/me/start`). Absent elsewhere.",
    }),
    paysPlan: z.literal(true).optional().openapi({
      description:
        "In `GET /me`: you pay for the workspace's plan, as the billing service said, and may move it to another workspace (`POST …/plan-move`). Absent otherwise.",
    }),
    showActivity: z.boolean().optional().openapi({
      description:
        "In `GET /me`: whether you see what agents did under each reply (`PUT …/me/activity`), off by default. Absent elsewhere.",
    }),
    agentStyle: z.enum(AGENT_STYLES).nullable().optional().openapi({
      description:
        "In `GET /me`: how agents talk to you here (`PUT …/me/agent-style`, ADR 0147): `simple` or `technical`; null until you pick, and agents talk simply. Absent elsewhere.",
    }),
    chatPrefs: ChatPrefs.optional().openapi({
      description:
        "In `GET /me`: how conversations look to you here (`PUT …/me/chat`). Only what you chose: a key not here keeps the app's default. Absent elsewhere.",
    }),
    mode: z.enum(WORKSPACE_MODES).optional().openapi({
      description:
        "Who the workspace is for (ADR 0159): `team` or `personal`. It changes the apps' defaults and words, never what anyone may do. Changed with `PATCH …/settings`.",
    }),
    agentMail: z
      .object({
        domain: z.string(),
        suffix: z.string().nullable().openapi({
          description:
            "What a new agent's address ends with: `@acme.agents.example.com`, or the workspace's own domain while its agents are on it. Null until its first agent has one.",
        }),
        newAgents: z.boolean().openapi({ description: "Whether a new agent's email starts on." }),
        ownDomain: z.boolean().openapi({
          description: "The workspace may put its agents' addresses on a domain of its own (`…/email/domain`).",
        }),
      })
      .optional()
      .openapi({
        description: "In `GET /me`: its agents have their own email addresses (ADR 0333). Absent: they have none here.",
      }),
  })
  .openapi("Organization");

export const Member = z
  .object({
    userId: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.string().nullable(),
    avatarUrl: z.string().nullable().openapi({ description: "The photo uploaded here; wins over `image`." }),
    role: Role,
    roleIds: RoleIds,
    joinedAt: z.string(),
    outsideOf: OutsideOf,
    handle: z.string(),
    timezone: z.string(),
  })
  .openapi("Member");

export const Invitation = z
  .object({ id: z.uuid(), email: z.string(), role: Role, roleIds: RoleIds, expiresAt: z.string() })
  .openapi("Invitation");

/** Per million tokens, in US dollars, as people type prices. */
export const EndpointPrices = z
  .object({
    input: z.number().min(0).max(10_000),
    output: z.number().min(0).max(10_000),
    cacheRead: z.number().min(0).max(10_000).optional().openapi({ description: "Absent: the input price." }),
    cacheWrite: z.number().min(0).max(10_000).optional().openapi({ description: "Absent: the input price." }),
  })
  .openapi("EndpointPrices");

export const EndpointModel = z
  .object({
    id: z.string().min(1).max(200).openapi({ description: "The id the endpoint takes." }),
    label: z.string().max(120).optional(),
    prices: EndpointPrices.optional().openapi({
      description: "Absent: unpriced. Its calls are recorded with their tokens and cost 0, so no budget limits them.",
    }),
    check: z
      .enum(["ok", "no_tools", "failed"])
      .optional()
      .openapi({ description: "The last test call: it called a tool, answered without one, or failed." }),
    images: z.boolean().optional().openapi({
      description:
        "Tools' pictures go to it (\"Reads images\"). Absent: as the endpoint's model list says, and none when it says nothing.",
    }),
  })
  .openapi("EndpointModel");

export const EndpointStyle = z.enum(ENDPOINT_STYLES).openapi("EndpointStyle", {
  description: "The API the endpoint speaks: OpenAI's Chat Completions or Anthropic's Messages.",
});

export const EndpointCheck = z
  .object({
    model: z.string(),
    check: z.enum(["ok", "no_tools", "failed"]),
    error: z.string().optional().openapi({ description: "The server's words, when it failed." }),
  })
  .openapi("EndpointCheck");

export const Credential = z
  .object({
    id: z.uuid(),
    provider: ProviderId,
    label: z.string(),
    endpoint: z
      .object({ style: EndpointStyle, baseURL: z.string(), models: z.array(EndpointModel) })
      .optional()
      .openapi({ description: "A workspace's own endpoint (`custom`, ADR 0146): its address, API and models." }),
    keyHint: z.string().openapi({ description: "Last 4 characters of the key. The key itself is never returned." }),
    workspaceIdHint: z
      .string()
      .nullable()
      .optional()
      .openapi({ description: "Last characters of the workspace the key is scoped to, if set." }),
    isDefault: z
      .boolean()
      .optional()
      .openapi({ description: "The workspace's default key (agents without their own key, router, summaries)." }),
    usedBy: z
      .array(z.object({ id: z.uuid(), name: z.string() }))
      .optional()
      .openapi({ description: "The agents that think with it, in a list of keys: what removing it would change." }),
    check: z
      .enum(["ok", "unchecked"])
      .optional()
      .openapi({ description: "On a key just saved: `ok` a real call passed, `unchecked` the provider didn't say." }),
    reused: z.boolean().optional().openapi({
      description: "On a key just saved: the workspace already had it, so that key was updated, not copied.",
    }),
    copies: z
      .number()
      .int()
      .optional()
      .openapi({ description: "In a list of keys: how many other saved keys are this same key (`remove-copies`)." }),
    copyOf: z
      .uuid()
      .optional()
      .openapi({ description: "In a list of keys: the key this one is a copy of, the row to show for both." }),
    createdAt: z.string(),
    revokedAt: z.string().nullable(),
  })
  .openapi("Credential");

/**
 * Who can talk to an agent. `userIds` and `roleIds` for `people` (under `owner`: the ones a plan kept out); the owner
 * always can. A role lets in whoever holds it at the time; `everyone` isn't one to pick (that's `mode: everyone`).
 */
export const AgentAudience = z
  .object({
    mode: z.enum(["everyone", "people", "owner"]),
    userIds: z.array(z.string()).max(500),
    roleIds: z
      .array(z.uuid())
      .max(100)
      .optional()
      .openapi({ description: "Absent (older apps): a change keeps the roles already picked." }),
    consultable: z.boolean().optional().openapi({
      description:
        "Other agents may consult it for people outside this audience; it answers them, never those people. On by default; absent = keep. A plan answering only its owner (ADR 0059 §5) still keeps them out.",
    }),
  })
  .openapi("AgentAudience");

/** "Quem pode editar" (ADR 0085, addendum of 2026-11-17): who edits an agent besides its owner and who manages it. */
export const AgentEditors = z
  .object({
    userIds: z.array(z.string()).max(500),
    roleIds: z.array(z.uuid()).max(100),
  })
  .openapi("AgentEditors");

/** How much an agent asks before acting (ADR 0173). */
export const ApprovalsLevel = z.enum(["always", "risky", "never"]).openapi("ApprovalsLevel", {
  description:
    "`always`: every write to a connected app asks a person. `risky`: what is marked sensitive asks. `never` (where a new workspace starts): nothing asks, merge, deploy and rollback included; only the tools whose job is asking keep their card. A routine's run, and one a routine's reading feeds, ask for every write to a connected app at any level. Scopes, connector access and the budget bind at every level.",
});

/** An agent's autonomy brakes (ADR 0131): what it may start that nobody asked for directly, and whom it may call. */
export const AgentBrakes = z
  .object({
    costly: z.enum(["ask", "go"]).openapi({
      description:
        "Costly work nobody asked for directly (opening a PR, installing packages, a long job): `ask` proposes it to a person first, `go` does it.",
    }),
    go: z.array(z.enum(["pr", "install", "long"])).openapi({ description: "Kinds a person said always to." }),
    never: z.array(z.enum(["pr", "install", "long"])).openapi({ description: "Kinds a person said never to." }),
    maxUnrequested: z.number().int().min(1).max(20).openapi({ description: "Unrequested jobs it may run at once." }),
    maxPrsPerHour: z
      .number()
      .int()
      .min(0)
      .max(50)
      .openapi({ description: "PRs its unrequested work may open in an hour." }),
    callAgents: z.enum(["all", "some", "none"]).openapi({ description: "Which agents it may wake or hand work to." }),
    callAgentIds: z.array(z.uuid()).max(200).openapi({ description: "With `some`: those agents." }),
    project: z.string().max(80).openapi({
      description: "Its project (a repository, a product): agents of different projects don't call each other.",
    }),
    otherProjects: z.boolean().openapi({ description: "It may call agents of other projects too." }),
    callPeople: z.boolean().openapi({
      description:
        "It may ring a person, in a call, when something is urgent. Off: only calls people ask for. Where `GET /calls/available` says `agentCalls`.",
    }),
  })
  .openapi("AgentBrakes");

export const AgentAppearance = z
  .object({
    color: z.union([
      z.enum(["sky", "indigo", "violet", "rose", "amber", "green", "teal", "graphite"]),
      z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .openapi({ description: 'A custom color ("Personalizar"), stored lowercase.' }),
    ]),
    eyes: z.enum(["round", "dots", "wide", "happy", "sleepy"]),
    accessory: z.enum([
      "none",
      "hat",
      "cap",
      "headphones",
      "bow",
      "crown",
      "antenna",
      "headset",
      "beanie",
      "party",
      "flower",
      "scarf",
    ]),
  })
  .openapi("AgentAppearance");

export const PlanWindow = z.object({
  kind: z.enum(["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "monthly", "other"]),
  label: z.string().optional().openapi({ description: "`other`: the provider's name for it." }),
  usedPercent: z.number().openapi({ description: "0–100." }),
  resetsAt: z.string().optional(),
  at: z
    .string()
    .optional()
    .openapi({ description: "When this window was last read, where that is before the reading's `at`." }),
});

export const PlanUsage = z
  .object({
    windows: z.array(PlanWindow),
    limited: z.boolean().optional().openapi({ description: "The plan refused a request for its limit." }),
    source: z.enum(["turn", "probe"]),
    at: z.string().openapi({ description: "When the computer learned it." }),
    credits: z
      .object({
        left: z.boolean().openapi({ description: "A turn can use them once the plan's windows are full." }),
        unlimited: z.literal(true).optional(),
        balance: z.number().optional().openapi({ description: "How many are left; only for the account's owner." }),
        ended: z.literal(true).optional().openapi({ description: "They ran out with a window of the plan full." }),
      })
      .optional()
      .openapi({ description: "A ChatGPT plan's credits, where its computer reads them." }),
    creditsOn: z.literal(true).optional().openapi({
      description: "Its sign-in's owner turned on going on into the credits; absent: they are never spent.",
    }),
    models: z
      .record(
        z.string(),
        z.object({
          at: z.string(),
          until: z.string().optional(),
          region: z.literal(true).optional(),
          off: z.literal(true).optional(),
          inactive: z.literal(true).optional(),
        }),
      )
      .optional()
      .openapi({
        description:
          "Models at a limit of their own, by model id: until `until` (absent: unknown), `region`: the model needs a region the account doesn't allow, `off`: the plan refused it for the key (the model or the account switched off there), or `inactive`: the key's workspace has no active subscription.",
      }),
  })
  .openapi("PlanUsage", {
    description: "A plan's usage limits, as the CLI on the computer said them (no token is ever read).",
  });

/** An agent no longer in the team (archived or deleted, ADR 0082): what its messages and reports still show. */
export const FormerAgent = z
  .object({
    id: z.uuid(),
    name: z.string(),
    role: z.string(),
    appearance: AgentAppearance.nullable(),
    deleted: z.boolean().openapi({ description: "Deleted for good; false: archived (an admin may still delete it)." }),
    canManage: z.boolean().optional().openapi({
      description:
        "An archived one: whether the current person manages it (ADR 0085, addendum of 2026-11-17: `manage_agents` where it reaches), so brings it back or deletes it for good. Absent once deleted.",
    }),
  })
  .openapi("FormerAgent");

/** The steps of a new agent's setup checklist (ADR 0155 §2). */
export const SetupStep = z.enum(["ai", "apps", "where", "who", "how", "about", "team", "people"]).openapi("SetupStep", {
  description:
    "A new agent's steps (`ai`, `apps`, `where`, `who`, `how`), or the right hand's first run (`about`, `team`, `ai`, `apps`, `people`, ADR 0155 §6), where only `apps` and `people` are stored (skipped).",
});

export const AgentSetupChecklist = z
  .object({
    role: z.string().nullable().openapi({
      description: "The ready-made role it started from (`support`); null: from scratch or made elsewhere.",
    }),
    done: z.array(SetupStep).openapi({ description: "The steps a person confirmed (chose or skipped)." }),
    hello: z.string().optional().openapi({
      description: "How it introduced itself on its card, in its own voice (ADR 0164): its first message says it.",
    }),
    starter: z.string().optional().openapi({ description: "The personal starter it began as (ADR 0159 §3)." }),
    apps: z
      .record(z.string(), z.enum(["read", "write"]))
      .optional()
      .openapi({
        description: "The apps it was made to use (catalog connector ids) at their levels (ADR 0164).",
      }),
    closed: z.literal(true).optional().openapi({
      description: "Closed on its page: the page shows it no more, whatever is left; its chat keeps its own.",
    }),
    used: z.literal(true).optional().openapi({
      description: "It finished work once: in use, its checklist shows nowhere, to nobody.",
    }),
  })
  .openapi("AgentSetupChecklist");

export const Agent = z
  .object({
    id: z.uuid(),
    name: z.string(),
    handle: z.string(),
    previousHandles: z.array(z.string()).optional().openapi({
      description:
        "Handles it had before a rename that still reach it (mentions, tools), so an old message's @ shows it (in the agent list and after an edit).",
    }),
    role: z.string(),
    instructions: z.string(),
    model: z.string(),
    ownerUserId: z.string().nullable(),
    ownerRoleId: z.uuid().nullable().openapi({
      description: "A role that answers for it instead of a person (ADR 0085, addendum of 2026-11-21).",
    }),
    hasCredential: z.boolean(),
    monthlyBudgetUsd: z
      .number()
      .nullable()
      .optional()
      .openapi({ description: "Admins only: its own monthly budget; null = the workspace default." }),
    budgetUsedPercent: z
      .number()
      .optional()
      .openapi({ description: "This month's spend over its budget, in % (in the agent list)." }),
    createdAt: z.string(),
    audience: AgentAudience,
    audienceMode: z.enum(["everyone", "people", "owner"]),
    canTalk: z.boolean().openapi({ description: "Whether the current person can talk to it (mentions, DMs)." }),
    owns: z.boolean().openapi({
      description: "Whether the current person answers for it: its owner, or holding the role that owns it.",
    }),
    canManage: z.boolean().openapi({
      description:
        "Whether the current person manages it (ADR 0085, addendum of 2026-11-17): `manage_agents` where it reaches (owners and administrators every agent, anyone else the agents whose audience takes them and the ones with no owner). Everything about it, its apps, budget and owner included.",
    }),
    canEdit: z.boolean().openapi({
      description:
        "Whether the current person edits how it works: its instructions, role, skills and routines. Its owner, who manages it, and who its `editors` name.",
    }),
    canManageRoutines: z.boolean().openapi({
      description:
        "Whether the current person sets up its routines: who edits it, and `manage_routines` where it reaches.",
    }),
    editors: AgentEditors.openapi({
      description:
        '"Quem pode editar": who edits it besides its owner and who manages it. Empty for who doesn\'t see how it works.',
    }),
    seesDetails: z.boolean().openapi({
      description:
        "Whether the current person sees how it works: who edits it (`canEdit`) and whoever it answers. Without it `instructions` is empty and its tools, memory, usage and activity answer 403 `agent.details_hidden`.",
    }),
    factsOnly: z.boolean().optional().openapi({
      description:
        "A teammate's private agent seen through \"Editar agentes\" (ADR 0085, addendum of 2026-11-24): listed on Equipe with a lock, its page shows its facts and this month's usage, never how it works, and nothing to change. Absent (older servers): false.",
    }),
    listed: z.boolean().optional().openapi({
      description:
        "Whether the current person's lists and pickers name it: every agent with `view_all_agents` or `manage_agents`, but a private one (it answers only its owner) only for who sees how it works (`seesDetails`). False: it stays out of every list; its messages and its public card still show. Absent (older servers): true.",
    }),
    email: z
      .object({ address: z.string(), state: z.enum(AGENT_EMAIL_STATES) })
      .optional()
      .openapi({
        description:
          "Its own email address (ADR 0333), for whoever its lists name it to. `creating`: it doesn't receive yet. Absent: agents have no email here, or its address is still on the way.",
      }),
    appearance: AgentAppearance.nullable().openapi({ description: "Its look; null = the default." }),
    mediaReplies: z.boolean().openapi({
      description:
        "It may send a sticker or a GIF (ADR 0091): when someone asks for one, and after a light reply as often as the workspace's `agentMedia` allows.",
    }),
    approvalsLevel: ApprovalsLevel,
    approvalsLevelOwn: z.boolean().optional().openapi({
      description:
        "Whether `approvalsLevel` is the agent's own choice. False: it follows the workspace's (`approvalsLevel` in the workspace's settings) and changes with it.",
    }),
    builtin: z.enum(["right_hand"]).nullable().openapi({
      description:
        "A built-in agent the product ships (ADR 0137): `right_hand`, the team's right hand, one per workspace, never archived, deleted or exported. Null for the agents people make.",
    }),
    reportsToAgentId: z.uuid().nullable().optional().openapi({
      description:
        "Responde a (ADR 0148 addendum): the agent it reports to. It says where news goes by default and grants nothing; null = its owner, else its setor's lead.",
    }),
    voiceId: z.string().nullable().optional().openapi({
      description: "Its voice in calls (ADR 0298), an id of `GET /voices`; null: picked when it first joins a call.",
    }),
    callLook: z.enum(["calm", "natural", "expressive"]).optional().openapi({
      description: "How lively its face is in calls: how often it nods and glances.",
    }),
    callPace: CallPace.optional().openapi({ description: "How fast it speaks in calls." }),
    cameraScene: z.string().nullable().optional().openapi({
      description: "The room its camera shows in calls: the one in use (its default when nobody chose one).",
    }),
    shareOffice: z.boolean().optional().openapi({
      description:
        "In a call, it sits in one office with the other agents of the call's channel or its team whose rooms are offices too, and they see each other on camera.",
    }),
    brakes: AgentBrakes,
    setup: AgentSetupChecklist.nullable().openapi({
      description:
        "Its setup checklist at the top of its chat (ADR 0155 §2): the ready-made role it started from and the steps a person confirmed. Null for agents made before it (none shows).",
    }),
    brain: z
      .object({
        kind: z.enum(["model", "claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"]),
        model: z
          .string()
          .nullable()
          .openapi({ description: "A computer brain's model label (Sonnet); null = the agent's model." }),
        computer: z.string().optional().openapi({ description: "Its computer's name (admins and the agent's owner)." }),
        provider: z.string().optional().openapi({
          description: "A coding plan it thinks with through Claude Code (`zai`, `kimi`…): its maker's model.",
        }),
        account: z.string().optional().openapi({
          description:
            "On a plan: the account it thinks with (`Claude Team 2`; a computer's own sign-in by its plan, `Claude Max`).",
        }),
        usage: PlanUsage.optional().openapi({
          description: "On a plan: that account's limits as last reported (ADR 0063 §5); absent: not known yet.",
        }),
        speed: z.literal("fast").optional().openapi({
          description: "Set to `fast` where that applies to what it thinks with (ADR 0149); absent: standard speed.",
        }),
        maker: z.string().optional().openapi({
          description:
            "An API brain on Automático: the maker its models come from (its own key's, else the workspace's), whose logo shows beside it.",
        }),
        planOwnerOnly: z
          .object({
            ownerUserId: z.string().nullable(),
            canOpen: z.boolean(),
            accountId: z.uuid().optional(),
          })
          .optional()
          .openapi({
            description:
              "Its plan account's `reply` audience leaves the current person out, so it won't answer them: whose plan it is (null: nobody's), and whether they may open it to everyone (the plan's owner or an administrator; only then `accountId`, for `PUT …/ai-accounts/{id}/permissions`).",
          }),
      })
      .optional()
      .openapi({ description: "Who thinks for it (ADR 0032), to show next to its name." }),
  })
  .openapi("Agent");

export const Channel = z
  .object({
    id: z.uuid(),
    name: z.string(),
    topic: z.string(),
    visibility: z.enum(["public", "private"]),
    audienceRoleIds: z.array(z.uuid()).optional().openapi({
      description: "Private and limited to these roles (departments, ADR 0125); empty: public or invite only.",
    }),
    isMember: z.boolean(),
    seenAsAdmin: z.boolean().optional().openapi({
      description: "Listed only because you're an administrator (ADR 0151): off the sidebar until opened or joined.",
    }),
    createdByUserId: z
      .string()
      .nullable()
      .optional()
      .openapi({ description: "The channel's creator: may manage its members, like admins." }),
    createdAt: z.string(),
    groupId: z
      .uuid()
      .nullable()
      .optional()
      .openapi({ description: "Its sector (`agent-groups`, ADR 0240); null: under Canais, in none." }),
    position: z.number().int().optional().openapi({ description: "Order inside its sector, from 0." }),
    replyInThreads: z.boolean().optional().openapi({
      description:
        "Agents asked in its main timeline answer in the thread under that message, which then shows as one line (ADR 0214). Regular channels only.",
    }),
    leadAgentId: z.uuid().nullable().optional().openapi({
      description:
        "The agent responsible for the channel, one of its member agents; null or absent: none. Regular channels only.",
    }),
    voice: z.boolean().optional().openapi({
      description: "A voice channel (ADR 0298): its page is a call people and agents drop into.",
    }),
    unreadCount: z.number().int().optional().openapi({
      description:
        "Channel list only: messages since you last read it (since you joined, if never), not yours; a thread reply counts only in a thread you follow; an agent's sticker or GIF after its own reply never (ADR 0091). At most 100; 0 when you're not a member.",
    }),
    mentionCount: z.number().int().optional().openapi({
      description:
        "Channel list only: of `unreadCount`, the messages for you: they mention you, or reply in a thread you follow (counted even while muted).",
    }),
    lastReadAt: z.string().nullable().optional().openapi({
      description:
        "Channel list only: where the unread starts (when you last read it, or joined); null when not a member.",
    }),
    can: z.object({ post: z.boolean(), callAgents: z.boolean(), manage: z.boolean() }).optional().openapi({
      description:
        "Channel list only: what you may do here with its exceptions (ADR 0134): send messages, wake its agents, manage it.",
    }),
    muted: z.boolean().optional().openapi({
      description: "Channel list only: you muted it, so it never looks unread (`PUT`/`DELETE …/mute`).",
    }),
    agentIds: z.array(z.uuid()).optional().openapi({
      description:
        "Channel list only: its first agents, in the order they joined (at most 4); a personal workspace's group conversation shows them as its face (ADR 0159).",
    }),
    agentCount: z.number().int().optional().openapi({ description: "Channel list only: how many agents it has." }),
    personIds: z.array(z.string()).optional().openapi({
      description:
        "Channel list only: its first people other than you, in the order they joined (at most 4); the phone shows them after its agents as the channel's face (ADR 0159).",
    }),
    personCount: z
      .number()
      .int()
      .optional()
      .openapi({ description: "Channel list only: how many people it has besides you." }),
    lastMessage: z
      .object({
        id: z.uuid(),
        authorType: z.enum(["person", "agent", "app"]),
        authorId: z.string().nullable(),
        authorName: z.string().nullable().openapi({ description: "Null when the author was deleted." }),
        preview: z.string().openapi({ description: "Plain text, at most 140 characters." }),
        meta: PreviewMeta,
        mediaKind: MediaKind,
        createdAt: z.string(),
      })
      .nullable()
      .optional()
      .openapi({
        description:
          "Channel list only: the latest top-level message (an agent's sticker or GIF after its own reply is part of that reply, so the reply shows); null when empty or you're not a member.",
      }),
  })
  .openapi("Channel");

const MessageUsage = z
  .object({
    model: z.string(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    paidBy: z.object({ plan: z.string().nullable(), owner: z.string().nullable() }).optional().openapi({
      description:
        "Whose plan the run spent: its name (never an email) and its owner's; `plan` null: the workspace's own API key. Absent when unknown.",
    }),
  })
  .openapi("MessageUsage", { description: "Agent messages: model and tokens of the run that wrote it (no money)." });

export const AgentAction = z
  .object({
    id: z.uuid(),
    kind: z
      .enum(AGENT_ACTION_KINDS)
      .openapi({ description: "What the agent did; the app says it with `agentActions.{kind}` and `params`." }),
    agentId: z.uuid(),
    messageId: z.uuid().nullable(),
    requestedByUserId: z
      .string()
      .nullable()
      .openapi({ description: "The person the agent worked for: they, admins and the agent's owner may undo." }),
    target: z.object({
      type: z.enum([
        "issue",
        "memory",
        "routine",
        "channel",
        "wiki_page",
        "thread",
        "skill",
        "agent",
        "repository",
        "role",
        "person",
        "workspace",
      ]),
      id: z.string(),
      number: z.number().optional().openapi({ description: "Issues." }),
      title: z.string().optional().openapi({ description: "Issue, routine, page or thread title; channel name." }),
      slug: z.string().optional().openapi({ description: "Wiki pages." }),
    }),
    params: z
      .record(
        z.string(),
        z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.null(),
          z.array(z.string()),
          z.record(z.string(), z.unknown()),
        ]),
      )
      .openapi({
        description:
          "Values for the sentence (number, title, fields, status, text, agentName…); a routine's `rule` is an object the app words.",
      }),
    createdAt: z.string(),
    undoableUntil: z
      .string()
      .openapi({ description: "Desfazer (or Refazer once undone) works until then; each undo/redo moves it." }),
    undoneAt: z.string().nullable().openapi({ description: "Set while undone." }),
    undoneByUserId: z.string().nullable(),
    redoneAt: z.string().nullable(),
  })
  .openapi("AgentAction", { description: "A change an agent made, shown as a receipt with Undo (ADR 0037)." });

/** A long work's view (ADR 0121): its anchor's line, its card's block, the agent's status. */
export const WorkView = z
  .object({
    id: z.uuid(),
    agentId: z.uuid(),
    channelId: z.uuid(),
    title: z.string(),
    status: z.enum(["queued", "live", "done", "failed", "canceled"]),
    state: z
      .enum(["working", "waiting_approval", "waiting_input", "paused", "agents_paused", "waiting_computer", "queued"])
      .nullable()
      .openapi({
        description: "While live: what its run does now. `agents_paused`: an admin paused every agent (ADR 0340).",
      }),
    how: z.enum(["agent", "auto", "handed"]).openapi({
      description: "`handed`: another agent handed it over; it reports where the person asked.",
    }),
    anchorMessageId: z.uuid(),
    threadId: z.uuid().nullable().openapi({ description: "Where its updates are." }),
    homeThreadId: z.uuid().nullable().openapi({ description: "Where it was asked (its report goes there)." }),
    runId: z
      .uuid()
      .nullable()
      .openapi({ description: "Its current run: Parar stops it (`POST …/runs/{runId}/cancel`)." }),
    requestedByUserId: z.string().nullable(),
    startedAt: z.string(),
    finishedAt: z.string().nullable(),
    nextUpdateAt: z.string().nullable(),
    lastUpdate: z.object({ text: z.string(), at: z.string(), seq: z.number() }).nullable(),
    question: z
      .object({ text: z.string(), messageId: z.uuid().nullable(), requestedForUserId: z.string().nullable() })
      .nullable()
      .openapi({
        description: "Waiting on an answer: what its run asked, the message that holds the card, and who it is for.",
      }),
    approval: z
      .object({ askedOf: z.array(z.string()) })
      .nullable()
      .openapi({
        description:
          "Waiting on an approval: who it was asked of, as its inbox item went. Only they read it as their approval.",
      }),
    plan: z.array(z.object({ id: z.string(), text: z.string(), state: z.enum(["todo", "doing", "done"]) })),
    issue: z.object({ id: z.uuid(), number: z.number() }).nullable(),
    resultMessageId: z.uuid().nullable(),
    queuePosition: z.number().nullable(),
    pausedUntil: z.string().nullable(),
    canceledByUserId: z.string().nullable(),
    canceledByAgentId: z.string().nullable(),
    errorCode: z.string().nullable(),
    handedBy: z
      .object({ agentId: z.uuid(), consultationId: z.uuid() })
      .nullable()
      .openapi({ description: "Handed over by another agent: that agent and its hand-off." }),
    askerRunId: z
      .uuid()
      .nullable()
      .openapi({ description: "A handed work: the run that handed it; its line goes under that run's last message." }),
    planStep: z
      .object({ current: z.number(), total: z.number() })
      .nullable()
      .openapi({ description: "The first step of its plan not done, 1-based, never past the last." }),
    result: z
      .object({ text: z.string(), messageId: z.uuid() })
      .nullable()
      .openapi({ description: "Done: the first line of its report." }),
  })
  .openapi("WorkView");

const MessageBase = z.object({
  id: z.uuid(),
  channelId: z.uuid(),
  threadId: z.uuid().nullable(),
  author: z
    .object({ type: z.enum(["person", "agent", "app"]), id: z.string().nullable() })
    .openapi({ description: "`app`: an integration app (ADR 0251); its name, color and sender are in `meta.app`." }),
  body: z.string(),
  mentionedAgentIds: z.array(z.uuid()),
  mentionedUserIds: z.array(z.string()).openapi({ description: "People mentioned by handle who are in the channel." }),
  agentRunId: z.uuid().nullable(),
  clientId: z.string().nullable().openapi({ description: "Echo of the sender's `clientId`." }),
  liveRef: LiveRef.optional().openapi({
    description: "`meta.liveRef`: the live file the message is about and what was selected in it (ADR 0199).",
  }),
  receipts: z
    .object({
      seenBy: z.array(z.uuid()),
      pickedBy: z.array(z.uuid()),
      handled: z.array(
        z.object({
          agentId: z.uuid(),
          runId: z.uuid(),
          status: z.enum(["queued", "running", "waiting_approval", "waiting_input", "done", "failed", "canceled"]),
          reason: z
            .literal("no_ai")
            .optional()
            .openapi({ description: "It couldn't answer: the agent has no AI connected." }),
          outage: z.literal(true).optional().openapi({
            description:
              "`waiting_input` because its AI isn't answering (its provider down, or its computer refusing while online): it retries by itself.",
          }),
          computer: z.enum(["queued", "away", "line", "offline", "reconnecting"]).optional().openapi({
            description:
              "`waiting_input` for its computer: in line for room (`queued`) or for it to come back (`away`); long work in the agent's line of work (`line`); for its computer's internet (`offline`, or `reconnecting` while our side reconnects it).",
          }),
          usage: z.enum(["plan", "budget"]).optional().openapi({
            description: "`waiting_input` on its plan's limit or its budget: it answers when that renews.",
          }),
          passed: z.literal(true).optional().openapi({
            description: "It ended without answering: passed and posted nothing, or canceled before it started.",
          }),
        }),
      ),
      blocked: z
        .array(z.uuid())
        .openapi({ description: "Agents it mentions that won't answer (they don't reply to this person)." }),
      referenced: z
        .array(z.uuid())
        .optional()
        .openapi({ description: "Agents it only references as part of the request to another agent: no run." }),
      noAi: z
        .literal(true)
        .optional()
        .openapi({ description: "Routed to nobody: the organization had no AI connected." }),
      kept: z
        .literal(true)
        .optional()
        .openapi({ description: "With `noAi`: it came in on a billing hold, to be answered after the plan." }),
      platformCap: z.literal(true).optional().openapi({
        description: "Routed to nobody: the workspace used up its platform AI for the month; @mentions still answer.",
      }),
      decidedBy: z
        .union([
          z.object({ step: z.literal("jev") }),
          z.object({ step: z.literal("model"), model: z.string(), provider: z.string() }),
          z.object({ step: z.literal("plan"), brand: z.enum(["claude", "chatgpt"]), ownerId: z.string() }),
          z.object({
            step: z.literal("rule"),
            rule: z.enum(["reply", "only_agent", "follow_up", "default", "alone"]),
          }),
        ])
        .optional()
        .openapi({
          description:
            "Who picked the agents for a message nobody mentioned (ADR 0074): Jev, a small model, the author's own plan (`ownerId`), or a rule. Absent before the chain.",
        }),
      reason: z
        .literal("mention_needed")
        .optional()
        .openapi({ description: "No step could read it and no rule fit: only a mention reaches an agent." }),
    })
    .optional()
    .openapi({ description: "People's messages: agents that saw it, picked it up, and how their runs ended." }),
  meta: z.record(z.string(), z.unknown()).openapi({
    description:
      'Attachments, e.g. `{ approvalId }` on an approval card (see /approvals). `media` (ADR 0091): a GIF `{ kind: "gif", provider, id, title, width, height }` (load it with `GET …/gifs/{id}/media`) or a sticker `{ kind: "sticker", agentId, mood }`, and the body may be empty then. `mediaAfter`: on the sticker or GIF an agent added after its own reply, that reply\'s id.',
  }),
  usage: MessageUsage.optional(),
  reactions: z
    .array(
      z.object({
        reaction: z.string(),
        count: z.number(),
        userIds: z.array(z.string()),
        agentIds: z.array(z.string()),
      }),
    )
    .optional()
    .openapi({
      description:
        "In lists: reactions (`+1`/`-1` or an emoji) and who reacted (people in `userIds`, agents in `agentIds`); live via `message.reactions`.",
    }),
  memories: z
    .array(
      z.object({
        id: z.uuid(),
        agentId: z.uuid(),
        kind: z.enum(["fact", "preference", "decision", "note", "lesson"]),
        text: z.string(),
        createdAt: z.string(),
      }),
    )
    .optional()
    .openapi({
      description:
        "People's messages: what agents saved to memory from them (the memory mark); live via `message.memories`.",
    }),
  pinned: z.boolean().optional().openapi({
    description:
      "In lists: true when pinned in its channel (absent: not pinned); live via `message.pinned`/`message.unpinned`.",
  }),
  actions: z.array(AgentAction).optional().openapi({
    description:
      "Agents' messages in lists: the changes made with this reply, as receipts with Undo; live via `message.actions`.",
  }),
  longWork: WorkView.optional().openapi({
    description: "A long work's anchor (`meta.longWork`, ADR 0121): its line; live via `agent.work`.",
  }),
  handedWorks: z.array(WorkView).optional().openapi({
    description: "On a run's last message here: the works it handed over to other agents, each with its line.",
  }),
  createdAt: z.string(),
  editedAt: z.string().nullable().openapi({
    description:
      "When its words last changed: its writer edited it (`GET …/messages/{id}/versions`), or a routine's post of the day was added to (`meta.routineAdds` says where each addition starts). Null: as it was posted.",
  }),
  deleted: z.literal(true).optional().openapi({
    description:
      "It was deleted and its thread goes on: it holds its place with no words (`body` only says so, in English) and nothing it carried.",
  }),
});

export const Message = MessageBase.extend({
  notices: z
    .array(
      z.object({
        agentId: z.uuid(),
        text: z.string(),
        code: z.string().optional().openapi({
          description:
            "`audience.only` / `audience.nobody` (whom it answers), `audience.no_talk` (the person's roles lack `talk_to_agents`), `audience.plan_owner_only` (its plan answers only its owner), `channel.agents_denied`: translate with `params`.",
        }),
        params: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional()
    .openapi({
      description:
        "Only in the sender's POST response: agents addressed that won't answer this person (who can talk to the agent), with the text to show them.",
    }),
  replies: z
    .object({ count: z.number(), lastAt: z.string().nullable(), latest: z.array(MessageBase) })
    .optional()
    .openapi({ description: "With `include=replies`: the thread's size, last activity and last three replies." }),
}).openapi("Message");

export const Usage = z
  .object({
    agentId: z.uuid(),
    handle: z.string(),
    calls: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    costUsd: z.number(),
  })
  .openapi("AgentUsage");

export const PlanModelOut = z
  .object({
    id: z.string(),
    label: z.string(),
    contextWindow: z.number().int().optional(),
    maxOutputTokens: z.number().int().optional(),
    efforts: z.array(z.enum(BRAIN_EFFORTS)).optional(),
    alias: z.enum(["opus", "sonnet", "haiku"]).optional(),
    tag: z.enum(["cheap", "fast", "smart"]).optional(),
    needs: z.enum(["globalRegion", "paidTraining", "freeTraining"]).optional(),
    free: z.literal(true).optional(),
    maker: z.string().optional(),
  })
  .openapi("PlanModel");

export const Model = z
  .object({
    id: z.string(),
    label: z.string(),
    provider: z.string(),
    contextWindow: z.number().int().openapi({ description: "Its context window in tokens." }),
    efforts: z.array(z.enum(BRAIN_EFFORTS)).optional().openapi({
      description: "Efforts the workspace endpoint lists, lowest first. An empty list means it takes no effort.",
    }),
    inputUsdPerMTok: z.number(),
    outputUsdPerMTok: z.number(),
    pick: z.boolean().optional().openapi({
      description: "In OpenRouter's long list (ADR 0087): a good pick, shown first. Absent: a catalog model.",
    }),
    tier: ModelTier.optional().openapi({
      description: "The size Automático uses it for on its provider's key, by default.",
    }),
    endpoint: z
      .object({ credentialId: z.uuid(), name: z.string() })
      .optional()
      .openapi({ description: "A workspace endpoint's model (ADR 0146): whose credential, under what name." }),
    unpriced: z
      .boolean()
      .optional()
      .openapi({ description: "No prices known: its calls cost 0, so a budget can't count money for it." }),
    estimated: z.boolean().optional().openapi({
      description:
        "Listed by the workspace's own key before the catalog has its prices: priced at its family's dearest known rates (else its provider's), so budgets err high. Runs only on that key; Automático never picks it.",
    }),
    listedBy: z.array(z.string()).optional().openapi({
      description:
        "With `estimated`, on the list of every workspace: the ids of the keys that list it, so a workspace's picker offers it only where it has one.",
    }),
  })
  .openapi("Model");

/** ADR 0032: who thinks for an agent. */
export const BrainKind = z
  .enum(["model", "claude_code", "codex", "cursor", "opencode", "grok", "antigravity", "devin"])
  .openapi("BrainKind");

export const BrainUnavailable = z.enum([
  "no_computer",
  "exec_off",
  "runner_old",
  "tool_off",
  "not_installed",
  "not_reported",
  "system",
  "cant_start",
  "cli_outdated",
  "windows_sandbox",
]);

export const BrainOption = z
  .object({
    kind: BrainKind,
    available: z.boolean(),
    reason: BrainUnavailable.optional().openapi({ description: "Why it can't be chosen now (computer brains)." }),
    sandbox: z.enum(["partial"]).optional().openapi({
      description:
        "`partial`: Codex on a Windows computer without MXC, in Codex's own `unelevated` sandbox (writes held to the agent's folders, the internet only partly blocked).",
    }),
    models: z.array(
      z.object({
        value: z.string().openapi({ description: "What is stored and passed to the CLI (`opus`, `gpt-…`)." }),
        label: z.string(),
        modelId: z.string().optional().openapi({ description: "The model id behind an alias." }),
        recommended: z.boolean().optional(),
        contextWindow: z
          .number()
          .int()
          .optional()
          .openapi({ description: "Its context window in tokens: the context limits worth offering with it." }),
        inPlan: z
          .boolean()
          .optional()
          .openapi({ description: "Cursor: its CLI said the person's plan includes it (others cost API prices)." }),
        free: z.boolean().optional().openapi({
          description:
            "OpenCode: a model of OpenCode's free tier (no key, no cost). Devin: one its plan serves at no cost.",
        }),
        efforts: z
          .array(z.enum(["low", "medium", "high", "xhigh", "max"]))
          .optional()
          .openapi({
            description:
              "The effort levels its CLI lists for it: Devin (absent: every level), Codex (absent: up to high).",
          }),
        fast: z
          .boolean()
          .optional()
          .openapi({ description: "Devin: it has a faster variant, which the fast speed runs." }),
      }),
    ),
    defaultModel: z.string().nullable(),
    missing: z
      .object({
        modelId: z.string(),
        label: z.string(),
        why: z.enum(["app_old", "cli_old", "plan"]),
      })
      .optional()
      .openapi({
        description:
          "Antigravity: the newest Gemini isn't among its models because the computer's agentes.chat is too old to bring a CLI that runs it (`app_old`), its CLI predates it where the computer's setup installs it (`cli_old`), or no account there has a plan with it (`plan`).",
      }),
    outdated: z
      .object({ version: z.string(), min: z.string().optional(), command: z.string().optional() })
      .optional()
      .openapi({
        description:
          "With `cli_outdated`: the version its computer reported, the oldest one agentes.chat runs (absent: that version is blocked), and the command that updates it where its own updater is the way.",
      }),
  })
  .openapi("BrainOption");

export const BrainEffort = z.enum(BRAIN_EFFORTS).openapi("BrainEffort", {
  description: "How hard a computer brain thinks (Claude Code `--effort`; Codex maps `xhigh` and `max` to `high`).",
});

/** The effort setting: a level, or `auto` (picked per run with the model tier). */
export const BrainSpeed = z.enum(BRAIN_SPEEDS).openapi("BrainSpeed", {
  description:
    "How fast it answers in conversations; `fast` applies on a ChatGPT plan with a model that has Fast mode.",
});
export const BrainEffortSetting = z.enum([...BRAIN_EFFORTS, "auto"]).openapi("BrainEffortSetting", {
  description: "A `BrainEffort`, or `auto`: the judge picks low, medium or high for each run.",
});

/** The context limits an agent may choose (`CONTEXT_LIMITS`), in tokens. */
export const ContextLimit = z
  .literal(CONTEXT_LIMITS)
  .openapi("ContextLimit", { description: "The most context an agent reads, in tokens: 200000, 400000 or 1000000." });

export const CommandApproval = z.enum(["always", "low_risk_auto", "never"]).openapi({
  description:
    '"Pedir aprovação de comandos": always (every command off the allow list asks), low_risk_auto (the judge allows low-risk ones within what code allows) or never (everything but the deny list).',
});

export const AccountKind = z.enum(ACCOUNT_KINDS).openapi("AccountKind");

export const MachineAccount = z
  .object({
    id: z.uuid(),
    kind: AccountKind,
    label: z.string(),
    named: z.boolean().openapi({
      description:
        'Its owner gave it its name; false: the name is the automatic one ("Claude 2"), and the apps show the account by its email.',
    }),
    email: z.string().nullable().openapi({ description: "Only for its owner." }),
    plan: z
      .string()
      .nullable()
      .openapi({ description: "`pro`, `max`, `ultra`, `team`, `enterprise`… from what the CLI says." }),
    status: z.enum(["active", "signed_out"]),
    statusKnown: z.boolean().openapi({
      description:
        "False: the computer's last look at its sign-in said nothing for sure (runner protocol 50); `status` is the last known.",
    }),
    signedOut: z
      .object({
        at: z.string(),
        httpStatus: z.number().int().nullable(),
        said: z.string().nullable().openapi({ description: "The CLI's own words, tokens masked; only for its owner." }),
      })
      .nullable()
      .openapi({
        description:
          "Signed out by a refusal the computer saw: when and why. Null while signed in, or where the computer didn't say.",
      }),
    hold: z
      .object({
        at: z.string(),
        appealUrl: z
          .string()
          .nullable()
          .openapi({ description: "The provider's appeal link, when its CLI printed one." }),
      })
      .nullable()
      .openapi({
        description:
          "Its provider put it on hold or restricted it: no turn goes to it until someone tries it again or a turn on it answers. Null: not held.",
      }),
    ownerId: z.string().nullable().openapi({ description: "Whose account it is; null: nobody's." }),
    ownerName: z.string().nullable(),
    mine: z.boolean().openapi({ description: "The caller owns it: only they rename it or choose it for an agent." }),
    usedBy: z.array(z.string()).openapi({
      description: "Names of the agents that think with it (one at most, unless `shared`).",
    }),
    usedByIds: z.array(z.uuid()).openapi({ description: "Their ids, in the same order." }),
    usage: PlanUsage.nullable().openapi({ description: "Its plan's usage limits; null: not known yet." }),
    provider: z.string().nullable().openapi({
      description: "A key account's coding plan (`zai`, `kimi`, `minimax`, `opencode`); null: the CLI's own sign-in.",
    }),
    keyHint: z.string().nullable().openapi({ description: "The last 4 of a key account's key; only for its owner." }),
    shared: z.boolean().openapi({
      description:
        "It thinks for every agent its owner gives it on that computer, with no new sign-in (runner protocol 29); else for one.",
    }),
    providerOrgId: z.string().nullable().openapi({
      description:
        "Claude's organization it is signed in to (opaque, runner protocol 50); only for its owner. Logins of one email in two organizations are two accounts.",
    }),
    serves: z.enum(["everyone", "owner"]).openapi({
      description:
        'Who it thinks for (ADR 0059 §3), as older apps read it: `everyone` while its "Usar em agentes" is everyone, else `owner`. `permissions.use` in `GET …/ai-accounts`\'s `hub` says it all.',
    }),
    creditsOn: z.boolean().openapi({
      description:
        "A ChatGPT plan's agents go on into its credits once its windows are full, which OpenAI's Automatic Reload may charge to its owner's card. Off by default; only its owner turns it on (`PUT …/ai-accounts/{id}/credits`).",
    }),
    usable: z.boolean().optional().openapi({
      description:
        'In an agent\'s "Quem pensa" (`GET …/agents/{id}/brain`): it may think for that agent, the agent\'s owner being in its "Usar em agentes".',
    }),
    useOrder: z.number().int().nullable().openapi({
      description:
        "Its place in the order of use of its computer's accounts of its kind (ADR 0041 §6), 0 first; null: after the placed ones, oldest first. A run at its plan's limit goes on with its agent's owner's next account, then the others that serve everyone.",
    }),
    sameAs: z.uuid().openapi({
      description:
        "The id of the oldest login of the same account on its computer (one account may be signed in once per agent); its own id where it is the oldest or nothing tells it apart. Logins with the same `sameAs` are one account, whoever looks: the email and key's end that tell them apart stay its owner's.",
    }),
    movable: z.boolean().openapi({
      description:
        "A run at another account's limit may go on with it: Claude Code's or Codex's own sign-in (never a key), shared between agents and signed in (ADR 0041 §6). Only these have a place in the order of use.",
    }),
  })
  .openapi("MachineAccount", {
    description:
      "An account of a computer brain on a connected computer (ADR 0041, ADR 0059). Metadata only, never a sign-in.",
  });

export const AccountAudience = z
  .object({
    mode: z.enum(["owner", "admins", "roles", "people", "everyone"]),
    userIds: z.array(z.string()).openapi({ description: "With `people`." }),
    roleIds: z.array(z.uuid()).openapi({ description: "With `roles`." }),
  })
  .openapi("AccountAudience", {
    description:
      "Who besides its owner holds one of an AI account's permissions: nobody (`owner`), administrators, the holders of some roles, some people, or everyone.",
  });

export const AccountPermissions = z
  .object({
    manage: AccountAudience.openapi({ description: '"Gerenciar": rename it, remove it, choose `use`.' }),
    use: AccountAudience.openapi({
      description: '"Usar em agentes": whose agents (by the agent\'s owner) and whose right hand may think with it.',
    }),
    reply: AccountAudience.openapi({
      description:
        '"Atender todos": whom an agent on it answers besides the agent\'s own owner (`owner`: nobody else).',
    }),
  })
  .openapi("AccountPermissions");

export const AccountRights = z
  .object({
    canManage: z.boolean().openapi({ description: "Rename it, remove it and set `use`." }),
    canSetManage: z.boolean().openapi({ description: "Set `manage`: its owner." }),
    canUse: z.boolean().openapi({ description: "The viewer's agents and right hand may think with it." }),
    useReason: z.enum(["signed_out", "held", "owner_left", "owner_only", "not_allowed"]).optional(),
    canReplyAll: z.boolean().openapi({ description: "Set `reply`: its owner or an administrator." }),
  })
  .openapi("AccountRights", { description: "What the viewer may do with an AI account." });

/** A computer the caller may give an agent, with what it offers. */
export const BrainMachine = z
  .object({ machineId: z.uuid(), name: z.string(), online: z.boolean(), options: z.array(BrainOption) })
  .openapi("BrainMachine");

export const AgentBrain = z
  .object({
    agentId: z.uuid(),
    scope: z.enum(["mine", "workspace"]).optional().openapi({
      description:
        "The team's right hand only (ADR 0137 §11): `mine`, the caller's own AI for their DM with it (`brain` `model` = none, their DM thinks with the workspace's); `workspace`, the one every DM thinks with while its person has none.",
    }),
    workspaceAi: z
      .object({
        brain: BrainKind,
        ownerId: z.string().nullable(),
        servesYou: z.boolean(),
        key: z.object({ provider: z.string(), label: z.string() }).nullable().optional(),
      })
      .optional()
      .openapi({
        description:
          "The team's right hand: the workspace's AI, `model` for an API key (`key`, by its provider and name; null with none), else the plan's brain and owner; `servesYou`, it thinks for the caller (a key, a plan whose owner lets it serve everyone, or theirs).",
      }),
    brain: BrainKind,
    model: z.string().nullable().openapi({
      description:
        "As stored; null = the brain's default. Always null for the `model` brain: an agent on an API key or a workspace endpoint keeps its model in the agent's own `model` (`GET …/agents/{agentId}`).",
    }),
    effectiveModel: z.string().nullable().openapi({
      description:
        'What a computer brain runs with (`model` or its default). Null for the `model` brain, which is not "no model": read the agent\'s `model` and `credentialId`.',
    }),
    fallback: z.literal(false).openapi({
      deprecated: true,
      description: "Always false: the API never answers for a computer brain. Older phone builds still draw it.",
    }),
    extraUsage: z.boolean().openapi({
      description:
        "Read-only: it may go on past the plan's windows into what the plan's owner pays at its maker, extra usage or credits (ADR 0118), never on a plan lent to it. The right hand only on the viewer's own plan.",
    }),
    computer: z.object({ machineId: z.uuid(), name: z.string(), online: z.boolean() }).nullable(),
    options: z.array(BrainOption),
    machines: z.array(BrainMachine).openapi({
      description:
        "Every computer the caller may give the agent (admins: all; its owner: the ones they connected), with what each offers.",
    }),
    canEdit: z.boolean(),
    account: z
      .uuid()
      .nullable()
      .openapi({ description: "The account its computer brain runs with (ADR 0041); null = the computer's own." }),
    accountPinned: z.boolean().openapi({
      description:
        "\"Só esta conta\" (ADR 0041 §6): at its plan's limit it waits for `account` to reset. Off (the default): the run goes on with the next account of the order (`GET …/ai-accounts/order`), its owner's first, and the next run starts on `account` again.",
    }),
    effort: BrainEffortSetting.nullable().openapi({ description: "`auto` = per run; null = the CLI's default." }),
    speed: BrainSpeed,
    contextTokens: z.number().int().nullable().openapi({
      description: "Its saved token limit, including older values outside the current presets. Null uses the default.",
    }),
    accounts: z.array(MachineAccount).openapi({
      description:
        "The agent's owner's accounts on its computer, both kinds, and the one it thinks with (ADR 0059); every one there for `canUseOthersPlans`.",
    }),
    canManageAccounts: z.boolean().openapi({
      description:
        "The caller may add an account there for this agent: its owner or who manages it, on a computer where they add accounts.",
    }),
    accountsSupported: z.boolean().openapi({ description: "The computer's runner knows accounts (protocol 13)." }),
    onlyOwner: z.boolean().openapi({ description: '"Atende outras pessoas" off: nobody but its owner talks to it.' }),
    canUsePlans: z.boolean().openapi({
      description:
        "The caller owns the agent, so its plans are the caller's own: they sign one in for it. Admins choose among its owner's accounts and whom it answers too.",
    }),
    canUseOthersPlans: z.boolean().openapi({
      description:
        "Always true since plans serve the whole workspace (ADR 0059 §3): `accounts` lists every plan on its computer that serves everyone, whoever connected it, and the caller may give it any. Older apps read it.",
    }),
    ownSignIn: z.boolean().openapi({
      description: "The computer's own sign-in can think for it: the person who connected the computer owns the agent.",
    }),
    ownUsage: z
      .object({ claude_code: PlanUsage.optional(), codex: PlanUsage.optional() })
      .openapi({ description: "The computer's own sign-ins' usage limits, by brain (absent: not known)." }),
    autonomy: CommandApproval.openapi({
      description:
        'Its Autonomia: the autonomy its new missions start with ("Usar como padrão"), copied with its setup.',
    }),
    keys: z
      .array(z.object({ id: z.string(), provider: z.string() }))
      .optional()
      .openapi({
        description:
          "The workspace's live API keys, id and provider only: the providers its owner may move it onto (only admins list the keys).",
      }),
    keyId: z.string().nullable().optional().openapi({
      description:
        "On the API: the workspace's key its calls take now (its own, else its provider's), shown chosen in the picker; null with none or on a plan.",
    }),
    apiModel: z.string().nullable().optional().openapi({
      description:
        "On the API: the agent's stored model (`auto`, a catalog id, or `custom:<credentialId>:<model>`), shown chosen in the picker; null on a plan or for the right hand's personal view.",
    }),
  })
  .openapi("AgentBrain");

/** ADR 0094: one agent's "Quem pensa" as a value, to use on other agents. */
export const AgentSetup = z
  .object({
    brain: BrainKind,
    model: z.string().max(80).nullable().openapi({
      description:
        "The API brain: the agent's model (`auto` or a catalog id). A computer brain: its model as `PUT …/brain` takes it; null = the brain's default.",
    }),
    key: z.uuid().nullable().optional().openapi({
      description: "The API brain's key; null = the workspace's default; omitted = each agent keeps its own.",
    }),
    machineId: z.uuid().nullable().optional().openapi({ description: "A computer brain: the computer it thinks on." }),
    account: z
      .uuid()
      .nullable()
      .optional()
      .openapi({ description: "A computer brain: the account there; null = that computer's own sign-in." }),
    effort: BrainEffortSetting.nullable().optional(),
    speed: BrainSpeed.optional().openapi({ description: "Omitted = each agent keeps its own." }),
    contextTokens: ContextLimit.nullable().optional(),
    onlyOwner: z.boolean().optional().openapi({
      description:
        '"Atende outras pessoas" off, for the agents that move onto the plan (only the plan\'s owner turns it on).',
    }),
    autonomy: CommandApproval.optional().openapi({
      description:
        "Its Autonomia, set wherever the caller may set it by hand (an admin or the agent's owner), whatever the AI takes; omitted = each agent keeps its own.",
    }),
    noComputer: z.literal(true).optional().openapi({
      description: "With the API brain, an undo: the agent works on no computer again (`AgentSetupResult.before`).",
    }),
    accountOnly: z.literal(true).optional().openapi({
      description:
        "Only the account or the key changes: each agent keeps its model (where the new one runs it), effort, speed and context, and the setup's model is for the others.",
    }),
  })
  .openapi("AgentSetup");

/** An agent's AI as a setup that puts it back (`remember: false`), as stored: any effort or context it had. */
export const AgentSetupBefore = AgentSetup.extend({
  effort: z.string().nullable().optional(),
  contextTokens: z.number().nullable().optional(),
});

export const AgentSetupResult = z
  .object({
    agentId: z.uuid(),
    status: z.enum(["applied", "same", "skipped"]).openapi({
      description:
        "Its AI: `applied` (in a preview: would be); `same`: it already thinks this way; `skipped`: it takes none of the AI (`reason`), and may still take the Autonomia (`autonomy`).",
    }),
    autonomy: z.object({ from: CommandApproval, to: CommandApproval }).optional().openapi({
      description:
        "Its Autonomia changes (in a preview: would), whatever its AI does: wherever the caller may set it by hand, `skipped` agents too.",
    }),
    keeps: z.object({ account: z.string().nullable() }).optional().openapi({
      description: "It keeps the account it has (another person's plan): its name; null = its computer's own.",
    }),
    computer: z.object({ id: z.uuid(), name: z.string() }).optional().openapi({
      description: "It had no computer: it works on the account's from now on (in a preview: would).",
    }),
    reason: z
      .enum([
        "not_allowed",
        "admins_only",
        "account_owner",
        "account_single",
        "other_computer",
        "model_missing",
        "failed",
      ])
      .optional(),
    params: z.record(z.string(), z.string()).optional(),
    opensPlan: z.literal(true).optional().openapi({
      description:
        "It lets more people talk to it on its owner's plan, someone else's (in a preview: would): that owner gets an email, so the apps ask first.",
    }),
    before: AgentSetupBefore.optional().openapi({
      description:
        "Changed (not a preview): what it thought with before (its Autonomia when that changed), as a setup that puts it back (`remember: false`).",
    }),
    differs: z.literal(true).optional().openapi({
      description:
        "An undo (`remember: false`): it took the setup, yet doesn't think as it says in every part (an account of its own, whom it answers, its Autonomia).",
    }),
  })
  .openapi("AgentSetupResult");

export const NewAgentSetup = z
  .object({
    brain: BrainKind,
    model: z.string().nullable(),
    key: z.uuid().nullable(),
    contextTokens: ContextLimit.nullable(),
    computer: z.object({ machineId: z.uuid(), name: z.string() }).optional(),
    account: z
      .object({
        id: z.uuid(),
        label: z.string(),
        named: z.boolean().openapi({ description: "Its owner gave it its name; false: shown by its email." }),
        email: z.string().nullable().openapi({ description: "Only for its owner." }),
        plan: z.string().nullable(),
        provider: z.string().nullable(),
        mine: z.boolean(),
        free: z.boolean().openapi({
          description: "It can think for one more agent (made for all its owner's agents, or used by none).",
        }),
      })
      .nullable()
      .optional(),
    ownSignIn: z
      .boolean()
      .optional()
      .openapi({ description: "The computer's own sign-in thinks for the caller's agents (they connected it)." }),
    effort: BrainEffortSetting.nullable().optional(),
    autonomy: CommandApproval.nullable().openapi({
      description:
        "Its Autonomia; null = the default. `POST …/agents` takes it only from an admin or the new agent's owner.",
    }),
  })
  .openapi("NewAgentSetup", {
    description: "What a new agent starts thinking with (ADR 0094): the last setup saved or used on other agents.",
  });

export const MissionBrain = z
  .object({
    missionId: z.uuid(),
    brain: BrainKind.nullable().openapi({ description: "The override; null = from the executor." }),
    model: z.string().nullable(),
    effectiveBrain: BrainKind,
    effectiveModel: z.string().nullable(),
    options: z.array(BrainOption),
    canSetBrain: z.boolean().openapi({ description: "Before Start, the owner or someone who decides." }),
    canSetModel: z.boolean().openapi({ description: "While open, the owner or someone who decides." }),
  })
  .openapi("MissionBrain");
