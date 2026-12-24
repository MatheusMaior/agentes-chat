import { describe, expect, test } from "bun:test";
import type { AuthConfig, OrgSummary } from "@agenteschat/client";
import { changelogUrl, docsUrl } from "@agenteschat/i18n/docs";
import { FEEDBACK_MAX, feedbackReady, helpRows, phoneFeedbackFacts } from "../../src/features/me/logic";
import { findSettings, prepareSettings, settingsIndex } from "../../src/features/settings/settings-search";

const server = (more: Partial<AuthConfig>) => more as AuthConfig;
const org = { id: "o", name: "Acme", role: "owner", permissions: ["read"] } as unknown as OrgSummary;

describe("Help on Você", () => {
  test("Contact us and Send feedback only where the server has them; the site's pages always", () => {
    expect(helpRows(undefined)).toEqual(["docs", "news"]);
    expect(
      helpRows(server({ supportChat: { url: "https://chat.example.com", websiteToken: "w" }, feedback: true })),
    ).toEqual(["contact", "docs", "feedback", "news"]);
    expect(helpRows(server({ supportChat: null, feedback: true }))).toEqual(["docs", "feedback", "news"]);
  });

  test("Help center and What's new open the site in the app's language", () => {
    expect(docsUrl("en")).toBe("https://agentes.chat/docs");
    expect(changelogUrl("en")).toBe("https://agentes.chat/changelog");
    expect(changelogUrl("pt-BR")).toBe("https://agentes.chat/pt/atualizacoes");
    expect(changelogUrl("zh-Hans")).toBe("https://agentes.chat/zh/changelog");
    expect(changelogUrl("es")).toBe("https://agentes.chat/es/changelog");
  });

  test("the form sends words within the limit, and never while one is on its way", () => {
    expect(feedbackReady("", false)).toBe(false);
    expect(feedbackReady("   ", false)).toBe(false);
    expect(feedbackReady("The board froze", false)).toBe(true);
    expect(feedbackReady("The board froze", true)).toBe(false);
    expect(feedbackReady("x".repeat(FEEDBACK_MAX + 1), false)).toBe(false);
  });

  test("a feedback tells what the app knows of the phone, empty values left out", () => {
    const facts = phoneFeedbackFacts({ app: "1.4.0", os: "android 35", language: "en", theme: "dark", zone: "" });
    expect(facts.map(([k]) => k)).toEqual(["App", "System", "Language", "Theme", "Local time"]);
  });

  test("searching settings for help finds Contact us and Send feedback, only where the server has them", () => {
    const t = (key: string) =>
      ({
        "supportChat.open": "Fale conosco",
        "feedback.open": "Send feedback",
        "mobile.settingsSearch.words.contact": "help, support, contact, question, chat",
        "mobile.settingsSearch.words.feedback": "bug, problem, idea, suggestion, report",
      })[key] ?? key;
    const found = (reach: { contact?: boolean; feedback?: boolean }, q: string) =>
      findSettings(q, prepareSettings(settingsIndex({ org, ...reach }), t)).map((f) => f.entry.id);
    expect(found({ contact: true, feedback: true }, "support")).toContain("contact");
    expect(found({ contact: true, feedback: true }, "bug")).toContain("feedback");
    expect(found({}, "support")).not.toContain("contact");
    expect(found({}, "bug")).not.toContain("feedback");
  });
});
