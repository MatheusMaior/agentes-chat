import { createMemoryPubSub } from "@agenteschat/adapters";
import { and, eq, isNotNull, isNull, schema } from "@agenteschat/db";
import { eventMeeting, LOCATION_MAX } from "@agenteschat/ui/meeting-link";
import { deleteArtifact, renameArtifact, restoreArtifact } from "../artifacts";
import {
  actorHandles,
  type CalendarActor,
  type CalendarEventPatch,
  createCalendarEvent,
  deleteCalendarEvent,
  resolveParticipants,
  uniqueActors,
  updateCalendarEvent,
} from "../calendar";
import { callChannelNamed } from "../calendar-tools";
import { MEETING_PLATFORM } from "../calls/meetings";
import { deleteDashboard, removeWidget } from "../dashboards/service";
import { ConflictError, NotFoundError } from "../errors";
import { deleteIssue } from "../issue-deletion";
import { findVisible } from "../issues";
import { rightHandId } from "../right-hand";
import { setSkillAutoUpdate } from "../skill-updates";
import { deleteSkill, restoreSkill, setSkillLocked } from "../skills";
import { deleteWikiPages, moveWikiPage, renameWikiPage, restoreWikiPages } from "../wiki";
import type { ActionDeps, ActionDone, WorkspaceAction } from "../workspace-actions";
import { AlreadySoError, fromTo, idRef, list, obj, oneNamed, pickOf, same, serviceOf, str, words } from "./shared";

const { artifacts, calendarAttendees, calendarEvents, dashboardWidgets, dashboards, issues, skills, wikiPages } =
  schema;

const TITLE = (what: string) => ({ type: "string", minLength: 1, maxLength: 200, description: what });

// ── Wiki ─────────────────────────────────────────────────────────────────────

const pageRow = async (deps: Pick<ActionDeps, "db">, orgId: string, id: string) =>
  (
    await deps.db
      .select()
      .from(wikiPages)
      .where(and(eq(wikiPages.orgId, orgId), eq(wikiPages.id, id)))
  )[0] ?? null;

const wikiPageAction: WorkspaceAction = {
  id: "wiki_page",
  does: "A wiki page: rename it (old links keep working), move it to another folder, send it to the trash, or restore it from there. Writing it is update_wiki_page.",
  input: {
    type: "object",
    properties: {
      page: TITLE("Its title or address."),
      op: { enum: ["rename", "move", "delete", "restore"] },
      title: TITLE("The new title (rename)."),
      folder: { type: "string", maxLength: 300, description: 'The folder (move); "" is the top.' },
    },
    required: ["page", "op"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "edit_wiki",
  async resolve(ctx, _person, input) {
    const op = str(input.op);
    const key = str(input.page).toLowerCase();
    // Pages they can't see are found and refused by the wiki's own call, never named here.
    const rows = await ctx.db
      .select({ id: wikiPages.id, title: wikiPages.title, slug: wikiPages.slug })
      .from(wikiPages)
      .where(
        and(
          eq(wikiPages.orgId, ctx.orgId),
          op === "restore" ? isNotNull(wikiPages.deletedAt) : isNull(wikiPages.deletedAt),
        ),
      );
    const hits = rows.filter((r) => r.title.toLowerCase() === key || r.slug === key);
    if (hits.length !== 1 || !hits[0])
      return `${hits.length ? "Several pages" : "No page"} called "${str(input.page)}"${op === "restore" ? " in the trash" : ""}.`;
    if (op === "rename" && !str(input.title)) return "Say its new title.";
    if (op === "move" && typeof input.folder !== "string") return "Say the folder.";
    return {
      input: {
        pageId: hits[0].id,
        op,
        ...(op === "rename" ? { title: str(input.title) } : {}),
        ...(op === "move" ? { folder: str(input.folder) } : {}),
      },
      words: { title: hits[0].title, variant: op },
    };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.pageId);
    const page = await pageRow(deps, orgId, id);
    if (!page) throw new NotFoundError("The page is gone", "action.target_gone");
    const op = str(input.op);
    const wiki = { db: deps.db, pubsub: deps.pubsub };
    const actor = { type: "person" as const, userId: actorId };
    const target = { type: "wiki_page" as const, id, title: page.title, slug: page.slug };
    const said = words({ title: page.title, variant: op });
    if (op === "rename") {
      await renameWikiPage(wiki, actor, orgId, id, { title: str(input.title) });
      return { target, words: said, before: { title: page.title }, after: { title: str(input.title) } };
    }
    if (op === "move") {
      await moveWikiPage(wiki, actor, orgId, id, str(input.folder));
      return { target, words: said, before: { folder: page.folder }, after: { folder: str(input.folder) } };
    }
    const done =
      op === "delete"
        ? (await deleteWikiPages(wiki, actorId, orgId, { ids: [id] })).deleted
        : (await restoreWikiPages(wiki, actorId, orgId, [id])).restored;
    if (done === 0) throw new ConflictError(`They can't ${op} ${page.title}`, "action.not_allowed");
    return { target, words: said, before: { deleted: op === "restore" }, after: { deleted: op === "delete" } };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const page = await pageRow(deps, a.orgId, a.targetId);
    if (!page) throw new NotFoundError("The page is gone", "action.target_gone");
    const wiki = { db: deps.db, pubsub: deps.pubsub };
    const actor = { type: "person" as const, userId: actorId };
    if ("title" in from) {
      if (page.title !== from.title) throw changedSince();
      await renameWikiPage(wiki, actor, a.orgId, page.id, { title: str(to.title) });
    } else if ("folder" in from) {
      if (page.folder !== from.folder) throw changedSince();
      await moveWikiPage(wiki, actor, a.orgId, page.id, str(to.folder));
    } else {
      if (Boolean(page.deletedAt) !== from.deleted) throw changedSince();
      // Both skip a page they may no longer change, or whose address another page took meanwhile: never "undone".
      const done =
        to.deleted === true
          ? (await deleteWikiPages(wiki, actorId, a.orgId, { ids: [page.id] })).deleted
          : (await restoreWikiPages(wiki, actorId, a.orgId, [page.id])).restored;
      if (done === 0) throw changedSince();
    }
    return undefined;
  },
};

// ── Drive ────────────────────────────────────────────────────────────────────

const fileRow = async (deps: Pick<ActionDeps, "db">, orgId: string, id: string) =>
  (
    await deps.db
      .select()
      .from(artifacts)
      .where(and(eq(artifacts.orgId, orgId), eq(artifacts.id, id)))
  )[0] ?? null;
const driveDeps = (deps: ActionDeps) => ({ ...serviceOf(deps, "artifacts"), db: deps.db, pubsub: deps.pubsub });

export const DRIVE_FILE_ACTION = "drive_file";

/**
 * A Drive file's change as its receipt keeps it, `before` being what Undo puts back. The agents' own Drive tools record
 * theirs alike (`catalogReceipt`), so every receipt of a file reads the same and is undone here. A share is the copy
 * `share_artifact` brought into a conversation: Undo puts it in the trash, as for a restore.
 */
export function driveFileDone(
  file: { id: string; title: string },
  op: "rename" | "delete" | "restore" | "share",
  title = "",
): ActionDone {
  const target = { type: "workspace" as const, id: file.id, title: file.title };
  const said = words({ title: file.title, variant: op });
  if (op === "rename") return { target, words: said, before: { title: file.title }, after: { title } };
  return { target, words: said, before: { deleted: op !== "delete" }, after: { deleted: op === "delete" } };
}

const driveFileAction: WorkspaceAction = {
  id: DRIVE_FILE_ACTION,
  does: "A Drive file: rename it, delete it (it can be restored for 30 days) or restore it.",
  input: {
    type: "object",
    properties: {
      file: TITLE("Its title, or its id."),
      op: { enum: ["rename", "delete", "restore"] },
      title: TITLE("The new title (rename)."),
    },
    required: ["file", "op"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "upload_files",
  async resolve(ctx, _person, input) {
    const op = str(input.op);
    const key = str(input.file);
    const rows = await ctx.db
      .select({ id: artifacts.id, title: artifacts.title })
      .from(artifacts)
      .where(
        and(
          eq(artifacts.orgId, ctx.orgId),
          op === "restore" ? isNotNull(artifacts.deletedAt) : isNull(artifacts.deletedAt),
        ),
      );
    // Files they can't read are refused by Drive's own call, never named here.
    const hits = rows.filter((r) => r.id === key || r.title.toLowerCase() === key.toLowerCase());
    if (hits.length !== 1 || !hits[0])
      return `${hits.length ? "Several files" : "No file"} called "${key}": ask for its id.`;
    if (op === "rename" && !str(input.title)) return "Say its new title.";
    return {
      input: { fileId: hits[0].id, op, ...(op === "rename" ? { title: str(input.title) } : {}) },
      words: { title: hits[0].title, variant: op },
    };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.fileId);
    const file = await fileRow(deps, orgId, id);
    if (!file) throw new NotFoundError("The file is gone", "action.target_gone");
    const op = str(input.op);
    if (op === "rename") {
      await renameArtifact(driveDeps(deps), { type: "person", userId: actorId }, orgId, id, str(input.title));
      return driveFileDone(file, op, str(input.title));
    }
    if (op === "delete") await deleteArtifact(driveDeps(deps), actorId, orgId, id);
    else await restoreArtifact(driveDeps(deps), actorId, orgId, id);
    return driveFileDone(file, op === "delete" ? "delete" : "restore");
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const [from, to] = fromTo(a, direction);
    const file = await fileRow(deps, a.orgId, a.targetId);
    if (!file) throw new NotFoundError("The file is gone", "action.target_gone");
    if ("title" in from) {
      if (file.title !== from.title) throw changedSince();
      await renameArtifact(driveDeps(deps), { type: "person", userId: actorId }, a.orgId, file.id, str(to.title));
      return undefined;
    }
    if (Boolean(file.deletedAt) !== from.deleted) throw changedSince();
    if (to.deleted === true) await deleteArtifact(driveDeps(deps), actorId, a.orgId, file.id);
    else await restoreArtifact(driveDeps(deps), actorId, a.orgId, file.id);
    return undefined;
  },
};

// ── Skills ───────────────────────────────────────────────────────────────────

type SkillOp = "delete" | "restore" | "lock" | "unlock" | "auto_update_on" | "auto_update_off";
const SKILL_OPS: readonly SkillOp[] = ["delete", "restore", "lock", "unlock", "auto_update_on", "auto_update_off"];
const SKILL_INVERSE: Record<SkillOp, SkillOp> = {
  delete: "restore",
  restore: "delete",
  lock: "unlock",
  unlock: "lock",
  auto_update_on: "auto_update_off",
  auto_update_off: "auto_update_on",
};

const skillState = (s: typeof skills.$inferSelect, op: SkillOp) =>
  op === "delete" || op === "restore"
    ? Boolean(s.deletedAt) === (op === "delete")
    : op === "lock" || op === "unlock"
      ? s.locked === (op === "lock")
      : s.autoUpdate === (op === "auto_update_on");

async function skillOp(deps: ActionDeps, actorId: string, orgId: string, id: string, op: SkillOp) {
  if (op === "delete") return deleteSkill(deps.db, actorId, orgId, id);
  if (op === "restore") return restoreSkill(deps.db, actorId, orgId, id);
  if (op === "lock" || op === "unlock") return setSkillLocked(deps.db, actorId, orgId, id, op === "lock");
  return setSkillAutoUpdate(deps.db, actorId, orgId, id, op === "auto_update_on");
}

const skillAdminAction: WorkspaceAction = {
  id: "skill_admin",
  does: 'A skill: delete it (agents stop seeing it) or restore it, lock it (agents can\'t change it, never archived for disuse) or unlock it, or turn "Atualizar sozinha" on or off for one installed from a link. Writing it is update_skill.',
  input: {
    type: "object",
    properties: { skill: TITLE("Its name."), op: { enum: [...SKILL_OPS] } },
    required: ["skill", "op"],
    additionalProperties: false,
  },
  mode: "now",
  needs: "manage_agents",
  async resolve(ctx, _person, input) {
    const op = SKILL_OPS.find((o) => o === input.op) ?? "lock";
    const rows = await ctx.db
      .select({ id: skills.id, name: skills.name })
      .from(skills)
      .where(
        and(eq(skills.orgId, ctx.orgId), op === "restore" ? isNotNull(skills.deletedAt) : isNull(skills.deletedAt)),
      );
    const s = oneNamed(rows, str(input.skill), "skill");
    if (typeof s === "string") return s;
    return { input: { skillId: s.id, op }, words: { name: s.name, variant: op } };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.skillId);
    const op = SKILL_OPS.find((o) => o === input.op) ?? "lock";
    const [s] = await deps.db.select().from(skills).where(eq(skills.id, id));
    if (!s) throw new NotFoundError("The skill is gone", "action.target_gone");
    if (skillState(s, op)) throw new AlreadySoError(`${s.name} already is like that`);
    await skillOp(deps, actorId, orgId, id, op);
    return { target: { type: "skill", id, title: s.name }, words: { name: s.name, variant: op }, after: { op } };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const done = SKILL_OPS.find((o) => o === obj(a.after).op) ?? "lock";
    const op = direction === "undo" ? SKILL_INVERSE[done] : done;
    const [s] = await deps.db.select().from(skills).where(eq(skills.id, a.targetId));
    if (!s) throw new NotFoundError("The skill is gone", "action.target_gone");
    if (skillState(s, op)) throw changedSince();
    await skillOp(deps, actorId, a.orgId, s.id, op);
    return undefined;
  },
};

// ── Dashboards, tasks ────────────────────────────────────────────────────────

const dashboardAction: WorkspaceAction = {
  id: "dashboard",
  does: "Delete a dashboard (its widgets' routines go too; never a home board), or take one widget off it (its history goes).",
  input: {
    type: "object",
    properties: {
      dashboard: {
        type: "string",
        maxLength: 200,
        description: "Its title, or 'home'/empty for your Home board (remove_widget).",
      },
      op: { enum: ["delete", "remove_widget"] },
      widget: TITLE("The widget's title (remove_widget)."),
    },
    required: ["dashboard", "op"],
    additionalProperties: false,
  },
  mode: "card",
  needs: null,
  async resolve(ctx, person, input) {
    const rows = await ctx.db
      .select({
        id: dashboards.id,
        name: dashboards.title,
        kind: dashboards.kind,
        ownerUserId: dashboards.ownerUserId,
      })
      .from(dashboards)
      .where(and(eq(dashboards.orgId, ctx.orgId), isNull(dashboards.deletedAt)));
    const ownHome = rows.find((row) => row.kind === "home" && row.ownerUserId === person);
    const wanted = str(input.dashboard);
    const key = wanted.trim().toLowerCase();
    const board =
      input.op === "remove_widget" && (key === "" || key === "home") && ownHome
        ? ownHome
        : oneNamed(
            rows.filter((row) => row.kind !== "home" || (input.op === "remove_widget" && row.ownerUserId === person)),
            wanted,
            "dashboard",
          );
    if (typeof board === "string") return board;
    const boardName = board.kind === "home" ? "Home" : board.name;
    if (input.op !== "remove_widget")
      return { input: { dashboardId: board.id, op: "delete" }, words: words({ name: boardName, variant: "delete" }) };
    const widgets = await ctx.db
      .select({ id: dashboardWidgets.id, name: dashboardWidgets.title })
      .from(dashboardWidgets)
      .where(eq(dashboardWidgets.dashboardId, board.id));
    const widget = oneNamed(widgets, str(input.widget), "widget");
    if (typeof widget === "string") return widget;
    return {
      input: { dashboardId: board.id, widgetId: widget.id, op: "remove_widget" },
      words: { name: boardName, widget: widget.name, variant: "remove_widget" },
    };
  },
  async run(deps, actorId, orgId, input) {
    const boards = { db: deps.db, pubsub: deps.pubsub ?? createMemoryPubSub() };
    const [board] = await deps.db
      .select({ title: dashboards.title })
      .from(dashboards)
      .where(eq(dashboards.id, str(input.dashboardId)));
    if (input.op === "remove_widget") await removeWidget(boards, actorId, orgId, str(input.widgetId));
    else await deleteDashboard(boards, actorId, orgId, str(input.dashboardId));
    return {
      target: { type: "workspace", id: str(input.dashboardId), title: board?.title ?? "" },
      words: words({ name: board?.title ?? "", variant: str(input.op) }),
      final: true,
    };
  },
};

const deleteIssueAction: WorkspaceAction = {
  id: "delete_issue",
  does: "Delete a task for good, with its steps and its conversation (its number is never given again). Closing it is update_issue.",
  input: {
    type: "object",
    properties: { number: { type: "integer", minimum: 1, description: "Its number (#12)." } },
    required: ["number"],
    additionalProperties: false,
  },
  mode: "card",
  needs: null,
  async resolve(ctx, person, input) {
    // Only a task they see: a limited one's title never reaches the card.
    const row = await findVisible(ctx.db, { type: "person", userId: person }, ctx.orgId, {
      number: Number(input.number),
    }).catch((error) => {
      if (error instanceof NotFoundError) return null;
      throw error;
    });
    if (!row) return `No task #${input.number}.`;
    return { input: { issueId: row.id }, words: { title: row.title, number: String(row.number) } };
  },
  async run(deps, actorId, orgId, input) {
    const id = str(input.issueId);
    const [row] = await deps.db
      .select({ title: issues.title, number: issues.number })
      .from(issues)
      .where(eq(issues.id, id));
    await deleteIssue(
      { db: deps.db, pubsub: deps.pubsub ?? createMemoryPubSub(), hub: deps.hub ?? null, mail: deps.mail },
      actorId,
      orgId,
      id,
    );
    return {
      target: { type: "issue", id, title: row?.title ?? "", number: row?.number },
      words: { title: row?.title ?? "", number: String(row?.number ?? "") },
      final: true,
    };
  },
};

// ── Calendar ─────────────────────────────────────────────────────────────────

const EVENT_TEXTS = ["title", "description", "start", "end", "location"] as const;
const EVENT_FIELDS = [...EVENT_TEXTS, "channelId", "call", "participants"] as const;
const eventRow = async (deps: Pick<ActionDeps, "db">, orgId: string, id: string) =>
  (
    await deps.db
      .select()
      .from(calendarEvents)
      .where(and(eq(calendarEvents.orgId, orgId), eq(calendarEvents.id, id)))
  )[0] ?? null;
const eventGuests = async (deps: Pick<ActionDeps, "db">, eventId: string) =>
  (await deps.db
    .select({ type: calendarAttendees.attendeeType, id: calendarAttendees.attendeeId })
    .from(calendarAttendees)
    .where(eq(calendarAttendees.eventId, eventId))
    .orderBy(calendarAttendees.attendeeType, calendarAttendees.attendeeId)) as CalendarActor[];
/** Its title, and the outside meeting and the agents who come to it by themselves: what a yes to it allows. */
async function eventWords(
  deps: Pick<ActionDeps, "db">,
  orgId: string,
  e: { title: string; location?: string | null; call?: boolean },
  guests: CalendarActor[],
) {
  const meeting = eventMeeting(e.location);
  if (!meeting && !e.call) return e.title;
  const lodi = await rightHandId(deps.db, orgId);
  const come = guests.filter((g) => g.type === "agent" && (e.call || g.id === lodi));
  const names = [...(await actorHandles(deps.db, orgId, come)).values()];
  const more = [...(meeting ? [MEETING_PLATFORM[meeting.platform]] : []), ...names].join(", ");
  return more ? `${e.title} (${more})` : e.title;
}
const eventSnapshot = async (deps: Pick<ActionDeps, "db">, e: typeof calendarEvents.$inferSelect) => ({
  title: e.title,
  description: e.description,
  start: e.startAt.toISOString(),
  end: e.endAt.toISOString(),
  location: e.location,
  channelId: e.channelId,
  call: e.call,
  participants: await eventGuests(deps, e.id),
});
const calendarDeps = (deps: ActionDeps) => ({
  db: deps.db,
  pubsub: deps.pubsub,
  publicUrl: deps.server?.publicUrl,
  calls: deps.services?.calls,
});

const calendarEventAction: WorkspaceAction = {
  id: "calendar_event",
  does: "For the person themselves: create an event on the calendar with people and agents invited (the person who asked owns it), change one of theirs (title, description, time, place, who is invited; a repeating one as a whole), or delete one. It can be held as a call in a channel (`call`), where the agents invited join once a person is in it, or in a Google Meet or Teams meeting (its link as `location`), which Lodi joins only when invited. Invite an agent to either only when the person asked for it there. Never for someone else: that is propose_event, their card.",
  input: {
    type: "object",
    properties: {
      op: { enum: ["create", "update", "delete"] },
      event: idRef("Its id, from list_events (update, delete)."),
      title: { type: "string", minLength: 1, maxLength: 200 },
      description: { type: "string", maxLength: 5000 },
      start: { type: "string", description: "ISO 8601 with offset." },
      end: { type: "string", description: "ISO 8601 with offset." },
      location: { type: "string", maxLength: LOCATION_MAX, description: "A place, or an outside meeting's link." },
      call: {
        type: "string",
        maxLength: 100,
        description: 'Held as a call in this channel: "#name", or "here" for this conversation. "": no longer a call.',
      },
      participants: {
        type: "array",
        items: { type: "string" },
        maxItems: 30,
        description: "@handles: everyone invited, on update too (who isn't named is taken out).",
      },
    },
    required: ["op"],
    additionalProperties: false,
  },
  mode: "now",
  cardOps: ["delete"],
  needs: "post",
  self: true,
  async resolve(ctx, person, input) {
    const op = str(input.op);
    const invited = Array.isArray(input.participants)
      ? uniqueActors([
          ...(await resolveParticipants(ctx.db, ctx.orgId, list(input.participants))),
          // Who owns it is always in it.
          { type: "person" as const, id: person },
        ]).sort((a, b) => (a.type + a.id < b.type + b.id ? -1 : 1))
      : null;
    const room = str(input.call) ? await callChannelNamed(ctx, person, str(input.call)) : null;
    if (typeof room === "string") return room;
    const held = room ? { channelId: room.id, call: true } : typeof input.call === "string" ? { call: false } : {};
    if (op === "create") {
      const title = str(input.title);
      if (!title || !str(input.start) || !str(input.end)) return "Say its title, start and end.";
      const texts = Object.fromEntries(EVENT_TEXTS.flatMap((k) => (input[k] === undefined ? [] : [[k, input[k]]])));
      const participants = invited ?? [];
      const named = await eventWords(
        ctx,
        ctx.orgId,
        { title, location: str(input.location), call: room !== null },
        participants,
      );
      return { input: { op, ...texts, ...held, participants }, words: { title: named, variant: op } };
    }
    // Only one of theirs (as it says): someone else's event, and its title, never reach the card.
    const event = await eventRow(ctx, ctx.orgId, str(input.event));
    const theirs = event?.createdByType === "person" && event.createdById === person;
    if (!event || event.deletedAt || !theirs)
      return `No event of theirs ${str(input.event)}: list_events gives their ids.`;
    if (op !== "update") return { input: { op, eventId: event.id }, words: { title: event.title, variant: op } };
    const patch = {
      ...Object.fromEntries(EVENT_TEXTS.filter((k) => typeof input[k] === "string").map((k) => [k, input[k]])),
      ...held,
      ...(invited ? { participants: invited } : {}),
    };
    if (Object.keys(patch).length === 0) return "Say what changes.";
    const title = await eventWords(
      ctx,
      ctx.orgId,
      { ...event, ...patch, title: event.title },
      invited ?? (await eventGuests(ctx, event.id)),
    );
    return { input: { op, eventId: event.id, ...patch }, words: { title, variant: op } };
  },
  async run(deps, actorId, orgId, input) {
    const op = str(input.op);
    if (op === "create") {
      const { op: _, ...rest } = input;
      const made = await createCalendarEvent(calendarDeps(deps), actorId, orgId, rest as never);
      return {
        target: { type: "workspace", id: made.id, title: made.title },
        words: { title: await eventWords(deps, orgId, made, made.participants), variant: op },
        after: { created: true },
      };
    }
    const event = await eventRow(deps, orgId, str(input.eventId));
    if (!event || event.deletedAt) throw new NotFoundError("The event is gone", "action.target_gone");
    const target = { type: "workspace" as const, id: event.id, title: event.title };
    if (op === "delete") {
      await deleteCalendarEvent(calendarDeps(deps), actorId, orgId, event.id);
      return { target, words: words({ title: event.title, variant: op }), final: true };
    }
    const patch = Object.fromEntries(EVENT_FIELDS.filter((k) => k in input).map((k) => [k, input[k]]));
    const before = pickOf(await eventSnapshot(deps, event), patch);
    await updateCalendarEvent(calendarDeps(deps), actorId, orgId, event.id, patch as CalendarEventPatch);
    const now = await eventRow(deps, orgId, event.id);
    const after = now ? pickOf(await eventSnapshot(deps, now), patch) : patch;
    if (same(before, after)) throw new AlreadySoError(`${event.title} already is like that`);
    const title = await eventWords(deps, orgId, now ?? event, await eventGuests(deps, event.id));
    return { target, words: words({ title, variant: op }), before, after };
  },
  async revert(deps, actorId, a, direction, changedSince) {
    const event = await eventRow(deps, a.orgId, a.targetId);
    if (!event || event.deletedAt) throw new NotFoundError("The event is gone", "action.target_gone");
    if (obj(a.after).created === true) {
      if (direction === "redo") throw new ConflictError("Ask for it again instead", "action.not_undoable");
      await deleteCalendarEvent(calendarDeps(deps), actorId, a.orgId, event.id);
      return undefined;
    }
    const [from, to] = fromTo(a, direction);
    const now = pickOf(await eventSnapshot(deps, event), from);
    // Times compare as instants: the database may write an offset differently.
    const at = (o: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(o).map(([k, v]) => [k, k === "start" || k === "end" ? Date.parse(String(v)) : v]),
      );
    if (!same(at(now), at(from))) throw changedSince();
    await updateCalendarEvent(calendarDeps(deps), actorId, a.orgId, event.id, to as CalendarEventPatch);
    return undefined;
  },
};

export const KNOWLEDGE_ACTIONS: readonly WorkspaceAction[] = [
  wikiPageAction,
  driveFileAction,
  skillAdminAction,
  dashboardAction,
  deleteIssueAction,
  calendarEventAction,
];
