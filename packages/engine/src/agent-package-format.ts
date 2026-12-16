import type { PackageCard, PackageDetails, PackageMcp, PackagePlugin } from "@agenteschat/tokens/agent-package";
import { DRIVE_FILE_BYTES } from "@agenteschat/tokens/files";
import { ROUTINE_PROMPT_MAX } from "@agenteschat/tokens/routines";
import { z } from "zod";
import { HANDLE_PATTERN } from "./agents";
import { AGENT_LOOK, validateAppearance } from "./appearance";
import { composioToolkitTyped, type McpPreset, mcpPreset, presetForServer } from "./connectors/presets";
import { PROJECT_NAME_MAX } from "./issue-projects";
import { isPublicHostName } from "./net-guard";
import { isPluginId } from "./plugins/catalog";
import { normalizeRule, type ScheduleRule } from "./rrule";
import { classifyFile, parseSkillMarkdown, SKILL_LIMITS, SKILL_NAME } from "./skills";
import { WIKI_LIMITS } from "./wiki";
import { inflateZipEntry, listZip, type ZipListing } from "./zip";

const MiB = 1024 * 1024;
const name = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const content = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !value.includes("\0"));
const handle = name(32).regex(HANDLE_PATTERN);
const skill = name(64).regex(SKILL_NAME);
const appearance = z.strictObject({
  color: z.union([z.enum(AGENT_LOOK.colors), z.string().regex(/^#[\da-f]{6}$/i)]),
  eyes: z.enum(AGENT_LOOK.eyes),
  accessory: z.enum(AGENT_LOOK.accessories).default("none"),
});
const column = name(40);
const request = { agents: z.array(handle).min(1).max(20), why: name(200) };
const mcp = z.union([
  z.strictObject({ ...request, connector: name(64) }),
  z.strictObject({ ...request, url: name(500) }),
]);
/** One plugin of the server's own on one agent: a plugin is one agent's, signed in to one account (ADR 0280 §3). */
const plugin = z.strictObject({ plugin: name(64), agent: handle, why: name(200) });
const manifestSchema = z.strictObject({
  version: z.literal(1),
  name: name(100),
  description: name(400).optional().default(""),
  agents: z
    .array(
      z.strictObject({
        name: name(80),
        handle,
        role: name(200).optional().default(""),
        instructions: content(50_000),
        appearance: appearance.optional(),
        skills: z.array(skill).max(40).default([]),
      }),
    )
    .min(1)
    .max(20),
  skills: z.array(skill).max(40).default([]),
  mcps: z.array(mcp).max(10).default([]),
  plugins: z.array(plugin).max(10).default([]),
  wiki: z
    .array(
      z.strictObject({
        path: name(400).regex(/^wiki\/.+\.md$/i),
        title: name(WIKI_LIMITS.title),
        folder: name(WIKI_LIMITS.folder).optional().default(""),
      }),
    )
    .max(100)
    .default([]),
  board: z
    .strictObject({
      name: name(PROJECT_NAME_MAX),
      columns: z
        .array(
          z.strictObject({ name: column, stage: z.enum(["todo", "in_progress", "in_review", "done", "canceled"]) }),
        )
        .min(1)
        .max(40),
      tasks: z
        .array(
          z.strictObject({
            title: name(300),
            description: content(10_000).optional().default(""),
            column,
            agent: handle.optional(),
          }),
        )
        .max(100)
        .default([]),
    })
    .optional(),
  routines: z
    .array(
      z.strictObject({
        name: name(120),
        agent: handle,
        prompt: content(ROUTINE_PROMPT_MAX),
        time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
        timezone: name(80),
        weekdays: z
          .array(z.enum(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]))
          .min(1)
          .max(7)
          .optional()
          .default([]),
      }),
    )
    .max(20)
    .default([]),
});

export class PackageProblem extends Error {
  constructor(readonly problem: NonNullable<PackageCard["problem"]>) {
    super(`Invalid .agentes package (${problem})`);
  }
}

/** Resolve names offline. Reading a package must never probe an address, even to discover how it signs in.
 * The normal connection flow checks DNS and the actual destination only after the person chooses it. */
function mcpRequest(input: z.infer<typeof mcp>): PackageMcp {
  const { agents, why } = input;
  let preset: McpPreset | null;
  if ("connector" in input) {
    preset = mcpPreset(input.connector);
    if (!preset) throw new PackageProblem("reference");
  } else {
    const url = URL.parse(input.url);
    if (
      url?.protocol !== "https:" ||
      !isPublicHostName(url.hostname) ||
      url.username ||
      url.password ||
      /[?#\\\s]/.test(input.url) ||
      !input.url.startsWith("https://")
    )
      throw new PackageProblem("manifest");
    preset = presetForServer(url.href);
    if (!preset) {
      if (composioToolkitTyped(url)) throw new PackageProblem("manifest");
      return { url: url.href, label: url.host, agents, why };
    }
  }
  return { connector: preset.id, url: preset.serverUrl, label: preset.label, agents, why };
}

const unique = (values: string[]) => {
  const keys = new Set(values.map((value) => value.normalize("NFC").toLowerCase()));
  if (keys.size !== values.length) throw new PackageProblem("reference");
};
const goodPath = (path: string) =>
  path.length > 0 &&
  path.length <= 500 &&
  !/[\\:\p{Cc}\p{Cf}\uFFFD]/u.test(path) &&
  path.split("/").every((v) => v !== "" && v === v.trim() && !v.startsWith("."));
const decoder = new TextDecoder("utf-8", { fatal: true });
const textOf = (data: Uint8Array) => {
  const text = decoder.decode(data);
  if (text.includes("\0")) throw new PackageProblem("files");
  return text;
};

export function packageSchedule({ time, timezone, weekdays }: PackageDetails["routines"][number]): ScheduleRule {
  return {
    freq: weekdays.length ? "weekly" : "daily",
    time,
    timezone,
    ...(weekdays.length ? { byWeekday: weekdays } : {}),
  };
}

/** Strict, bounded and declarative. No paths are extracted to disk, no links are followed and no program runs. */
export function readAgentPackage(bytes: Uint8Array) {
  if (bytes.length > DRIVE_FILE_BYTES) throw new PackageProblem("limit");
  let entries: ZipListing[];
  try {
    entries = listZip(bytes);
  } catch {
    throw new PackageProblem("archive");
  }
  if (entries.length > SKILL_LIMITS.maxFiles || entries.reduce((sum, e) => sum + e.size, 0) > DRIVE_FILE_BYTES)
    throw new PackageProblem("limit");
  const files = new Map<string, ZipListing>();
  for (const entry of entries) {
    if (entry.symlink || entry.flags & 1 || ![0, 8].includes(entry.method) || !goodPath(entry.path))
      throw new PackageProblem("files");
    files.set(entry.path, entry);
  }
  unique(entries.map((e) => e.path));
  const take = (path: string, max: number) => {
    const entry = files.get(path);
    if (!entry) throw new PackageProblem("files");
    if (entry.size > max) throw new PackageProblem("limit");
    files.delete(path);
    try {
      return inflateZipEntry(bytes, entry);
    } catch {
      throw new PackageProblem("archive");
    }
  };
  let manifest: z.infer<typeof manifestSchema>;
  try {
    manifest = manifestSchema.parse(JSON.parse(textOf(take("manifest.json", MiB))));
  } catch (error) {
    if (error instanceof PackageProblem && error.problem === "limit") throw error;
    throw new PackageProblem("manifest");
  }
  const { agents, skills, wiki, board, routines } = manifest;
  unique(agents.map((a) => a.handle));
  unique(skills);
  unique(wiki.map((page) => page.title));
  unique(board?.columns.map((c) => c.name) ?? []);
  unique(routines.map((r) => r.name));
  const knownAgent = (handle: string) => agents.some((a) => a.handle === handle);
  const mcps = manifest.mcps.map(mcpRequest);
  unique(mcps.map((item) => item.url));
  for (const item of mcps) {
    unique(item.agents);
    if (item.agents.some((agent) => !knownAgent(agent))) throw new PackageProblem("reference");
  }
  // A plugin the server doesn't install is a missing reference, as a connector it doesn't list.
  const plugins: PackagePlugin[] = manifest.plugins.map(({ plugin, agent, why }) => {
    if (!isPluginId(plugin) || !knownAgent(agent)) throw new PackageProblem("reference");
    return { plugin, agent, why };
  });
  unique(plugins.map((item) => `${item.plugin} ${item.agent}`));
  for (const agent of agents) {
    unique(agent.skills);
    if (agent.skills.some((s) => !skills.includes(s))) throw new PackageProblem("reference");
  }
  for (const task of board?.tasks ?? []) {
    if ((task.agent && !knownAgent(task.agent)) || !board?.columns.some((c) => c.name === task.column))
      throw new PackageProblem("reference");
  }
  for (const routine of routines) {
    if (!knownAgent(routine.agent)) throw new PackageProblem("reference");
    unique(routine.weekdays);
    try {
      normalizeRule(packageSchedule(routine));
    } catch {
      throw new PackageProblem("manifest");
    }
  }
  const people = agents.map((agent, index) => ({
    ...agent,
    appearance: validateAppearance(
      agent.appearance ?? {
        color: AGENT_LOOK.colors[index % AGENT_LOOK.colors.length],
        eyes: "round",
      },
    ),
  }));
  let documentBytes = 0;
  const document = (path: string) => {
    const data = take(path, MiB);
    documentBytes += data.length;
    if (documentBytes > 4 * MiB) throw new PackageProblem("limit");
    try {
      return textOf(data);
    } catch {
      throw new PackageProblem("files");
    }
  };
  const pages = wiki.map(({ path, title, folder }) => {
    const body = document(path);
    if (folder && !goodPath(folder)) throw new PackageProblem("files");
    if (body.length > WIKI_LIMITS.body) throw new PackageProblem("limit");
    return { title, folder, body };
  });
  let scripts = 0;
  const bundles = skills.map((slug) => {
    const prefix = `skills/${slug}/`;
    const main = document(`${prefix}SKILL.md`);
    let parsed: ReturnType<typeof parseSkillMarkdown>;
    try {
      parsed = parseSkillMarkdown(main);
    } catch {
      throw new PackageProblem("files");
    }
    if (parsed.name !== slug) throw new PackageProblem("reference");
    let textBytes = 0;
    let assetBytes = 0;
    const assets = [];
    for (const [path, entry] of files) {
      if (!path.startsWith(prefix)) continue;
      const local = path.slice(prefix.length);
      const { kind } = classifyFile(local);
      if (kind === "binary") assetBytes += entry.size;
      else textBytes += entry.size;
      if (kind === "script") scripts++;
      if (assetBytes > SKILL_LIMITS.assetBytes || textBytes > SKILL_LIMITS.maxBytes) throw new PackageProblem("limit");
      assets.push({ path: local, data: take(path, DRIVE_FILE_BYTES) });
    }
    return { ...parsed, files: assets };
  });
  if (files.size) throw new PackageProblem("files");
  const details: PackageDetails = {
    agents: people,
    ...(mcps.length ? { mcps } : {}),
    ...(plugins.length ? { plugins } : {}),
    wiki: pages,
    board,
    routines,
    skills: bundles.map(({ name, body, description, files }) => ({
      name,
      body,
      description,
      files: files.map(({ path, data }) => ({ path, size: data.length, script: classifyFile(path).kind === "script" })),
    })),
  };
  const summary = {
    name: manifest.name,
    description: manifest.description,
    ...(mcps.length ? { mcps } : {}),
    ...(plugins.length ? { plugins } : {}),
    agents: people.map(({ name, role, handle, appearance, skills }) => ({ name, role, handle, appearance, skills })),
    schedules: routines.map(({ name, agent, time, timezone, weekdays }) => ({ name, agent, time, timezone, weekdays })),
    totals: {
      skills: skills.length,
      pages: wiki.length,
      columns: board?.columns.length ?? 0,
      tasks: board?.tasks.length ?? 0,
      routines: routines.length,
      scripts,
    },
  };
  return { summary, details, bundles, digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
}
