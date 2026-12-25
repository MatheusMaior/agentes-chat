import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  createVaultItem,
  getSecretRequest,
  getVaultItem,
  listUsableVault,
  releaseVaultKeys,
  releaseVaultLogin,
  savedForSecretRequest,
  savedKeyNames,
  saveSecretRequestToVault,
  secretResult,
  shareSavedWithRequest,
} from "../src";
import { openItemValue } from "../src/vault/seal";
import { everythingStored, runAskedBy, type VaultFixture, vaultSetup } from "./vault-fixtures";

/**
 * "Save to the Vault" on a secret request's card (ADR 0144): only the person it was asked of, once delivered; a
 * site's password becomes a login for that site, a variable a key with its name; a file or a code never; saving the
 * same login or key again replaces its value.
 */

let v: VaultFixture;
afterEach(async () => {
  const current = v;
  v = undefined as unknown as VaultFixture;
  await current?.f.close();
});

const PASSWORD = "site-Password-From-Card-77";

/** A request Dev made in a run Bruno asked for, as `request_secret` leaves it. */
async function request(
  over: Partial<typeof schema.secretRequests.$inferInsert> & { forUserId?: string } = {},
): Promise<string> {
  const run = await runAskedBy(v, v.dev.id, over.forUserId ?? v.bruno.id);
  const { forUserId, ...rest } = over;
  const [row] = await v.f.db
    .insert(schema.secretRequests)
    .values({
      orgId: v.f.org.id,
      runId: run.runId,
      agentId: v.dev.id,
      channelId: v.f.general.id,
      toolUseId: `tool-${crypto.randomUUID()}`,
      requestedForUserId: forUserId ?? v.bruno.id,
      name: "GITHUB_PASSWORD",
      purpose: "Sign in to open the pull request",
      targetKind: "site",
      site: "https://github.com",
      publicKey: "AAAA",
      status: "delivered",
      deliveredAt: new Date(),
      expiresAt: new Date(Date.now() + 600_000),
      ...rest,
    })
    .returning({ id: schema.secretRequests.id });
  if (!row) throw new Error("no request");
  return row.id;
}

const card = (over: Partial<Parameters<typeof saveSecretRequestToVault>[4]> = {}) => ({
  value: PASSWORD,
  scope: "personal" as const,
  allAgents: false,
  agentIds: [v.dev.id],
  ...over,
});

describe("saving what was sent", () => {
  test("a site's password: a login for that site, the asking agent may use it; saved again, its password replaced", async () => {
    v = await vaultSetup();
    const first = await request({ username: "bruno-acme" });
    const item = await saveSecretRequestToVault(v.deps, v.bruno.id, v.f.org.id, first, card());
    expect(item).toMatchObject({
      kind: "login",
      scope: "personal",
      ownerUserId: v.bruno.id,
      title: "github.com",
      website: "https://github.com",
      match: "site",
      username: "bruno-acme",
      hasSecret: true,
      access: { allAgents: false, agentIds: [v.dev.id] },
    });
    expect(JSON.stringify(item)).not.toContain(PASSWORD);
    const run = await runAskedBy(v, v.dev.id, v.bruno.id);
    expect((await releaseVaultLogin(v.deps, run, item.id, "https://github.com")).password).toBe(PASSWORD);

    const second = await request({ username: "bruno-acme" });
    const again = await saveSecretRequestToVault(
      v.deps,
      v.bruno.id,
      v.f.org.id,
      second,
      card({ value: "a-new-password-88", agentIds: [v.infra.id] }),
    );
    expect(again.id).toBe(item.id);
    expect(again.access.agentIds.sort()).toEqual([v.dev.id, v.infra.id].sort());
    const [row] = await v.f.db.select().from(schema.vaultItems).where(eq(schema.vaultItems.id, item.id));
    if (!row) throw new Error("no row");
    expect(row.secretVersion).toBe(2);
    expect(await openItemValue(v.deps, row)).toBe("a-new-password-88");
    expect(await v.f.db.select().from(schema.vaultItems)).toHaveLength(1);

    // Another username on the same site is another login.
    const third = await request({ username: null });
    const other = await saveSecretRequestToVault(
      v.deps,
      v.bruno.id,
      v.f.org.id,
      third,
      card({ username: "bruno-alt" }),
    );
    expect(other.id).not.toBe(item.id);
    expect(other.username).toBe("bruno-alt");

    // The card always sends the username it shows: cleared, the agent's suggestion isn't kept (ADR 0144 §6).
    const cleared = await saveSecretRequestToVault(
      v.deps,
      v.bruno.id,
      v.f.org.id,
      await request({ username: "dev-guessed-this" }),
      card({ value: "a-third-password-99", username: "" }),
    );
    expect(cleared.username).toBeNull();
    expect(cleared.id).not.toBe(item.id);
    // Absent: the request's own (an older app).
    const kept = await saveSecretRequestToVault(
      v.deps,
      v.bruno.id,
      v.f.org.id,
      await request({ username: "bruno-kept" }),
      card({ value: "a-fourth-password-11" }),
    );
    expect(kept.username).toBe("bruno-kept");

    const uses = (await getVaultItem(v.deps, v.bruno.id, v.f.org.id, item.id)).uses.map((u) => u.action);
    expect(uses).toEqual(["edit", "create"]);
    const stored = await everythingStored(v);
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain("a-new-password-88");
  });

  test("a variable: a key with its name and the request's purpose; a site password sent as a variable to an older computer is still a login", async () => {
    v = await vaultSetup();
    const env = await request({ targetKind: "env", site: null, name: "NPM_TOKEN", purpose: "Publish the package" });
    const key = await saveSecretRequestToVault(
      v.deps,
      v.bruno.id,
      v.f.org.id,
      env,
      card({ value: "  npm_token_from_card_123456 \n" }),
    );
    expect(key).toMatchObject({
      kind: "key",
      keyName: "NPM_TOKEN",
      title: "Npm token",
      description: "Publish the package",
      keyHint: "3456",
    });
    const run = await runAskedBy(v, v.dev.id, v.bruno.id);
    expect(await releaseVaultKeys(v.deps, run, ["NPM_TOKEN"])).toEqual([
      { name: "NPM_TOKEN", value: "npm_token_from_card_123456", itemId: key.id },
    ]);
    const old = await request({ targetKind: "env", site: "https://registry.example.com", name: "REGISTRY_PASSWORD" });
    expect((await saveSecretRequestToVault(v.deps, v.bruno.id, v.f.org.id, old, card())).kind).toBe("login");
    expect((await listUsableVault(v.deps, run)).map((i) => i.kind).sort()).toEqual(["key", "login"]);
  });

  test("a team item from the card: who manages credentials only, shared with everyone and the agents picked", async () => {
    v = await vaultSetup();
    const forBruno = await request();
    await expect(
      saveSecretRequestToVault(v.deps, v.bruno.id, v.f.org.id, forBruno, card({ scope: "team" })),
    ).rejects.toMatchObject({ code: "vault.team_needs_permission" });
    const forCarla = await request({ forUserId: v.carla.id });
    const team = await saveSecretRequestToVault(v.deps, v.carla.id, v.f.org.id, forCarla, card({ scope: "team" }));
    expect(team).toMatchObject({ scope: "team", access: { everyone: true, agentIds: [v.dev.id] } });
    const [audit] = await v.f.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, team.id));
    expect(audit).toMatchObject({ action: "vault.item_created", details: { kind: "login", requestId: forCarla } });
  });

  test("refused: someone else's request, not delivered yet, a file, a code", async () => {
    v = await vaultSetup();
    const save = (id: string, userId = v.bruno.id) => saveSecretRequestToVault(v.deps, userId, v.f.org.id, id, card());
    const bruno = await request();
    await expect(save(bruno, v.dora.id)).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(save(crypto.randomUUID())).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(save("nope")).rejects.toMatchObject({ name: "NotFoundError" });
    await expect(save(await request({ status: "pending", deliveredAt: null }))).rejects.toMatchObject({
      code: "vault.request_not_delivered",
    });
    await expect(
      save(await request({ targetKind: "file", site: null, targetPath: "~/.npmrc", name: "NPMRC" })),
    ).rejects.toMatchObject({ code: "vault.request_not_savable" });
    await expect(save(await request({ codeDigits: 6, name: "GITHUB_CODE" }))).rejects.toMatchObject({
      code: "vault.request_not_savable",
    });
    await expect(save(bruno, v.bruno.id).then(() => "saved")).resolves.toBe("saved");
    expect(await v.f.db.select().from(schema.vaultItems)).toHaveLength(1);
  });
});

describe("what the person already keeps answers the card in one press", () => {
  const open = (over: Parameters<typeof request>[0] = {}) => request({ status: "pending", deliveredAt: null, ...over });
  const login = (userId: string, over: Partial<Parameters<typeof createVaultItem>[3]> = {}) =>
    createVaultItem(v.deps, userId, v.f.org.id, {
      kind: "login",
      scope: "personal",
      title: "github.com",
      website: "https://github.com",
      username: "bruno@example.com",
      secret: PASSWORD,
      access: { everyone: false, roleIds: [], userIds: [], allAgents: false, agentIds: [v.infra.id] },
      ...over,
    });
  const saved = async (id: string, userId = v.bruno.id) => savedForSecretRequest(v.f.db, userId, v.f.org.id, id);

  test("only what they manage, the agent can't use yet, and the request is for", async () => {
    v = await vaultSetup();
    const mine = await login(v.bruno.id);
    await login(v.bruno.id, { title: "elsewhere", website: "https://gitlab.com" });
    await login(v.dora.id, { username: "dora@example.com" });
    const noAgents = { everyone: true, roleIds: [], userIds: [], allAgents: false, agentIds: [] };
    const team = await login(v.carla.id, { scope: "team", username: "team@example.com", access: noAgents });
    const asked = await open();
    expect(await saved(asked)).toEqual([{ id: mine.id, title: "github.com", username: "bruno@example.com" }]);
    await expect(saved(asked, v.dora.id)).rejects.toMatchObject({ name: "NotFoundError" });
    expect(await saved(await open({ username: "other@example.com" }))).toEqual([]);
    // A look-alike site a page may have named: none of the real site's logins.
    for (const site of ["https://github.com.example.net", "https://xn--gthub-n4a.com", "http://github.com"])
      expect(await saved(await open({ site }))).toEqual([]);
    expect(await saved(await open({ codeDigits: 6 }))).toEqual([]);
    expect(await saved(await request())).toEqual([]);
    // Who manages credentials shares the team's.
    expect((await saved(await open({ forUserId: v.carla.id }), v.carla.id)).map((i) => i.id)).toEqual([team.id]);
  });

  test("sharing it answers the request: the agent may use it, the others keep it, no value went to the computer", async () => {
    v = await vaultSetup();
    const mine = await login(v.bruno.id);
    const asked = await open();
    const share = () => shareSavedWithRequest(v.deps, v.bruno.id, v.f.org.id, asked, mine.id);
    const view = await share();
    expect(view).toMatchObject({ status: "delivered", removed: true, username: null });
    expect(JSON.stringify(view)).not.toContain(mine.id);
    const item = await getVaultItem(v.deps, v.bruno.id, v.f.org.id, mine.id);
    expect(item.access.agentIds.sort()).toEqual([v.dev.id, v.infra.id].sort());
    const run = await runAskedBy(v, v.dev.id, v.bruno.id);
    expect((await releaseVaultLogin(v.deps, run, mine.id, "https://github.com/login")).password).toBe(PASSWORD);
    // Shared for its own site: never typed on another page.
    await expect(releaseVaultLogin(v.deps, run, mine.id, "https://github.com.example.net/login")).rejects.toThrow();
    const [row] = await v.f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, asked));
    expect(secretResult(row).content).toContain(mine.id);
    expect(secretResult(row).isError).toBeUndefined();
    const jobs = await v.f.db.select().from(schema.outbox);
    expect(jobs.filter((j) => j.kind === "agent_run.execute" && j.dedupeKey?.endsWith(asked))).toHaveLength(1);
    await expect(share()).rejects.toMatchObject({ code: "secret.closed" });
  });

  test("a key under almost the name asked is offered, and the agent hears its real name", async () => {
    v = await vaultSetup();
    const key = (keyName: string, agentIds: string[]) =>
      createVaultItem(v.deps, v.bruno.id, v.f.org.id, {
        kind: "key",
        scope: "personal",
        title: "Acme",
        keyName,
        secret: "acme-key-0123456789",
        access: { everyone: false, roleIds: [], userIds: [], allAgents: false, agentIds },
      });
    const near = await key("ACME_TOKEN", [v.dev.id]);
    const exact = await key("ACME_API_KEY", []);
    await key("ACME_BILLING_KEY", []);
    await key("API_TOKEN", []);
    const env = { site: null, targetKind: "env" as const };
    const asked = await open({ ...env, name: "ACME_API_KEY" });
    // The one with the name asked first. The other the agent may use already, still only through the press.
    // Its title carries its key name, which tells the two halves of a pair apart.
    expect((await saved(asked)).map((i) => [i.id, i.title])).toEqual([
      [exact.id, "Acme"],
      [near.id, "Acme (ACME_TOKEN)"],
    ]);
    expect(await saved(await open({ ...env, name: "API_KEY" }))).toEqual([]);

    await shareSavedWithRequest(v.deps, v.bruno.id, v.f.org.id, asked, near.id);
    const [row] = await v.f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, asked));
    expect(secretResult(row, await savedKeyNames(v.f.db, row)).content).toContain(
      "the key ACME_TOKEN (you asked for ACME_API_KEY)",
    );
    expect((await getVaultItem(v.deps, v.bruno.id, v.f.org.id, near.id)).access.agentIds).toEqual([v.dev.id]);

    // Two keys on one card: what one of them names isn't offered for the other.
    const item = (name: string) => ({
      name,
      kind: "key" as const,
      label: null,
      site: null,
      username: null,
      purpose: "The API",
      help: null,
      state: null,
      itemId: null,
    });
    const both = await open({ ...env, name: "A,B", items: [item("ACME_API_SECRET"), item("ACME_API_KEY")] });
    expect((await saved(both)).map((i) => [i.index, i.id, i.title])).toEqual([
      [0, near.id, "Acme (ACME_TOKEN)"],
      [1, exact.id, "Acme"],
    ]);
  });

  test("an item that isn't offered can't be shared through the card", async () => {
    v = await vaultSetup();
    const doras = await login(v.dora.id);
    const asked = await open();
    await expect(shareSavedWithRequest(v.deps, v.bruno.id, v.f.org.id, asked, doras.id)).rejects.toMatchObject({
      name: "NotFoundError",
    });
    expect((await getSecretRequest(v.f.db, v.bruno.id, v.f.org.id, asked)).status).toBe("pending");
  });

  test("the username typed on the card goes to the agent and the saved login, never to the card", async () => {
    v = await vaultSetup();
    const asked = await request({ typedUsername: "shop-user-0042" });
    const [row] = await v.f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, asked));
    expect(secretResult(row).content).toContain("shop-user-0042");
    expect((await getSecretRequest(v.f.db, v.bruno.id, v.f.org.id, asked)).username).toBeNull();
    const item = await saveSecretRequestToVault(v.deps, v.bruno.id, v.f.org.id, asked, card());
    expect(item.username).toBe("shop-user-0042");
  });
});
