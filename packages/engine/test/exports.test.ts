import { afterEach, expect, test } from "bun:test";
import { StorageError } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  addContextItemByPerson,
  applyImport,
  archiveChannel,
  createAgentGroup,
  createArtifact,
  createChannel,
  createFileArtifact,
  createFolder,
  createOrganization,
  createRole,
  createRoutine,
  createWikiPage,
  DRIVE_ZIP_LIMITS,
  deleteArtifact,
  deleteWikiPage,
  exportBundle,
  exportEntries,
  ForbiddenError,
  inflateZipEntry,
  insertContextItem,
  listZip,
  type MigrationBundle,
  openDm,
  parseSkillMarkdown,
  removeMember,
  saveSkill,
  setAgentAppearance,
  setAgentSkills,
  setMemberRoles,
  setRoutineActive,
  setWikiFolderAudience,
  setWikiPageAudience,
  type ZipStreamEntry,
  zipStream,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const SKILL_MD = `---
name: relatorio-semanal
description: Escreve o relatório semanal.
metadata:
  openclaw:
    requires:
      bins: [gh]
---
# Relatório

Junte as entregas.`;

/** A bundle by names instead of ids: what must be equal in both workspaces. */
function shape(b: MigrationBundle) {
  const handle = new Map(b.agents.map((a) => [a.key, a.handle]));
  const channel = new Map(b.channels.map((c) => [c.key, c.name]));
  return {
    // Each workspace has its own right hand.
    agents: b.agents.filter((a) => !a.builtin).map(({ key: _key, skills, ...a }) => ({ ...a, skills: skills.length })),
    skills: b.skills.map((s) => parseSkillMarkdown(s.markdown)),
    channels: b.channels.map((c) => ({
      name: c.name,
      topic: c.topic,
      agents: c.agents.map((m) => ({ handle: handle.get(m.key), autoReply: m.autoReply })),
    })),
    routines: b.routines.map(({ key: _key, agent, channel: c, ...r }) => ({
      ...r,
      agent: handle.get(agent),
      channel: c && channel.get(c),
    })),
    notes: b.notes.map(({ key: _key, agent, ...n }) => ({ ...n, agent: agent && handle.get(agent) })),
  };
}

test("export: what everyone may see, never keys; imported into another workspace it comes back the same", async () => {
  f = await setup();
  const { db, owner, org, agent, general } = f;
  const deps = { db, pubsub: f.pubsub };
  await setAgentAppearance(db, owner.id, org.id, agent.id, { color: "teal", eyes: "happy", accessory: "cap" });
  await createAgentGroup(deps, owner.id, org.id, { name: "Engenharia", agentIds: [agent.id] });
  const skill = await saveSkill({ db, blobs: f.artifactDeps.blobs }, owner.id, org.id, {
    ...parseSkillMarkdown(SKILL_MD),
    source: "manual",
    files: [{ path: "templates/relatorio.md", data: new TextEncoder().encode("# Modelo") }],
  });
  await setAgentSkills(db, owner.id, org.id, agent.id, [{ skillId: skill.id, enabled: true }]);
  const ops = await createChannel(db, owner.id, org.id, { name: "ops", topic: "Operação" });
  await addChannelMember(db, owner.id, org.id, ops.id, { agentId: agent.id, autoReply: false });
  const board = await createChannel(db, owner.id, org.id, { name: "diretoria", visibility: "private" });
  await addChannelMember(db, owner.id, org.id, board.id, { agentId: agent.id });
  const weekly = { freq: "weekly" as const, byWeekday: ["MO"], times: ["09:00"], timezone: "America/Sao_Paulo" };
  await createRoutine(deps, owner.id, org.id, {
    name: "Bom dia",
    agentId: agent.id,
    prompt: "Diga bom dia ao time.",
    target: { type: "channel", channelId: ops.id },
    trigger: { type: "schedule", rule: weekly },
  });
  await createRoutine(deps, owner.id, org.id, {
    name: "Nova issue",
    agentId: agent.id,
    prompt: "Olhe a issue nova.",
    target: { type: "dm" },
    trigger: { type: "event", event: "issue.created" },
  });
  await createRoutine(deps, owner.id, org.id, {
    name: "Resumo da diretoria",
    agentId: agent.id,
    prompt: "Resuma a semana.",
    target: { type: "channel", channelId: board.id },
    trigger: { type: "schedule", rule: weekly },
  });
  await addContextItemByPerson(db, owner.id, org.id, { kind: "fact", content: "A Acme lança foguetes às sextas." });
  await db.transaction(async (tx) => {
    // Learned in the private channel; and a claim from an untrusted source.
    await insertContextItem(tx, {
      orgId: org.id,
      kind: "note",
      scopeType: "agent",
      agentId: agent.id,
      content: "A diretoria quer cortar custos.",
      channelIds: [board.id],
    });
    await insertContextItem(tx, {
      orgId: org.id,
      kind: "fact",
      scopeType: "org",
      content: "Diz o e-mail.",
      trust: "low",
    });
  });

  const member = await addMember(db, org.id, "member");
  await expect(exportBundle(db, member.id, org.id)).rejects.toThrow(ForbiddenError);

  const bundle = await exportBundle(db, owner.id, org.id);
  expect(bundle.source).toEqual({ app: "agenteschat", ref: org.id, name: "Acme", files: [] });
  expect(bundle.agents).toEqual([
    {
      key: agent.id,
      name: "Dev",
      handle: "dev",
      role: "Developer",
      instructions: "Answer briefly.",
      model: "claude-sonnet-5-5",
      appearance: { color: "teal", eyes: "happy", accessory: "cap" },
      skills: [skill.id],
      department: "Engenharia",
    },
  ]);
  expect(parseSkillMarkdown(bundle.skills[0]?.markdown ?? "")).toEqual(parseSkillMarkdown(SKILL_MD));
  expect(bundle.channels.map((c) => [c.name, c.agents])).toEqual([
    ["general", [{ key: agent.id, autoReply: true }]],
    ["ops", [{ key: agent.id, autoReply: false }]],
  ]);
  expect(bundle.routines).toHaveLength(1);
  expect(bundle.routines[0]).toMatchObject({ name: "Bom dia", channel: ops.id, trigger: { rule: weekly } });
  expect(bundle.notes.map((n) => n.content)).toEqual(["A Acme lança foguetes às sextas."]);
  expect(bundle.leftOut).toEqual(
    expect.arrayContaining([
      { kind: "routine", label: "Nova issue", reason: "event_trigger" },
      { kind: "routine", label: "Resumo da diretoria", reason: "private_or_archived_channel" },
      { kind: "file", label: "relatorio-semanal/templates/relatorio.md", reason: "skill_file" },
    ]),
  );
  const text = JSON.stringify(bundle);
  for (const secret of ["sk-ant-test-key-1234", f.credential.id, board.id, "cortar custos", "Diz o e-mail"]) {
    expect(text.includes(secret)).toBe(false);
  }

  // Another workspace (self-host → Cloud): everything comes; #general is joined, not made.
  const other = await addUser(db, "bia");
  const { organization: orgB } = await createOrganization(db, other.id, { name: "Acme Cloud" });
  const into = (input: Partial<Parameters<typeof applyImport>[3]> = {}) =>
    applyImport(
      { db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub },
      other.id,
      orgB.id,
      { bundle, dryRun: false, ...input },
      { model: "claude-haiku-5-5" },
    );
  const applied = await into();
  expect(applied.items.filter((i) => i.action !== "create").map((i) => [i.kind, i.label, i.action, i.reason])).toEqual([
    ["channel", "general", "update", "exists"],
  ]);
  const copy = await exportBundle(db, other.id, orgB.id);
  expect(shape(copy)).toEqual(shape(bundle));
  expect(copy.channels[0]?.key).not.toBe(general.id);
  expect((await into()).items.every((i) => i.action === "unchanged")).toBe(true);
});

test("export: routines asked in a DM come, paused ones paused; the right hand comes marked and lands on the other's own", async () => {
  f = await setup({ rightHand: true });
  const { db, owner, org, agent } = f;
  const deps = { db, pubsub: f.pubsub };
  const [lodi] = await db.select().from(schema.agents).where(eq(schema.agents.builtin, "right_hand"));
  if (!lodi) throw new Error("no right hand");
  const daily = { freq: "daily" as const, times: ["08:30"], timezone: "America/Sao_Paulo" };
  for (const [who, name] of [
    [agent.id, "Resumo das vendas"],
    [agent.id, "Pauta da reunião"],
    [lodi.id, "Agenda da semana"],
  ] as const) {
    const dm = await openDm(db, owner.id, org.id, { agentId: who });
    await createRoutine(deps, owner.id, org.id, {
      name,
      agentId: who,
      prompt: `${name}, por favor.`,
      target: { type: "conversation", channelId: dm.id, threadId: null },
      trigger: { type: "schedule", rule: daily },
    });
  }
  const [paused] = await db.select().from(schema.routines).where(eq(schema.routines.name, "Pauta da reunião"));
  await setRoutineActive(deps, owner.id, org.id, paused?.id ?? "", false);

  const bundle = await exportBundle(db, owner.id, org.id);
  expect(bundle.leftOut.filter((l) => l.kind === "routine")).toEqual([]);
  expect(bundle.routines.map((r) => [r.name, r.agent, r.channel, r.paused ?? false])).toEqual([
    ["Resumo das vendas", agent.id, null, false],
    ["Pauta da reunião", agent.id, null, true],
    ["Agenda da semana", lodi.id, null, false],
  ]);
  expect(bundle.agents.find((a) => a.key === lodi.id)).toMatchObject({ builtin: "right_hand", handle: "lodi" });
  expect(bundle.agents.find((a) => a.key === agent.id)?.builtin).toBeUndefined();

  // Another workspace keeps its own right hand: nothing new is made for it, its routine lands there.
  const other = await addUser(db, "bia");
  const { organization: orgB } = await createOrganization(db, other.id, { name: "Acme Cloud" });
  const [lodiB] = await db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgB.id), eq(schema.agents.builtin, "right_hand")));
  const applied = await applyImport(
    { db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub },
    other.id,
    orgB.id,
    { bundle, dryRun: false },
    { model: "claude-haiku-5-5" },
  );
  expect(applied.items.find((i) => i.key === lodi.id)).toMatchObject({ action: "unchanged", targetId: lodiB?.id });
  const agentsB = await db.select().from(schema.agents).where(eq(schema.agents.orgId, orgB.id));
  expect(agentsB.filter((a) => a.handle.startsWith("lodi"))).toHaveLength(1);
  const routinesB = await db.select().from(schema.routines).where(eq(schema.routines.orgId, orgB.id));
  expect(routinesB.map((r) => [r.name, r.agentId === lodiB?.id, r.active]).sort()).toEqual([
    ["Agenda da semana", true, true],
    ["Pauta da reunião", false, false],
    ["Resumo das vendas", false, true],
  ]);
});

/** The paths of an archive, and a file's text in it. */
async function unzipped(entries: AsyncIterable<ZipStreamEntry>) {
  const zip = new Uint8Array(await new Response(zipStream(entries)).arrayBuffer());
  const files = listZip(zip);
  return {
    paths: files.map((e) => e.path).sort(),
    text: (path: string) => {
      const entry = files.find((e) => e.path === path);
      return entry && new TextDecoder().decode(inflateZipEntry(zip, entry));
    },
  };
}

/** A file of the Drive, or of a conversation. */
const fileIn = (name: string, where: { folderId?: string; channelId?: string } = {}) =>
  createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    name,
    title: name,
    bytes: new TextEncoder().encode(name),
    folderId: where.folderId ?? null,
    channelId: where.channelId ?? null,
  });
const shareWith = (id: string, share: "conversation" | "people" | "everyone") =>
  f.db.update(schema.artifacts).set({ share }).where(eq(schema.artifacts.id, id));

test("export zip: the bundle, the wiki and the Drive in their folders, only what everyone sees", async () => {
  f = await setup();
  const { db, owner, org, agent, general, artifactDeps: deps } = f;
  const me = { type: "person" as const, userId: owner.id };
  const wiki = { db, pubsub: f.pubsub };
  const onlyMe = { roleIds: [], userIds: [owner.id] };
  const page = (title: string, folder = "", body = `# ${title}`) =>
    createWikiPage(wiki, me, org.id, { title, folder, body });
  await page("Guia: março", "Processos/Vendas", "Veja [[Início]].");
  await page("Início");
  const kept = await page("Salários", "RH");
  await setWikiPageAudience(wiki, owner.id, org.id, kept.id, onlyMe);
  await setWikiFolderAudience(wiki, owner.id, org.id, "Diretoria", onlyMe, null);
  await page("Metas", "Diretoria");
  // Everyone reads what only one person edits or no agent reads.
  const locked = await page("Regras");
  await setWikiPageAudience(wiki, owner.id, org.id, locked.id, null, [], { editors: onlyMe, agentEditorIds: null });
  await deleteWikiPage(wiki, me, org.id, (await page("Antiga")).id);

  const reports = await createFolder(deps, me, org.id, { name: "Relatórios", parentId: null });
  const year = await createFolder(deps, me, org.id, { name: "2026", parentId: reports.id });
  await fileIn("vendas.csv", { folderId: year.id });
  await createArtifact(deps, me, org.id, { title: "Plano", content: { kind: "document", markdown: "# Oi" } });
  await fileIn("geral.txt", { channelId: general.id });
  const board = await createChannel(db, owner.id, org.id, { name: "diretoria", visibility: "private" });
  await fileIn("privado.txt", { channelId: board.id });
  await shareWith((await fileIn("mostrado.txt", { channelId: board.id })).id, "everyone");
  const old = await createChannel(db, owner.id, org.id, { name: "antigo" });
  await fileIn("arquivado.txt", { channelId: old.id });
  await archiveChannel(db, owner.id, org.id, old.id);
  const dm = await openDm(db, owner.id, org.id, { agentId: agent.id });
  await fileIn("dm.txt", { channelId: dm.id });
  await shareWith((await fileIn("alguns.txt")).id, "people");
  await shareWith((await fileIn("meu.txt")).id, "conversation");
  await deleteArtifact(deps, me, org.id, (await fileIn("lixo.txt")).id);

  const zip = await unzipped(await exportEntries(deps, owner.id, org.id));
  expect(zip.paths).toEqual([
    "agentes-chat.json",
    "drive/Plano.docx",
    "drive/Relatórios/2026/vendas.csv",
    "drive/geral.txt",
    "drive/mostrado.txt",
    "wiki/Início.md",
    "wiki/Processos/Vendas/Guia- março.md",
    "wiki/Regras.md",
  ]);
  expect(zip.text("wiki/Processos/Vendas/Guia- março.md")).toBe("Veja [[Início]].");
  expect(zip.text("drive/Relatórios/2026/vendas.csv")).toBe("vendas.csv");
  // The bundle is the plain export's, and says which pages stayed.
  const { leftOut, ...bundle } = JSON.parse(zip.text("agentes-chat.json") ?? "") as MigrationBundle;
  const { leftOut: before, ...plain } = await exportBundle(db, owner.id, org.id);
  expect(bundle).toEqual(plain);
  expect(leftOut).toEqual([
    ...before,
    { kind: "page", label: "RH/Salários", reason: "limited_page" },
    { kind: "page", label: "Diretoria/Metas", reason: "limited_page" },
  ]);

  const member = await addMember(db, org.id, "member");
  await expect(exportEntries(deps, member.id, org.id)).rejects.toThrow(ForbiddenError);
  // Who exports without being an administrator isn't told of a page they don't see.
  await db.update(schema.wikiPages).set({ audienceUserIds: [] }).where(eq(schema.wikiPages.id, kept.id));
  const { id: roleId } = await createRole(db, owner.id, org.id, { name: "Agentes", permissions: ["manage_agents"] });
  await setMemberRoles(db, owner.id, org.id, member.id, [roleId]);
  const theirs = await unzipped(await exportEntries(deps, member.id, org.id));
  expect((JSON.parse(theirs.text("agentes-chat.json") ?? "") as MigrationBundle).leftOut).toEqual(before);
  expect(theirs.paths).toEqual(zip.paths);
});

test("export zip: a page or file limited while the archive is on its way stays out, and one in a folder too deep still goes", async () => {
  f = await setup();
  const { db, owner, org, artifactDeps: deps } = f;
  const me = { type: "person" as const, userId: owner.id };
  const page = (title: string) => createWikiPage({ db, pubsub: f.pubsub }, me, org.id, { title, body: title });
  await page("Primeira");
  const second = await page("Segunda");
  await fileIn("cedo.txt");
  const late = await fileIn("tarde.txt");
  let parentId: string | null = null;
  // Each name is 100 bytes: the last folder's path passes the limit.
  const depth = Math.floor(DRIVE_ZIP_LIMITS.folderPath / 101) + 1;
  for (let i = 0; i < depth; i++) {
    parentId = (await createFolder(deps, me, org.id, { name: `${i}`.padEnd(100, "x"), parentId })).id;
  }
  await fileIn("fundo.txt", { folderId: parentId ?? undefined });

  const paths: string[] = [];
  for await (const e of await exportEntries(deps, owner.id, org.id)) {
    if (!e.data) continue;
    paths.push(e.path);
    if (e.path === "wiki/Primeira.md") {
      await db.update(schema.wikiPages).set({ restricted: true }).where(eq(schema.wikiPages.id, second.id));
    }
    if (e.path === "drive/cedo.txt") await shareWith(late.id, "people");
  }
  const deep = paths.pop() ?? "";
  expect(paths).toEqual(["agentes-chat.json", "wiki/Primeira.md", "drive/cedo.txt"]);
  expect(deep.endsWith("/fundo.txt")).toBe(true);
  expect(Buffer.byteLength(deep)).toBeLessThan(DRIVE_ZIP_LIMITS.folderPath + 256);
  // "drive", every folder but the last, and the file.
  expect(deep.split("/")).toHaveLength(depth + 1);
});

test("export zip: a file the storage refuses, or lost, is named inside instead of ending the archive", async () => {
  f = await setup();
  const { db, owner, org, artifactDeps: deps } = f;
  const folder = await createFolder(deps, { type: "person", userId: owner.id }, org.id, {
    name: "Reports",
    parentId: null,
  });
  await fileIn("a.txt");
  const files = [await fileIn("refused.txt", { folderId: folder.id }), await fileIn("lost.txt")];
  await fileIn("z.txt");
  const [refused, lost] = await Promise.all(
    files.map(async ({ id }) => {
      const { artifactId, blobKey } = schema.artifactVersions;
      return (await db.select({ blobKey }).from(schema.artifactVersions).where(eq(artifactId, id)))[0]?.blobKey;
    }),
  );
  const store = await deps.blobs.forConfig(org.id, null);
  const read = async (key: string) => {
    if (key === refused) throw new StorageError("permission", "AccessDenied", 403);
    return key === lost ? null : store.get(key);
  };
  const failing = { ...store, stream: undefined, get: read };
  const blobs = { ...deps.blobs, forConfig: async () => failing };

  const zip = await unzipped(await exportEntries({ ...deps, blobs }, owner.id, org.id));
  expect(zip.paths).toEqual(["agentes-chat.json", "drive/a.txt", "drive/z.txt", "missing-files.txt"]);
  expect(zip.text("missing-files.txt")).toBe(
    "Não deu para ler estes arquivos no armazenamento, então eles não estão neste .zip:\n\ndrive/Reports/refused.txt\ndrive/lost.txt\n",
  );
});

test("export zip: ends when the person leaves the workspace, in the wiki as in the files", async () => {
  f = await setup();
  const { db, owner, org, artifactDeps: deps } = f;
  const member = await addMember(db, org.id, "admin");
  for (const title of ["First", "Second"]) {
    await createWikiPage({ db, pubsub: f.pubsub }, { type: "person", userId: owner.id }, org.id, { title, body: "" });
  }
  const paths: string[] = [];
  const read = async () => {
    for await (const e of await exportEntries(deps, member.id, org.id)) {
      paths.push(e.path);
      if (e.path === "wiki/First.md") await removeMember(db, owner.id, org.id, member.id);
    }
  };
  await expect(read()).rejects.toThrow(ForbiddenError);
  expect(paths).toEqual(["agentes-chat.json", "wiki/First.md"]);
});
