import { z } from "zod";
import {
  addFileVersion,
  createArtifact,
  createFileArtifact,
  deleteArtifact,
  duplicateLiveFile,
  listDeletedArtifacts,
  moveArtifacts,
  purgeArtifactNow,
  renameArtifact,
  renameLiveFile,
  requireLiveFile,
  restoreArtifact,
  setFileAccess,
  setFileSharing,
  updateArtifact,
} from "../artifacts";
import { drawBlock, setBlockState } from "../block-state";
import { revertSkillChange } from "../context/learned-skills";
import { createFolder, deleteFolder, updateFolder } from "../drive-folders";
import { TooManyError, ValidationError } from "../errors";
import { base64Bytes } from "../format";
import { askAgentAbout } from "../live/ask";
import { openFileConversation } from "../live/conversation";
import { createLiveFile } from "../live/create";
import { openAsLive } from "../live/office";
import { resolveComment } from "../live/resolve";
import { fileLink } from "../message-links";
import { setSkillTitle } from "../skill-library";
import {
  approveSkillUpdate,
  dismissSkillUpdate,
  reopenSkillUpdate,
  setSkillAutoUpdate,
  undoSkillUpdate,
  updateSkillFromSource,
} from "../skill-updates";
import {
  deleteSkill,
  getSkill,
  importPickedSkills,
  importSkillFromUrl,
  restoreSkill,
  setSkillAgentsImprove,
  setSkillLocked,
  setSkillSettings,
  updateSkill,
} from "../skills";
import {
  appendSourceToWiki,
  createPageFromSource,
  deleteWikiPages,
  importWikiPages,
  moveWikiPage,
  purgeWikiPages,
  renameWikiPage,
  restoreWikiPage,
  restoreWikiPages,
  setWikiFolderAudience,
  setWikiPageAgentContext,
  setWikiPageAudience,
  setWikiPageLock,
  setWikiPagePinned,
  setWikiPagesAgents,
  WIKI_IMPORT_SOURCES,
  type WikiActor,
} from "../wiki";
import { refuseConfidentialFile, withoutConfidential } from "./files";
import type { AppPrincipal } from "./grants";
import type { AppsToolDeps, RegisterTool } from "./tools";
import { appWrites, areaInput, asData, confirmed, fieldsOf, givenFields, needArgs, needKey, services } from "./writes";

/**
 * The wiki's and the Drive's own actions, skills and live files on `/mcp` (ADR 0119 addendum on parity): each
 * through the engine call its app route makes, as the person.
 */

export const APP_KNOWLEDGE_TOOLS = { knowledge: "manage" } as const;

const ACTIONS = [
  "wiki_rename",
  "wiki_move",
  "wiki_restore",
  "wiki_bulk_trash",
  "wiki_bulk_restore",
  "wiki_purge",
  "wiki_agents",
  "wiki_context",
  "wiki_pin",
  "wiki_lock",
  "wiki_audience",
  "wiki_folder_audience",
  "wiki_save_message",
  "wiki_append_message",
  "wiki_import",
  "skill_edit",
  "skill_delete",
  "skill_restore",
  "skill_revert",
  "skill_import",
  "skill_source",
  "skill_settings",
  "file_create",
  "file_upload",
  "file_version",
  "file_rename",
  "file_move",
  "file_delete",
  "file_restore",
  "file_purge",
  "file_sharing",
  "file_access",
  "file_conversation",
  "block_state",
  "block_draw",
  "folder_create",
  "folder_update",
  "folder_delete",
  "live_create",
  "live_rename",
  "live_duplicate",
  "live_save_version",
  "live_restore_version",
  "live_resolve_comment",
  "live_ask_agent",
  "live_from_office",
] as const;

/** What creates something new each time: refused without an idempotency key. */
const CREATES = new Set<string>([
  "wiki_save_message",
  "wiki_import",
  "skill_import",
  "file_create",
  "file_upload",
  "file_version",
  "folder_create",
  "live_create",
  "live_duplicate",
  "live_save_version",
  "live_ask_agent",
  "live_from_office",
]);

/** Skill links read per person an hour, shared with the app's own reads of them (`skill-link:`). */
const LINK_READS = { limit: 60, windowMs: 3600_000 };
/** The largest upload through an app, as base64. */
const UPLOAD_BASE64 = 14_000_000;

const ID = z.string().min(1).max(64);
const IDS = z.array(ID).max(500);
const ROW = z.object({ id: ID, level: z.enum(["view", "edit"]) }).strict();
const LEVEL = z.enum(["none", "view", "edit"]);
const PEOPLE = z.object({ roleIds: IDS, userIds: IDS }).strict();

/** Each action's fields, checked when it runs: `describe_actions` lists them, `tools/list` doesn't. */
export const KNOWLEDGE_FIELDS = z
  .object({
    slug: z.string().min(1).max(200).optional(),
    slugs: IDS.optional(),
    title: z.string().min(1).max(200).optional(),
    folder: z.string().max(200).optional(),
    on: z.boolean().optional(),
    everyone: z.boolean().optional().describe("Who sees: every member, or else role_ids and user_ids"),
    role_ids: IDS.nullable().optional(),
    user_ids: IDS.nullable().optional(),
    agent_ids: IDS.nullable().optional().describe("The agents that read; null = every agent"),
    editors: PEOPLE.nullable().optional().describe("Who edits among the people who see; null = all of them"),
    agent_editor_ids: IDS.nullable()
      .optional()
      .describe(
        "The agents that edit among those that read; null = all of them. wiki_folder_audience sets the folder's whole access, as the dialog's Save: an omitted list is everyone. wiki_audience keeps the page's agent_ids when omitted, and its editors and agent_editor_ids when both are. read_wiki_page and list_wiki_pages with folder read the access first",
      ),
    channel_id: ID.optional(),
    message_id: ID.optional(),
    section: z.string().max(200).optional(),
    pages: z
      .array(
        z
          .object({
            title: z.string().max(1000),
            folder: z.string().max(1000).optional(),
            body: z.string().max(1_000_000),
          })
          .strict(),
      )
      .max(500)
      .optional(),
    source: z.enum(WIKI_IMPORT_SOURCES).optional(),
    skill: ID.optional(),
    locked: z.boolean().optional(),
    auto_update: z.boolean().optional(),
    agents_improve: z.boolean().optional(),
    default_for_new: z.boolean().optional(),
    url: z.url().max(500).optional(),
    paths: z.array(z.string().max(500)).max(50).optional(),
    personal: z.boolean().optional(),
    step: z.enum(["update", "approve", "dismiss", "reopen", "undo"]).optional(),
    file_id: ID.optional(),
    file_ids: IDS.optional(),
    text: z.string().max(200_000).optional(),
    base64: z.string().max(UPLOAD_BASE64).optional(),
    mime: z.string().max(120).optional(),
    name: z.string().min(1).max(200).optional(),
    version: z.number().int().min(1).optional(),
    note: z.string().max(500).optional(),
    folder_id: ID.optional(),
    sharing: z.enum(["conversation", "people", "everyone"]).optional(),
    access: z
      .object({
        place: z.enum(["view", "edit"]),
        workspace: LEVEL,
        users: z.array(ROW).max(200),
        roles: z.array(ROW).max(200),
        agents: LEVEL,
        agentRows: z.array(ROW).max(200),
      })
      .strict()
      .optional(),
    values: z.record(z.string().max(64), z.unknown()).optional(),
    options: z.array(z.string().max(200)).min(2).max(100).optional(),
    kind: z.enum(["spreadsheet", "slides", "canvas", "document"]).optional(),
    resolved: z.boolean().optional(),
    agent: ID.optional(),
  })
  .strict();

export function registerKnowledgeTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  const person = { type: "person" as const, userId: p.userId };
  const wikiActor: WikiActor = { type: "person", userId: p.userId };
  const { act } = appWrites(deps, p);
  const svc = () => services(deps);
  const linkRead = async () => {
    const r = await deps.rateLimiter.consume(`skill-link:${p.userId}`, LINK_READS);
    if (!r.allowed) throw new TooManyError("Too many skill links read.");
  };
  const data = (value: unknown, extra: Record<string, unknown> = {}) => {
    const d = asData(value);
    return {
      ...(d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : { result: d }),
      ...extra,
    };
  };
  const fileOut = (file: { id: string }) => data(file, { url: fileLink(p.orgId, file.id) });

  tool(
    "knowledge",
    {
      scope: "manage",
      title: "Manage the wiki, skills and files",
      description: `Wiki pages, skills, Drive files, folders and live files, as ${p.personName}. wiki_*: slug (or slugs), with title, folder, on, locked, everyone or role_ids, user_ids, agent_ids, editors, agent_editor_ids. wiki_save_message and wiki_append_message: channel_id, message_id. skill_*: skill, with title, locked, auto_update, agents_improve, url, step. file_*: file_id (or file_ids), with title, text (Markdown) or base64 and mime, folder_id, sharing, access. folder_*: file_id is the folder, name, folder_id its parent. live_*: file_id, with kind, title, version, text, agent. Purges, deletes and wiki_bulk_trash need confirm. Each action's fields go in fields, listed by describe_actions.`,
      input: areaInput(ACTIONS),
      readOnly: false,
      destructive: true,
      idempotent: false,
      openWorld: true,
    },
    async (raw) => {
      const args = {
        ...fieldsOf(KNOWLEDGE_FIELDS, raw.fields),
        action: raw.action,
        confirm: raw.confirm,
        idempotency_key: raw.idempotency_key,
      };
      const a = args.action;
      const creates = CREATES.has(a);
      if (creates) needKey(args, a);
      const slug = () => needArgs(args, a, "slug").slug;
      const skill = () => needArgs(args, a, "skill").skill;
      const file = () => needArgs(args, a, "file_id").file_id;
      // Who sees is always said, as the app's routes take it: a default here would open a page or close it.
      const audience = () => {
        if (args.everyone === undefined && !args.role_ids && !args.user_ids)
          throw new ValidationError(`${a} needs everyone, or role_ids or user_ids.`);
        return args.everyone ? null : { roleIds: args.role_ids ?? [], userIds: args.user_ids ?? [] };
      };
      const editors =
        args.editors === undefined && args.agent_editor_ids === undefined
          ? undefined
          : { editors: args.editors ?? null, agentEditorIds: args.agent_editor_ids ?? null };
      const upload = () => {
        const bytes = base64Bytes(needArgs(args, a, "base64").base64);
        if (!bytes) throw new ValidationError("base64 isn't base64.");
        return { name: args.name ?? args.title ?? "file", bytes, contentType: args.mime ?? null };
      };
      const kind = a.startsWith("wiki_")
        ? "wiki"
        : a.startsWith("skill_")
          ? "skill"
          : a.startsWith("folder_")
            ? "folder"
            : "file";
      return act(
        { scope: "manage", kind, action: a, creates, fields: givenFields(args), key: args.idempotency_key },
        async () => {
          if (kind === "file")
            await refuseConfidentialFile(deps, p, ...(args.file_id ? [args.file_id] : []), ...(args.file_ids ?? []));
          switch (a) {
            case "wiki_rename":
              return data(
                await renameWikiPage(svc().wiki, wikiActor, p.orgId, slug(), {
                  title: needArgs(args, a, "title").title,
                }),
              );
            case "wiki_move":
              return data(
                await moveWikiPage(svc().wiki, wikiActor, p.orgId, slug(), needArgs(args, a, "folder").folder),
              );
            case "wiki_restore":
              return data(await restoreWikiPage(svc().wiki, wikiActor, p.orgId, slug()));
            case "wiki_bulk_trash":
              confirmed(
                args,
                "These pages go to the wiki's trash, and agents stop reading them until they are restored.",
              );
              return data(
                await deleteWikiPages(
                  svc().wiki,
                  p.userId,
                  p.orgId,
                  args.slugs ? { ids: args.slugs } : { folder: needArgs(args, a, "folder").folder },
                ),
              );
            case "wiki_bulk_restore":
              return data(await restoreWikiPages(svc().wiki, p.userId, p.orgId, needArgs(args, a, "slugs").slugs));
            case "wiki_purge":
              confirmed(args, "Purging deletes these pages from the wiki's trash for good, with their history.");
              return data(await purgeWikiPages(svc().wiki, p.userId, p.orgId, args.slugs));
            case "wiki_agents":
              return data(
                await setWikiPagesAgents(
                  svc().wiki,
                  p.userId,
                  p.orgId,
                  needArgs(args, a, "slugs").slugs,
                  args.agent_ids ?? null,
                ),
              );
            case "wiki_context":
              return data(
                await setWikiPageAgentContext(svc().wiki, p.userId, p.orgId, slug(), needArgs(args, a, "on").on),
              );
            case "wiki_pin":
              return data(await setWikiPagePinned(svc().wiki, p.userId, p.orgId, slug(), needArgs(args, a, "on").on));
            case "wiki_lock":
              return data(
                await setWikiPageLock(svc().wiki, p.userId, p.orgId, slug(), needArgs(args, a, "locked").locked),
              );
            case "wiki_audience":
              return data(
                await setWikiPageAudience(svc().wiki, p.userId, p.orgId, slug(), audience(), args.agent_ids, editors),
              );
            case "wiki_folder_audience":
              return data(
                await setWikiFolderAudience(
                  svc().wiki,
                  p.userId,
                  p.orgId,
                  needArgs(args, a, "folder").folder,
                  audience(),
                  args.agent_ids ?? null,
                  editors,
                ),
              );
            case "wiki_save_message": {
              const n = needArgs(args, a, "channel_id", "message_id");
              return data(
                await createPageFromSource(svc().wiki, p.userId, p.orgId, {
                  source: { kind: "message", channelId: n.channel_id, messageId: n.message_id },
                  title: args.title,
                  folder: args.folder,
                }),
              );
            }
            case "wiki_append_message": {
              const n = needArgs(args, a, "channel_id", "message_id");
              return data(
                await appendSourceToWiki(svc().wiki, p.userId, p.orgId, slug(), {
                  source: { kind: "message", channelId: n.channel_id, messageId: n.message_id },
                  text: args.text,
                  section: args.section ?? null,
                }),
              );
            }
            case "wiki_import": {
              const n = needArgs(args, a, "pages", "source");
              return data(
                await importWikiPages(svc().wiki, p.userId, p.orgId, {
                  source: { type: n.source, name: args.title ?? n.source },
                  notes: n.pages,
                  folder: args.folder,
                  onConflict: "keep_both",
                }),
              );
            }
            case "skill_edit": {
              const id = skill();
              let detail: unknown;
              if (args.title !== undefined) await setSkillTitle(svc().skills(), p.userId, p.orgId, id, args.title);
              if (args.locked !== undefined) detail = await setSkillLocked(deps.db, p.userId, p.orgId, id, args.locked);
              if (args.auto_update !== undefined)
                detail = await setSkillAutoUpdate(deps.db, p.userId, p.orgId, id, args.auto_update);
              if (args.agents_improve !== undefined)
                detail = await setSkillAgentsImprove(deps.db, p.userId, p.orgId, id, args.agents_improve);
              if (args.default_for_new !== undefined)
                detail = await updateSkill(svc().skills(), p.userId, p.orgId, id, {
                  defaultForNewAgents: args.default_for_new,
                });
              return data(detail ?? (await getSkill(deps.db, p.userId, p.orgId, id)));
            }
            case "skill_delete":
              confirmed(args, "Deleting a skill takes it off every agent that has it on; it can be restored later.");
              await deleteSkill(deps.db, p.userId, p.orgId, skill());
              return { id: skill(), deleted: true };
            case "skill_restore":
              return data(await restoreSkill(deps.db, p.userId, p.orgId, skill()));
            case "skill_revert":
              await revertSkillChange(deps.db, p.userId, p.orgId, skill());
              return data(await getSkill(deps.db, p.userId, p.orgId, skill()));
            case "skill_import": {
              const url = needArgs(args, a, "url").url;
              await linkRead();
              const options = { forAgentId: args.agent, personal: args.personal };
              if (args.paths)
                return {
                  skills: asData(await importPickedSkills(svc().skills(), p.userId, p.orgId, url, args.paths, options)),
                };
              return data(await importSkillFromUrl(svc().skills(), p.userId, p.orgId, url, options));
            }
            case "skill_source": {
              const step = needArgs(args, a, "step").step;
              const s = svc().skills();
              if (step === "update" || step === "approve") await linkRead();
              if (step === "update") return data(await updateSkillFromSource(s, p.userId, p.orgId, skill()));
              if (step === "approve") return data(await approveSkillUpdate(s, p.userId, p.orgId, skill()));
              if (step === "dismiss") return data(await dismissSkillUpdate(s, p.userId, p.orgId, skill()));
              if (step === "reopen") return data(await reopenSkillUpdate(s, p.userId, p.orgId, skill()));
              return data(await undoSkillUpdate(s, p.userId, p.orgId, skill()));
            }
            case "skill_settings":
              return data(
                await setSkillSettings(deps.db, p.userId, p.orgId, {
                  agentsImprove: needArgs(args, a, "agents_improve").agents_improve,
                }),
              );
            case "file_create":
              return fileOut(
                await createArtifact(svc().artifacts(), person, p.orgId, {
                  title: needArgs(args, a, "title").title,
                  content: { kind: "document", markdown: needArgs(args, a, "text").text },
                  channelId: args.channel_id ?? null,
                  folderId: args.folder_id ?? null,
                }),
              );
            case "file_upload":
              return fileOut(
                await createFileArtifact(svc().artifacts(), person, p.orgId, {
                  ...upload(),
                  title: args.title ?? args.name ?? "file",
                  channelId: args.channel_id ?? null,
                  folderId: args.folder_id ?? null,
                }),
              );
            case "file_version":
              if (args.base64)
                return fileOut(
                  await addFileVersion(svc().artifacts(), person, p.orgId, file(), {
                    ...upload(),
                    note: args.note ?? null,
                  }),
                );
              return fileOut(
                await updateArtifact(svc().artifacts(), person, p.orgId, file(), {
                  content: { kind: "document", markdown: needArgs(args, a, "text").text },
                  note: args.note ?? null,
                  baseVersion: needArgs(args, a, "version").version,
                  title: args.title,
                }),
              );
            case "file_rename":
              return fileOut(
                await renameArtifact(svc().artifacts(), person, p.orgId, file(), needArgs(args, a, "title").title),
              );
            case "file_move":
              return data({
                moved: await moveArtifacts(
                  svc().artifacts(),
                  person,
                  p.orgId,
                  needArgs(args, a, "file_ids").file_ids,
                  args.folder_id ?? null,
                ),
              });
            case "file_delete":
              confirmed(
                args,
                "The file goes to the trash: it leaves the Drive and the messages it is in, until it is restored.",
              );
              await deleteArtifact(svc().artifacts(), p.userId, p.orgId, file());
              return { id: file(), in_trash: true };
            case "file_restore":
              return data(await restoreArtifact(svc().artifacts(), p.userId, p.orgId, file()));
            case "file_purge": {
              const found = (await listDeletedArtifacts(deps.db, p.userId, p.orgId)).find((f) => f.id === file());
              confirmed(
                args,
                `Purging deletes the file${found ? ` "${found.title}"` : ""} from the trash for good, with every version.`,
              );
              await purgeArtifactNow(svc().artifacts(), p.userId, p.orgId, file());
              return { id: file(), purged: true };
            }
            case "file_sharing":
              return fileOut(
                await setFileSharing(svc().artifacts(), p.userId, p.orgId, file(), {
                  mode: needArgs(args, a, "sharing").sharing,
                  userIds: args.user_ids ?? [],
                  roleIds: args.role_ids ?? [],
                }),
              );
            case "file_access":
              return fileOut(
                await setFileAccess(svc().artifacts(), p.userId, p.orgId, file(), needArgs(args, a, "access").access),
              );
            case "file_conversation":
              return data(await openFileConversation(svc().artifacts(), p.userId, p.orgId, file()));
            case "block_state":
              return data(
                await setBlockState(svc().artifacts(), p.userId, p.orgId, file(), {
                  version: needArgs(args, a, "version").version,
                  values: needArgs(args, a, "values").values,
                }),
              );
            case "block_draw": {
              const n = needArgs(args, a, "version", "name", "options");
              return data(
                await drawBlock(svc().artifacts(), p.userId, p.orgId, file(), {
                  version: n.version,
                  name: n.name,
                  options: n.options,
                }),
              );
            }
            case "folder_create":
              return data(
                await createFolder(svc().artifacts(), person, p.orgId, {
                  name: needArgs(args, a, "name").name,
                  parentId: args.folder_id ?? null,
                }),
              );
            case "folder_update":
              return data(
                await updateFolder(svc().artifacts(), p.userId, p.orgId, file(), {
                  name: args.name,
                  parentId: args.folder_id,
                }),
              );
            case "folder_delete": {
              confirmed(
                args,
                "Deleting a folder moves the files in it to the trash; files you may not delete move up.",
              );
              const deleted = await deleteFolder(svc().artifacts(), p.userId, p.orgId, file());
              return data({ ...deleted, files: await withoutConfidential(deps, p, deleted.files) });
            }
            case "live_create":
              return fileOut(
                await createLiveFile(svc().liveDeps(), person, p.orgId, {
                  kind: needArgs(args, a, "kind").kind,
                  title: needArgs(args, a, "title").title,
                  channelId: args.channel_id ?? null,
                }),
              );
            case "live_rename":
              return fileOut(
                await renameLiveFile(svc().artifacts(), person, p.orgId, file(), needArgs(args, a, "title").title),
              );
            case "live_duplicate":
              return fileOut(
                await duplicateLiveFile(svc().artifacts(), person, p.orgId, file(), { title: args.title }),
              );
            case "live_save_version": {
              await requireLiveFile(svc().artifacts(), person, p.orgId, file(), { write: true });
              const version = await svc()
                .live()
                .checkpoint(p.orgId, file(), {
                  author: { type: "person", id: p.userId },
                  note: args.note || undefined,
                  force: true,
                });
              return { id: file(), version };
            }
            case "live_restore_version": {
              await requireLiveFile(svc().artifacts(), person, p.orgId, file(), { write: true });
              const version = await svc()
                .live()
                .restore(p.orgId, file(), needArgs(args, a, "version").version, { type: "person", id: p.userId });
              return { id: file(), version };
            }
            case "live_resolve_comment":
              return data({
                resolved: await resolveComment(
                  { db: deps.db, pubsub: deps.pubsub },
                  { type: "person", userId: p.userId },
                  p.orgId,
                  needArgs(args, a, "message_id").message_id,
                  args.resolved ?? true,
                ),
              });
            case "live_ask_agent": {
              await requireLiveFile(svc().artifacts(), person, p.orgId, file());
              const sent = await askAgentAbout(
                { ...svc().liveDeps(), pubsub: deps.pubsub, judge: deps.judge, talker: deps.talker },
                p.userId,
                p.orgId,
                file(),
                { agentId: needArgs(args, a, "agent").agent, text: needArgs(args, a, "text").text },
              );
              deps.wakeWorkers?.();
              return { id: sent.id, channel_id: sent.channelId, thread_id: sent.threadId ?? null };
            }
            case "live_from_office":
              return fileOut(await openAsLive(svc().liveDeps(), person, p.orgId, file()));
          }
        },
      );
    },
  );
}
