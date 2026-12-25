import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  drainOutbox,
  insertMessage,
  listMembers,
  listNotifications,
  mentionsAsNames,
  mentionsByName,
  parseMentionHandles,
  postPersonMessage,
  unreachedPeople,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const person = (name: string, handle: string) => ({ name, handle, person: true });
const agent = (name: string, handle: string) => ({ name, handle, person: false });
const JOAO = person("João Vitor Araújo", "joao");

test("a person's full name becomes their handle: accents, spaces, any case, the name alone", () => {
  expect(mentionsByName("O @João Vitor Araújo pode colar lá.", [JOAO])).toBe("O @joao pode colar lá.");
  expect(mentionsByName("(@joão vitor araújo)", [JOAO])).toBe("(@joao)");
  expect(mentionsByName("@João Vitor Araújo".normalize("NFD"), [JOAO])).toBe("@joao");
  expect(mentionsByName("**@João Vitor Araújo**, oi", [JOAO])).toBe("**@joao**, oi");
  expect(mentionsByName("@João Vitor Araújo\n@Bia Reis", [JOAO, person("Bia Reis", "bia")])).toBe("@joao\n@bia");
});

test("only a whole name, the longest first", () => {
  // Not the whole name: its first word is still his handle.
  expect(mentionsByName("@João Vitor Araújos", [JOAO])).toBe("@joao Vitor Araújos");
  expect(mentionsByName("@João Vitor", [JOAO])).toBe("@joao Vitor");
  expect(mentionsByName("a@João Vitor Araújo", [JOAO])).toBe("a@João Vitor Araújo");
  const both = [person("Lia", "lia"), person("Lia Mota", "lia-mota")];
  expect(mentionsByName("@Lia Mota viu", both)).toBe("@lia-mota viu");
});

test("what looks like a name but isn't a member's stays as written; a shared name mentions nobody", () => {
  expect(mentionsByName("rodei o @Claude Code", [JOAO])).toBe("rodei o @Claude Code");
  const twins = [person("Ana Souza", "ana"), person("Ana Souza", "ana-2")];
  expect(mentionsByName("oi @Ana Souza", twins)).toBe("oi Ana Souza");
  // An agent of that name counts too: nothing says which one was meant.
  expect(mentionsByName("oi @Ana Souza", [twins[0] as never, agent("Ana Souza", "ana-bot")])).toBe("oi Ana Souza");
});

test("someone outside the conversation mentions nobody, not the member their name starts with", () => {
  const lia = person("Lia", "lia");
  expect(mentionsByName("@Lia Mota viu", [lia], ["Lia Mota"])).toBe("Lia Mota viu");
  expect(mentionsByName("@Lia viu", [lia], ["Lia Mota"])).toBe("@Lia viu");
  // A member of that name is who it means, and a handle stays a handle.
  expect(mentionsByName("@Lia Mota", [person("Lia Mota", "lia-m")], ["Lia Mota"])).toBe("@lia-m");
  expect(mentionsByName("oi @ana", [], ["Ana"])).toBe("oi @ana");
});

test("a member's handle stays what it is, whoever else has that name", () => {
  const members = [person("Dev", "dev-2"), agent("Dev", "dev")];
  expect(mentionsByName("@dev olha", members)).toBe("@dev olha");
  expect(mentionsByName("@Dev Lima", [person("Dev Lima", "dev-lima"), ...members])).toBe("@dev-lima");
  expect(mentionsByName("oi @ana", [person("Ana", "ana")])).toBe("oi @ana");
  expect(mentionsByName("@Dev olha", [person("Dev", "dev-2")])).toBe("@dev-2 olha");
});

test("a person's handle written with its accents is that handle", () => {
  const joao = person("João", "joao");
  expect(mentionsByName("@João, pode ver?", [JOAO])).toBe("@joao, pode ver?");
  expect(mentionsByName("**@JOÃO** e @João.", [JOAO])).toBe("**@joao** e @joao.");
  expect(mentionsByName("@João viu".normalize("NFD"), [JOAO])).toBe("@joao viu".normalize("NFD"));
  expect(mentionsByName("@João viu", [person("", "joao")])).toBe("@joao viu");
  expect(mentionsByName("@Érica, decide?", [person("Érica Lima", "erica")])).toBe("@erica, decide?");
  // Two people of that name: the handle still says which one.
  expect(mentionsByName("oi @João", [joao, person("João", "joao-2")])).toBe("oi @joao");
  // Someone's own name comes before another's handle.
  expect(mentionsByName("oi @Érica", [person("Érica", "erica-2"), person("Eric A", "erica")])).toBe("oi @erica-2");
});

test("accents alone mention nobody else: code, links, addresses, names nobody holds and an agent's handle", () => {
  for (const text of [
    "`@João`",
    "```\n@João\n```",
    "https://x.dev/@João",
    "[@João](https://x.dev)",
    "a@João.com",
    "@João/kit",
    "@João.dev",
    "@Joãozinho viu",
    "@André viu",
  ])
    expect(mentionsByName(text, [JOAO])).toBe(text);
  expect(mentionsByName("@João viu", [agent("Bot", "joao"), person("Bia", "bia")])).toBe("@João viu");
});

test("code and links stay as written", () => {
  const code =
    "```\n@João Vitor Araújo\n```\n`@João Vitor Araújo` https://x.dev/@João [@João Vitor Araújo](https://x.dev)";
  expect(mentionsByName(code, [JOAO])).toBe(code);
  const open = "```\n@João Vitor Araújo";
  expect(mentionsByName(open, [JOAO])).toBe(open);
  expect(mentionsByName("`a` @João Vitor Araújo `b`", [JOAO])).toBe("`a` @joao `b`");
});

test("a bare address, a package and a domain aren't a one-word name", () => {
  const lia = [person("Lia", "lia-m")];
  for (const text of ["medium.com/@Lia", "bun add @Lia/kit", "@Lia.dev", "lia@Lia"]) {
    expect(mentionsByName(text, lia)).toBe(text);
  }
  expect(mentionsByName("Fala, @Lia. Depois, @Lia!", lia)).toBe("Fala, @lia-m. Depois, @lia-m!");
});

const agentMessage = (body: string) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body,
  });

test("an agent's message with a member's full name is that person's mention, stored with the handle, and notifies them", async () => {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "Beatriz Araújo");
  await addMember(f.db, f.org.id, "member", "Cláudia Reis");
  await listMembers(f.db, f.org.id);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const message = await agentMessage("O @Beatriz Araújo pode colar. A @Cláudia Reis não está aqui.");
  expect(message.body).toBe("O @beatriz pode colar. A Cláudia Reis não está aqui.");
  expect(message.mentionedUserIds).toEqual([bia.id]);
  await drainOutbox(f.db, f.handlers);
  const { items } = await listNotifications({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, {});
  expect(items.map((n) => n.kind)).toEqual(["mention"]);
});

test("an accented @Name in an agent's message rings that person, not whoever holds the letters before the accent", async () => {
  f = await setup();
  const jo = await addMember(f.db, f.org.id, "member", "Jo");
  const joao = await addMember(f.db, f.org.id, "member", "João Vitor");
  await listMembers(f.db, f.org.id);
  for (const p of [jo, joao]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: p.id });
  const message = await agentMessage("@João, pode aprovar?");
  expect(message.body).toBe("@joao, pode aprovar?");
  expect(message.mentionedUserIds).toEqual([joao.id]);
  await drainOutbox(f.db, f.handlers);
  const kinds = async (userId: string) =>
    (await listNotifications({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, {})).items.map((n) => n.kind);
  expect(await kinds(joao.id)).toEqual(["mention"]);
  expect(await kinds(jo.id)).toEqual([]);
});

test("an accented @Name of someone who doesn't read there is told to the agent as reaching nobody", async () => {
  f = await setup();
  await addMember(f.db, f.org.id, "member", "Érica Lima");
  await listMembers(f.db, f.org.id);
  expect(await unreachedPeople(f.db, { orgId: f.org.id, channelId: f.general.id, body: "@Érica, decide?" })).toEqual([
    "erica",
  ]);
});

test("a member's name an archived agent also had still mentions them", async () => {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "Beatriz Araújo");
  await listMembers(f.db, f.org.id);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  await f.db
    .update(schema.agents)
    .set({ name: "Beatriz Araújo", archivedAt: new Date() })
    .where(eq(schema.agents.id, f.agent.id));
  expect((await agentMessage("@Beatriz Araújo olha")).mentionedUserIds).toEqual([bia.id]);
});

test("a person's @João reaches nobody who only holds the letters before the accent", async () => {
  f = await setup();
  const jo = await addMember(f.db, f.org.id, "member", "Jo");
  await listMembers(f.db, f.org.id);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: jo.id });
  const write = (body: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  const kinds = async () =>
    (await listNotifications({ db: f.db, pubsub: f.pubsub }, jo.id, f.org.id, {})).items.map((n) => n.kind);
  expect((await write("@João, pode ver?")).mentionedUserIds).toEqual([]);
  await drainOutbox(f.db, f.handlers);
  expect(await kinds()).toEqual([]);
  // A handle still ends where another script's word begins.
  expect((await write("@joさん、見て")).mentionedUserIds).toEqual([jo.id]);
  await drainOutbox(f.db, f.handlers);
  expect(await kinds()).toEqual(["mention"]);
  expect(parseMentionHandles("@jo, @JO. (@jo) @joão @jo-é")).toEqual(["jo"]);
  expect(mentionsAsNames("@joão e @jo", [person("Jo Reis", "jo")])).toBe("@joão e Jo Reis");
});

test("a person's own message keeps today's reading", async () => {
  f = await setup();
  const bia = await addMember(f.db, f.org.id, "member", "Beatriz Araújo");
  await listMembers(f.db, f.org.id);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  const body = "falei com @Beatriz Araújo e @Béatriz";
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  expect(message.body).toBe(body);
  const [row] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, message.id));
  expect(row?.body).toBe(body);
});

test("outside chats: a handle becomes its holder's name, with the @ kept where a name would mislead", () => {
  const nick = person("Nick", "nick");
  const ops = agent("Operações", "ops");
  const members = [nick, ops, JOAO];
  expect(mentionsAsNames("Pedi ao @nick para abrir o example.com", members)).toBe(
    "Pedi ao Nick para abrir o example.com",
  );
  expect(mentionsAsNames("@ops e @joao, oi", members)).toBe("Operações e João Vitor Araújo, oi");
  expect(mentionsAsNames("(@NICK), @nick's e @nick.", members)).toBe("(Nick), Nick's e Nick.");
  // Two holders of one name, in any case: the @ tells them apart.
  expect(mentionsAsNames("@nick e @nico", [nick, person("nick", "nico")])).toBe("@nick e @nico");
  expect(mentionsAsNames("@ghost viu", members)).toBe("@ghost viu");
  expect(mentionsAsNames("@nick", [person("", "nick")])).toBe("@nick");
  expect(mentionsAsNames("nick@example.com", members)).toBe("nick@example.com");
  expect(mentionsAsNames("`@nick` e\n```\n@nick\n```", members)).toBe("`@nick` e\n```\n@nick\n```");
  expect(mentionsAsNames("https://example.com/@nick e example.com/@nick", members)).toBe(
    "https://example.com/@nick e example.com/@nick",
  );
  expect(mentionsAsNames("@everyone @todos", [...members, person("Todos", "todos")])).toBe("@everyone @todos");
  // A person's handle is theirs over an agent's.
  expect(mentionsAsNames("@nick", [nick, agent("Bot", "nick")])).toBe("Nick");
  // Accents written either way are one name.
  expect(mentionsAsNames("@erica", [person("Érica", "erica"), person("érica".normalize("NFD"), "erica-2")])).toBe(
    "@erica",
  );
  // Markdown's characters in a name would turn into formatting or a link.
  for (const name of ["Bot *x*", "Bot`", "Nick [QA]", "a_b"])
    expect(mentionsAsNames("@bot", [agent(name, "bot")])).toBe("@bot");
  // A name that would pass as another handle, a second line, a link or a heading.
  expect(mentionsAsNames("ask @xy", [nick, person("@nick", "xy")])).toBe("ask @xy");
  expect(mentionsAsNames("@ana", [person("Ana\nApproved: yes", "ana")])).toBe("@ana");
  expect(mentionsAsNames("@ev", [person("evil.example.com/login", "ev")])).toBe("@ev");
  expect(mentionsAsNames("@boss", [person("# Boss", "boss")])).toBe("@boss");
  expect(mentionsAsNames("@js", [person("J. Smith", "js")])).toBe("J. Smith");
});
