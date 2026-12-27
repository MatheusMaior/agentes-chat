import type { PubSub } from "@agenteschat/adapters";
import { and, asc, eq, inArray, isNotNull, isNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { recordAgentActions } from "./agent-actions";
import { fedByInbound, fedByWebhook, runAuthorityById } from "./authority";
import { sniffModelImage } from "./avatars";
import { readsOrMayJoin } from "./channels";
import { cardPlace } from "./consultations";
import { askedFor, settleRequested } from "./context/asked";
import { learnTrust, ownWords } from "./context/learn";
import { changeSkillAsAgent, createSkillAsAgent, createSkillFromRoutine } from "./context/learned-skills";
import { askedWords, proposeSettings } from "./context/proposals";
import type { ContextDeps } from "./context/summaries";
import { memoryResult, showRows } from "./context/tools";
import { corvusRoutineSkillCreationEnabled } from "./corvus";
import { ForbiddenError } from "./errors";
import { publishAgentsChanged, publishMessageCreated } from "./events";
import { copyToComputer, type StoredFile } from "./file-pulls";
import { cutText, formatBytes } from "./format";
import type { Judge } from "./judge";
import { insertMessage, messageView } from "./messages";
import { cardAskGroup, notifyCardWaits } from "./notification-producers";
import { can, getMembership } from "./organizations";
import { personBehindCall, personLocale } from "./requester";
import { bodyCode } from "./run-tools";
import { replyThreadOf } from "./runs";
import { type SandboxDeps, withSandbox } from "./sandbox";
import { sessionFolder, shownPath } from "./session-paths";
import { cardsLeft, hopOf, NOBODY_READS, REQUEST_SETTINGS_TOOL, whoActs } from "./setup-tools";
import { recordSkillUse } from "./skill-library";
import { changeSkillScope, requireOwnSkill, type SkillScope } from "./skill-scope";
import { updateSkillFromSource } from "./skill-updates";
import {
  agentSkillByName,
  importPickedSkills,
  importSkillFromUrl,
  importSkillsFromFile,
  notKeptReason,
  parseGithubUrl,
  personalSkillsOn,
  SKILL_LIMITS,
  SKILLS_PER_ARCHIVE,
  type SkillDeps,
  type SkillDetail,
  type SkillPick,
  skillFile,
  skillFilesOf,
  skillHolders,
  skillPersonMayChange,
  skillZipOfFile,
} from "./skills";
import { notSaidOnSurface, surfaceSetup, undoOnSurface, waitsInApp } from "./surfaces/setup-words";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";

export const OFFER_INSTALL_SKILL_TOOL = "offer_install_skill";
/** A skill of the agent's own, made when a person asks (ADR 0120, addendum of 2026-11-14). */
export const CREATE_SKILL_TOOL = "create_skill";
export const CHANGE_SKILL_SCOPE_TOOL = "change_skill_scope";
export const UPDATE_SKILL_FROM_SOURCE_TOOL = "update_skill_from_source";
/** An install card's `bodyCode` (`chat.body.action_install_skill`), and an update card's (`action_update_skills`). */
export const INSTALL_SKILL_CARD = "action_install_skill";
export const UPDATE_SKILLS_CARD = "action_update_skills";
/** Skills one `update_skill_from_source` reads (each a repository's archive), the least recently read first. */
export const MAX_SKILL_UPDATES_PER_CALL = 10;

/**
 * "Instalar skill": its button opens the app's install dialog with the skill read, from its GitHub link (`url`) or from
 * a .zip sent in the conversation (`file`, its Drive id, its `name` and the `skills` its SKILL.md files name), to pick
 * and install.
 */
export interface InstallSkillCard {
  kind: "install_skill";
  forUserId: string | null;
  params: { url: string; why: string } | { file: string; name: string; skills: string[]; why: string };
}

/**
 * "Atualizar skills": the skills to update from their links, or whose update waits because it changes what runs; its
 * buttons open each one in Skills, where who manages skills updates it or applies what waits.
 */
export interface UpdateSkillsCard {
  kind: "update_skills";
  forUserId: string | null;
  params: { skillIds: string[]; why: string };
}

/** What a skill's GitHub link names, before it is read: its folder, else its repository. */
function skillNameOfLink(url: string) {
  const { repo, path } = parseGithubUrl(url);
  return (
    path
      .replace(/(^|\/)SKILL\.md$/i, "")
      .split("/")
      .filter(Boolean)
      .pop() ?? repo
  );
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});

/** Only this person's answer to this skill's card counts. A later call can't turn "Just me" into "The whole team". */
async function skillAudience(
  ctx: ToolContext,
  person: string,
  names: string[],
  tool: string,
): Promise<{ scope?: SkillScope; askedAt: Date } | undefined> {
  const { agentQuestions: q, agentRunSteps: step } = schema;
  const [card] = await ctx.db
    .select({ status: q.status, answer: q.answer, choices: q.choices, by: q.answeredByUserId, askedAt: q.createdAt })
    .from(q)
    .innerJoin(
      step,
      and(
        eq(step.orgId, q.orgId),
        eq(step.runId, q.runId),
        eq(step.kind, "tool_call"),
        sql`${step.data}->>'toolUseId' = ${q.toolUseId}`,
      ),
    )
    .where(
      and(
        eq(q.orgId, ctx.orgId),
        eq(q.runId, ctx.runId),
        eq(q.agentId, ctx.agentId),
        sql`${step.data}->>'name' = ${tool}`,
        inArray(sql<string>`${step.data}->'input'->>'name'`, names),
      ),
    )
    .orderBy(sql`${q.createdAt} desc`)
    .limit(1);
  if (card) {
    if (card.status !== "answered" || card.by !== person || !card.answer)
      throw new ForbiddenError("The person did not choose an audience. Nothing saved. Do not guess or ask again.");
    // A choice can carry a note in parentheses.
    const picked = card.choices?.findIndex(
      (choice) => card.answer === choice || card.answer?.startsWith(`${choice} (`),
    );
    // For a typed answer the agent can pass the scope the person named.
    return { scope: picked === 0 ? "personal" : picked === 1 ? "team" : undefined, askedAt: card.askedAt };
  }
  return undefined;
}

async function askSkillAudience(ctx: ToolContext, person: string, name: string): Promise<ToolOutput> {
  const locale = await personLocale(ctx.db, person);
  return {
    content: "",
    waitForAnswer: {
      kind: "skill",
      text: serverText(locale, "skills.personal.askScope", { name }),
      choices: [serverText(locale, "skills.teach.forMe"), serverText(locale, "skills.teach.forTeam")],
      requestedForUserId: person,
    },
  };
}

/** How an agent asks for a skill installed here that it doesn't have on: its own settings card, never by hand. */
const ASK_FOR_SKILL = `ask for it with ${REQUEST_SETTINGS_TOOL} (add_skills).`;

/** Why a skill isn't one of the agent's, with the way to get it when it is installed here. */
async function notYours(ctx: ToolContext, name: string): Promise<ToolOutput> {
  const [installed] = await ctx.db
    .select({ name: schema.skills.name })
    .from(schema.skills)
    .where(
      and(
        eq(schema.skills.orgId, ctx.orgId),
        eq(schema.skills.slug, name.trim().toLowerCase()),
        isNull(schema.skills.deletedAt),
        isNull(schema.skills.ownerUserId),
      ),
    );
  return {
    content: installed
      ? `The skill ${installed.name} is installed here but not on for you: ${ASK_FOR_SKILL}`
      : `No skill named ${name} is enabled for you.`,
    isError: true,
  };
}

export const LOAD_SKILL_TOOL = "load_skill";

/**
 * A skill this run reads: one of the agent's own, else one the person behind the run may change (`managed`), so the
 * agent reads and fixes other agents' skills for who manages them.
 */
async function skillToRead(ctx: ToolContext, name: string) {
  const mine = await agentSkillByName(ctx.db, ctx.orgId, ctx.agentId, name, ctx.runId);
  if (mine) return { skill: mine, managed: false };
  const person = await personBehindCall(ctx);
  const skill = person ? await skillPersonMayChange(ctx.db, ctx.orgId, name, person) : null;
  return skill ? { skill, managed: true } : null;
}

const OFFSET_INPUT = { type: "integer", minimum: 0, maximum: 2_147_483_647 };

/** A skill's text from `input.offset` on, as much as one call shows; more left says the offset that goes on. */
function pageOf(text: string, input: Record<string, unknown>): string {
  const offset = typeof input.offset === "number" ? input.offset : 0;
  const part = cutText(text.slice(offset), SKILL_LIMITS.fileReadChars);
  const next = offset + part.length;
  const left = text.length - next;
  return left > 0 && part ? `${part}\n[${left} more characters: call this again with offset ${next}]` : part;
}

/** The files `load_skill` names one by one: the list goes into the conversation of every run that loads the skill. */
const LISTED_FILES = 100;

/** A skill's files for its agent, one a line. Past `LISTED_FILES`, the shallowest ones, and the rest as their folders. */
function skillFileList(files: Awaited<ReturnType<typeof skillFilesOf>>) {
  if (files.length === 0) return "(no files)";
  const line = (f: (typeof files)[number]) => {
    if (f.status === "stored") return `- ${f.path} (${f.mime}, ${formatBytes(f.size)})`;
    if (f.status === "script") {
      return `- ${f.path} (script: runs with run_skill_script if you have the code environment; its content is not shown)`;
    }
    return `- ${notKeptReason(f, files)}`;
  };
  if (files.length <= LISTED_FILES) return files.map(line).join("\n");
  const depth = (path: string) => path.split("/").length;
  const shallow = [...files].sort((a, b) => depth(a.path) - depth(b.path));
  const folded = new Map<string, number>();
  for (const f of shallow.slice(LISTED_FILES)) {
    const folder = `${f.path.split("/").slice(0, -1).slice(0, 2).join("/") || "."}/`;
    folded.set(folder, (folded.get(folder) ?? 0) + 1);
  }
  const folders = [...folded].map(
    ([path, count]) => `- ${path} (${count} more, read_skill_file on this path lists them)`,
  );
  return [...shallow.slice(0, LISTED_FILES).map(line), ...folders].join("\n");
}

/**
 * Skills through the Tool Gateway (`skills:read`, on by default):
 * `load_skill` returns a skill's instructions and its files, and
 * `read_skill_file` one of them: text as text, an image as an image on a model brain, and on a computer brain (or
 * any file that isn't text) the file saved to `.skills/{name}/` on the agent's computer, where its own tools open it.
 * Only skills enabled for the agent; scripts are never shown: `run_skill_script` (sandbox tools, ADR 0021) runs them.
 * `computer`: reaching the agent's computer (none: files that aren't text are described only).
 */
export function createSkillToolSource(
  deps: SkillDeps & { pubsub?: PubSub; judge?: Judge; computer?: SandboxDeps; context?: ContextDeps },
): ToolSource {
  /**
   * Saves a skill's file on the agent's computer: its path there, and the code session's folder it went in
   * (ADR 0215 §3; `pathIn` places it from that folder, null outside a session), or why it couldn't be.
   */
  const saveOnComputer = async (ctx: ToolContext, pathIn: (at: string | null) => string, file: StoredFile) => {
    const computer = deps.computer;
    if (!computer) return { why: "There is no computer here to save it on." };
    const pull = { db: ctx.db, blobs: deps.blobs, publicUrl: computer.publicUrl };
    return withSandbox(computer, ctx, async (c) => {
      const at = sessionFolder(ctx, c);
      const path = pathIn(at);
      await copyToComputer(pull, ctx, c, path, file);
      return { saved: path, at };
    }).catch((error: unknown) => ({ why: error instanceof Error ? error.message : String(error) }));
  };
  /** Posts an install or update card where it goes (`cardPlace`). */
  const postCard = async (
    ctx: ToolContext,
    at: { channelId: string; threadId: string | null },
    body: string,
    code: string,
    card: InstallSkillCard | UpdateSkillsCard,
  ) => {
    const message = await insertMessage(ctx.db, {
      orgId: ctx.orgId,
      ...at,
      author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: await hopOf(ctx) },
      body,
      meta: { ...bodyCode(code), actionCard: card },
    });
    if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(message));
    return message;
  };
  /** Posts the install card (`offer_install_skill`), a link's or a .zip's, where someone who may install skills reads it. */
  const offerInstall = async (
    ctx: ToolContext,
    body: string,
    params: InstallSkillCard["params"],
  ): Promise<ToolOutput> => {
    const at = await cardPlace(ctx);
    if (!at) return NOBODY_READS;
    const forUserId = await personBehindCall(ctx);
    const acts = await whoActs(ctx, forUserId, "manage_agents", at.channelId);
    if (!acts) {
      return {
        content:
          "Nothing was posted: installing skills is for people who manage agents, and none of them can open this conversation. Tell the person, and offer to ask one (request_approval, or in a channel an admin reads).",
        isError: true,
      };
    }
    const full = await cardsLeft(ctx);
    if (full) return full;
    const message = await postCard(ctx, at, body, INSTALL_SKILL_CARD, { kind: "install_skill", forUserId, params });
    await notifyCardWaits(
      { db: ctx.db, pubsub: deps.pubsub },
      {
        orgId: ctx.orgId,
        messageId: message.id,
        ...at,
        agentId: ctx.agentId,
        forUserId,
        needs: "manage_agents",
        groupKey: cardAskGroup(message.id),
        why: params.why,
        of: { action: "install_skill", label: "url" in params ? skillNameOfLink(params.url) : params.name },
      },
    ).catch(() => {});
    return {
      content: `Posted the card to install the skill: a person picks and installs it in the app's dialog.${acts === "person" ? "" : " The person who asked can't install skills: someone who manages agents here does it from the card. Say so."} Installed from the card, it goes on for you too. Don't install it anywhere yourself, and don't say it's installed until it shows in your skills.`,
      data: { actionCard: { messageId: message.id } },
    };
  };
  /**
   * On a surface turn, at the person's own words: installed at once as them, as the install dialog does (their right to
   * manage agents, the skill on for this agent), each new skill with a receipt whose Undo removes it. `card`: the
   * app's install card, for when the check of their words waits on the plan this turn holds.
   */
  const installOnSurface = async (
    ctx: ToolContext,
    at: { person: string; name: string },
    from: { url: string } | { fileId: string },
    paths: string[] | undefined,
    card: () => Promise<ToolOutput>,
  ): Promise<ToolOutput> => {
    if (!can(await getMembership(ctx.db, at.person, ctx.orgId), "manage_agents"))
      return {
        content: "Nothing was installed: installing skills is for people who manage agents here. Say so in one line.",
        isError: true,
      };
    const source = "url" in from ? from.url : "the .zip sent here";
    const asked = await askedFor(
      deps.context,
      ctx,
      at.person,
      `Install the skill from ${source}`,
      "url" in from ? from.url : "",
    );
    if (asked === "no") return notSaidOnSurface(at.name, "a skill");
    if (asked === "busy") {
      const out = await card();
      return out.isError ? out : { ...out, content: `${out.content}${waitsInApp(at.name)}` };
    }
    const options = { forAgentId: ctx.agentId };
    let got: SkillDetail | SkillPick | SkillDetail[];
    try {
      got =
        "url" in from
          ? paths
            ? await importPickedSkills(deps, at.person, ctx.orgId, from.url, paths, options)
            : await importSkillFromUrl(deps, at.person, ctx.orgId, from.url, options)
          : await importSkillsFromFile(deps, at.person, ctx.orgId, from.fileId, { ...options, paths });
    } catch (error) {
      // Their right to manage agents was checked above: this is the link or the file refusing them.
      if (!(error instanceof ForbiddenError)) throw error;
      return { content: `Nothing was installed: ${error.message}. Say so in one line.`, isError: true };
    }
    if (!Array.isArray(got) && "choices" in got) {
      const listed = got.choices.map((c) => `- ${c.name} (path: ${c.path}): ${cutText(c.description, 160)}`);
      return {
        content: `Nothing was installed yet: it holds several skills.\n${listed.join("\n")}\nAsk which they want, then call this again with their \`paths\`.`,
      };
    }
    const installed = Array.isArray(got) ? got : [got];
    // A name already installed became a new version of it: Undo would remove the skill, not bring the old one back.
    const fresh = installed.filter((k) => k.version === 1);
    await recordAgentActions(
      ctx.db,
      ctx,
      fresh.map((k) => ({
        kind: "skill.created" as const,
        target: { type: "skill" as const, id: k.id, title: k.name },
        params: { name: k.name, asked: true },
        before: null,
        after: { skillId: k.id, noteIds: [] },
      })),
    );
    const replaced = installed.filter((k) => k.version !== 1).map((k) => k.name);
    return {
      content: `Installed at once, as they asked, and on for you: ${installed.map((k) => k.name).join(", ")}.${replaced.length ? ` ${replaced.join(", ")} replaced the version installed before, which Undo doesn't bring back: say so.` : ""} ${undoOnSurface()}`,
    };
  };
  /** The install card for a .zip sent in the conversation, read as the agent reads it: only one with a skill in it. */
  const offerFromFile = async (ctx: ToolContext, fileId: string, why: string): Promise<ToolOutput> => {
    let zip: Awaited<ReturnType<typeof skillZipOfFile>>;
    try {
      zip = await skillZipOfFile(
        { db: ctx.db, blobs: deps.blobs },
        {
          type: "agent",
          agentId: ctx.agentId,
          channelId: ctx.channelId,
          threadId: replyThreadOf(ctx),
          runId: ctx.runId,
        },
        ctx.orgId,
        fileId,
      );
    } catch (error) {
      return {
        content: `Nothing was posted: ${error instanceof Error ? error.message : String(error)}. \`file\` is a .zip sent in this conversation, by the id read_artifact names.`,
        isError: true,
      };
    }
    if (zip.skillFiles === 0) {
      return {
        content: `Nothing was posted: ${zip.name} holds no SKILL.md, so no skill installs from it. Tell the person what it holds instead.`,
        isError: true,
      };
    }
    const installed =
      zip.names.length === 0
        ? []
        : await ctx.db
            .select({ name: schema.skills.name })
            .from(schema.skills)
            .where(
              and(
                eq(schema.skills.orgId, ctx.orgId),
                inArray(schema.skills.name, zip.names),
                isNull(schema.skills.deletedAt),
                isNull(schema.skills.ownerUserId),
              ),
            );
    if (zip.names.length > 0 && installed.length >= zip.names.length && zip.skillFiles === zip.names.length) {
      const names = installed.map((k) => k.name).join(", ");
      return {
        content: `${zip.name} is already installed here (${names}). To replace it with this .zip, a person who manages skills uploads it on the Skills page; to use one that isn't on for you, ${ASK_FOR_SKILL}`,
        isError: true,
      };
    }
    return offerInstall(ctx, `Install the skill${zip.skillFiles > 1 ? "s" : ""} in ${zip.name}: ${why}`, {
      file: fileId,
      name: zip.name,
      skills: zip.names,
      why,
    });
  };
  const tools: ToolDefinition[] = [
    {
      name: LOAD_SKILL_TOOL,
      description:
        "Load one of your skills (from 'Available skills') before doing a task it covers: returns its instructions and the files you can read. When the person who asked manages skills, it also reads any skill of the workspace, to change it or give it to agents. A long one goes on at `offset`.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", minLength: 1, maxLength: 64 }, offset: OFFSET_INPUT },
        required: ["name"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const found = await skillToRead(ctx, str(input.name));
          if (!found) return notYours(ctx, str(input.name));
          const { skill } = found;
          const list = skillFileList(await skillFilesOf(ctx.db, skill));
          const body = pageOf(skill.body, input);
          if (found.managed) {
            const holders = await skillHolders(ctx.db, ctx.orgId, skill.id);
            const on = holders.length ? holders.map((h) => `@${h}`).join(", ") : "no agent";
            return {
              content: `Skill "${skill.name}" (v${skill.version}) is not on for you: you read it to manage it for the person who asked, never to follow it yourself (to use it yourself, ${ASK_FOR_SKILL.slice(0, -1)}). On for: ${on}. Change it with update_skill; give it to agents or take it away with propose_settings_change (add_skills, remove_skills).\n\n${body}\n\nFiles (read with read_skill_file):\n${list}`,
              data: { skill: { id: skill.id, name: skill.name, version: skill.version } },
            };
          }
          // Use keeps an agent-made skill from being archived for disuse (ADR 0120), and shows in Skills: how often
          // and where it was used.
          await ctx.db
            .update(schema.skills)
            .set({ useCount: sql`${schema.skills.useCount} + 1`, lastUsedAt: new Date() })
            .where(eq(schema.skills.id, skill.id));
          await recordSkillUse(ctx.db, ctx, skill.id);
          return {
            content: `Skill "${skill.name}" (v${skill.version}) loaded.\n\n${body}\n\nFiles (read with read_skill_file):\n${list}`,
            data: { skill: { id: skill.id, name: skill.name, version: skill.version } },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "read_skill_file",
      description:
        "Read a file of one of your skills (references, templates, examples, images): text comes as text, an image as an image you see; other files are saved to .skills/{name}/ on your computer (in a code session, under .agentes/skills/ in its folder), when you have one. A path ending in / lists that folder. A long text goes on at `offset`.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64 },
          path: { type: "string", minLength: 1, maxLength: 300 },
          offset: OFFSET_INPUT,
        },
        required: ["name", "path"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const skill = (await skillToRead(ctx, str(input.name)))?.skill;
          if (!skill) return notYours(ctx, str(input.name));
          const path = str(input.path);
          if (path.endsWith("/")) {
            const prefix = path === "./" ? "" : path;
            const inside = (await skillFilesOf(ctx.db, skill)).filter((f) => f.path.startsWith(prefix));
            const list = inside.map((f) => f.path).join("\n");
            return { content: pageOf(list, input) || `No files in ${path}` };
          }
          const file = await skillFile(deps, skill, path);
          if (file.text) {
            return { content: `${skill.name}/${path}:\n${pageOf(new TextDecoder().decode(file.data), input)}` };
          }
          const about = `${skill.name}/${path} (${file.mime}, ${formatBytes(file.size)})`;
          // By its bytes: a model's API refuses an image sent under another type (a .png that is a JPEG).
          const image = sniffModelImage(file.data);
          const fits = file.data.byteLength <= SKILL_LIMITS.imageBytes;
          // A computer brain (Claude Code, Codex, OpenCode) sees pictures with its own tools, not through ours.
          if (image && fits && !ctx.bridge) {
            return {
              content: `${about}: the image is attached.`,
              images: [{ mediaType: image, data: Buffer.from(file.data).toString("base64") }],
            };
          }
          const tooLarge =
            image && !ctx.bridge
              ? ` It is too large to show you here (max ${formatBytes(SKILL_LIMITS.imageBytes)}).`
              : "";
          // In a code session it goes under the session's `.agentes/`, which git doesn't track (ADR 0215 §3).
          const result = await saveOnComputer(
            ctx,
            (at) => (at ? `${at}/.agentes/skills/${skill.name}/${path}` : `.skills/${skill.name}/${path}`),
            file.stored,
          );
          if ("saved" in result) {
            const where = result.at ? "in this session's folder" : "in your folder on your computer";
            return {
              content: `${about}:${tooLarge} saved to ${shownPath(result.saved, result.at)} ${where}: open it there with your own tools${image && ctx.bridge ? ", which show images" : ""}.`,
              data: { path: result.saved },
            };
          }
          return {
            content: `${about}: not text, so its content isn't shown here.${tooLarge} Not saved on your computer: ${result.why}`,
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: "update_skill",
      description:
        "Fix a skill you loaded this turn: `body` its new body, `files` whole text files to change or add (read them first). Also another agent's skill, when the person who asked manages skills: load it first. Files that run go through a quick review first. No credentials.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64 },
          body: { type: "string", maxLength: 50_000 },
          files: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string", minLength: 1, maxLength: 300 },
                content: { type: "string", maxLength: 200_000 },
              },
              required: ["path", "content"],
              additionalProperties: false,
            },
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      describe: (input) => ({ title: `Fix the skill ${str(input.name)}` }),
      async execute(input, ctx) {
        try {
          const files = Array.isArray(input.files)
            ? (input.files as { path?: unknown; content?: unknown }[]).map((f) => ({
                path: str(f.path),
                content: str(f.content),
              }))
            : [];
          if (files.length > 10) return { content: "At most 10 files at a time.", isError: true };
          const { trust, person: behind } = await learnTrust(ctx);
          // A card under the reply only reaches them where they read it: in the agents' DM (a hand-off), the inbox does.
          const person =
            behind && (await readsOrMayJoin(ctx.db, ctx.orgId, behind, [ctx.channelId])).has(ctx.channelId)
              ? behind
              : null;
          // Asked for by someone who manages skills: theirs to decide, also after the turn read what others wrote once
          // the check finds the change in their words. A fix of the agent's own there goes to the review.
          const text = [str(input.body), ...files.map((f) => `${f.path}:\n${f.content}`)].join("\n\n");
          const manages = !!behind && can(await getMembership(ctx.db, behind, ctx.orgId), "manage_agents");
          const own = await ownWords(ctx);
          const asked =
            own ??
            (manages &&
            (await askedFor(deps.context, ctx, behind, `The skill ${str(input.name)} now reads:\n${text}`, text)) ===
              "yes"
              ? behind
              : null);
          const decides = !!asked && can(await getMembership(ctx.db, asked, ctx.orgId), "manage_agents");
          const change = await changeSkillAsAgent(
            { db: ctx.db, pubsub: deps.pubsub, judge: deps.judge, blobs: deps.blobs },
            ctx,
            str(input.name),
            { body: typeof input.body === "string" ? input.body : undefined, files },
            decides ? "high" : trust,
            { person, decides, words: asked },
          );
          const waits = change.scripts.length
            ? ` ${change.scripts.join(", ")} run${change.scripts.length === 1 ? "s" : ""} as code, so that change goes through a quick review that applies it in a moment if it makes sense; its card shows the outcome.`
            : "";
          const membership = person ? await getMembership(ctx.db, person, ctx.orgId) : null;
          /** With a person behind the run its card sits under the reply; with nobody, the deciders' inbox row is the way in. */
          const carded = (content: string) => {
            const [first] = change.proposalIds;
            if (!person || !first) return { content };
            return memoryResult(ctx, content, {
              action: "proposed",
              itemId: first,
              text: str(input.name),
              requestedByUserId: person,
              proposalId: first,
              proposalIds: change.proposalIds,
              canDecide: can(membership, "manage_agents"),
            });
          };
          if (change.action === "updated")
            return carded(`Updated ${change.skill?.name} (v${change.skill?.version}).${waits}`);
          if (change.action === "unchanged") return { content: "Nothing changed: it is the same." };
          const why =
            change.why === "outside"
              ? "This turn read outside content (the web, mail or a connected app), so the change"
              : "The change";
          return carded(
            `${why} goes through a quick review that applies it in a moment if it makes sense; its card shows the outcome.${waits} Use your fix in this turn.`,
          );
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: CREATE_SKILL_TOOL,
      description:
        "Create a skill when a person asks ('transforma isso numa skill'). Any member can choose personal or team. Omit scope unless they explicitly chose: the tool asks them on a card when needed. After they answer, call again with the same name and their choice. Never guess or publish private details. Write when to use it in description, then steps and pitfalls in body (Markdown, their language). No credentials or their location. Add files later with update_skill. A .zip or GitHub link installs whole with offer_install_skill. Never use a repository or your CLI's skills folder.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" },
          scope: {
            type: "string",
            enum: ["personal", "team"],
            description: "Only if explicitly chosen by the requester. Omit to ask them.",
          },
          description: { type: "string", minLength: 1, maxLength: 1024 },
          body: { type: "string", minLength: 1, maxLength: 50_000 },
        },
        required: ["name", "description", "body"],
        additionalProperties: false,
      },
      describe: (input) => ({ title: `Create the skill ${str(input.name)}` }),
      async execute(input, ctx) {
        try {
          const { person, outside } = await learnTrust(ctx);
          if (!person) {
            if (!corvusRoutineSkillCreationEnabled()) {
              return {
                content:
                  "Only a person's request makes a skill. Save how you did it with save_how_to: used again and again, it becomes a skill by itself.",
                isError: true,
              };
            }
            const authority = await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
            const [routineRow] =
              authority.kind === "routine" && authority.brief?.routineId
                ? await ctx.db
                    .select({ prompt: schema.routines.prompt, triggerType: schema.routines.triggerType })
                    .from(schema.routines)
                    .where(and(eq(schema.routines.orgId, ctx.orgId), eq(schema.routines.id, authority.brief.routineId)))
                : [];
            if (
              authority.kind !== "routine" ||
              !routineRow ||
              fedByWebhook(authority) ||
              fedByInbound(authority) ||
              authority.brief?.widget ||
              (authority.brief?.trigger !== "schedule" && authority.brief?.trigger !== "manual") ||
              (routineRow.triggerType !== "schedule" && routineRow.triggerType !== "once")
            ) {
              return {
                content:
                  "Only a scheduled or manual routine (never a webhook, inbound event or unattended message) can propose a new skill without a person in the conversation.",
                isError: true,
              };
            }
            let creatorId: string | null = null;
            if (
              authority.brief?.creatorUserId &&
              (await getMembership(ctx.db, authority.brief.creatorUserId, ctx.orgId))
            ) {
              creatorId = authority.brief.creatorUserId;
            }
            if (!creatorId) {
              const [agentRow] = await ctx.db
                .select({ ownerUserId: schema.agents.ownerUserId })
                .from(schema.agents)
                .where(and(eq(schema.agents.orgId, ctx.orgId), eq(schema.agents.id, ctx.agentId)));
              if (agentRow?.ownerUserId && (await getMembership(ctx.db, agentRow.ownerUserId, ctx.orgId))) {
                creatorId = agentRow.ownerUserId;
              }
            }
            if (!creatorId) {
              const [orgOwner] = await ctx.db
                .select({ userId: schema.organizationMembers.userId })
                .from(schema.organizationMembers)
                .where(
                  and(eq(schema.organizationMembers.orgId, ctx.orgId), eq(schema.organizationMembers.role, "owner")),
                )
                .orderBy(asc(schema.organizationMembers.createdAt))
                .limit(1);
              creatorId = orgOwner?.userId ?? null;
            }
            if (!creatorId) {
              return {
                content: "No active workspace member found to own the proposed skill.",
                isError: true,
              };
            }
            const routineWords = routineRow.prompt
              ? `Routine "${authority.brief?.name ?? ""}": ${routineRow.prompt}`
              : null;
            const { skill, proposalIds } = await createSkillFromRoutine(
              { judge: deps.judge, pubsub: deps.pubsub },
              ctx,
              {
                name: str(input.name),
                description: str(input.description),
                body: str(input.body),
                creatorId,
                outside,
                routineWords,
              },
            );
            await publishAgentsChanged(deps.pubsub, ctx.orgId);
            return {
              content: `Saved the skill ${skill.name} (off until automatic review approves it). Include ${skill.name} and what it covers in your hand_off report.`,
              data: {
                skill: {
                  id: skill.id,
                  name: skill.name,
                  version: skill.version,
                  scope: "team",
                  enabled: false,
                  review: "queued",
                },
                proposalIds,
              },
            };
          }
          const split = await personalSkillsOn(ctx.db, ctx.orgId);
          const answer = await skillAudience(ctx, person, [str(input.name)], CREATE_SKILL_TOOL);
          const scope = answer?.scope ?? input.scope ?? (split ? undefined : "team");
          if (scope !== "team" && scope !== "personal") return askSkillAudience(ctx, person, str(input.name));
          const { skill, enabled, review } = await createSkillAsAgent(deps, ctx, {
            name: str(input.name),
            description: str(input.description),
            body: str(input.body),
            person,
            scope,
            split,
            // A choice on the card is the requester's own, even when other people spoke earlier in this channel.
            trusted: (await ownWords(ctx, !answer?.scope)) === person,
          });
          await publishAgentsChanged(deps.pubsub, ctx.orgId);
          if (review) {
            const { proposals } = await proposeSettings(
              { db: ctx.db },
              {
                orgId: ctx.orgId,
                agentId: ctx.agentId,
                targets: [{ agentId: ctx.agentId, lines: [{ field: "skill", skillId: skill.id, to: true }] }],
                rationale: str(input.description),
                requesterId: person,
              },
            );
            const words = await askedWords(ctx.db, ctx, person);
            const asked = { db: ctx.db, pubsub: deps.pubsub, judge: deps.judge, context: deps.context };
            const settled = await settleRequested(asked, ctx, person, proposals, words);
            return await showRows(deps, ctx, person, { ...settled, text: skill.name });
          }
          return {
            content: skill.ownerUserId
              ? `Created the skill ${skill.name} for the requester alone. Use it only on their requests.`
              : `Created the skill ${skill.name} for the whole team. ${enabled ? "It is on for you." : "It is in Skills, off for now. Someone who edits an agent can turn it on there."}`,
            data: { skill: { id: skill.id, name: skill.name, version: skill.version, scope, enabled } },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: CHANGE_SKILL_SCOPE_TOOL,
      description:
        "When the person asks to share their own personal skill with the whole team or make a team skill they created personal, move it with its current files. Only on that person's explicit request. Give its exact name, displayed title or the skill id from its link, even if you don't have it on. Never recreate, rewrite or export it to change its audience. This does not activate it on new agents.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "Exact skill name, title or id from its link.",
          },
          scope: {
            type: "string",
            enum: ["personal", "team"],
            description: "Who should have it after the change. Omit to ask the author.",
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      describe: (input) => ({ title: `Change who can use the skill ${str(input.name)}` }),
      async execute(input, ctx) {
        try {
          const { person } = await learnTrust(ctx);
          if (!person) throw new ForbiddenError("Only a person's own request can move their skill.");
          const ref = str(input.name);
          const owned = await requireOwnSkill(ctx.db, ctx.orgId, person, ref);
          const names = [ref, owned.name, owned.id, ...(owned.title ? [owned.title] : [])];
          const answer = await skillAudience(ctx, person, names, CHANGE_SKILL_SCOPE_TOOL);
          const scope = answer?.scope ?? input.scope;
          const target = scope === "team" ? "visible to everyone in the workspace" : "private to the requester";
          if (
            (scope !== "team" && scope !== "personal") ||
            (!answer?.scope &&
              (await askedFor(
                deps.context,
                ctx,
                person,
                `Make the skill ${owned.name} and its current files ${target}.`,
              )) !== "yes")
          ) {
            return askSkillAudience(ctx, person, owned.name);
          }
          const { skill, changed } = await changeSkillScope(ctx, person, owned, scope, answer?.askedAt);
          if (changed) await publishAgentsChanged(deps.pubsub, ctx.orgId);
          return {
            content: `The skill ${skill.name} and its current files are ${changed ? "now" : "already"} ${target}. No additional agents were enabled.`,
            data: { skill: { id: skill.id, name: skill.name, version: skill.version, scope }, changed },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: OFFER_INSTALL_SKILL_TOOL,
      description:
        "Offer to install a skill for the workspace with a card in this conversation: its button opens the app's install dialog (the Skills page's) with the skill already read, from its GitHub link (`url`) or from a .zip sent in the conversation (`file`: its Drive id, as read_artifact names it), where a person who manages skills picks it and installs it, since a skill adds instructions and scripts agents run. It installs whole, files and scripts with it. Installed from the card, it goes on for you. Use it whenever someone asks to install or add a skill that isn't installed here (one that is, but not on for you: request_settings_change), and for a skill someone sends as a .zip: never rewrite it with create_skill, which keeps only text. Never install one into your CLI's own skills folder on your computer (~/.claude/skills, ~/.codex/skills, .agents/skills…) for the workspace: only you would have it there, nobody reviews it and it never updates.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            minLength: 19,
            maxLength: 2000,
            description: "The skill's GitHub link: a repository, a folder or its SKILL.md.",
          },
          file: {
            type: "string",
            minLength: 36,
            maxLength: 36,
            description: "In place of `url`: the Drive id of a .zip of the skill sent in this conversation.",
          },
          paths: {
            type: "array",
            items: { type: "string", minLength: 1, maxLength: 500 },
            minItems: 1,
            maxItems: SKILLS_PER_ARCHIVE,
            description:
              "Only after this tool listed the several skills a link or a .zip holds: the ones the person picked, by their path.",
          },
          why: {
            type: "string",
            minLength: 1,
            maxLength: 300,
            description: "One short line on the card for the person, in their language: what the skill does.",
          },
        },
        required: ["why"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        try {
          const why = str(input.why).trim();
          if (!why) return { content: "Say in `why` what the skill does: one short line.", isError: true };
          const url = str(input.url).trim();
          const fileId = str(input.file).trim();
          if (Boolean(url) === Boolean(fileId)) {
            return {
              content: "Give one of `url` (the skill's GitHub link) or `file` (the Drive id of its .zip sent here).",
              isError: true,
            };
          }
          const onSurface = await surfaceSetup(ctx);
          const paths = Array.isArray(input.paths) ? input.paths.map(str).filter(Boolean) : undefined;
          if (onSurface && fileId)
            return await installOnSurface(ctx, onSurface, { fileId }, paths, () => offerFromFile(ctx, fileId, why));
          if (fileId) return await offerFromFile(ctx, fileId, why);
          try {
            parseGithubUrl(url);
          } catch {
            return {
              content:
                "Only GitHub links and .zip files install as skills (a repository, a folder in it or a SKILL.md; a .zip sent in the conversation goes in `file`). Ask the person for the skill's GitHub link or its .zip.",
              isError: true,
            };
          }
          const [installed] = await ctx.db
            .select({ name: schema.skills.name })
            .from(schema.skills)
            .where(
              and(
                eq(schema.skills.orgId, ctx.orgId),
                eq(schema.skills.sourceUrl, url),
                isNull(schema.skills.deletedAt),
                isNull(schema.skills.ownerUserId),
              ),
            );
          if (installed) {
            const on = await agentSkillByName(ctx.db, ctx.orgId, ctx.agentId, installed.name, ctx.runId);
            return {
              content: `That link is already installed as the skill ${installed.name}, ${on ? "on for you. To bring it up to date, use update_skill_from_source." : `not on for you: ${ASK_FOR_SKILL}`}`,
              isError: true,
            };
          }
          if (onSurface)
            return await installOnSurface(ctx, onSurface, { url }, paths, () =>
              offerInstall(ctx, `Install the skill at ${url}: ${why}`, { url, why }),
            );
          return await offerInstall(ctx, `Install the skill at ${url}: ${why}`, { url, why });
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: UPDATE_SKILL_FROM_SOURCE_TOOL,
      description:
        "Update the workspace's skills from the links they were installed from, when someone asks ('atualiza a skill deploy', 'update every skill'): `name` one skill, or `all` for every skill installed from a link. New text applies at once (the person sees it with Undo); an update that adds or changes scripts or other files that run waits for a person who manages skills, on a card. When the person who asked can't manage skills, the card goes to someone who can.",
      scope: "skills:read",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1, maxLength: 64, description: "A skill's name, or `all`." },
          why: {
            type: "string",
            maxLength: 300,
            description: "One short line for a card, in the person's language, when one is posted.",
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Update ${str(input.name) === "all" ? "the skills" : `the skill ${str(input.name)}`}`,
      }),
      async execute(input, ctx) {
        try {
          const forUserId = await personBehindCall(ctx);
          if (!forUserId) return { content: "Only a person's request updates skills.", isError: true };
          const name = str(input.name).trim();
          const all = name === "all";
          const rows = await ctx.db
            .select()
            .from(schema.skills)
            .where(
              and(
                eq(schema.skills.orgId, ctx.orgId),
                isNull(schema.skills.deletedAt),
                isNull(schema.skills.ownerUserId),
                isNotNull(schema.skills.sourceUrl),
                all ? undefined : eq(schema.skills.slug, name),
              ),
            )
            .orderBy(sql`${schema.skills.checkedAt} asc nulls first`, asc(schema.skills.name))
            .limit(MAX_SKILL_UPDATES_PER_CALL);
          if (rows.length === 0) {
            return {
              content: all
                ? "No skill of this workspace was installed from a link, so none updates from one."
                : `No skill named ${name} was installed from a link: only those update from where they came.`,
              isError: true,
            };
          }
          const why = str(input.why).trim();
          const names = (ids: string[]) => ids.map((id) => rows.find((r) => r.id === id)?.name ?? "").join(", ");
          const at = await cardPlace(ctx);
          if (!can(await getMembership(ctx.db, forUserId, ctx.orgId), "manage_agents")) {
            if (!at) return NOBODY_READS;
            const acts = await whoActs(ctx, forUserId, "manage_agents", at.channelId);
            if (!acts) {
              return {
                content:
                  "Nothing was updated: updating skills is for people who manage agents, and none of them can open this conversation. Tell the person, and offer to ask one.",
                isError: true,
              };
            }
            const full = await cardsLeft(ctx);
            if (full) return full;
            const ids = rows.map((r) => r.id);
            const message = await postCard(
              ctx,
              at,
              `Update ${names(ids)}${why ? `: ${why}` : ""}`,
              UPDATE_SKILLS_CARD,
              {
                kind: "update_skills",
                forUserId,
                params: { skillIds: ids, why },
              },
            );
            return {
              content: `The person who asked can't update skills: posted a card for someone who manages agents here to update ${names(ids)}. Say so.`,
              data: { actionCard: { messageId: message.id } },
            };
          }
          const lines: string[] = [];
          const waiting: string[] = [];
          for (const row of rows) {
            try {
              const r = await updateSkillFromSource(deps, forUserId, ctx.orgId, row.id);
              if (r.status === "unchanged") lines.push(`${row.name}: already what its link holds (v${row.version}).`);
              else if (r.status === "waiting") {
                waiting.push(row.id);
                const why = [
                  ...(r.scripts.length ? [`adds or changes ${r.scripts.join(", ")}`] : []),
                  ...(r.edited ? ["would replace what agents changed in it"] : []),
                ].join(" and ");
                lines.push(`${row.name}: the update ${why}, so it waits for approval.`);
              } else {
                lines.push(`${row.name}: updated to v${r.skill.version}.`);
                if (ctx.runId) {
                  const s = r.skill;
                  await recordAgentActions(ctx.db, ctx, [
                    {
                      kind: "skill.updated",
                      target: { type: "skill", id: s.id, title: s.name },
                      params: { name: s.name, fromLink: true },
                      before: r.before,
                      after: { version: s.version, body: s.body, description: s.description, metadata: s.metadata },
                    },
                  ]);
                }
              }
            } catch (error) {
              lines.push(`${row.name}: not updated (${error instanceof Error ? error.message : String(error)}).`);
            }
          }
          let card = "";
          if (waiting.length > 0) {
            const full = at ? await cardsLeft(ctx) : NOBODY_READS;
            if (full) card = `\n${full.content}`;
            else if (at) {
              await postCard(
                ctx,
                at,
                `Review the update of ${names(waiting)}${why ? `: ${why}` : ""}`,
                UPDATE_SKILLS_CARD,
                {
                  kind: "update_skills",
                  forUserId,
                  params: { skillIds: waiting, why },
                },
              );
              card = "\nPosted a card: a person who manages skills reviews the files that run and applies it.";
            }
          }
          const more =
            all && rows.length === MAX_SKILL_UPDATES_PER_CALL
              ? `\nRead ${rows.length} skills; call again for the rest.`
              : "";
          return { content: `${lines.join("\n")}${card}${more}` };
        } catch (error) {
          return failed(error);
        }
      },
    },
  ];
  return { name: "skills", tools: async () => tools };
}
