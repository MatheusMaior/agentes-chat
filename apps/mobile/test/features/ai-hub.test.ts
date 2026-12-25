import { describe, expect, test } from "bun:test";
import type { AccountAudience, AccountOrderGroup, AiHubAccount } from "@agenteschat/client";
import type { AiChoiceRow } from "@agenteschat/client/lib/ai-choice";
import {
  agentLine,
  audienceLabel,
  audienceOf,
  choiceInLine,
  choiceText,
  hubState,
  hubStop,
  hubTitle,
  mayChange,
  orderDropOf,
  orderRows,
  withModel,
  withPicks,
} from "../../src/features/ai/hub";
import { sectionsOf } from "../../src/features/shared/picker-sections";
import { reorderTarget } from "../../src/ui/reorder";
import { translator } from "./fixtures";

const NOW = new Date("2026-01-01T12:00:00Z");
const nobody: AccountAudience = { mode: "owner", userIds: [], roleIds: [] };

const account = (over: Partial<AiHubAccount> = {}): AiHubAccount =>
  ({
    id: "a1",
    kind: "claude_code",
    label: "Trabalho",
    named: true,
    plan: "max",
    status: "active",
    mine: false,
    ownerId: "u-walter",
    ownerName: "Walter Silva",
    provider: null,
    machineId: "m1",
    computer: "MacBook",
    usedBy: [],
    permissions: { manage: { ...nobody, mode: "admins" }, use: { ...nobody, mode: "everyone" }, reply: nobody },
    rights: { canManage: false, canSetManage: false, canUse: true, canReplyAll: false },
    ...over,
  }) as AiHubAccount;

const week = (used: number) => ({
  at: NOW.toISOString(),
  windows: [{ kind: "seven_day", usedPercent: used, resetsAt: "2026-01-03T15:40:00Z" }],
});

describe("an account's lines", () => {
  test("the name alone: the one given, else the viewer's email, else its maker", async () => {
    const t = await translator("pt-BR");
    expect(hubTitle(t, account())).toBe("Trabalho");
    // The viewer's own unnamed account goes by its email, never the automatic "Claude 2".
    expect(hubTitle(t, account({ named: false, mine: true, label: "Claude 2", email: "ana@example.com" }))).toBe(
      "ana@example.com",
    );
    // Someone else's unnamed one by its maker alone: whose it is says the line under it.
    expect(hubTitle(t, account({ named: false, mine: false, label: "Claude 2", email: null }))).toBe("Claude");
  });

  test("the state line: signed out, at the limit, close to it, only its owner; nothing while fine", async () => {
    const t = await translator("pt-BR");
    expect(hubState(t, "pt-BR", account({ status: "signed_out" }), NOW)).toEqual({
      text: "Sessão encerrada",
      tone: "amber",
    });
    // Claude put it on hold: said before its usage, which no turn can change now.
    expect(
      hubState(
        t,
        "pt-BR",
        account({ hold: { at: NOW.toISOString(), appealUrl: null }, usage: week(30) as never }),
        NOW,
      ),
    ).toEqual({ text: "Em espera", tone: "danger" });
    expect(hubState(t, "pt-BR", account({ usage: week(100) as never }), NOW)?.tone).toBe("danger");
    expect(hubState(t, "pt-BR", account({ usage: week(88) as never }), NOW)).toEqual({
      text: "semana 88%",
      tone: "amber",
    });
    expect(hubState(t, "pt-BR", account({ usage: week(30) as never }), NOW)).toBeNull();
    // A ChatGPT plan's credits count only once its owner turned them on.
    const gpt = (on: boolean) =>
      account({
        kind: "codex",
        usage: { ...week(100), credits: { left: true }, ...(on ? { creditsOn: true } : {}) } as never,
      });
    expect(hubState(t, "pt-BR", gpt(false), NOW)?.tone).toBe("danger");
    expect(hubState(t, "pt-BR", gpt(true), NOW)).toEqual({ text: "semana 100%", tone: "amber" });
    const only = account({ permissions: { ...account().permissions, use: nobody } });
    expect(hubState(t, "pt-BR", only, NOW)).toEqual({ text: "Só Walter usa", tone: "muted" });
  });

  test("why it takes no agent of theirs, in the place of its meter; nothing while they may use it", async () => {
    const t = await translator("pt-BR");
    const cannot = (useReason: "owner_only" | "not_allowed") => ({ ...account().rights, canUse: false, useReason });
    expect(hubStop(t, account())).toBeNull();
    expect(hubStop(t, account({ status: "signed_out" }))).toEqual({ text: "Sessão encerrada", tone: "amber" });
    const hold = { at: NOW.toISOString(), appealUrl: null };
    expect(hubStop(t, account({ hold }))).toEqual({ text: "Em espera", tone: "danger" });
    expect(hubStop(t, account({ rights: cannot("owner_only") }))).toEqual({ text: "Só Walter usa", tone: "muted" });
    expect(hubStop(t, account({ rights: cannot("not_allowed") }))?.text).toBe("Não liberada para os seus agentes");
  });
});

describe("Agentes", () => {
  test("each row says its AI by name, amber with none; the right hand's is the viewer's own", async () => {
    const t = await translator("pt-BR");
    const line = (over: Partial<Parameters<typeof agentLine>[1]>) =>
      agentLine(t, { hand: false, none: false, text: "Claude · Trabalho", ...over });
    expect(line({})).toEqual({ text: "Claude · Trabalho", tone: "faint" });
    expect(line({ none: true })).toEqual({ text: "Sem IA", tone: "amber" });
    expect(line({ hand: true })).toEqual({ text: "Claude · Trabalho · Só na sua conversa", tone: "faint" });
    expect(line({ hand: true, none: true })).toEqual({ text: "Sem IA", tone: "amber" });
  });

  test("Selecionar todos checks or lets go of the ones shown, the others as they were", () => {
    const all = withPicks(new Set(["ada"]), ["bento", "cora"], true);
    expect([...all]).toEqual(["ada", "bento", "cora"]);
    expect([...withPicks(all, ["ada", "cora"], false)]).toEqual(["bento"]);
    expect([...withPicks(new Set(), [], true)]).toEqual([]);
  });
});

describe("permissions", () => {
  test("in words, from the viewer's side", async () => {
    const t = await translator("pt-BR");
    const names = { role: (id: string) => (id === "r1" ? "Engenharia" : undefined), person: () => "João Lima" };
    expect(audienceLabel(t, "use", nobody, null, names)).toBe("Só você");
    expect(audienceLabel(t, "use", nobody, "Walter", names)).toBe("Só Walter");
    expect(audienceLabel(t, "reply", nobody, "Walter", names)).toBe("Só o dono do agente");
    expect(audienceLabel(t, "manage", { ...nobody, mode: "admins" }, null, names)).toBe("Você e administradores");
    expect(audienceLabel(t, "use", { ...nobody, mode: "roles", roleIds: ["r1"] }, null, names)).toBe("Engenharia");
    expect(audienceLabel(t, "use", { ...nobody, mode: "people", userIds: ["a", "b"] }, null, names)).toBe("2 pessoas");
    expect(audienceLabel(t, "use", { ...nobody, mode: "everyone" }, null, names)).toBe("Todos");
  });

  test("who may change which, and a mode keeps only its own list", () => {
    const owner = account({ rights: { canManage: true, canSetManage: true, canUse: true, canReplyAll: true } });
    const admin = account({ rights: { canManage: true, canSetManage: false, canUse: true, canReplyAll: true } });
    expect(mayChange(owner, "manage")).toBe(true);
    expect(mayChange(admin, "manage")).toBe(false);
    expect(mayChange(admin, "use")).toBe(true);
    expect(mayChange(account(), "reply")).toBe(false);
    const before = { mode: "people" as const, userIds: ["u1"], roleIds: ["r1"] };
    expect(audienceOf("people", before)).toEqual({ mode: "people", userIds: ["u1"], roleIds: [] });
    expect(audienceOf("everyone", before)).toEqual({ mode: "everyone", userIds: [], roleIds: [] });
  });
});

describe("the order of use", () => {
  const group = (accounts: Partial<AccountOrderGroup["accounts"][number]>[]): AccountOrderGroup => ({
    machineId: "m1",
    computer: "MacBook",
    kind: "claude_code",
    accounts: accounts.map((a) => ({ ...account(), canMove: true, movable: true, ...a })) as never,
  });

  test("signed-out accounts go to the end, skipped; logins of one account are one row", () => {
    const rows = orderRows(
      group([{ id: "a" }, { id: "b", status: "signed_out" }, { id: "c" }, { id: "c2", sameAs: "c" }]),
    );
    expect(rows.map((r) => [r.account.id, r.place])).toEqual([
      ["a", 1],
      ["c", 2],
      ["b", null],
    ]);
  });

  test("a drop lands before the row going up, after it going down", () => {
    const rows = orderRows(group([{ id: "a" }, { id: "b" }, { id: "c" }]));
    expect(orderDropOf(rows, 2, 0)).toEqual({ id: "c", onto: "a", where: "before" });
    expect(orderDropOf(rows, 0, 1)).toEqual({ id: "a", onto: "b", where: "after" });
    expect(orderDropOf(rows, 1, 1)).toBeNull();
  });

  test("a held row passes the rows whose middle it crosses, of any height", () => {
    const heights = [60, 80, 60, 100];
    expect(reorderTarget(heights, 0, 20)).toBe(0);
    expect(reorderTarget(heights, 0, 45)).toBe(1);
    expect(reorderTarget(heights, 0, 115)).toBe(2);
    expect(reorderTarget(heights, 3, -35)).toBe(2);
    expect(reorderTarget(heights, 3, -500)).toBe(0);
  });
});

describe("the one choice", () => {
  test("a dimmed account says why; a key says it is the workspace's default", async () => {
    const t = await translator("pt-BR");
    const row = (over: Partial<AiChoiceRow>): AiChoiceRow => ({
      key: "a1",
      type: "plan",
      group: "others",
      brain: "claude_code",
      account: account(),
      usable: true,
      selected: false,
      ...over,
    });
    expect(choiceText(t, row({}), "pt-BR", NOW)).toMatchObject({ label: "Trabalho", sub: "Max · de Walter" });
    expect(choiceText(t, row({ usable: false, reason: "owner_only" }), "pt-BR", NOW).sub).toBe("Só Walter usa");
    const key = row({
      key: "key:k1",
      type: "key",
      group: "keys",
      brain: "model",
      apiKey: { id: "k1", provider: "anthropic", label: "Claude da Acme", keyHint: "abcd", isDefault: true },
    });
    expect(choiceText(t, key, "pt-BR", NOW)).toMatchObject({
      label: "Claude da Acme",
      sub: "Chave de API · padrão do workspace",
    });
    // ChatGPT's sign-in never says an email: its maker under the title, and in its place inside a sentence.
    const chatgpt = account({ kind: "codex", label: "ChatGPT", named: false, mine: true, email: null, plan: "plus" });
    expect(choiceText(t, row({ account: chatgpt }), "pt-BR", NOW)).toMatchObject({
      label: "Conta sem nome",
      sub: "ChatGPT · Plus",
    });
    expect(choiceInLine(t, row({ account: chatgpt }), "pt-BR")).toBe("ChatGPT");
    expect(choiceInLine(t, row({}), "pt-BR")).toBe("Trabalho");
    expect(choiceInLine(t, key, "pt-BR")).toBe("Claude da Acme");
    // Lodi's A do workspace names the key it thinks with.
    const workspace = row({
      key: "workspace",
      type: "workspace",
      group: "workspace",
      brain: "model",
      account: undefined,
    });
    expect(choiceText(t, { ...workspace, apiKey: key.apiKey }, "pt-BR", NOW)).toMatchObject({
      label: "A do workspace",
      sub: "Chave de API do workspace · Claude da Acme",
      mark: "anthropic",
    });
    expect(choiceText(t, workspace, "pt-BR", NOW).sub).toBe("Chave de API do workspace");
  });

  test("Automático picks the effort; a fixed model keeps the effort, Automático included", () => {
    const now = { brain: "claude_code" as const, account: "a1", model: null, effort: "high" as const };
    expect(withModel(now, "auto")).toMatchObject({ model: "auto", effort: "auto" });
    expect(withModel({ ...now, effort: "auto" }, "sonnet")).toMatchObject({ model: "sonnet", effort: "auto" });
    expect(withModel(now, "opus")).toMatchObject({ model: "opus", effort: "high" });
  });

  test("the picker's options run under their section's header", () => {
    const groups = sectionsOf([
      { key: "w", label: "A do workspace" },
      { key: "a", label: "A", section: "Suas" },
      { key: "b", label: "B", section: "Suas" },
      { key: "k", label: "K", section: "Chaves de API" },
    ]);
    expect(groups.map((g) => [g.title ?? null, g.options.map((o) => o.key)])).toEqual([
      [null, ["w"]],
      ["Suas", ["a", "b"]],
      ["Chaves de API", ["k"]],
    ]);
  });
});
