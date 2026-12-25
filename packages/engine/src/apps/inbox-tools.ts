import { z } from "zod";
import { removeAvatar, setAvatar } from "../avatars";
import { TooManyError } from "../errors";
import { AVAILABILITIES, setMyStatus } from "../member-status";
import { NOTICE_CATEGORIES, setNoticePref } from "../notice-prefs";
import {
  markAllNotificationsDone,
  markAllNotificationsRead,
  markNotificationDone,
  markNotificationRead,
  NOTIFICATION_FILTERS,
  snoozeNotification,
} from "../notifications";
import {
  announceMembers,
  announceProfile,
  requirePermission,
  setMyLocale,
  USER_LOCALES,
  updateMyProfile,
} from "../organizations";
import { setLodiPrefs } from "../right-hand-prefs";
import { actOnTeamWeek } from "../team-week";
import type { AppPrincipal } from "./grants";
import type { AppsToolDeps, RegisterTool } from "./tools";
import { appWrites, areaInput, asData, fieldsOf, givenFields, needArgs, services } from "./writes";

/** The person's own inbox and profile on `/mcp` (ADR 0119 addendum on parity), as the app's routes change them. */

export const APP_INBOX_TOOLS = { inbox: "write" } as const;

const ACTIONS = [
  "read",
  "unread",
  "done",
  "undone",
  "read_all",
  "done_all",
  "snooze",
  "pref",
  "team_week",
  "team_week_act",
  "profile",
  "status",
  "avatar",
  "avatar_remove",
  "locale",
] as const;

/** Photo changes per person an hour, shared with the app's own (`avatar:`). */
const AVATAR_CHANGES = { limit: 10, windowMs: 3600_000 };

const hour = z.number().int().min(0).max(23);

/** Each action's fields, checked when it runs: `describe_actions` lists them, `tools/list` doesn't. */
export const INBOX_FIELDS = z
  .object({
    notification_id: z.string().max(64).optional(),
    filter: z.enum(NOTIFICATION_FILTERS).optional(),
    until: z.iso.datetime({ offset: true }).optional(),
    category: z.enum(NOTICE_CATEGORIES).optional(),
    on: z.boolean().optional(),
    prefs: z
      .object({
        weekOff: z.boolean(),
        day: z.number().int().min(0).max(6),
        weekHour: hour,
        dayOff: z.boolean(),
        dayHour: hour,
        digestOff: z.boolean(),
        remindOff: z.boolean(),
        learnOff: z.boolean(),
      })
      .partial()
      .strict()
      .optional(),
    message_id: z.string().max(64).optional(),
    row_id: z.string().max(200).optional(),
    skip: z.boolean().optional(),
    less: z.boolean().optional(),
    dismiss: z.boolean().optional(),
    handle: z.string().max(40).optional(),
    timezone: z.string().max(64).optional(),
    availability: z.enum(AVAILABILITIES).optional(),
    text: z.string().max(2000).optional(),
    emoji: z.string().max(32).optional(),
    locale: z.enum(USER_LOCALES).optional(),
    image_base64: z.string().min(1).max(3_000_000).optional(),
    mime: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
  })
  .strict();

export function registerInboxTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  const { act } = appWrites(deps, p);
  const nd = { db: deps.db, pubsub: deps.pubsub };

  tool(
    "inbox",
    {
      scope: "write",
      title: "Change my inbox and profile",
      description: `${p.personName}'s own notifications, alerts, right-hand cards, profile, status and language. notification_id for read, unread, done, undone and snooze (until, none to wake it). read_all and done_all take filter. pref: category, on. team_week: prefs. team_week_act: message_id, then row_id with text, skip or less, or dismiss. profile: handle, timezone. avatar: image_base64, mime. status: availability, text, emoji, until. locale: locale. Each action's fields go in fields, listed by describe_actions.`,
      input: areaInput(ACTIONS),
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (raw) => {
      const args = {
        ...fieldsOf(INBOX_FIELDS, raw.fields),
        action: raw.action,
        confirm: raw.confirm,
        idempotency_key: raw.idempotency_key,
      };
      const a = args.action;
      const id = () => needArgs(args, a, "notification_id").notification_id;
      return act(
        {
          scope: "write",
          kind: "inbox",
          action: a,
          creates: false,
          fields: givenFields(args),
          key: args.idempotency_key,
        },
        async () => {
          switch (a) {
            case "read":
            case "unread":
              return { notification: asData(await markNotificationRead(nd, p.userId, p.orgId, id(), a === "read")) };
            case "done":
            case "undone":
              return { notification: asData(await markNotificationDone(nd, p.userId, p.orgId, id(), a === "done")) };
            case "read_all":
              return asData(await markAllNotificationsRead(nd, p.userId, p.orgId, args.filter)) as Record<
                string,
                unknown
              >;
            case "done_all":
              return asData(await markAllNotificationsDone(nd, p.userId, p.orgId, args.filter)) as Record<
                string,
                unknown
              >;
            case "snooze":
              return {
                notification: asData(
                  await snoozeNotification(nd, p.userId, p.orgId, id(), args.until ? new Date(args.until) : null),
                ),
              };
            case "pref": {
              const n = needArgs(args, a, "category", "on");
              return asData(await setNoticePref(deps.db, p.orgId, p.userId, n.category, n.on)) as Record<
                string,
                unknown
              >;
            }
            case "team_week":
              return asData(await setLodiPrefs(deps.db, p.orgId, p.userId, needArgs(args, a, "prefs").prefs)) as Record<
                string,
                unknown
              >;
            case "team_week_act": {
              const messageId = needArgs(args, a, "message_id").message_id;
              await actOnTeamWeek(
                services(deps).routines,
                p.userId,
                p.orgId,
                messageId,
                args.dismiss
                  ? { dismiss: true }
                  : {
                      rowId: needArgs(args, a, "row_id").row_id,
                      text: args.text,
                      ...(args.skip ? { skip: true as const } : {}),
                      ...(args.less ? { less: true as const } : {}),
                    },
              );
              return { message_id: messageId, done: true };
            }
            case "profile": {
              const me = await updateMyProfile(deps.db, p.userId, p.orgId, {
                handle: args.handle,
                timezone: args.timezone,
              });
              await announceMembers(deps.pubsub, p.orgId);
              return { me: asData(me) };
            }
            case "status":
              await setMyStatus(nd, p.userId, p.orgId, {
                availability: args.availability,
                ...(args.text !== undefined
                  ? {
                      status: args.text
                        ? { text: args.text, emoji: args.emoji ?? null, until: args.until ?? null }
                        : null,
                    }
                  : {}),
              });
              return { status: "saved" };
            case "avatar": {
              const n = needArgs(args, a, "image_base64", "mime");
              await requirePermission(deps.db, p.userId, p.orgId, "read");
              if (!(await deps.rateLimiter.consume(`avatar:${p.userId}`, AVATAR_CHANGES)).allowed)
                throw new TooManyError("Too many photo changes.");
              const avatar = await setAvatar({ db: deps.db, blobs: services(deps).platformBlobs }, p.userId, {
                imageBase64: n.image_base64,
                contentType: n.mime,
              });
              await announceProfile(deps.db, deps.pubsub, p.userId);
              return asData(avatar) as Record<string, unknown>;
            }
            case "avatar_remove":
              await requirePermission(deps.db, p.userId, p.orgId, "read");
              await removeAvatar({ db: deps.db, blobs: services(deps).platformBlobs }, p.userId);
              await announceProfile(deps.db, deps.pubsub, p.userId);
              return { avatar: null };
            case "locale":
              await setMyLocale(deps.db, p.userId, needArgs(args, a, "locale").locale, false, deps.pubsub);
              return { locale: args.locale };
          }
        },
      );
    },
  );
}
