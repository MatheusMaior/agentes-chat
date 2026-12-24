import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { ApiError } from "@agenteschat/client";
import { knownErrorText } from "@agenteschat/client/lib/errors";
import { planHoldPhoneLine } from "@agenteschat/client/lib/no-ai";
import { isInviteToken } from "../../src/features/auth/links";
import {
  PURPOSES,
  stepFailedText,
  stepProgress,
  workspaceAnswer,
  zoneCity,
  zoneLabel,
} from "../../src/features/onboarding/logic";
import { translator } from "./fixtures";

test("the time zone reads as its city; invitation tokens only url-safe", () => {
  expect(zoneCity("America/Sao_Paulo")).toBe("Sao Paulo");
  // Its name in the person's language where the engine has one, else the city.
  expect(zoneLabel("America/Sao_Paulo", "pt-BR")).toMatch(/Brasília|Sao Paulo/);
  expect(zoneLabel("Not/A_Zone", "pt-BR")).toBe("A Zone");
  expect(isInviteToken("a".repeat(43))).toBe(true);
  expect(isInviteToken("../etc")).toBe(false);
  expect(isInviteToken(undefined)).toBe(false);
});

test("the import logos are the web's marks, each rendered for the phone at 96 px", async () => {
  const brands = new URL("../../assets/images/brands/", import.meta.url).pathname;
  const web = (name: string) => Bun.file(new URL(`../../../web/public/brands/${name}`, import.meta.url).pathname);
  // Each mark is the web's SVG (a dark one where the maker has one), rendered for the phone at 96 px (the PNG
  // header's width and height). No other import logo is left in the folder (Gemini's mark there is the AI
  // pickers', VS Code's the AI apps', Meet's and Teams' the calendar's).
  const notImports = new Set([
    "gemini.png",
    "googlemeet.png",
    "maestri.png",
    "microsoftteams.png",
    "soniox.png",
    "vscode.png",
  ]);
  const rendered: [phone: string, web: string][] = [
    ["chatgpt-dots.png", "chatgpt-dots.svg"],
    ["grok-bot-dark.png", "grok-bot-dark.svg"],
    ["grok-bot.png", "grok-bot.svg"],
    ["hermes-dark.png", "hermes-dark.svg"],
    ["hermes.png", "hermes.svg"],
    ["openbotrun.png", "openbotrun.svg"],
    ["openclaw.png", "openclaw.svg"],
    ["openmausbot.png", "openmausbot.svg"],
    ["paperclip-dark.png", "paperclip-dark.svg"],
    ["paperclip.png", "paperclip.svg"],
  ];
  const pngs = readdirSync(brands).filter((f) => f.endsWith(".png") && !notImports.has(f));
  expect(pngs.sort()).toEqual(rendered.map(([png]) => png));
  for (const [png, svg] of rendered) {
    expect(await web(svg).exists()).toBe(true);
    const header = new DataView(await Bun.file(brands + png).arrayBuffer());
    expect([png, header.getUint32(16), header.getUint32(20)]).toEqual([png, 96, 96]);
  }
});

test("a second workspace refused while one isn't active: the facts, with no plan or way to pay (store rules)", async () => {
  const refused = new ApiError(403, "org.create_unpaid", "You already have a workspace waiting for a plan", {
    orgId: "o1",
  });
  for (const lng of ["pt-BR", "en"] as const) {
    const t = await translator(lng);
    const said = knownErrorText(t, refused, lng);
    expect(said).toBe(t("standing.createInactive"));
    expect(said).not.toMatch(/plan|pag|pay|escolh|choose/i);
  }
});

test("a step that failed says why the server refused it, else that it didn't save", async () => {
  const pt = await translator("pt-BR");
  const refused = (params?: Record<string, unknown>) =>
    new ApiError(403, "org.create_refused", "You can't create a workspace right now", params);
  expect(stepFailedText(pt, refused({ cloud: true }))).toBe(
    "Você não pode criar um workspace enquanto a sua conta ou um dos seus workspaces estiver com restrição. Para contestar, escreva para legal@agentes.chat.",
  );
  expect(stepFailedText(pt, refused())).toBe("Você não pode criar um workspace agora.");
  const inviteOnly = new ApiError(403, "org.create_invite_only", "New workspaces need an invitation for now");
  expect(stepFailedText(pt, inviteOnly)).toBe("Novos workspaces precisam de convite por enquanto.");
  expect(stepFailedText(await translator("en"), inviteOnly)).toBe("New workspaces need an invitation for now.");
  expect(stepFailedText(pt, new ApiError(500, "internal", "x"))).toBe(pt("mobile.onb.failed"));
  expect(stepFailedText(pt, new TypeError("Network request failed"))).toBe(pt("mobile.onb.failed"));
});

test("each step says where it stands in one form, the title under it naming the step", async () => {
  const en = await translator("en");
  const rail = ["name", "area", "agent", "plan"] as const;
  // What the workspace is for counts first.
  expect(rail.map((step) => stepProgress(en, rail, step))).toEqual([
    "Step 2 of 5",
    "Step 3 of 5",
    "Step 4 of 5",
    "Step 5 of 5",
  ]);
  // A step a payment took off the rail meanwhile counts last.
  expect(stepProgress(en, ["name", "area", "agent"], "plan")).toBe("Step 5 of 5");
  expect(stepProgress(await translator("pt-BR"), rail, "agent")).toBe("Passo 4 de 5");
});

const src = (f: string) => readFileSync(new URL(`../../src/features/${f}`, import.meta.url), "utf8");

test("the phone's plan step: the agent asleep and when it wakes, with no price, no plan's name and no link", async () => {
  const screens = src("onboarding/screens.tsx");
  expect(screens).toContain('t("mobile.onb.enter")');
  expect(screens).toContain('const paid = t("common.joinSentences", { a: wakes, b: t("connectAi.billingWeb") });');
  expect(screens).toContain('f.mayPay ? t("common.joinSentences", { a: paid, b: t("onboarding.hire.ai") }) : wakes');
  expect(src("onboarding/steps.tsx")).toContain('mode="sleep"');
  for (const lng of ["pt-BR", "en"] as const) {
    const t = await translator(lng);
    const who = { name: "Iara", context: "female" };
    const said = [
      t("onboarding.hire.title", { org: "Acme", agent: t("onboarding.hire.the", who) }),
      t("mobile.onb.sleepingLine", who),
      t("mobile.onb.wakes", who),
      t("connectAi.billingWeb"),
      t("onboarding.hire.ai"),
      planHoldPhoneLine(t, false, "team"),
      t("mobile.onb.enter"),
    ];
    for (const line of said) {
      expect(line).not.toMatch(/[$€£¥]|\d|https?:|\//);
      expect(line).not.toMatch(/Pessoal|Equipe|Empresa|Personal plan|Team plan|Business plan/);
    }
  }
  // No way to pay from the phone: no billing link, no plan list, no price, no web page opened for it.
  const banned = [
    "billingLink",
    "BillingLink",
    "planOffer",
    "plans.json",
    "onboarding.flow.plan.price",
    "onboarding.flow.plan.cta",
    "onboarding.flow.plan.all",
  ];
  for (const file of [
    "onboarding/steps.tsx",
    "onboarding/screens.tsx",
    "onboarding/OnboardingFlow.tsx",
    "right-hand/FirstRun.tsx",
  ]) {
    const code = src(file);
    expect({ file, found: banned.filter((b) => code.includes(b)) }).toEqual({ file, found: [] });
  }
});

test("the first question makes a personal workspace at once, named in the person's language (ADR 0159)", async () => {
  expect(PURPOSES).toEqual(["personal", "team"]);
  const pt = await translator("pt-BR");
  const en = await translator("en");
  // "For me": no name asked, the word for it; whatever was in the name field doesn't count.
  expect(workspaceAnswer(en, "personal", "Acme")).toEqual({ name: "Personal", mode: "personal" });
  expect(workspaceAnswer(pt, "personal", "")).toEqual({ name: pt("onboarding.personal.name"), mode: "personal" });
  // A company or team: the name typed, trimmed.
  expect(workspaceAnswer(pt, "team", "  Acme ")).toEqual({ name: "Acme", mode: "team" });
  // Add workspace asks the same question (workspace-computer.test.ts).
  const flow = src("onboarding/OnboardingFlow.tsx");
  expect(flow).toContain('t("mobile.onb.anotherPurpose")');
  expect(src("onboarding/steps.tsx")).toContain("PURPOSES.map((mode) => {");
  expect(flow).toContain('workspaceAnswer(t, purpose ?? "team", orgName)');
});
