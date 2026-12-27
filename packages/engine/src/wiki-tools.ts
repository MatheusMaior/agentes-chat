import { and, eq, inArray, isNull, schema } from "@agenteschat/db";
import { type ActionRecord, actWithUndo } from "./agent-actions";
import { getAgentCached } from "./agents";
import { agentRoom } from "./artifacts";
import { canTalkTo, REACH_COLUMNS, speakerFor } from "./audience";
import { runAuthorityById } from "./authority";
import { ForbiddenError, NotFoundError } from "./errors";
import { cutText } from "./format";
import { can, getMembership } from "./organizations";
import { chosenAudience, personBehindCall, routineCreatorOfCall, visibleToField, wikiActorOfCall } from "./requester";
import { isRightHand } from "./right-hand";
import { audienceOfConversation } from "./task-access";
import { REFUSALS } from "./tools/run-policy";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import {
  appendToWikiPage,
  createWikiPage,
  getWikiPage,
  recordWikiReads,
  searchWiki,
  updateWikiPage,
  type WikiActor,
  type WikiDeps,
  wikiHiddenHere,
  wikiIndex,
  wikiPageHeld,
} from "./wiki";
import { RESTRICTED_HERE, sendHeldToDm } from "./wiki-dm";
import { inWorkspaceWords } from "./workspace-mode";

/** `search_wiki` as a personal workspace's agents read it (ADR 0159). */
const WIKI_PERSONAL = {
  search_wiki:
    "Search this workspace's wiki (what the person keeps written down: notes, decisions, how-tos, lists). Returns pages with their [[link]] to cite.",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});

/** In place of "Page not found" when only this conversation's audience keeps the page from the run. */
export const WIKI_PAGE_HIDDEN_HERE =
  "This wiki page exists, but it is hidden in this conversation: its audience is narrower than the people here. Don't say it doesn't exist or guess what it says. It can be read or edited from a conversation whose members are all in its audience, such as a DM with one of its owners.";

/** The same words for a page that doesn't exist and one this run may not know of. */
export const WIKI_PAGE_NOT_FOUND =
  "No wiki page with that title or slug that you may read here. Look for it with search_wiki or list_wiki_pages, and don't ask for the same one again: if they don't show it, tell the person you can't find a page of that name.";

/** Added to the index when pages of the folder exist that this conversation's audience keeps from the run. */
export const WIKI_FOLDER_HIDDEN_HERE =
  "Some wiki pages here are hidden in this conversation: their audience is narrower than the people here. Don't say they don't exist. They can be read or edited from a conversation whose members are all in their audience, such as a DM with one of their owners.";

/** Shown when an agent tries to write with nobody who could have asked. */
export const WIKI_WRITE_REFUSAL =
  "Not allowed: nobody asked for this, or the person who asked can't edit the wiki. An agent writes to the wiki when a person who may asks for it, or a routine a person set up says so. Offer to save it instead.";

/**
 * The receipt of a wiki edit (none when the text came out the same). Everyone in the channel sees it, so a restricted
 * page goes without its title or slug.
 */
const wikiEdit = (
  p: { id: string; title: string; slug: string; version: number; audience: unknown },
  before: number,
): ActionRecord | null =>
  p.version === before
    ? null
    : {
        kind: "wiki.page_edited" as const,
        target: p.audience
          ? { type: "wiki_page" as const, id: p.id }
          : { type: "wiki_page" as const, id: p.id, title: p.title, slug: p.slug },
        params: p.audience ? { restricted: true } : { title: p.title, slug: p.slug },
        before: { version: before },
        after: { version: p.version },
      };

const heldRun = (ctx: ToolContext) => ({
  orgId: ctx.orgId,
  agentId: ctx.agentId,
  channelId: ctx.channelId,
  runId: ctx.runId,
  triggerMessageId: ctx.triggerMessageId,
});

/**
 * The org wiki for agents (ADR 0023): `search_wiki` and `read_wiki_page`
 * (`wiki:read`), `create_wiki_page`, `update_wiki_page` and `link_to_wiki`
 * (`wiki:write`). Writes need a person's request (the trigger message, or a
 * routine's instructions: its creator's), and every version records
 * "by {agent}, at {person}'s request".
 */
export function createWikiToolSource(deps: Omit<WikiDeps, "db">): ToolSource {
  const wiki = (ctx: ToolContext): WikiDeps => ({ ...deps, db: ctx.db });
  const pageRef = { type: "string", minLength: 1, maxLength: 200, description: "Page title or slug" };

  async function writer(ctx: ToolContext): Promise<Extract<WikiActor, { type: "agent" }> | null> {
    // A routine's instructions are its creator's request, in a room no person reads: a run its report woke sits in a
    // conversation, whose private text is no routine's to publish. An agent's own message is nobody's.
    const inRoom = await agentRoom(ctx.db, ctx.orgId, ctx.channelId);
    const userId = (await personBehindCall(ctx)) ?? (inRoom ? await routineCreatorOfCall(ctx) : null);
    // A run stays its person's for good: someone who left asks for nothing.
    const membership = userId ? await getMembership(ctx.db, userId, ctx.orgId) : null;
    if (!userId || !membership) return null;
    // The right hand writes as its person could (ADR 0137 amendment of 2026-11-07): never past their `edit_wiki`.
    if (!can(membership, "edit_wiki") && isRightHand(await getAgentCached(ctx.db, ctx.orgId, ctx.agentId))) return null;
    return { type: "agent", agentId: ctx.agentId, requestedByUserId: userId, channelId: ctx.channelId };
  }

  const pageFailed = async (error: unknown, ctx: ToolContext, ref: string): Promise<ToolOutput> => {
    if (error instanceof NotFoundError) {
      const hidden = await wikiHiddenHere(ctx.db, await wikiActorOfCall(ctx), ctx.orgId, { ref });
      return { content: hidden ? WIKI_PAGE_HIDDEN_HERE : WIKI_PAGE_NOT_FOUND, isError: true };
    }
    const actor = error instanceof ForbiddenError && error.code === "wiki.edit_limited" ? await writer(ctx) : null;
    return actor ? { content: await editRefused(ctx, actor, ref), isError: true } : failed(error);
  };

  /** Why this run can't change a page it reads, and who can: the same lists the page shows to everyone who sees it. */
  const editRefused = async (ctx: ToolContext, actor: Extract<WikiActor, { type: "agent" }>, ref: string) => {
    const { agentEditorIds } = await getWikiPage(ctx.db, actor, ctx.orgId, ref);
    const way = "Someone who may edit the page, or an administrator, changes that on the page, under who can edit it.";
    if (!agentEditorIds || agentEditorIds.includes(ctx.agentId))
      return `Not saved: the person you work for isn't among the people who can edit this page. ${way} Tell them, and don't try again until then.`;
    const { agents } = schema;
    const listed = agentEditorIds.length
      ? await ctx.db
          .select({ handle: agents.handle, ...REACH_COLUMNS })
          .from(agents)
          .where(and(eq(agents.orgId, ctx.orgId), inArray(agents.id, agentEditorIds), isNull(agents.archivedAt)))
      : [];
    const talks = await speakerFor(ctx.db, ctx.orgId, actor.requestedByUserId);
    const names = listed.filter((a) => canTalkTo(a, actor.requestedByUserId, talks)).map((a) => `@${a.handle}`);
    return `Not saved: you can read this page, but you aren't among the agents that can edit it. ${names.length ? `These can: ${names.join(", ")}. ` : ""}${way} Say so to the person, and don't try again until then.`;
  };

  const tools: ToolDefinition[] = [
    {
      name: "list_wiki_pages",
      description:
        "Browse the wiki index by folder and title, without a search term. Use each slug with read_wiki_page.",
      scope: "wiki:read",
      everyMember: true,
      inputSchema: {
        type: "object",
        properties: {
          folder: { type: "string", maxLength: 200, description: "Folder path including its subfolders." },
          offset: { type: "integer", minimum: 0, maximum: 2_147_483_647 },
        },
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const actor = await wikiActorOfCall(ctx);
          const offset = typeof input.offset === "number" ? input.offset : 0;
          const index = await wikiIndex(ctx.db, actor, ctx.orgId, { folder: str(input.folder), offset });
          const hidden =
            offset === 0 && (await wikiHiddenHere(ctx.db, actor, ctx.orgId, { folder: str(input.folder) }));
          if (!hidden) return { content: index || "No wiki pages here." };
          return { content: [index, WIKI_FOLDER_HIDDEN_HERE].filter(Boolean).join("\n\n") };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "search_wiki",
      description: "Search the team's wiki (processes, decisions, guides). Cite pages by their [[link]].",
      scope: "wiki:read",
      everyMember: true,
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", minLength: 1, maxLength: 300 } },
        required: ["query"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const actor = await wikiActorOfCall(ctx);
          // A page this conversation may not read is simply not a match; only naming or opening it goes by DM.
          const pages = await searchWiki(wiki(ctx), actor, ctx.orgId, str(input.query), 8);
          if (pages.length === 0) return { content: "No wiki pages match." };
          return {
            content: pages
              .map(
                (p) =>
                  `- [[${p.title}]] (${p.folder ? `${p.folder}/` : ""}${p.slug}, v${p.version}): ${cutText(p.body.replace(/\s+/g, " "), 200)}`,
              )
              .join("\n"),
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "read_wiki_page",
      description: "Read a wiki page, its version and backlinks.",
      scope: "wiki:read",
      everyMember: true,
      inputSchema: {
        type: "object",
        properties: {
          page: pageRef,
          offset: {
            type: "integer",
            minimum: 0,
            maximum: 200_000,
            description: "Resume at the returned character offset.",
          },
        },
        required: ["page"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const actor = await wikiActorOfCall(ctx);
          if (
            (await wikiPageHeld(ctx.db, actor, ctx.orgId, str(input.page))) &&
            (await sendHeldToDm({ db: ctx.db, pubsub: deps.pubsub }, heldRun(ctx)))
          ) {
            return { content: RESTRICTED_HERE };
          }
          const p = await getWikiPage(ctx.db, actor, ctx.orgId, str(input.page));
          await recordWikiReads(ctx.db, {
            orgId: ctx.orgId,
            agentId: ctx.agentId,
            runId: ctx.runId,
            channelId: ctx.channelId,
            pageIds: [p.id],
            kind: "opened",
          });
          const backlinks = p.backlinks.filter((b) => b.kind === "page").map((b) => `[[${b.title}]]`);
          const offset = typeof input.offset === "number" ? input.offset : 0;
          const part = cutText(p.body.slice(offset), 40_000);
          const next = offset + part.length;
          return {
            content: [
              `# ${p.title} (slug ${p.slug}, version ${p.version}${p.folder ? `, folder ${p.folder}` : ""}${p.locked ? ", locked" : ""}${p.canEdit ? "" : ", read-only for you"})`,
              p.tags.length ? `Tags: ${p.tags.join(", ")}` : "",
              part,
              next < p.body.length ? `Continues: read_wiki_page with offset ${next}.` : "",
              backlinks.length ? `Linked from: ${backlinks.join(", ")}` : "",
            ]
              .filter(Boolean)
              .join("\n\n"),
          };
        } catch (error) {
          return pageFailed(error, ctx, str(input.page));
        }
      },
    },
    {
      name: "create_wiki_page",
      description:
        "Create a wiki page. ONLY when a person asks you to save or document something in the wiki in the current message, or your routine's instructions say so; never on your own. Use [[Title]] to link other pages.",
      scope: "wiki:write",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", minLength: 1, maxLength: 200 },
          body: { type: "string", maxLength: 200_000, description: "Markdown" },
          folder: { type: "string", maxLength: 200, description: 'e.g. "Engenharia/Backend"' },
          tags: { type: "array", items: { type: "string", maxLength: 40 }, maxItems: 20 },
          note: { type: "string", maxLength: 300, description: "What and why (shown in the history)" },
          visible_to: visibleToField,
        },
        required: ["title", "body"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        const actor = await writer(ctx);
        if (!actor) return { content: WIKI_WRITE_REFUSAL, isError: true };
        try {
          const audience =
            (await chosenAudience(ctx, input.visible_to)) ?? (await audienceOfConversation(ctx.db, ctx.channelId));
          const p = await actWithUndo(
            ctx,
            (db) =>
              createWikiPage({ ...wiki(ctx), db }, actor, ctx.orgId, {
                audience,
                title: str(input.title),
                body: str(input.body),
                folder: str(input.folder) || undefined,
                tags: Array.isArray(input.tags) ? (input.tags as string[]) : undefined,
                note: str(input.note) || undefined,
              }),
            (page) => ({
              kind: "wiki.page_created",
              target: { type: "wiki_page", id: page.id, title: page.title, slug: page.slug },
              params: { title: page.title, slug: page.slug },
              after: { version: page.version },
            }),
          );
          return {
            content: `Created [[${p.title}]] (slug ${p.slug}, version 1). Link it in your reply as [[${p.title}]]. Who sees it: ${p.audience ? "only the people chosen" : "everyone in the workspace"}, and administrators. Say so in your reply; they can change it on the page.`,
            data: { wikiPageId: p.id, slug: p.slug },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "update_wiki_page",
      description:
        "Change a wiki page: append text (at the end or to a section) or rewrite one section (`replace_section`), or the whole page (`replace`, needs `base_version` from read_wiki_page). ONLY when a person asks in the current message or your routine's instructions say so.",
      scope: "wiki:write",
      inputSchema: {
        type: "object",
        properties: {
          page: pageRef,
          mode: { enum: ["append", "replace_section", "replace"] },
          content: { type: "string", minLength: 1, maxLength: 200_000, description: "Markdown" },
          section: { type: "string", maxLength: 200, description: "Heading text (without #)" },
          base_version: { type: "integer", minimum: 1 },
          note: { type: "string", maxLength: 300 },
        },
        required: ["page", "mode", "content"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        const actor = await writer(ctx);
        if (!actor) return { content: WIKI_WRITE_REFUSAL, isError: true };
        try {
          const mode = str(input.mode);
          const page = str(input.page);
          // A DM copy that only answers changes only a page hidden where they asked: anything else is the run there's.
          const authority = ctx.runId ? await runAuthorityById(ctx.db, ctx.orgId, ctx.runId) : null;
          const answerOnly = authority?.kind === "person" ? authority.answerOnly : undefined;
          if (
            answerOnly &&
            !(await wikiPageHeld(ctx.db, { ...actor, channelId: answerOnly.channelId }, ctx.orgId, page))
          )
            return { content: REFUSALS.answerOnly, isError: true };
          if (mode === "replace" && typeof input.base_version !== "number") {
            return { content: "Read the page first and pass its version as base_version.", isError: true };
          }
          if (mode === "replace_section" && !str(input.section)) {
            return { content: "replace_section needs `section`.", isError: true };
          }
          let before = 0;
          const p = await actWithUndo(
            ctx,
            async (db) => {
              const deps = { ...wiki(ctx), db };
              before = (await getWikiPage(db, actor, ctx.orgId, page)).version;
              return mode === "replace"
                ? updateWikiPage(deps, actor, ctx.orgId, page, {
                    baseVersion: input.base_version as number,
                    body: str(input.content),
                    note: str(input.note) || undefined,
                  })
                : appendToWikiPage(deps, actor, ctx.orgId, page, {
                    text: str(input.content),
                    section: str(input.section) || null,
                    mode: mode === "replace_section" ? "replace_section" : "append",
                    note: str(input.note) || undefined,
                  });
            },
            (saved) => wikiEdit(saved, before),
          );
          return {
            content: `Saved [[${p.title}]] as version ${p.version}.`,
            data: { wikiPageId: p.id, slug: p.slug, version: p.version },
          };
        } catch (error) {
          return pageFailed(error, ctx, str(input.page));
        }
      },
    },
    {
      name: "link_to_wiki",
      description:
        'Add links from one wiki page to others (in its "See also" section, or `section`: name it in the page\'s language, e.g. "Veja também"). ONLY when a person or your routine\'s instructions ask.',
      scope: "wiki:write",
      inputSchema: {
        type: "object",
        properties: {
          page: pageRef,
          to: { type: "array", items: { type: "string", minLength: 1, maxLength: 200 }, minItems: 1, maxItems: 20 },
          section: { type: "string", maxLength: 200 },
        },
        required: ["page", "to"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        const actor = await writer(ctx);
        if (!actor) return { content: WIKI_WRITE_REFUSAL, isError: true };
        try {
          const targets = (input.to as string[]).map((t) => t.replace(/[[\]]/g, "").trim()).filter(Boolean);
          let before = 0;
          const p = await actWithUndo(
            ctx,
            async (db) => {
              before = (await getWikiPage(db, actor, ctx.orgId, str(input.page))).version;
              return appendToWikiPage({ ...wiki(ctx), db }, actor, ctx.orgId, str(input.page), {
                text: targets.map((t) => `- [[${t}]]`).join("\n"),
                section: str(input.section) || "See also",
              });
            },
            (saved) => wikiEdit(saved, before),
          );
          return {
            content: `Linked [[${p.title}]] to ${targets.map((t) => `[[${t}]]`).join(", ")}.`,
            data: { wikiPageId: p.id },
          };
        } catch (error) {
          return pageFailed(error, ctx, str(input.page));
        }
      },
    },
  ];
  // A personal workspace (ADR 0159): the same wiki, kept by one person (and maybe their family).
  return { name: "wiki", tools: async (ctx) => inWorkspaceWords(ctx.db, ctx.orgId, tools, WIKI_PERSONAL) };
}
