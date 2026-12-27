import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  CONNECTOR_BRANDS,
  type ConnectorDeps,
  classifyByRules,
  completeOAuth,
  connectorListing,
  createApiKeyConnection,
  MCP_PRESETS,
  mcpPreset,
  presetForServer,
  probeMcpServer,
  revokeAtProvider,
  startOAuth,
  type ToolClass,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

describe("one-click MCP connectors", () => {
  test("presets are official https servers with unique ids; matched by canonical URL", () => {
    const ids = MCP_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    // A preset's label is a new connection's name: two presets never share one.
    expect(new Set(MCP_PRESETS.map((p) => p.label.toLowerCase())).size).toBe(ids.length);
    for (const p of MCP_PRESETS) expect(p.serverUrl.startsWith("https://")).toBe(true);
    // HubSpot has no server that registers us: it is a service through Composio (ADR 0107).
    expect(mcpPreset("hubspot")?.serverUrl).toBe("https://backend.composio.dev/api/v3.1/toolkits/hubspot");
    expect(mcpPreset("linear")?.serverUrl).toBe("https://mcp.linear.app/mcp");
    expect(presetForServer("https://mcp.linear.app/mcp/")?.id).toBe("linear");
    expect(presetForServer("https://example.com/mcp")).toBeNull();
  });

  test("Datadog: one preset per site, each at its own site's server", () => {
    expect(
      MCP_PRESETS.filter((p) => p.icon === "datadog").map((p) => [p.id, p.label, new URL(p.serverUrl).host]),
    ).toEqual([
      ["datadog", "Datadog", "mcp.datadoghq.com"],
      ["datadog-us3", "Datadog (US3)", "mcp.us3.datadoghq.com"],
      ["datadog-us5", "Datadog (US5)", "mcp.us5.datadoghq.com"],
      ["datadog-eu", "Datadog (EU)", "mcp.datadoghq.eu"],
      ["datadog-ap1", "Datadog (AP1)", "mcp.ap1.datadoghq.com"],
      ["datadog-ap2", "Datadog (AP2)", "mcp.ap2.datadoghq.com"],
    ]);
    expect(presetForServer("https://mcp.us5.datadoghq.com/api/unstable/mcp-server/mcp")?.id).toBe("datadog-us5");
  });

  test("a service goes through Composio only on Composio's own OAuth app: no key to paste, no app of ours", () => {
    const ways = MCP_PRESETS.flatMap((p) => (p.composio ? [[p.id, p.composio.auth]] : []));
    expect(ways.length).toBeGreaterThan(0);
    for (const [id, auth] of ways) expect([id, auth]).toEqual([id, "managed"]);
  });

  test("vendors that refuse agentes.chat until they approve it stay listed as `soon`: greyed out, not connectable", () => {
    expect(
      MCP_PRESETS.filter((p) => p.soon)
        .map((p) => p.id)
        .sort(),
    ).toEqual([
      "asana",
      "canva",
      "dropbox",
      "figma",
      "gamma",
      "intercom",
      "intercom-eu",
      "mercadopago",
      "revenuecat",
      "semrush",
      "square",
      "vercel",
    ]);
    expect(mcpPreset("vercel")).toMatchObject({ serverUrl: "https://mcp.vercel.com", category: "dev", soon: true });
    expect(mcpPreset("figma")).toMatchObject({ serverUrl: "https://mcp.figma.com/mcp", soon: true });
    // Those that refuse only our https return sign in through the desktop app (ADR 0299), and stay soon until a real
    // sign-in proves it.
    expect(
      MCP_PRESETS.filter((p) => p.returnsToComputer)
        .map((p) => [p.id, p.soon])
        .sort(),
    ).toEqual(
      ["canva", "figma", "intercom", "intercom-eu", "mercadopago", "semrush", "square", "vercel"].map((id) => [
        id,
        true,
      ]),
    );
    const listed = connectorListing({ oauthApps: {} });
    const entry = (id: string) => listed.find((e) => e.id === id);
    expect(entry("asana")).toMatchObject({ kind: "remote_mcp", available: false, soon: true });
    expect(entry("figma")).toMatchObject({ available: false, soon: true, iconUrl: "/connectors/figma.svg" });
    // Calendly refused only our name: it connects.
    expect(entry("calendly")).toMatchObject({ available: true, soon: false });
    expect(entry("github")).toMatchObject({ kind: "catalog", soon: false });
  });

  test("Intercom: its US and EU servers; the Cloud offers no API key for them (Intercom's terms forbid asking for one), self-hosted they take one like the other one-click servers", () => {
    expect(["intercom", "intercom-eu"].map((id) => mcpPreset(id)?.serverUrl)).toEqual([
      "https://mcp.intercom.com/mcp",
      "https://mcp.eu.intercom.com/mcp",
    ]);
    expect(mcpPreset("intercom")?.description).not.toContain("US");
    const auth = (cloud: boolean) =>
      Object.fromEntries(
        connectorListing({ oauthApps: {}, cloud })
          .filter((e) => ["intercom", "intercom-eu", "linear", "github"].includes(e.id))
          .map((e) => [e.id, e.auth]),
      );
    expect(auth(true)).toEqual({
      github: ["oauth", "api_key"],
      linear: ["oauth", "api_key"],
      intercom: ["oauth"],
      "intercom-eu": ["oauth"],
    });
    expect(auth(false)).toMatchObject({ intercom: ["oauth", "api_key"], "intercom-eu": ["oauth", "api_key"] });
  });

  test("PlanetScale: its own server, one click with OAuth or its service token as the key (a Bearer token)", () => {
    const url = "https://mcp.pscale.dev/mcp/planetscale";
    expect(presetForServer(`${url}/`)).toMatchObject({ id: "planetscale", category: "dev" });
    expect(presetForServer(url)?.keyScheme).toBeUndefined();
    expect(connectorListing({ oauthApps: {}, cloud: true }).find((e) => e.id === "planetscale")).toMatchObject({
      kind: "remote_mcp",
      serverUrl: url,
      available: true,
      soon: false,
      auth: ["oauth", "api_key"],
      iconUrl: "/connectors/planetscale.svg",
    });
  });

  test("the one-click servers checked 2026-12: each at its vendor's address, in its mark, connectable here and on the Cloud", () => {
    const tiles: [string, string, string][] = [
      ["descript", "https://api.descript.com/v2/mcp", "marketing"],
      ["runway", "https://mcp.runwayml.com/mcp", "marketing"],
      ["huggingface", "https://huggingface.co/mcp?login", "dev"],
      ["apollo", "https://mcp.apollo.io/mcp", "sales"],
      ["mailchimp", "https://mcp.mailchimp.com/mcp", "marketing"],
      ["cloudflare", "https://mcp.cloudflare.com/mcp", "dev"],
      ["cloudflare-browser", "https://browser.mcp.cloudflare.com/mcp", "automation"],
      ["perplexity", "https://api.perplexity.ai/mcp", "automation"],
      ["tavily", "https://mcp.tavily.com/mcp", "automation"],
      ["exa", "https://mcp.exa.ai/mcp", "automation"],
      ["firecrawl", "https://mcp.firecrawl.dev/v2/mcp-oauth", "automation"],
      ["apify", "https://mcp.apify.com", "automation"],
      ["context7", "https://mcp.context7.com/mcp/oauth", "dev"],
      ["digitalocean", "https://mcp.digitalocean.com/mcp", "dev"],
      ["render", "https://mcp.render.com/mcp", "dev"],
      ["otter", "https://mcp.otter.ai/mcp", "docs"],
      ["readai", "https://api.read.ai/mcp", "docs"],
      ["lucid", "https://mcp.lucid.app/mcp", "docs"],
      ["lucid-readonly", "https://mcp.lucid.app/mcp/readonly", "docs"],
      ["egnyte", "https://mcp-server.egnyte.com/mcp", "docs"],
      ["cloudinary", "https://asset-management.mcp.cloudinary.com/mcp", "marketing"],
      ["similarweb", "https://mcp.similarweb.com", "marketing"],
      ["customerio", "https://mcp.customer.io/mcp", "marketing"],
      ["customerio-eu", "https://mcp-eu.customer.io/mcp", "marketing"],
      ["helpscout", "https://mcp.helpscout.net/mcp", "support"],
      ["gorgias", "https://mcp.gorgias.com/mcp", "support"],
      ["pylon", "https://mcp.usepylon.com", "support"],
      ["pylon-eu", "https://mcp.eu.usepylon.com", "support"],
      ["ramp", "https://mcp.ramp.com/mcp", "payments"],
      ["hex", "https://app.hex.tech/mcp", "data"],
      ["clickhouse", "https://mcp.clickhouse.cloud/mcp", "data"],
      ["motherduck", "https://api.motherduck.com/mcp", "data"],
    ];
    for (const cloud of [true, false]) {
      const listed = connectorListing({ oauthApps: {}, cloud });
      for (const [id, url, category] of tiles) {
        expect(presetForServer(`${url}/`)?.id).toBe(id);
        const entry = listed.find((e) => e.id === id);
        expect(entry).toMatchObject({
          kind: "remote_mcp",
          category,
          serverUrl: url,
          available: true,
          soon: false,
          auth: ["oauth", "api_key"],
        });
        expect(entry?.iconUrl).toMatch(/^\/connectors\/[a-z0-9]+\.svg$/);
      }
    }
  });

  test("a preset's own scopes ask for less than its server offers: Ramp and Hugging Face only read", () => {
    expect(mcpPreset("ramp")?.scopes?.every((s) => s.endsWith(":read"))).toBe(true);
    expect(mcpPreset("huggingface")?.scopes).toEqual(["openid", "profile", "read-mcp", "read-repos"]);
    expect(mcpPreset("customerio")?.scopes).toEqual(["read", "write"]);
    expect(mcpPreset("gorgias")?.scopes).not.toContain("rules:write");
  });

  test("a preset's asking tools arrive asking for approval, whatever their name or hints; admins may free them, our own sensitive words stay locked", () => {
    const asks = (id: string, name: string, hints: { readOnlyHint?: boolean } = {}) =>
      classifyByRules({ name, ...hints }, [], [], mcpPreset(id)?.askTools);
    const unlocked: ToolClass = { level: "approval", source: "preset", reason: "preset_ask", sensitive: false };
    expect(asks("runway", "generate_video")).toEqual(unlocked);
    // `edit` and `create` would make them plain writes.
    expect(asks("runway", "edit_video")).toEqual(unlocked);
    expect(asks("runway", "create_ad")).toEqual(unlocked);
    expect(asks("descript", "create_social_clips")).toEqual(unlocked);
    // DigitalOcean's router: `invoke_tool` runs any of its tools.
    expect(asks("digitalocean", "invoke_tool")).toEqual(unlocked);
    expect(asks("mailchimp", "mailchimp_post_campaigns_id_actions_schedule")).toEqual(unlocked);
    expect(asks("mailchimp", "mailchimp_call_tool", { readOnlyHint: true })).toEqual(unlocked);
    expect(asks("apollo", "apollo_people_bulk_match")).toEqual(unlocked);
    expect(asks("descript", "prompt_project_agent")).toEqual(unlocked);
    // Cloudflare's code mode: `execute` runs any API call, `search` only reads its spec.
    expect(asks("cloudflare", "execute")).toEqual(unlocked);
    expect(asks("cloudflare", "search")).toMatchObject({ level: "read" });
    // Not on a list, the usual rules: a read stays free.
    expect(asks("runway", "get_task")).toMatchObject({ level: "read" });
    // On a list but sending by its own name: still locked.
    expect(classifyByRules({ name: "send_campaign" }, [], [], ["send_campaign"])).toMatchObject({ sensitive: true });
  });

  test("ElevenLabs: its hosted server, signing in only (it takes no key), here and on the Cloud", () => {
    const url = "https://api.elevenlabs.io/v1/mcp";
    expect(presetForServer(`${url}/`)).toMatchObject({ id: "elevenlabs", category: "marketing", oauthOnly: true });
    // It has no registration: the CIMD document is the way in without `prefersCimd`, which only skips a working DCR.
    expect(presetForServer(url)?.prefersCimd).toBeUndefined();
    for (const cloud of [true, false]) {
      expect(connectorListing({ oauthApps: {}, cloud }).find((e) => e.id === "elevenlabs")).toMatchObject({
        kind: "remote_mcp",
        serverUrl: url,
        available: true,
        soon: false,
        auth: ["oauth"],
        iconUrl: "/connectors/elevenlabs.svg",
      });
    }
  });

  test("ElevenLabs: generations (its credits) and changes ask first, even marked read-only; reads stay reads", () => {
    const preset = mcpPreset("elevenlabs");
    const level = (name: string, readOnlyHint?: boolean) => {
      const c = classifyByRules({ name, readOnlyHint }, preset?.readTools, [], preset?.askTools);
      return c && [c.level, c.reason];
    };
    expect(level("text_to_speech", true)).toEqual(["approval", "spends_money"]);
    expect(level("generate_image")).toEqual(["approval", "spends_money"]);
    expect(level("create_video")).toEqual(["approval", "spends_money"]);
    expect(level("compose_music")).toEqual(["approval", "spends_money"]);
    expect(level("create_agent")).toEqual(["approval", "verb_write"]);
    expect(level("update_agent")).toEqual(["approval", "verb_write"]);
    expect(level("create_webhook")).toEqual(["approval", "verb_write"]);
    // Deleting stays locked as sensitive, as on any server.
    expect(classifyByRules({ name: "delete_voice" }, [], [], preset?.askTools)).toMatchObject({
      level: "approval",
      reason: "verb_sensitive",
      sensitive: true,
    });
    expect(level("list_agents")).toEqual(["read", "verb_read"]);
    expect(level("get_conversation")).toEqual(["read", "verb_read"]);
    expect(level("list_voices")).toEqual(["read", "verb_read"]);
    expect(level("get_speech_history")).toEqual(["read", "verb_read"]);
    // Another server's tools keep the usual rules.
    expect(classifyByRules({ name: "text_to_speech", readOnlyHint: true })?.level).toBe("read");
  });

  test("Executor: one click at its hosted server, or the address of one's own; code-mode runs ask, lookups read", () => {
    const url = "https://mcp.executor.sh/mcp";
    for (const cloud of [true, false]) {
      expect(connectorListing({ oauthApps: {}, cloud }).find((e) => e.id === "executor")).toMatchObject({
        kind: "remote_mcp",
        serverUrl: url,
        available: true,
        auth: ["oauth", "api_key"],
        address: "optional",
        iconUrl: "/brands/executor.png",
      });
    }
    // No other one-click server offers an address of one's own.
    expect(
      connectorListing({ oauthApps: {} })
        .filter((e) => e.kind === "remote_mcp" && e.address)
        .map((e) => e.id),
    ).toEqual(["executor"]);
    const preset = mcpPreset("executor");
    const level = (name: string) => classifyByRules({ name }, preset?.readTools, [], preset?.askTools)?.level;
    for (const name of ["call", "execute", "resume"]) expect(level(name)).toBe("approval");
    for (const name of ["search", "describe", "skills"]) expect(level(name)).toBe("read");
  });

  test("every connector in the catalog has a logo the web app serves", () => {
    const web = resolve(import.meta.dir, "../../../apps/web/public");
    for (const b of Object.values(CONNECTOR_BRANDS)) {
      expect(existsSync(`${web}/${b.own ? "brands" : "connectors"}/${b.file}.${b.png ? "png" : "svg"}`)).toBe(true);
    }
    const missing = connectorListing({ oauthApps: {} })
      .filter((e) => !e.iconUrl)
      .map((e) => e.id);
    expect(missing).toEqual([]);
  });

  test("a server without protected-resource metadata: OAuth at its own origin when it registers clients", async () => {
    const http = (async (url: string) => {
      if (url === "https://mcp.atlassian.com/v1/mcp") {
        return new Response("", { status: 401, headers: { "www-authenticate": 'Bearer realm="OAuth"' } });
      }
      if (url === "https://mcp.atlassian.com/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: "https://mcp.atlassian.com",
          authorization_endpoint: "https://mcp.atlassian.com/v1/authorize",
          token_endpoint: "https://mcp.atlassian.com/v1/token",
          registration_endpoint: "https://mcp.atlassian.com/v1/register",
          code_challenge_methods_supported: ["S256"],
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    f = await setup();
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      http,
      resolveHost: async () => ["93.184.216.34"],
    };
    expect(await probeMcpServer(deps, "https://mcp.atlassian.com/v1/mcp")).toEqual({
      kind: "oauth",
      resource: "https://mcp.atlassian.com/v1/mcp",
      issuer: "https://mcp.atlassian.com",
      scopes: [],
    });
  });

  test("Square: no scopes in the metadata at its path, so the root's are asked for (it refuses an authorization without one)", async () => {
    const pathMetadata = "https://mcp.squareup.com/.well-known/oauth-protected-resource/mcp";
    const rootMetadata = "https://mcp.squareup.com/.well-known/oauth-protected-resource";
    // As Square answered on 2026-10-31.
    const docs: Record<string, unknown> = {
      [pathMetadata]: {
        resource: "https://mcp.squareup.com/mcp",
        authorization_servers: ["https://mcp.squareup.com"],
        bearer_methods_supported: ["header"],
      },
      [rootMetadata]: {
        resource: "https://mcp.squareup.com/mcp",
        authorization_servers: ["https://mcp.squareup.com"],
        scopes_supported: ["MERCHANT_PROFILE_READ", "PAYMENTS_READ", "ORDERS_READ"],
      },
    };
    const http = (async (url: string) => {
      if (url === "https://mcp.squareup.com/mcp") {
        return new Response("", {
          status: 401,
          headers: { "www-authenticate": `Bearer resource_metadata="${pathMetadata}"` },
        });
      }
      return docs[url] ? Response.json(docs[url]) : new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    f = await setup();
    const deps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://chat.example.com",
      http,
      resolveHost: async () => ["93.184.216.34"],
    };
    expect(await probeMcpServer(deps, "https://mcp.squareup.com/mcp")).toEqual({
      kind: "oauth",
      resource: "https://mcp.squareup.com/mcp",
      issuer: "https://mcp.squareup.com",
      scopes: ["MERCHANT_PROFILE_READ", "PAYMENTS_READ", "ORDERS_READ"],
    });
    // A root naming another authorization server says nothing about this one's scopes.
    docs[rootMetadata] = { ...(docs[rootMetadata] as object), authorization_servers: ["https://other.example.com"] };
    expect(await probeMcpServer(deps, "https://mcp.squareup.com/mcp")).toMatchObject({ scopes: [] });
  });
});

describe("GitHub with our OAuth app", () => {
  test("disconnecting also revokes the grant at GitHub (basic auth with the app); API keys are left alone", async () => {
    f = await setup();
    const calls: { url: string; method: string; auth: string | null; body: string }[] = [];
    const http = (async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? "GET",
        auth: new Headers(init.headers).get("authorization"),
        body: String(init.body ?? ""),
      });
      if (url.startsWith("https://github.com/login/oauth/access_token")) {
        return Response.json({ access_token: "gho_token_1", token_type: "bearer", scope: "repo,read:org,workflow" });
      }
      if (url.includes("/applications/gh-client/token")) return new Response(null, { status: 204 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    const deps: ConnectorDeps = {
      db: f.db,
      keyWrappers: [f.keyWrapper],
      publicUrl: "https://app.example.com",
      oauthApps: { github: { clientId: "gh-client", clientSecret: "gh-secret" } },
      http,
    };
    const { authorizeUrl, state } = await startOAuth(deps, f.owner.id, f.org.id, "github");
    expect(new URL(authorizeUrl).searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/api/app/connectors/oauth/callback",
    );
    const { connection } = await completeOAuth(deps, { id: f.owner.id }, { state, code: "good-code" });
    expect(await revokeAtProvider(deps, f.org.id, connection.id)).toBe(true);
    const revoke = calls.find((c) => c.method === "DELETE");
    expect(revoke?.url).toBe("https://api.github.com/applications/gh-client/token");
    expect(revoke?.auth).toBe(`Basic ${Buffer.from("gh-client:gh-secret").toString("base64")}`);
    expect(JSON.parse(revoke?.body ?? "{}")).toEqual({ access_token: "gho_token_1" });

    const keyed = await createApiKeyConnection(deps, f.owner.id, f.org.id, {
      connector: "sentry",
      apiKey: "sntrys_secret_123456",
    });
    expect(await revokeAtProvider(deps, f.org.id, keyed.id)).toBe(false);
  });
});
