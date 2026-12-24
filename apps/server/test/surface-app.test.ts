import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { SURFACE_PREFIX, setSurfaces, surfacesFromConfig } from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { operatorFetch } from "../src/operator/app";
import { type Browser, browser, createTestServer, signUp, type TestServer } from "./harness";

// Two surfaces (ADR 0322): a chat from `SURFACE_*`, and a public one from `SURFACES` whose replies stay in the app.
const CHAT_TOKEN = "chat-bridge-test-token-".padEnd(48, "y");
const SOCIAL_TOKEN = "social-bridge-test-token-".padEnd(48, "z");

const AVATAR = "https://images.example.com/ana_400x400.jpg";

let t: TestServer;
let bridge: NonNullable<ReturnType<typeof operatorFetch>>;
let ana: Browser;
let anaOrg: string;

beforeAll(async () => {
  t = await createTestServer({
    env: {
      ALLOW_SIGNUP: "true",
      SURFACE_BRIDGE_TOKEN: CHAT_TOKEN,
      SURFACE_NAME: "Example Chat",
      SURFACE_OPEN_URL: "https://chat.example.com/open?text={text}",
      SURFACES: JSON.stringify([
        {
          token: SOCIAL_TOKEN,
          id: "social",
          name: "Example Social",
          openUrl: "https://bridge.example.com/link?code={text}",
          reply: "app",
        },
      ]),
    },
  });
  const fetch = operatorFetch({
    db: t.db,
    config: t.config,
    version: "test",
    log: createLogger("error"),
    surface: t.services,
  });
  if (!fetch) throw new Error("no listener");
  bridge = fetch;
  setSurfaces(surfacesFromConfig(t.config).map((s) => s.surface));
  ana = browser(t);
  await signUp(ana, "ana@example.com");
  const res = await ana("/api/app/organizations", { json: { name: "Acme", context: "Acme builds rockets." } });
  anaOrg = ((await res.json()) as { organization: { id: string } }).organization.id;
});
afterAll(() => {
  setSurfaces([]);
  return t.close();
});

async function call(path: string, token: string, init: { json?: unknown; form?: FormData; method?: string } = {}) {
  const res = await bridge(
    new Request(`http://127.0.0.1${SURFACE_PREFIX}${path}`, {
      method: init.method ?? (init.json || init.form ? "POST" : "GET"),
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.json ? { "content-type": "application/json" } : {}),
      },
      body: init.json ? JSON.stringify(init.json) : init.form,
    }),
  );
  const body = (await res.json()) as Record<string, unknown> & { error?: { code: string } };
  return { status: res.status, code: body.error?.code ?? null, body };
}

type Listed = {
  surfaces: {
    id: string;
    name: string;
    reply: string;
    allowed: boolean;
    links: { id: string; status: string; avatarUrl: string | null }[];
  }[];
  surface: { name: string } | null;
  allowed: boolean;
};
const list = async () => (await (await ana("/api/app/me/surface-links")).json()) as Listed;

async function linkSocial() {
  const minted = await ana(`/api/app/organizations/${anaOrg}/surface-link/code`, {
    json: { surface: "social" },
  });
  const { code, openUrl } = (await minted.json()) as { code: string; openUrl: string };
  expect(openUrl).toBe(`https://bridge.example.com/link?code=${code}`);
  // The chat's service can't take it: a code is for its own surface.
  const plain = await call("/links/claim", SOCIAL_TOKEN, {
    json: {
      externalId: "social-42",
      display: null,
      profileName: null,
      avatarUrl: "http://images.example.com/a.jpg",
      code,
    },
  });
  expect(plain.status).toBe(400);
  const elsewhere = await call("/links/claim", CHAT_TOKEN, {
    json: { externalId: "social-42", display: null, profileName: null, code },
  });
  expect(elsewhere.code).toBe("surface.code_gone");
  const claimed = await call("/links/claim", SOCIAL_TOKEN, {
    json: { externalId: "social-42", display: "@ana_example", profileName: "Ana", avatarUrl: AVATAR, code },
  });
  expect(claimed.status).toBe(201);
  const waiting = (await list()).surfaces.find((s) => s.id === "social")?.links[0];
  expect([waiting?.status, waiting?.avatarUrl]).toEqual(["pending", AVATAR]);
  const confirmed = await ana(`/api/app/me/surface-links/${String(claimed.body.linkId)}/confirm`, { json: {} });
  expect(confirmed.status).toBe(200);
  return String(claimed.body.linkId);
}

test("each token speaks for its own surface, and the public one's opens only what it needs", async () => {
  expect((await call("/health", SOCIAL_TOKEN)).body).toMatchObject({ surface: "Example Social" });
  expect((await call("/health", CHAT_TOKEN)).body).toMatchObject({ surface: "Example Chat" });
  for (const path of ["/deliveries", "/senders/social-42/workspaces"]) {
    const res = await call(path, SOCIAL_TOKEN);
    expect([res.status, res.code]).toEqual([404, "not_found"]);
  }
  expect((await call("/deliveries", CHAT_TOKEN)).status).toBe(200);
});

test("the apps list every surface, with the chat's entry repeated for apps from before", async () => {
  const listed = await list();
  expect(listed.surfaces.map((s) => [s.id, s.name, s.reply, s.allowed])).toEqual([
    ["example chat", "Example Chat", "chat", true],
    ["social", "Example Social", "app", true],
  ]);
  expect(listed.surface).toEqual({ name: "Example Chat" });
});

test("a server with only the public surface still tells the apps there is one to link", async () => {
  const all = surfacesFromConfig(t.config).map((s) => s.surface);
  setSurfaces(all.filter((s) => s.reply === "app"));
  try {
    expect(((await (await ana("/api/app/auth-config")).json()) as { surface: boolean }).surface).toBe(true);
    const listed = await list();
    expect(listed.surfaces.map((s) => [s.id, s.reply, s.allowed])).toEqual([["social", "app", true]]);
    expect([listed.surface, listed.allowed]).toEqual([null, false]);
  } finally {
    setSurfaces(all);
  }
});

test("a linked person's public post lands in their DM with the posts beside it, and nothing is queued for it", async () => {
  const linkId = await linkSocial();
  expect((await list()).surfaces.find((s) => s.id === "social")?.links.map((l) => l.id)).toEqual([linkId]);
  const form = new FormData();
  form.append("externalId", "social-42");
  form.append("inboundId", "post-1001");
  form.append("text", "send it to Bea please");
  form.append("url", "https://social.example.com/ana/status/1001");
  form.append(
    "context",
    JSON.stringify([
      {
        kind: "quoted",
        author: "@someone_else",
        text: "Our launch is on Friday.",
        url: "https://social.example.com/someone_else/status/900",
      },
    ]),
  );
  const posted = await call("/messages", SOCIAL_TOKEN, { form });
  expect(posted.status).toBe(201);
  // The account's language, the service's fallback when the post's own words don't show theirs.
  expect(posted.body.locale).toBe("pt-BR");
  const [m] = await t.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, anaOrg), eq(schema.messages.id, String(posted.body.messageId))));
  expect(m?.meta.via).toMatchObject({
    kind: "surface",
    surface: "social",
    linkId,
    url: "https://social.example.com/ana/status/1001",
  });
  expect(m?.meta.outsideContext).toEqual([
    {
      kind: "quoted",
      author: "@someone_else",
      text: "Our launch is on Friday.",
      url: "https://social.example.com/someone_else/status/900",
    },
  ]);
  expect(await t.db.select().from(schema.surfaceDeliveries)).toEqual([]);

  // A bare mention under a post: the post alone is the message.
  const bare = new FormData();
  bare.append("externalId", "social-42");
  bare.append("inboundId", "post-1004");
  bare.append("context", JSON.stringify([{ kind: "replied_to", author: "@someone_else", text: "Read this." }]));
  const shared = await call("/messages", SOCIAL_TOKEN, { form: bare });
  expect(shared.status).toBe(201);
  const [b] = await t.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.id, String(shared.body.messageId)));
  expect([b?.body, b?.meta.outsideContext]).toEqual([
    "",
    [{ kind: "replied_to", author: "@someone_else", text: "Read this." }],
  ]);
  const empty = new FormData();
  empty.append("externalId", "social-42");
  empty.append("inboundId", "post-1005");
  expect((await call("/messages", SOCIAL_TOKEN, { form: empty })).status).toBe(400);

  const bad = new FormData();
  bad.append("externalId", "social-42");
  bad.append("inboundId", "post-1002");
  bad.append("text", "and this");
  bad.append("context", JSON.stringify([{ kind: "liked", author: "@x", text: "?" }]));
  expect((await call("/messages", SOCIAL_TOKEN, { form: bad })).status).toBe(400);
  // The post's own address is an https one, and short.
  for (const url of ["http://social.example.com/ana/status/1", `https://social.example.com/${"a".repeat(512)}`]) {
    const plain = new FormData();
    plain.append("externalId", "social-42");
    plain.append("inboundId", "post-1003");
    plain.append("text", "and this");
    plain.append("url", url);
    expect((await call("/messages", SOCIAL_TOKEN, { form: plain })).status).toBe(400);
  }

  // The chat's service doesn't know this sender: links are per surface.
  const other = new FormData();
  other.append("externalId", "social-42");
  other.append("inboundId", "post-1003");
  other.append("text", "hello");
  expect((await call("/messages", CHAT_TOKEN, { form: other })).code).toBe("surface.unlinked");

  expect(
    (await call("/links/unlink", SOCIAL_TOKEN, { json: { externalId: "social-42", reason: "asked" } })).body,
  ).toEqual({ status: "unlinked" });
});
