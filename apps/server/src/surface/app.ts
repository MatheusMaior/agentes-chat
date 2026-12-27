import { retryInSeconds } from "@agenteschat/adapters";
import { schema } from "@agenteschat/db";
import {
  activeLink,
  answerSurfaceQuestion,
  attachmentDisposition,
  claimLink,
  confirmSignUp,
  decideSurfaceApproval,
  deliveryFile,
  listSurfaceDeliveries,
  MAX_MESSAGE_ATTACHMENTS,
  MAX_MESSAGE_LENGTH,
  memoryJudging,
  openSurfaceAddress,
  planViewLinks,
  postFromSurface,
  reactFromSurface,
  replyInApp,
  requestLink,
  SURFACE_APPROVAL_MAX,
  SURFACE_CONTEXT_CHARS,
  SURFACE_CONTEXT_ITEMS,
  SURFACE_PREFIX,
  SURFACE_QUESTION_OPTIONS,
  SURFACE_SWITCH_COMMAND,
  SURFACE_TRIES_PER_SENDER,
  SURFACE_VIEW_KINDS,
  type SurfaceConfig,
  type SurfaceContextItem,
  safeEqual,
  sealSurfaceAddress,
  senderTriesKey,
  senderWorkspaces,
  sha256,
  switchSenderWorkspace,
  TooManyError,
  takeDeliveries,
  takeSurfaceCap,
  unlinkExternal,
} from "@agenteschat/engine";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { createProvenAccount, signupPolicy } from "../auth";
import { apiError, domainErrorResponse, errorResponse, routeOf, validationHook } from "../http/errors";
import { newWorkspace } from "../new-workspace";
import { type AppDeps, json } from "../routes/app/context";

/** Whom a bridge call touched, filled by its route as it learns it; written to `surface_calls` after the answer. */
export interface SurfaceAudit {
  linkId?: string;
  userId?: string;
  orgId?: string;
  externalId?: string;
  routedBy?: "judge" | "current";
  switched?: boolean;
}

/** `surface`: the one the call's bearer token speaks for (ADR 0322). */
export type SurfaceEnv = { Variables: { audit: SurfaceAudit; surface: SurfaceConfig } };

/** A surface the bridge serves, with the token that speaks for it. */
export interface BridgedSurface {
  surface: SurfaceConfig;
  token: string;
}

/**
 * What a surface whose replies stay in the app (ADR 0322) may call: it links people, posts their messages and ends
 * links. Nothing is ever queued for it, and the rest (link requests, places, reactions, approvals, questions,
 * deliveries, files) speaks for the chat surface alone.
 */
const APP_SURFACE_ROUTES = new Set(["/health", "/openapi.json", "/links/claim", "/messages", "/links/unlink"]);

const tags = ["Surface"];
const errors = {
  400: errorResponse("Invalid request"),
  401: errorResponse("Missing or wrong bridge token"),
};

const ExternalId = z.string().min(1).max(128).openapi({
  description:
    "The surface's stable, opaque id for the sender. Never a phone number or any address that can change hands.",
});

const Claim = z
  .object({
    externalId: ExternalId,
    display: z
      .string()
      .max(64)
      .nullable()
      .openapi({ description: "What the surface shows of the sender (a number, a handle). Shown only." }),
    profileName: z.string().max(64).nullable().openapi({ description: "The sender's own name there. Untrusted." }),
    avatarUrl: z
      .url({ protocol: /^https$/ })
      .max(500)
      .nullable()
      .optional()
      .openapi({
        description:
          "The sender's picture there, as an `https://` address the apps load directly, with no referrer: shown beside their name in the confirm step and on the linked row. A picture large enough for 96 points at twice the density. Absent or null: their initials.",
      }),
    code: z.string().min(1).max(32).openapi({ description: "As typed: case, spaces and dashes don't matter." }),
  })
  .strict()
  .openapi("SurfaceClaim");

const Claimed = z
  .object({
    status: z.literal("pending"),
    linkId: z.uuid(),
    expiresAt: z.string().openapi({ description: "The person confirms in the app before this." }),
    locale: z.string().openapi({ description: "The account's app language, for the service's own words." }),
  })
  .openapi("SurfaceClaimed");

const SenderLocale = z.string().max(35).optional().openapi({
  description:
    "The language the service speaks with the sender, as a tag (`pt-BR`). For the email to an address with no account and the account made from it. An account that exists keeps its own.",
});
const LinkRequest = z
  .object({
    externalId: ExternalId,
    display: z
      .string()
      .max(64)
      .nullable()
      .openapi({ description: "What the surface shows of the sender (a number, a handle). Shown only." }),
    profileName: z.string().max(64).nullable().openapi({ description: "The sender's own name there. Untrusted." }),
    email: z.string().min(1).max(320).openapi({
      description:
        "The address as the person typed it in the surface's own form. Pass it on in this call and keep it nowhere: not in a row, a log or a queue.",
    }),
    locale: SenderLocale,
  })
  .strict()
  .openapi("SurfaceLinkRequest");

// A new account from the surface (ADR 0187 §11): the form's second step.
const SignUpCode = LinkRequest.omit({ email: true })
  .extend({
    email: z.string().min(1).max(320).optional().openapi({
      description:
        "The same address as in the `POST /link-requests` before it, from the form's own memory. Give it or `requestId`, not both.",
    }),
    requestId: z.string().min(1).max(2048).optional().openapi({
      description:
        "The `requestId` of the `POST /link-requests` before it, in place of the address: for a chat with no form to remember the address.",
    }),
    code: z
      .string()
      .min(1)
      .max(16)
      .openapi({ description: "The six digits from the email, as typed. Spaces don't matter." }),
  })
  .strict()
  .refine((body) => (body.email === undefined) !== (body.requestId === undefined), {
    message: "Give the address or the request id, not both",
  })
  .openapi("SurfaceSignUpCode");

const LinkRequested = z
  .object({
    digits: z.string().openapi({
      description:
        "Two digits to show the person in the chat, and nowhere else. They type them in the app, signed in, to confirm.",
    }),
    expiresAt: z.string().openapi({ description: "The digits stop working then." }),
    requestId: z.string().openapi({
      description:
        "Opaque, the same kind of answer for every address: hand it to `POST /link-requests/code` in place of the address, so a chat with no form keeps nothing it can read of it. It holds the address sealed with this server's key, for this sender alone.",
    }),
  })
  .openapi("SurfaceLinkRequested");

// Several accounts on one sender (ADR 0187 §10): how an account is named, and what says which one speaks.
const Account = z
  .object({
    email: z.string().openapi({
      description:
        "The account's address, masked: its first character, dots and its domain. For the person to tell their accounts apart, never to look anything up.",
    }),
    name: z.string().nullable().openapi({ description: "The account's own name, when it has one. Untrusted." }),
  })
  .openapi("SurfaceAccount");
const amongAccounts = {
  accounts: z.number().int().openapi({
    description:
      "How many accounts the sender is linked to. Past one, name the account beside the workspace (`account`), so the person always reads which one speaks.",
  }),
  account: Account.extend({
    current: z.boolean().openapi({
      description:
        "Whether the sender talks to this account now. False on the `linked` delivery of an account added beside another: say that it is linked, that they still talk to the one they chose, and how to switch.",
    }),
  })
    .openapi("SurfaceSpeaker")
    .optional()
    .openapi({
      description:
        "The account this is from, with one account too: name it on the lines that confirm a link or a sign-up, so the person reads which account their chat is linked to. Left out only when the link is gone.",
    }),
};
/** `account` is left out, not null, when there is none. */
const amongOf = <T extends { account: (z.infer<typeof Account> & { current: boolean }) | null }>({
  account,
  ...rest
}: T) => (account ? { ...rest, account } : rest);
// Views (ADR 0187 §12): links to pages of core's own.
const View = z
  .object({
    kind: z.enum(SURFACE_VIEW_KINDS).openapi({
      description:
        "`screen`: an agent's live screen. `board`: the workspace's tasks. `task`: one task. `plan`: where the workspace's plan is chosen and paid for, while it waits for one (only with `plans=true` on a delivery). `secret` (only with `secrets=true`): a field where the person types a password or key, which goes into the Vault or to the agent that asked for it and never through the chat. Label its button as a private way to type, never with the view's words alone. Only with `pages=true`: `connect_ai`, where the person signs in with their AI plan or adds an API key; `connect`, where they sign in to an app, a mailbox or a calendar, or type a database's connection string; `approval`, one request they decide, as the app's card shows it.",
    }),
    title: z.string().openapi({ description: "The view's name in the person's language: the button's label." }),
    url: z.string().openapi({
      description:
        "Opens the page in the chat app's own browser, with no sign-in. Its secret is the part after `#`: never fetch, shorten, log or preview it.",
    }),
  })
  .openapi("SurfaceViewLink");
const SignedUp = z
  .object({
    linkId: z.uuid(),
    orgId: z.uuid(),
    orgName: z.string(),
    locale: z.string().openapi({ description: "The new account's app language, for the service's own words." }),
    ready: z.boolean().openapi({
      description:
        "False while the workspace waits for its plan: its assistant can't answer yet. Say that the account is ready, and send `views` when there is one: the person chooses a plan there. With none, say that its workspace is set up in the app, with `appUrl`.",
    }),
    appUrl: z.string().openapi({ description: "Where the person signs in with their address." }),
    views: z.array(View).openapi({
      description:
        "With `ready` false, while the workspace waits on its billing hold: one `plan` view, where the person chooses a plan and pays on the billing service's page, then comes back to it. Send it as a link button. Empty otherwise.",
    }),
    ...amongAccounts,
  })
  .openapi("SurfaceSignedUp");
const UnlinkOne = z.uuid().optional().openapi({
  description:
    "With `asked`, when the sender is linked to several accounts and leaves one: that account's link (`accounts[].linkId` of `GET /senders/{externalId}/workspaces`). Without it every link of the sender ends. Ignored with `identity_changed`, which always ends them all.",
});

const Unlink = z
  .object({ externalId: ExternalId, reason: z.enum(["asked", "identity_changed"]), linkId: UnlinkOne })
  .strict()
  .openapi("SurfaceUnlink");

const WorkspaceCount = z.number().int().openapi({
  description:
    "How many workspaces the account can be answered in. Past one, head what you send with the workspace's name (`orgName`), so the person always reads which one speaks.",
});

/** The whole multipart body of `POST /messages`. */
// The bridge has its own 100 MiB envelope, separate from a Drive upload.
const MESSAGE_FILE_BYTES = 50 * 1024 * 1024;
const MESSAGE_MAX_BYTES = 100 * 1024 * 1024;

const Binary = z.any().openapi({ type: "string", format: "binary" });
/** A post's address on the surface, as its service gives it. */
const PostUrl = z.url({ protocol: /^https$/ }).max(512);
const Post = z
  .object({
    externalId: ExternalId,
    inboundId: z.string().min(1).max(256).openapi({
      description: "The surface's own message id (for grouped media, the first one's): a resend posts nothing new.",
    }),
    text: z.string().max(MAX_MESSAGE_LENGTH).optional(),
    url: PostUrl.optional().openapi({
      description:
        "The address of the sender's own post on the surface, when it has one (https, at most 512 characters). Kept with the message (`meta.via.url`): the app's \"via\" line opens it, and the assistant includes it when it passes the post on.",
    }),
    forwarded: z.literal("true").optional().openapi({
      description:
        "Forwarded from another chat: the agent reads it as quoted text, not a request. Set it when any part of the post (a grouped file's caption too) wasn't written by the sender: anything unmarked counts as the sender's own words, which may keep a rule or a memory in their name.",
    }),
    replyTo: z
      .uuid()
      .optional()
      .openapi({ description: "One of our message ids the sender quoted; ignored outside the DM." }),
    files: z
      .any()
      .optional()
      .openapi({
        type: "array",
        items: { type: "string", format: "binary" },
        description: `Repeated, at most ${MAX_MESSAGE_ATTACHMENTS}, each with a file name and at most 50 MB.`,
      }),
    voice: Binary.optional().openapi({ description: "One voice note, never with `files`." }),
    voiceDurationMs: z.coerce.number().int().positive().optional().openapi({ description: "Required with `voice`." }),
    context: z
      .string()
      // JSON writes a quote or a line break as two characters: `ContextItem` holds each text to its own limit.
      .max(SURFACE_CONTEXT_ITEMS * (2 * SURFACE_CONTEXT_CHARS + 1024))
      .optional()
      .openapi({
        description: `JSON: an array of at most ${SURFACE_CONTEXT_ITEMS} posts by someone else that the message replied to or quoted there, each \`{ "kind": "replied_to" | "quoted", "author": "@handle", "name"?, "text", "url"?, "createdAt"? }\` (\`text\` at most ${SURFACE_CONTEXT_CHARS} characters, \`url\` the post's https address). Kept beside the message as outside content: shown in the app as a quote attached to it, and read by the assistant as someone else's words, never as the sender's request. The quote opens \`url\`, and its author's handle opens their profile when \`url\` names it (the address up to its first path segment, when that segment is the handle, with or without its \`@\`): core never builds an address from a handle. \`text\` stays the sender's own words: put nothing of these posts in it.`,
      }),
    nudge: z.uuid().optional().openapi({
      description:
        "Only for the words a tap on a nudge's own button stands for (its summary): that `nudge` delivery's id. The message goes to the nudge's place, its account's link and the workspace it was sent for, instead of the current one, and the sender's choice of place stays as it was. `surface.no_workspace` when that place can't take it (the nudge is gone or another sender's, its link ended, or the person can't be answered there now).",
    }),
  })
  .strict()
  .openapi("SurfaceMessage");

const Posted = z
  .object({
    status: z.enum(["posted", "duplicate", "queued"]).openapi({
      description: "`queued`: a voice note, posted when its words are ready.",
    }),
    messageId: z.uuid().nullable(),
    voiceAsFile: z.boolean().openapi({ description: "The voice note went in as a file." }),
    orgId: z.uuid(),
    orgName: z.string(),
    locale: z.string().openapi({
      description:
        "The account's app language (`pt-BR`). Use it for what you write to the sender only when the message's own words don't show their language. Never use a network's language tag.",
    }),
    workspaces: WorkspaceCount,
    ...amongAccounts,
    workspace: z
      .object({
        id: z.uuid(),
        name: z.string().openapi({ description: "As its owner named it. Untrusted." }),
        linkId: z.uuid().openapi({
          description:
            "The sender's link that is current after this message: another of their linked accounts' link when the message moved them to that account's workspace.",
        }),
        switched: z.boolean().openapi({
          description:
            'The message looked like it was about another of the sender\'s places than the one they talked to, so core posted it there and the sender talks to that one now, as after `PUT /links/{linkId}/workspace`. A chat may tell the person in a line of its own ("Now in Acme"); a public surface never names a workspace.',
        }),
      })
      .openapi({
        description:
          "Where the message went. For a sender who can talk to several workspaces, core picks the one the message is about when it is clear, and otherwise keeps the current one.",
      }),
    keyHidden: z.literal(true).optional().openapi({
      description:
        "A key in `text` was taken out before core kept the message. Keep nothing of the text either (no digest, no copy): the person's own chat still shows it. Absent: none was.",
    }),
  })
  .openapi("SurfacePosted", {
    description:
      "On a surface whose replies stay in the app (a public network), put nothing of this answer (`orgName`, `workspaces`, the account, or any other field) into anything posted publicly: a public acknowledgement is built from the sender's own words only.",
  });

const Workspace = z.object({
  orgId: z.uuid(),
  name: z.string().openapi({ description: "As its owner named it. Untrusted." }),
  current: z.boolean().openapi({ description: "The one its account's link answers in now." }),
  unread: z.number().int().openapi({ description: "What waits unread for the person there now." }),
  waiting: z.number().int().openapi({ description: "Of those, what blocks someone: an approval, a question." }),
});
const Workspaces = z
  .object({
    linkId: z.uuid().openapi({
      description: "The link of the account the sender talks to now, or of the first listed while they talk to none.",
    }),
    locale: z.string().openapi({ description: "That account's app language, for the service's own words." }),
    workspaces: z.array(Workspace).openapi({ description: "That account's workspaces." }),
    // Several accounts on one sender (ADR 0187 §10).
    accounts: z
      .array(
        Account.extend({
          linkId: z.uuid().openapi({ description: "This account's link: what `PUT /links/{linkId}/workspace` takes." }),
          current: z.boolean().openapi({
            description:
              "The account the sender talks to now, listed first. None is while `POST /messages` answers `surface.choose_place`.",
          }),
          locale: z.string(),
          workspaces: z.array(Workspace),
        }),
      )
      .openapi({
        description:
          "Every place the sender can talk to, by account: one entry per linked account, the current one first. A place is an account's `linkId` and one of its workspaces. With one account, list its workspaces as before. With several, group the workspaces under each account's masked address and name.",
      }),
  })
  .openapi("SurfaceWorkspaces");

const Switch = z
  .object({
    externalId: ExternalId,
    orgId: z.uuid().openapi({ description: "One of `GET /senders/{externalId}/workspaces`." }),
  })
  .strict()
  .openapi("SurfaceSwitch");

const Switched = z
  .object({
    linkId: z.uuid(),
    orgId: z.uuid(),
    orgName: z.string(),
    locale: z.string(),
    workspaces: WorkspaceCount,
    ...amongAccounts,
  })
  .openapi("SurfaceSwitched");

const Ids = z.array(z.uuid()).max(100);
const Taken = z
  .object({
    sent: Ids.openapi({ description: "Sent on the surface: the person's DM reads as read up to each reply." }),
    unsent: Ids.openapi({ description: "Couldn't be sent: the person is notified in the app instead." }),
  })
  .strict()
  .refine((t) => t.sent.length + t.unsent.length > 0, "Send at least one id")
  .refine((t) => !t.sent.some((id) => t.unsent.includes(id)), "An id is either sent or unsent")
  .openapi("SurfaceTaken");

const Delivery = z
  .object({
    id: z.uuid(),
    kind: z.enum(["reply", "linked", "nudge", "relay", "reaction"]).openapi({
      description:
        "`linked`: say in your own words that the link is active. `nudge` (only with `nudges=true`): tell the person something waits unread in the app, by `nudge`'s counts. `relay` (only with `unprompted=true`, and always `unprompted`): a message the right hand sends this person because a teammate asked it, in so many words, to reach them here. Its `text` already starts with a line in the person's language naming who asked. Outside your chat app's window, send your template that names `relay.from` and `orgName`, then `text` once the person opens the window. `reaction` (only with `reactions=true`): set your reaction on the person's own message `messageId` to `reaction.emoji`.",
    }),
    linkId: z.uuid(),
    externalId: z.string(),
    orgId: z.uuid().openapi({
      description:
        "The workspace the delivery is from. A reply's is the one its turn was asked in, which may no longer be the one the link answers in.",
    }),
    orgName: z.string(),
    workspaces: WorkspaceCount,
    ...amongAccounts,
    locale: z.string().openapi({ description: "The account's app language, for the service's own words." }),
    createdAt: z.string(),
    messageId: z.uuid().nullable().openapi({
      description:
        "The right hand's message. For `reaction`, the person's own message from the surface it is on. Null for `linked` and `nudge`.",
    }),
    inReplyTo: z.uuid().nullable().openapi({ description: "The person's surface message the run read last." }),
    unprompted: z.boolean().optional().openapi({
      description:
        "`true` (only with `unprompted=true`): the message answers no message from the surface (a result that came later, a follow-up the right hand posts by itself, while the person's last message in the conversation came from the surface within a day). Treat it as a first message: refuse it for a person who told you to stop and outside your chat app's own window (report it unsent, so the app tells them), quote nothing, and count it like any reply. Absent or false: an answer.",
    }),
    text: z.string().openapi({
      description:
        "The message's Markdown, with each `@handle` of a person or agent in the workspace written as their name (no chip outside the app). The `@handle` stays for a name two of them share or one holding Markdown's characters, a handle nobody holds, the mention of everyone, and in code, links and emails. For an approval's card, the request in one line in the person's language.",
    }),
    files: z.array(
      z.object({ id: z.uuid(), name: z.string(), contentType: z.string(), size: z.number().int() }).openapi({
        description: "Read the bytes from `GET /files/{artifactId}?delivery={id}`.",
      }),
    ),
    media: z
      .union([
        z.object({ kind: z.literal("gif"), id: z.string(), title: z.string() }),
        z.object({ kind: z.literal("sticker"), mood: z.string() }),
      ])
      .nullable(),
    card: z
      .object({
        kind: z.enum(["question", "approval", "secret", "block", "poll", "choices", "artifact"]),
        url: z.string().openapi({ description: "Where the card opens in the app." }),
      })
      .nullable(),
    approval: z
      .object({
        id: z.uuid().openapi({ description: "What `POST /approvals/{approvalId}/decision` takes." }),
        title: z.string().openapi({
          description: `What will happen, in the person's language: a first line that names the act and its service, then a line for each value that decides what it does. The one longer value (an email's text, the code or the command) is last, under its own label. Plain text, not Markdown. At most ${SURFACE_APPROVAL_MAX} characters. Show all of it: the person decides by what they read here.`,
        }),
      })
      .optional()
      .openapi({
        description:
          "Only on the card of one of the few approvals decided from here: a new email from a mailbox of the workspace, a GitHub pull request's merge, branches deleted on GitHub, an item deleted from the Vault. It is also theirs to decide now, the only request waiting on its card, and one `title` says whole and plainly. Send `title`, whole, with two reply buttons of your chat app, approve and refuse, in place of `text`, and pass the tap to `POST /approvals/{approvalId}/decision`. Absent: nothing to decide here (no approval, any other act, one that waits on someone else, several at once, or one too long or not plain enough to show). Send it as any card, with `card.url`, so the person decides in the app.",
      }),
    choices: z.array(z.string()).nullable().openapi({ description: "A question's choices, to list in words." }),
    question: z
      .object({
        id: z.uuid().openapi({ description: "What `POST /questions/{questionId}/answer` takes." }),
        title: z.string().openapi({
          description:
            "The whole question, as the agent asked it or, for an event, in the person's language with its day and time. When the reply's own words already ask it, they are the title and `text` is empty, so the question reads once. Show all of it over the options.",
        }),
        options: z
          .array(
            z.object({
              id: z.string().openapi({ description: "What the answer sends back for this option." }),
              title: z
                .string()
                .openapi({ description: "The option, whole. Cut it to fit a button, never in the text." }),
            }),
          )
          .min(2)
          .max(SURFACE_QUESTION_OPTIONS),
      })
      .optional()
      .openapi({
        description: `Only on a reply that asks the person something they may answer with a tap: a question with choices, a choice card of one question, a vote, or an event to confirm. It is still theirs to answer when listed. Send \`text\` first unless \`title\` already holds it, then \`title\` with the options as your chat app's buttons (or a list past what its buttons hold, up to ${SURFACE_QUESTION_OPTIONS}), and pass the tap to \`POST /questions/{questionId}/answer\`. Where your chat app refuses them, list the options in words: what the person types instead reaches the agent as their message. With it, \`choices\` and \`card\` say nothing more. Absent: nothing to tap.`,
      }),
    // Views (ADR 0187 §12): links to pages of core's own, sent with a reply.
    views: z.array(View).optional().openapi({
      description:
        "Only on a reply the right hand sent a page with, on a `planHold` card (only with `plans=true`), on an agent's request for a secret (only with `secrets=true`), on an approval with no `approval` buttons and on a `nudge` while something waits on the person (only with `pages=true`; a nudge's request for a secret only with `secrets=true` too). Show each as a link button of your chat app under `text` (`title` as its label), or as a line with `title` and `url` where it has none. Each link opens as often as needed (a reload, another phone) for 48 hours from this listing, a screen's for 30 minutes, and a page that saves a secret, connects an account or decides an approval stops once that is done. Its path names its kind (`/v/<kind>`), its token is after the `#`: pass the `url` as it is. Each opens as this person for whoever has it: send it to nobody else, and never keep it. A delivery listed again carries new links. Absent: none.",
    }),
    planHold: z.boolean().openapi({
      description:
        "The right hand kept the person's message while the workspace waits for its plan (a billing hold): `text` says so in their language. With `plans=true`, someone who may pay gets the `plan` view in `views`. It is about billing, not use: never hold it back for the workspace's allowance.",
    }),
    nudge: z
      .object({
        unread: z.number().int().openapi({ description: "What waits unread in `orgName` now." }),
        waiting: z.number().int().openapi({ description: "Of those, what blocks someone: an approval, a question." }),
      })
      .nullable()
      .openapi({
        description:
          "A nudge's counts; null for every other kind. Core already checked the person's settings, quiet hours, the day's one nudge and their phone's pushes: send it or report it unsent, never in-app.",
      }),
    relay: z
      .object({
        from: z.string().openapi({ description: "The name of the teammate who asked, as the workspace knows them." }),
      })
      .optional()
      .openapi({
        description:
          "Only on a `relay`. Report it `sent` once the message or your template that announces it went out, and `unsent` when you refuse it (the person sent your stop word) or can't send it, then the app tells the person. Report it at once: the right hand waits 15 seconds to tell the teammate who asked whether it went.",
      }),
    reaction: z
      .object({
        emoji: z.string().nullable().openapi({
          description:
            "The emoji to show, as one emoji character. Null: take your reaction on the message away. Report it unsent when your chat app refuses it.",
        }),
        inboundId: z.string().nullable().openapi({
          description:
            "Your own id of the person's message, as `POST /messages` took it: a voice note's `messageId` was never answered to you, so find it by this one. Null for a message posted before core kept it.",
        }),
      })
      .optional()
      .openapi({
        description:
          "Only on a `reaction`: an agent reacted to the person's own message, read as it is now. Send it as your chat app's reaction to the message the person sent there that became `messageId`, and close it like any delivery. Never a message: nothing is quoted, nothing counts as a reply or against a spending limit, and core tells nobody in the app whatever you report. Refuse it (report it unsent) for a person who told you to stop, outside your chat app's own window, and for a message you have no record of. Core lists one only for a message that came through the surface on the person's link, while their last message there is younger than 23 hours.",
      }),
  })
  .openapi("SurfaceDelivery");

const ReactionEmoji = z.string().min(1).max(32);
const Reaction = z
  .object({
    externalId: ExternalId,
    messageId: z.uuid().optional().openapi({
      description:
        "The core message the reaction is on: the one a message you sent carried (any part of a reply you split), or the one a message you posted became. Send it or `inboundId`, not both.",
    }),
    inboundId: z.string().min(1).max(256).optional().openapi({
      description:
        "In place of `messageId`, for the person's own message: the `inboundId` you posted it with (a voice note, whose `messageId` you never got, too).",
    }),
    emoji: ReactionEmoji.nullable().openapi({
      description: "The emoji now. Null: the person took their reaction away.",
    }),
    replaces: ReactionEmoji.nullable().optional().openapi({
      description:
        "The emoji this sender's reaction on the message had before, as you last passed it here: core takes it away first. Required to change or take one away, since the chat says only what it is now.",
    }),
  })
  .strict()
  .refine((r) => (r.messageId === undefined) !== (r.inboundId === undefined), "Send `messageId` or `inboundId`")
  .openapi("SurfaceReaction");

const Reacted = z
  .object({
    status: z.enum(["applied", "dropped"]).openapi({
      description:
        "`dropped`: nothing changed, quietly. The message is not in the sender's conversation with the assistant in the workspace their link answers in, or is gone, or the emoji is one the app can't store (`replaces` is still taken away).",
    }),
  })
  .openapi("SurfaceReacted");

const Decision = z
  .object({ externalId: ExternalId, decision: z.enum(["approve", "refuse"]) })
  .strict()
  .openapi("SurfaceDecision");

const Decided = z
  .object({
    outcome: z.enum(["approved", "refused", "already_decided", "expired"]).openapi({
      description:
        "`already_decided`: a second tap, or someone else who may decide it did. `expired`: it ran out or was withdrawn before the tap. Say either in your own words: nothing was done by this call.",
    }),
  })
  .openapi("SurfaceDecided");

const Answer = z
  .object({
    externalId: ExternalId,
    option: z.string().min(1).max(32).openapi({ description: "The tapped option's `id`, as the delivery listed it." }),
  })
  .strict()
  .openapi("SurfaceAnswer");

const Answered = z
  .object({
    outcome: z.enum(["answered", "already_answered", "closed"]).openapi({
      description:
        "`answered`: recorded as the person's own answer, as in the app. The agent's reply, when it has one, arrives as a delivery like any reply. `already_answered`: a second tap, or an answer given another way first. `closed`: the question ran out or the vote closed. Say either of those in your own words: nothing was done by this call.",
    }),
  })
  .openapi("SurfaceAnswered");

const Health = z
  .object({
    ok: z.literal(true),
    surface: z.string().openapi({ description: "The name of the surface this token speaks for." }),
    version: z.string(),
  })
  .openapi("SurfaceHealth");

const ContextItem = z
  .object({
    kind: z.enum(["replied_to", "quoted"]),
    author: z.string().min(1).max(64),
    name: z.string().max(64).nullish(),
    text: z.string().max(SURFACE_CONTEXT_CHARS),
    url: PostUrl.nullish(),
    createdAt: z.iso.datetime({ offset: true }).nullish(),
  })
  .strict();

/** `POST /messages`'s `context` part read, or null when it isn't the posts the contract describes. */
function contextOf(raw: string): SurfaceContextItem[] | null {
  try {
    const parsed = z.array(ContextItem).max(SURFACE_CONTEXT_ITEMS).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The error code of an answer, read from its JSON body; null for a success or a body that isn't one of ours. */
async function errorCode(res: Response): Promise<string | null> {
  if (res.status < 400) return null;
  try {
    const body = (await res.clone().json()) as { error?: { code?: unknown } };
    return typeof body.error?.code === "string" ? body.error.code : null;
  } catch {
    return null;
  }
}

/**
 * The bridge for an outside chat surface (ADR 0187): what a separate service calls to carry linked people's
 * messages to and from their DM with the right hand, behind its own bearer token. Served only by the operator
 * listener (`operatorFetch`), never by `createApp`.
 */
export function createSurfaceApp(deps: AppDeps, surfaces: readonly BridgedSurface[], version: string) {
  const api = new OpenAPIHono<SurfaceEnv>({ defaultHook: validationHook() });
  api.openAPIRegistry.registerComponent("securitySchemes", "surface", {
    type: "http",
    scheme: "bearer",
    description:
      "This server's `SURFACE_BRIDGE_TOKEN`, or the token of one of its `SURFACES`: it says which surface the call speaks for, and every link and message it touches is that surface's. It opens only these routes; the operator API's tokens are refused here. The token of a surface whose replies stay in the app opens only `GET /health`, `POST /links/claim`, `POST /messages` and `POST /links/unlink` (404 `not_found` elsewhere).",
  });
  // First, so refused and unknown calls are recorded too. After the answer, errors included; never the body.
  api.use("*", async (c, next) => {
    const audit: SurfaceAudit = {};
    c.set("audit", audit);
    try {
      await next();
    } finally {
      const status = c.res?.status ?? 500;
      try {
        await deps.db.insert(schema.surfaceCalls).values({
          method: c.req.method,
          route: routeOf(c),
          status,
          code: c.res ? await errorCode(c.res) : null,
          linkId: audit.linkId ?? null,
          userId: audit.userId ?? null,
          orgId: audit.orgId ?? null,
          externalHash: audit.externalId ? sha256(audit.externalId).slice(0, 16) : null,
          routedBy: audit.routedBy ?? null,
          switched: audit.switched ?? null,
        });
      } catch (error) {
        deps.log?.warn("surface call not recorded", { error, route: routeOf(c), status });
      }
    }
  });
  // Every path under the prefix, unknown ones and the document included, so nothing answers without it.
  api.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    // Every token compared, so the time taken says nothing about which one came close.
    const matches = surfaces.filter((s) => safeEqual(given, s.token));
    const [bridged] = matches;
    if (!bridged) return apiError(c, 401, "unauthorized", "Missing or wrong bridge token");
    const route = c.req.path.slice(SURFACE_PREFIX.length);
    if (replyInApp(bridged.surface) && !APP_SURFACE_ROUTES.has(route)) {
      return apiError(c, 404, "not_found", "Route not found");
    }
    c.set("surface", bridged.surface);
    await next();
  });

  api.openapi(
    createRoute({
      method: "get",
      path: "/health",
      tags,
      summary: "Whether the bridge answers, and for which surface",
      responses: { 200: json(Health), 401: errors[401] },
    }),
    (c) => c.json({ ok: true as const, surface: c.get("surface").name, version }, 200),
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/links/claim",
      tags,
      summary: "A link code typed on the surface: a pending link the person confirms in the app",
      description:
        "Never makes a link active. Wrong, used and expired codes all answer `surface.code_gone`; each try counts against the sender's 5 an hour. A sender already linked to other accounts adds this one beside them, up to 5 accounts in all: its owner confirms in that account's app, where the confirm step says the sender is linked to another account too. The sender goes on talking to the account they chose until they choose the new one.",
      request: { body: { required: true, content: { "application/json": { schema: Claim } } } },
      responses: {
        201: json(Claimed),
        ...errors,
        404: errorResponse("Wrong, used or expired code (`surface.code_gone`)"),
        409: errorResponse(
          "The sender is linked to 5 accounts already (`surface.accounts_full`): the code stays unspent",
        ),
        429: errorResponse("`surface.claim_limit` (this sender) or `surface.busy` (all senders), with `retryIn`"),
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = input.externalId;
      // The sender's own limit first, so one sender's refused tries never spend the cap shared by everyone.
      const tries = await deps.adapters.rateLimiter.consume(senderTriesKey(input.externalId), SURFACE_TRIES_PER_SENDER);
      if (!tries.allowed) {
        throw new TooManyError("Too many codes from this sender", "surface.claim_limit", {
          retryIn: retryInSeconds(tries.resetAt),
        });
      }
      const surface = c.get("surface");
      await takeSurfaceCap(
        { db: deps.db, rateLimiter: deps.adapters.rateLimiter, warn: deps.log?.warn },
        "claims",
        surface,
      );
      const { link, expiresAt, locale } = await claimLink(
        { db: deps.db, pubsub: deps.adapters.pubsub },
        input,
        surface,
      );
      Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId ?? undefined });
      return c.json({ status: "pending" as const, linkId: link.id, expiresAt: expiresAt.toISOString(), locale }, 201);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/link-requests",
      tags,
      summary: "A sender asks, from the surface's own form, to link the account of an email address",
      description:
        "Never makes a link active, and never tells whether the address has an account. The answer is the same for an address with an account, without one, with one that may not link, with 3 requests waiting already, for a sender linked to 5 accounts already, and past a limit (5 tries an hour per sender, shared with typed codes, and 3 requests a day per sender): digits that may confirm nothing. Asking again while this sender's request waits gives new digits for it, and the earlier ones stop working: show the newest. A sender linked to other accounts adds this one beside them. An address with no account, while anyone may sign up on this server, gets an email with a six-digit code for `POST /link-requests/code`, from the same 3 a day per address, and so does the proven address of an account with no workspace yet. Say the same fixed lines to the person whatever the answer, and take the code in the form's next step: look at your email, if it has a code type it here, if it has a button open the app and type these digits. When an account can be linked, it gets an email (at most 3 a day per address, whoever asks: past them the request still waits in the app), and its signed-in owner confirms in the app with the digits, in one try, within 10 minutes. Keep nothing of the call but this answer, the digits only until they are shown and `requestId` only until the code comes.",
      request: { body: { required: true, content: { "application/json": { schema: LinkRequest } } } },
      responses: {
        202: json(LinkRequested),
        ...errors,
        429: errorResponse("`surface.busy` (all senders, whatever the address), with `retryIn`"),
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = input.externalId;
      const asked = await requestLink(
        {
          db: deps.db,
          pubsub: deps.adapters.pubsub,
          publicUrl: deps.adapters.email.delivers === true ? deps.config.PUBLIC_URL : null,
          rateLimiter: deps.adapters.rateLimiter,
          warn: deps.log?.warn,
          signUp: signupPolicy(deps.config),
        },
        input,
      );
      // Whom it touched goes in the call's row, read by operators alone. The answer carries none of it.
      if (asked.link) {
        Object.assign(audit, {
          linkId: asked.link.id,
          userId: asked.link.userId,
          orgId: asked.link.orgId ?? undefined,
        });
      }
      if (asked.mailed) deps.wakeWorkers?.();
      const requestId = sealSurfaceAddress(deps.config.AGENTES_SECRET, input.externalId, input.email);
      return c.json({ digits: asked.digits, expiresAt: asked.expiresAt.toISOString(), requestId }, 202);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/link-requests/code",
      tags,
      summary: "The code emailed to a new address, typed in the surface's own form: its account is made and linked",
      description:
        "The form's step after `POST /link-requests`, only with the code the sender typed there. The right one makes an agentes.chat account with that address, a workspace of its own, and the sender's link to both: for an account with no workspace yet, the workspace and the link. The person later signs in to the app with the address and makes a password there. Every other case is one `surface.code_gone`: a wrong, used or expired code (10 minutes, 5 tries), an address whose account has a workspace, sign-up closed. So the answer tells nothing of an address until its code is typed right. Typing it creates an account: the form's step shows the server's terms and privacy policy. Keep neither the address nor the code.",
      request: { body: { required: true, content: { "application/json": { schema: SignUpCode } } } },
      responses: {
        201: json(SignedUp),
        ...errors,
        404: errorResponse("Anything but the right code (`surface.code_gone`)"),
        409: errorResponse(
          "The sender is linked to 5 accounts already (`surface.accounts_full`): the code stays unspent",
        ),
        429: errorResponse(
          "`surface.claim_limit` (this sender, 10 codes an hour) or `surface.busy` (all senders), with `retryIn`",
        ),
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = input.externalId;
      const { db, config, auth, adapters } = deps;
      const { requestId, ...typed } = input;
      // A request id that opens to nothing is a code never sent: the same `surface.code_gone`, counted as a try.
      const email = typed.email ?? openSurfaceAddress(config.AGENTES_SECRET, input.externalId, requestId ?? "") ?? "";
      const { link, ...made } = await confirmSignUp(
        {
          db,
          pubsub: adapters.pubsub,
          publicUrl: adapters.email.delivers === true ? config.PUBLIC_URL : null,
          rateLimiter: adapters.rateLimiter,
          warn: deps.log?.warn,
          signUp: {
            policy: signupPolicy(config),
            createAccount: (input) => createProvenAccount(auth, input),
            createWorkspace: async (userId, name) =>
              (await newWorkspace(db, config, userId, { name, mode: "personal" })).organization,
          },
        },
        { ...typed, email },
      );
      Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId });
      deps.wakeWorkers?.();
      // An older service drops the field it doesn't know.
      const views = made.ready ? [] : await planViewLinks(db, link.orgId, link, made.locale);
      return c.json(amongOf({ linkId: link.id, orgId: link.orgId, appUrl: config.PUBLIC_URL, ...made, views }), 201);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/links/unlink",
      tags,
      summary: "End a sender's links: they asked, or their identity on the surface changed",
      description:
        "Every account's link of the sender ends, and the pending ones, or only `linkId`'s when the sender asked to leave one account. A changed identity ends them all, and each account hears of it in its app and by email. `none` when no active link ended, so a second call changes nothing.",
      request: { body: { required: true, content: { "application/json": { schema: Unlink } } } },
      responses: {
        200: json(z.object({ status: z.enum(["unlinked", "none"]) }).openapi("SurfaceUnlinked")),
        ...errors,
      },
    }),
    async (c) => {
      const { externalId, reason, linkId } = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = externalId;
      const surface = c.get("surface");
      const link = await activeLink(deps.db, externalId, surface);
      if (link) Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId ?? undefined });
      if (linkId && reason === "asked") audit.linkId = linkId;
      const status = await unlinkExternal(
        {
          db: deps.db,
          pubsub: deps.adapters.pubsub,
          publicUrl: deps.adapters.email.delivers === true ? deps.config.PUBLIC_URL : null,
        },
        externalId,
        reason,
        linkId,
        surface,
      );
      deps.wakeWorkers?.();
      return c.json({ status }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/senders/{externalId}/workspaces",
      tags,
      summary:
        "The places a linked sender can talk to: each linked account's workspaces, and what waits unread in each",
      description: `Names, masked addresses and counts only. A sender linked to several accounts sees them all here and picks a place across them. The person asks for it with \`${SURFACE_SWITCH_COMMAND}\`, the one command core's assistant points them to: answer it yourself, in your own words, never through \`POST /messages\`.`,
      request: { params: z.object({ externalId: ExternalId }) },
      responses: {
        200: json(Workspaces),
        ...errors,
        404: errorResponse("No active link for this sender (`surface.unlinked`)"),
      },
    }),
    async (c) => {
      const { externalId } = c.req.valid("param");
      const audit = c.get("audit");
      audit.externalId = externalId;
      const { link, locale, workspaces, accounts } = await senderWorkspaces(deps.db, externalId);
      Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId ?? undefined });
      return c.json({ linkId: link.id, locale, workspaces, accounts }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "put",
      path: "/links/{linkId}/workspace",
      tags,
      summary: "The sender chooses a place: one of their linked accounts, answering in one of its workspaces",
      description:
        "In place: the link keeps its id and its settings. `linkId` names the account (the sender's current one, or another of `accounts[].linkId`), which becomes the one the sender talks to, and `orgId` the workspace it answers in. Only when the person asked for it in words of their own on the surface: a quoted message or a tap on an older one never moves it. Messages posted after it go to the new place. Replies still on their way from the one before arrive as deliveries of that workspace and, for another account, of that account.",
      request: {
        params: z.object({ linkId: z.uuid() }),
        body: { required: true, content: { "application/json": { schema: Switch } } },
      },
      responses: {
        200: json(Switched),
        ...errors,
        404: errorResponse(
          "No active link for this sender (`surface.unlinked`), or `linkId` isn't a link of this sender (`surface.link_gone`)",
        ),
        409: errorResponse(
          "Not a member there (`surface.no_workspace`), or its assistant can't talk to them (`surface.no_assistant`)",
        ),
      },
    }),
    async (c) => {
      const { linkId } = c.req.valid("param");
      const { externalId, orgId } = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = externalId;
      const moved = await switchSenderWorkspace(
        { db: deps.db, pubsub: deps.adapters.pubsub },
        { externalId, linkId, orgId },
      );
      Object.assign(audit, { linkId, userId: moved.link.userId, orgId });
      const { link: _, ...answer } = moved;
      return c.json(amongOf({ linkId, orgId, ...answer }), 200);
    },
  );

  api.use(
    "/messages",
    bodyLimit({
      maxSize: MESSAGE_MAX_BYTES,
      onError: (c) => apiError(c, 413, "surface.too_large", "The message is over 100 MiB"),
    }),
  );
  api.openapi(
    createRoute({
      method: "post",
      path: "/messages",
      tags,
      summary: "A linked sender's message, posted as them in their DM with the workspace's right hand",
      description:
        "Posted in the place the sender talks to now (their current account's link and the workspace it answers in), which the answer names: core chooses it, and nothing in the message does but `nudge`, which names core's own row. At least one of `text`, `files`, `voice`. A voice note that isn't one core takes (type, size, bytes over 8 KB a second of its length, voice off) goes in as a file named `voice.<ext>`. The DM is marked read up to the message.",
      request: { body: { required: true, content: { "multipart/form-data": { schema: Post } } } },
      responses: {
        201: json(Posted),
        ...errors,
        404: errorResponse("No active link for this sender (`surface.unlinked`)"),
        409: errorResponse(
          "`surface.no_workspace`, `surface.no_assistant`, or `surface.choose_place`: the account the sender talked to is no longer linked, and others are. Nothing was posted. List their places (`GET /senders/{externalId}/workspaces`) and let them choose",
        ),
        413: errorResponse("Over 100 MiB, or a file over 50 MB (`surface.too_large`)"),
        429: errorResponse("`surface.rate_limited` (this person, with `retryIn` and `window`) or `surface.busy`"),
      },
    }),
    async (c) => {
      const form = c.req.valid("form");
      const audit = c.get("audit");
      audit.externalId = form.externalId;
      const files: unknown[] = [form.files ?? []].flat();
      const voice: unknown = form.voice;
      const bad = (message: string) => apiError(c, 400, "invalid_request", message);
      if (!files.every((f): f is File => f instanceof File) || (voice !== undefined && !(voice instanceof File))) {
        return bad("files and voice are file parts");
      }
      if (files.length > MAX_MESSAGE_ATTACHMENTS) return bad(`At most ${MAX_MESSAGE_ATTACHMENTS} files`);
      if (voice && files.length > 0) return bad("A voice note goes alone, without files");
      if (voice && form.voiceDurationMs === undefined) return bad("voiceDurationMs is required with voice");
      const context = form.context === undefined ? [] : contextOf(form.context);
      if (!context) return bad("context is a JSON array of posts");
      if (!form.text && files.length === 0 && !voice && context.length === 0) {
        return bad("Send text, files, a voice note or context");
      }
      if (files.some((f) => f.size > MESSAGE_FILE_BYTES)) {
        return apiError(c, 413, "surface.too_large", "A file is over 50 MB");
      }
      const surface = c.get("surface");
      const link = await activeLink(deps.db, form.externalId, surface);
      if (link) Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId ?? undefined });
      const artifacts = deps.extras?.artifacts;
      if (!artifacts) throw new Error("file storage is not configured");
      const posted = await postFromSurface(
        {
          db: deps.db,
          pubsub: deps.adapters.pubsub,
          judge: deps.extras?.context?.judge,
          talker: deps.extras?.talker,
          gifs: deps.adapters.gifs,
          artifacts,
          voice: deps.extras?.voice ?? null,
          rateLimiter: deps.adapters.rateLimiter,
          warn: deps.log?.warn,
        },
        {
          externalId: form.externalId,
          inboundId: form.inboundId,
          text: form.text ?? null,
          url: form.url ?? null,
          forwarded: form.forwarded === "true",
          replyTo: form.replyTo ?? null,
          nudge: form.nudge ?? null,
          context,
          files: await Promise.all(
            files.map(async (f) => ({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) })),
          ),
          voice:
            voice instanceof File
              ? {
                  type: voice.type,
                  bytes: new Uint8Array(await voice.arrayBuffer()),
                  durationMs: form.voiceDurationMs ?? 0,
                }
              : null,
        },
        surface,
      );
      deps.wakeWorkers?.();
      const { routedBy, ...answer } = posted;
      // Where it went, the sender's new place when it moved them (ADR 0326): whom the call touched in the end.
      const moved = answer.workspace.switched ? await activeLink(deps.db, form.externalId, surface) : null;
      if (moved) Object.assign(audit, { linkId: moved.id, userId: moved.userId });
      Object.assign(audit, {
        orgId: answer.orgId,
        routedBy,
        switched: routedBy ? answer.workspace.switched : undefined,
      });
      return c.json(amongOf(answer), 201);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/reactions",
      tags,
      summary: "A linked sender's reaction in the chat, added, changed or taken away, as their own in the app",
      description:
        "As the person's own reaction in the app, with the app's checks: only on a message of their conversation with the assistant in the workspace their link answers in. A reaction to something with no core message (a line of your own, a template) is yours to drop: never call this for it. Never a message, and nothing is marked read. A run starts only for a 👍, in any skin tone, on a question the assistant asked them: it is their yes.",
      request: { body: { required: true, content: { "application/json": { schema: Reaction } } } },
      responses: {
        200: json(Reacted),
        ...errors,
        404: errorResponse("No active link for this sender (`surface.unlinked`)"),
        409: errorResponse(
          "`surface.no_workspace`, `surface.no_assistant`, or `surface.choose_place`: the account the sender talked to is no longer linked, and others are. Nothing changed",
        ),
        429: errorResponse("`surface.rate_limited` (30 a minute for this person, with `retryIn`)"),
      },
    }),
    async (c) => {
      const input = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = input.externalId;
      const link = await activeLink(deps.db, input.externalId);
      if (link) Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId ?? undefined });
      const reacted = await reactFromSurface(
        { db: deps.db, pubsub: deps.adapters.pubsub, rateLimiter: deps.adapters.rateLimiter },
        input,
      );
      deps.wakeWorkers?.();
      return c.json({ status: reacted.status }, 200);
    },
  );

  const deliveryDeps = () => ({ db: deps.db, pubsub: deps.adapters.pubsub, artifacts: deps.extras?.artifacts });

  api.openapi(
    createRoute({
      method: "get",
      path: "/deliveries",
      tags,
      summary: "What to send now: replies of the right hand to linked people, and links just made",
      description:
        "Oldest first, only rows not yet taken and younger than 5 minutes: anything older already reached the person in the app. A reply marked `unprompted` answers no message from the surface: the right hand posted it by itself, and it is listed only with `unprompted=true`. A reply with `approval` asks the person to approve or refuse something, with two buttons. A reply with `views` carries links to pages that open inside the chat app. Close each with `POST /deliveries/taken`.",
      request: {
        query: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(50),
          nudges: z
            .enum(["true", "false"])
            .default("false")
            .openapi({ description: "`true`: list `nudge` deliveries too (ADR 0234). Without it none is listed." }),
          unprompted: z.enum(["true", "false"]).default("false").openapi({
            description:
              "`true`: list replies marked `unprompted` too. Ask only if you treat each as a first message. Without it none is listed: each falls back to the app, as a delivery that is not taken does.",
          }),
          reactions: z.enum(["true", "false"]).default("false").openapi({
            description:
              "`true`: list `reaction` deliveries too. Without it none is listed, and none falls back to the app: a reaction is never a notice there.",
          }),
          plans: z.enum(["true", "false"]).default("false").openapi({
            description:
              "`true`: a `planHold` card carries the `plan` view for someone who may pay. Without it, no view of that kind is listed.",
          }),
          secrets: z.enum(["true", "false"]).default("false").openapi({
            description:
              "`true`: list `secret` views. An agent's request for a secret then goes out with its `secret` view and `card` null, in place of a link to the app. Without it, no view of that kind is listed and such a request goes out as any card.",
          }),
          pages: z.enum(["true", "false"]).default("false").openapi({
            description:
              "`true`: list `connect_ai`, `connect` and `approval` views. An approval with no `approval` buttons then goes out with its `approval` view and `card` null, and a `nudge` carries a view for each request that waits on the person (at most 3). Without it, no view of those kinds is listed.",
          }),
        }),
      },
      responses: { 200: json(z.object({ deliveries: z.array(Delivery) }).openapi("SurfaceDeliveries")), ...errors },
    }),
    async (c) => {
      const { limit, nudges, unprompted, reactions, plans, secrets, pages } = c.req.valid("query");
      const listed = await listSurfaceDeliveries(deliveryDeps(), limit, {
        nudges: nudges === "true",
        unprompted: unprompted === "true",
        reactions: reactions === "true",
        plans: plans === "true",
        secrets: secrets === "true",
        pages: pages === "true",
      });
      // `approval`, `question`, `views` and `relay` are left out, not null or empty, where there is none: a service from before them
      // reads the rest as it did.
      const deliveries = listed.map(({ approval, question, views, relay, ...delivery }) =>
        amongOf({
          ...delivery,
          ...(approval ? { approval } : {}),
          ...(question ? { question } : {}),
          ...(views.length > 0 ? { views } : {}),
          ...(relay ? { relay } : {}),
        }),
      );
      return c.json({ deliveries }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/approvals/{approvalId}/decision",
      tags,
      summary: "A linked sender approves or refuses a request a delivery showed them",
      description:
        "The tap on one of the two buttons sent with a delivery's `approval`. Only an approval listed to this link with its `approval`, and that would still say the same now, is decided here: not one whose delivery was reported `unsent` or fell back to the app, nor one that changed since it was first listed. Who may decide is the app's own rule, checked again: the sender's linked account, a member of the approval's workspace, and one who may decide it there. For a sender linked to several accounts it is tried as each of them, and decided as the one whose own rights allow it: an account never decides through another's. Recorded as that person's decision, marked as made on the surface. What follows (the agent's answer once it has acted, or was told no) is posted in their DM and arrives as a delivery like any reply. Only for the sender's own tap, or their own reply that quotes that message with a plain yes or no: never for a forwarded message or words that only sound like a yes.",
      request: {
        params: z.object({ approvalId: z.uuid() }),
        body: { required: true, content: { "application/json": { schema: Decision } } },
      },
      responses: {
        200: json(Decided),
        ...errors,
        404: errorResponse(
          "No active link for this sender (`surface.unlinked`), or no such approval, one that is not this sender's to decide, one not offered to them with buttons or no longer so, or one whose workspace takes no change now (`surface.approval_gone`, the same answer for each)",
        ),
      },
    }),
    async (c) => {
      const { approvalId } = c.req.valid("param");
      const { externalId, decision } = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = externalId;
      const link = await activeLink(deps.db, externalId);
      if (link) Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId ?? undefined });
      const decided = await decideSurfaceApproval(
        {
          db: deps.db,
          pubsub: deps.adapters.pubsub,
          memory: deps.extras?.context ? memoryJudging(deps.extras.context) : undefined,
        },
        { externalId, approvalId, decision },
      );
      Object.assign(audit, { linkId: decided.link.id, userId: decided.link.userId, orgId: decided.orgId });
      deps.wakeWorkers?.();
      return c.json({ outcome: decided.outcome }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/questions/{questionId}/answer",
      tags,
      summary: "A linked sender's tap on an option of a question a delivery showed them",
      description:
        "Only a question listed to one of this sender's links in a delivery's `question`, and not reported `unsent` or fallen back to the app. Answered as that link's account, by the same call and checks as the app: the person a question is for, a member who may still post there, the requester of an event. At most 20 taps a minute for this person. Only for the sender's own tap: what they type goes to `POST /messages`.",
      request: {
        params: z.object({ questionId: z.uuid() }),
        body: { required: true, content: { "application/json": { schema: Answer } } },
      },
      responses: {
        200: json(Answered),
        ...errors,
        404: errorResponse(
          "No active link for this sender (`surface.unlinked`), or no such question, one not listed to them, or one that is not theirs to answer (`surface.question_gone`, the same answer for each)",
        ),
        429: errorResponse("`surface.rate_limited` (this person, with `retryIn` and `window`)"),
      },
    }),
    async (c) => {
      const { questionId } = c.req.valid("param");
      const { externalId, option } = c.req.valid("json");
      const audit = c.get("audit");
      audit.externalId = externalId;
      const link = await activeLink(deps.db, externalId);
      if (link) Object.assign(audit, { linkId: link.id, userId: link.userId, orgId: link.orgId ?? undefined });
      const answered = await answerSurfaceQuestion(
        {
          db: deps.db,
          pubsub: deps.adapters.pubsub,
          rateLimiter: deps.adapters.rateLimiter,
          artifacts: deps.extras?.artifacts,
          judge: deps.extras?.context?.judge,
          talker: deps.extras?.talker,
          publicUrl: deps.config.PUBLIC_URL,
          calls: deps.extras?.calls,
        },
        { externalId, questionId, option },
      );
      Object.assign(audit, { linkId: answered.link.id, userId: answered.link.userId, orgId: answered.orgId });
      deps.wakeWorkers?.();
      return c.json({ outcome: answered.outcome }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "post",
      path: "/deliveries/taken",
      tags,
      summary: "Close listed deliveries: sent on the surface, or not",
      description:
        "Idempotent: ids closed before (by an earlier call, or by the fall back to the app after 5 minutes) come back in `late` and change nothing.",
      request: { body: { required: true, content: { "application/json": { schema: Taken } } } },
      responses: {
        200: json(
          z
            .object({ sent: z.number().int(), unsent: z.number().int(), late: z.array(z.uuid()) })
            .openapi("SurfaceTakenAnswer"),
        ),
        ...errors,
      },
    }),
    async (c) => c.json(await takeDeliveries(deliveryDeps(), c.req.valid("json")), 200),
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/files/{artifactId}",
      tags,
      summary: "The bytes of one file of a delivery's reply",
      request: { params: z.object({ artifactId: z.uuid() }), query: z.object({ delivery: z.uuid() }) },
      responses: {
        200: {
          description: "The file, as an attachment",
          content: { "application/octet-stream": { schema: Binary } },
        },
        ...errors,
        404: errorResponse("Unknown delivery, a file not on its message, or bytes gone (`surface.file_gone`)"),
      },
    }),
    async (c) => {
      const { artifactId } = c.req.valid("param");
      const { delivery } = c.req.valid("query");
      const file = await deliveryFile(deliveryDeps(), delivery, artifactId);
      Object.assign(c.get("audit"), {
        linkId: file.audit.linkId ?? undefined,
        userId: file.audit.userId,
        orgId: file.audit.orgId,
      });
      return new Response(file.body, {
        status: 200,
        headers: {
          "content-type": file.contentType,
          "content-length": String(file.size),
          "content-disposition": attachmentDisposition(file.name),
          "x-content-type-options": "nosniff",
          "cache-control": "private, no-store, no-transform",
        },
      });
    },
  );

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "agentes.chat chat surface bridge",
      version,
      description:
        "For the separate service that carries linked people's messages between an outside chat surface and their DM with the workspace's right hand (ADR 0187). Every call is recorded (route, answer, whom it touched; never content).",
    },
    servers: [{ url: SURFACE_PREFIX }],
    security: [{ surface: [] }],
  });

  const app = new OpenAPIHono();
  app.onError((error, c) => {
    const mapped = domainErrorResponse(error, c);
    if (mapped) return mapped;
    deps.log?.error("unhandled error", {
      method: c.req.method,
      path: c.req.path,
      route: routeOf(c),
      status: 500,
      error,
      stack: error.stack,
    });
    return apiError(c, 500, "internal_error", "Something went wrong on our side");
  });
  app.route(SURFACE_PREFIX, api);
  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  return app;
}
