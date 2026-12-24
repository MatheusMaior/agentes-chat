import { audioExtensionOf, type RateLimiter, retryInSeconds } from "@agenteschat/adapters";
import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import { looksLikeApiKey, withoutApiKeys } from "@agenteschat/providers/key-shapes";
import { type ArtifactDeps, createFileArtifact, deleteArtifact } from "../artifacts";
import { sha256 } from "../crypto";
import { markChannelRead, openPersonAgentDm } from "../dms";
import { ConflictError, NotFoundError, TooManyError, ValidationError } from "../errors";
import { surfaceWordsMeta } from "../message-origin";
import { fileIdsOf, MAX_MESSAGE_ATTACHMENTS, postPersonMessage, sentWithClientId } from "../messages";
import { getMembership } from "../organizations";
import { personLocale } from "../requester";
import { lodiFor } from "../right-hand-proactive";
import { acceptVoiceClip, type VoiceDeps } from "../voice";
import { type SurfaceConfig, surfaceOn } from "./config";
import {
  accountAmong,
  requireSenderLink,
  type SenderLink,
  type SurfaceSpeaker,
  senderLinks,
  surfaceWorkspaces,
  switchLinkWorkspace,
  takeSurfaceCap,
} from "./links";
import { SURFACE_CONTEXT_CHARS } from "./outside-posts";
import { routeSurfacePost } from "./place";

/**
 * A linked sender's message from the outside chat surface (ADR 0187), posted as that person in their DM with the
 * workspace's right hand, so its run starts as for any DM message.
 */

const { voiceClips, surfaceLinks, surfaceDeliveries } = schema;

/** A voice note's bytes may not outgrow its stated length by more than this: a bigger one is a file in disguise. */
export const VOICE_BYTES_PER_SECOND = 8192;
export const SURFACE_VOICE_MAX_BYTES = 16 * 1024 * 1024;

const PER_MINUTE = { limit: 20, windowMs: 60_000 };
const PER_DAY = { limit: 300, windowMs: 86_400_000 };

/** The surface's own message id as a `clientId`: a resend of the same message finds the one already posted. */
export const surfaceClientId = (surfaceId: string, inboundId: string) =>
  `s:${sha256(`${surfaceId}:${inboundId}`).slice(0, 40)}`;

/** Voice-note refusals that still let the recording through as a plain file. */
const VOICE_AS_FILE_CODES = new Set([
  "voice.unavailable",
  "voice.plan",
  "voice.too_large",
  "voice.bad_duration",
  "voice.limit",
  "voice.bad_type",
]);
export interface SurfacePost {
  externalId: string;
  inboundId: string;
  text?: string | null;
  /** The address of the sender's own post on the surface (https, checked by the route): kept as `meta.via.url`. */
  url?: string | null;
  /** Marked as forwarded from another chat: someone else's words, read as quoted text. */
  forwarded?: boolean;
  /** One of our message ids the sender quoted; dropped when it isn't in their DM. */
  replyTo?: string | null;
  files: { name: string; type: string; bytes: Uint8Array }[];
  voice?: { type: string; bytes: Uint8Array; durationMs: number } | null;
  /**
   * The nudge delivery whose summary button the person tapped: the message goes to that nudge's place, its link and
   * workspace, instead of the current one, and the sender's choice of place stays as it was.
   */
  nudge?: string | null;
  /** Someone else's posts the message replied to or quoted there (ADR 0322): kept beside it as outside content. */
  context?: SurfaceContextItem[];
}

/** One post a message from the surface replied to or quoted (ADR 0322). Every field is that post's, untrusted. */
export interface SurfaceContextItem {
  kind: "replied_to" | "quoted";
  /** How the surface names its author, as "@handle". */
  author: string;
  name?: string | null;
  text: string;
  url?: string | null;
  createdAt?: string | null;
  /** Set by core (`contextItem`): `text` is only the start of the post. */
  cut?: true;
}

/** At most this many posts beside a message, each cut to `SURFACE_CONTEXT_CHARS`. */
export const SURFACE_CONTEXT_ITEMS = 3;

export type SurfacePosted = {
  /** `queued`: a voice note, posted by its job when its words are ready. */
  status: "posted" | "duplicate" | "queued";
  messageId: string | null;
  voiceAsFile: boolean;
  orgId: string;
  orgName: string;
  locale: string;
  /** How many workspaces the account can be answered in: past one, the service names the workspace it speaks for. */
  workspaces: number;
  /** How many accounts the sender is linked to: past one, the service names the account too, by `account`. */
  accounts: number;
  account: SurfaceSpeaker | null;
  /**
   * Where the message went (ADR 0326): `switched` when it looked like it was about another of the sender's places than
   * the current one, which it now is.
   */
  workspace: { id: string; name: string; linkId: string; switched: boolean };
  /** For the bridge's audit, never sent: how the place was picked, when the sender has several. */
  routedBy?: "judge" | "current";
  /** A key pasted in the text was taken out before it was kept: the service keeps nothing of the text either. */
  keyHidden?: true;
};

/** What a pasted key is put as, in the message kept and in every copy of it. */
const HIDDEN_KEY = "•••";

export type SurfaceInboundDeps = Parameters<typeof postPersonMessage>[0] & {
  artifacts: ArtifactDeps;
  voice: VoiceDeps | null;
  rateLimiter: RateLimiter;
  warn?: (message: string, data: Record<string, unknown>) => void;
};

async function takeLimit(rateLimiter: RateLimiter, key: string, rule: typeof PER_MINUTE, window: "minute" | "day") {
  const taken = await rateLimiter.consume(key, rule);
  if (!taken.allowed) {
    throw new TooManyError("Too many messages from this person", "surface.rate_limited", {
      retryIn: retryInSeconds(taken.resetAt),
      window,
    });
  }
}

/** Order and answers: the bridge contract's `POST /messages`. */
export async function postFromSurface(
  deps: SurfaceInboundDeps,
  input: SurfacePost,
  surface: SurfaceConfig | null = surfaceOn(),
): Promise<SurfacePosted> {
  const { db } = deps;
  if (!surface) throw new NotFoundError("This sender is not linked", "surface.unlinked");
  // A key pasted in the chat is taken out here, before the message is kept, read by a model or shown in the app.
  const found = input.text ? looksLikeApiKey(input.text) : null;
  const text = found && input.text ? withoutApiKeys(input.text, HIDDEN_KEY) : (input.text ?? null);
  const place = input.nudge ? await nudgePlace(db, input.externalId, input.nudge, surface) : null;
  const current = place?.link ?? (await requireSenderLink(db, input.externalId, surface));
  const clientId = surfaceClientId(surface.id, input.inboundId);
  const outsideContext = (input.context ?? []).slice(0, SURFACE_CONTEXT_ITEMS).map(contextItem);
  let admitted = false;
  // The post's limits, taken once: before the workspace judgment when there is one, so a refused post costs none.
  // Keyed on the account the sender talks to now, wherever the message then goes.
  const admit = async () => {
    if (admitted) return;
    admitted = true;
    if (input.files.length > MAX_MESSAGE_ATTACHMENTS) {
      throw new ValidationError(`At most ${MAX_MESSAGE_ATTACHMENTS} files per message`, "message.too_many_attachments");
    }
    await takeLimit(deps.rateLimiter, `surface:post:${current.userId}`, PER_MINUTE, "minute");
    await takeLimit(deps.rateLimiter, `surface:post-day:${current.userId}`, PER_DAY, "day");
    await takeSurfaceCap({ db, rateLimiter: deps.rateLimiter, warn: deps.warn }, "posts", surface);
  };
  // The place is the sender's current link and its workspace, or the one of their places the message is about
  // (ADR 0326), never the service's choice: what a quote or a tap names can't move a message. A nudge's button is the
  // one exception, and its place is core's own row.
  const routed =
    !place && current.orgId
      ? await routeSurfacePost(
          { db, judge: deps.judge, admit },
          { current: { ...current, orgId: current.orgId }, surface, text, context: outsideContext, clientId },
        )
      : null;
  const link = routed?.link ?? current;
  const { userId } = link;
  const orgId = place ? place.orgId : (routed?.orgId ?? link.orgId);
  const membership = orgId ? await getMembership(db, userId, orgId) : null;
  if (!orgId || !membership) throw new ConflictError("The person is not in this workspace", "surface.no_workspace");
  let moved = false;
  const answer = async (status: SurfacePosted["status"], messageId: string | null, voiceAsFile = false) => ({
    status,
    messageId,
    voiceAsFile,
    orgId,
    orgName: membership.orgName,
    locale: await personLocale(db, userId),
    workspaces: (await surfaceWorkspaces(db, userId)).length,
    ...(await accountAmong(db, link)),
    // The sender's link that is current after this message: the routed one once the switch held.
    workspace: { id: orgId, name: membership.orgName, linkId: moved ? link.id : current.id, switched: moved },
    ...(routed ? { routedBy: routed.routedBy } : {}),
    ...(found ? { keyHidden: true as const } : {}),
  });

  const sent = await sentWithClientId(db, orgId, userId, clientId);
  if (sent) return answer("duplicate", sent.id);
  if (input.voice) {
    const [clip] = await db
      .select({ messageId: voiceClips.messageId, status: voiceClips.status })
      .from(voiceClips)
      .where(and(eq(voiceClips.orgId, orgId), eq(voiceClips.userId, userId), eq(voiceClips.clientId, clientId)));
    // A dropped clip was handled too: the right hand told the person, so a resend must not queue it again.
    if (clip) return answer(clip.messageId || clip.status === "dropped" ? "duplicate" : "queued", clip.messageId);
  }

  const lodi = await lodiFor(db, orgId, userId);
  if (!lodi)
    throw new ConflictError("The assistant of this workspace can't talk to this person", "surface.no_assistant");
  await admit();

  const dm = await openPersonAgentDm(db, orgId, userId, lodi.id);
  const actor = { type: "person" as const, userId };
  const attachments: string[] = [];
  for (const file of input.files) {
    const stored = await createFileArtifact(deps.artifacts, actor, orgId, {
      title: file.name,
      name: file.name,
      bytes: file.bytes,
      contentType: file.type,
      channelId: dm.id,
    });
    attachments.push(stored.id);
  }
  const via = {
    kind: "surface",
    surface: surface.id,
    linkId: link.id,
    // What the service knows the person's chat message by, for a reaction to it either way (§14): a voice note's core
    // message comes later, from its job, so the service never learns its id.
    inboundId: input.inboundId,
    ...(input.url ? { url: input.url } : {}),
    ...(input.forwarded ? { forwarded: true } : {}),
    // Why it landed here when the sender has several places (ADR 0326); never a word of the others.
    ...(routed
      ? {
          routedBy: routed.routedBy,
          ...(routed.probability === undefined ? {} : { routedP: Math.round(routed.probability * 100) / 100 }),
          ...(routed.switched ? { switched: true } : {}),
        }
      : {}),
  };
  // Files this call stored that no message will show: a refused post, or a resend that lost the race to the first.
  const discard = (keep: string[] = []) =>
    Promise.all(
      attachments
        .filter((id) => !keep.includes(id))
        .map((id) => deleteArtifact(deps.artifacts, userId, orgId, id).catch(() => null)),
    );
  // Once it is in: the sender moves to where it went, as `/workspaces` would move them, so what follows goes there too.
  const seen = async () => {
    await db.update(surfaceLinks).set({ lastSeenAt: new Date() }).where(eq(surfaceLinks.id, link.id));
    // The message is in either way: a place that changed since the pick (membership, assistant, link) only keeps the
    // sender where they were, and `switched` says so.
    if (routed?.switched) {
      await switchLinkWorkspace({ db, pubsub: deps.pubsub }, { externalId: input.externalId, surface }, link.id, orgId)
        .then(() => {
          moved = true;
        })
        .catch((error: unknown) => deps.warn?.("surface switch failed", { error }));
    }
  };

  let voiceAsFile = false;
  if (input.voice) {
    const { voice } = input;
    const fits =
      voice.bytes.length <= SURFACE_VOICE_MAX_BYTES &&
      voice.bytes.length <= VOICE_BYTES_PER_SECOND * Math.ceil(voice.durationMs / 1000);
    // No engine on the server: a voice message would reach the agent as a note it can't hear, so the file goes.
    if (fits && deps.voice && deps.voice.engines().length > 0) {
      try {
        await acceptVoiceClip(deps.voice, userId, orgId, dm.id, {
          audio: voice.bytes,
          contentType: voice.type,
          durationMs: voice.durationMs,
          peaks: [],
          clientId,
          text,
          attachments,
          replyTo: await replyInDm(db, orgId, dm.id, input.replyTo),
          via,
          keyHidden: found ? { name: found.name } : null,
        });
        await seen();
        return answer("queued", null);
      } catch (error) {
        if (!(error instanceof ValidationError && VOICE_AS_FILE_CODES.has(error.code))) {
          await discard();
          throw error;
        }
      }
    }
    const name = `voice.${audioExtensionOf(voice.type) ?? "audio"}`;
    const stored = await createFileArtifact(deps.artifacts, actor, orgId, {
      title: name,
      name,
      bytes: voice.bytes,
      contentType: voice.type,
      channelId: dm.id,
    });
    attachments.push(stored.id);
    voiceAsFile = true;
  }

  const message = await postPersonMessage(
    { db, pubsub: deps.pubsub, judge: deps.judge, talker: deps.talker, gifs: deps.gifs },
    userId,
    orgId,
    dm.id,
    {
      body: text ?? "",
      attachments,
      replyTo: await replyInDm(db, orgId, dm.id, input.replyTo),
      clientId,
      origin: "surface",
      meta: {
        via,
        ...surfaceWordsMeta(via),
        ...(found ? { keyHidden: { name: found.name } } : {}),
        ...(outsideContext.length ? { outsideContext } : {}),
      },
    },
  ).catch(async (error: unknown) => {
    await discard();
    throw error;
  });
  await discard(fileIdsOf(message.meta));
  await markChannelRead(db, userId, orgId, dm.id, new Date(message.createdAt), deps.pubsub);
  await seen();
  return answer("posted", message.id, voiceAsFile);
}

/**
 * The place a nudge spoke for: its link, still one of the sender's that carries something, and the workspace it was
 * sent for. `surface.no_workspace` when the nudge is gone, isn't this sender's, or its link ended.
 */
async function nudgePlace(
  db: Database,
  externalId: string,
  deliveryId: string,
  surface: SurfaceConfig,
): Promise<{ link: SenderLink; orgId: string }> {
  const links = await senderLinks(db, externalId, surface);
  if (links.length === 0) throw new NotFoundError("This sender is not linked", "surface.unlinked");
  const [nudge] = await db
    .select({ linkId: surfaceDeliveries.linkId, orgId: surfaceDeliveries.orgId })
    .from(surfaceDeliveries)
    .where(and(eq(surfaceDeliveries.id, deliveryId), eq(surfaceDeliveries.kind, "nudge")));
  const link = nudge && links.find((l) => l.id === nudge.linkId);
  if (!nudge || !link) throw new ConflictError("That nudge's place is gone", "surface.no_workspace");
  return { link, orgId: nudge.orgId };
}

/** The quoted message when it is in this DM; anything else is dropped rather than refusing the whole message. */
async function replyInDm(db: Database, orgId: string, channelId: string, replyTo: string | null | undefined) {
  if (!replyTo) return null;
  const { messages } = schema;
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, replyTo),
        eq(messages.channelId, channelId),
        isNull(messages.deletedAt),
      ),
    );
  return row?.id ?? null;
}

/** What a context item keeps: its fields cut to size, a key in its text hidden as in the person's own. */
function contextItem(item: SurfaceContextItem): SurfaceContextItem {
  const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const text = cut(item.text, SURFACE_CONTEXT_CHARS);
  return {
    kind: item.kind,
    author: cut(item.author, 64),
    ...(item.name ? { name: cut(item.name, 64) } : {}),
    text: looksLikeApiKey(text) ? withoutApiKeys(text, HIDDEN_KEY) : text,
    ...(item.url ? { url: cut(item.url, 512) } : {}),
    ...(item.createdAt ? { createdAt: item.createdAt } : {}),
    // Cut here or by the service, which may stop a character short to keep one whole. Told before a key is hidden,
    // which shortens the text.
    ...(text.length >= SURFACE_CONTEXT_CHARS - 1 && text.endsWith("…") ? { cut: true as const } : {}),
  };
}
