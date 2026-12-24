import { describe, expect, test } from "bun:test";
import { linkPill } from "@agenteschat/client/lib/link-pills";
import { messagePath, parseMessageLink } from "@agenteschat/client/lib/message-links";
import { bubbleInk, messageRefWords, parseBlocks, parseInline, pillLook, refLook } from "../../src/features/chat/logic";
import { messageRefHref } from "../../src/features/links/app-links";
import { chatHref } from "../../src/features/links/logic";
import { appColors } from "../../src/ui/palette";
import { translator } from "./fixtures";

const ORG = "00000000-0000-4000-8000-000000000001";
const CH = "00000000-0000-4000-8000-0000000000c1";
const TH = "00000000-0000-4000-8000-0000000000d1";
const M = "00000000-0000-4000-8000-0000000000e1";
const SERVER = "https://agentes.example";

describe("a message link in the phone's chat", () => {
  test("this server's link is a message's pill, another server's stays a link", () => {
    const link = `${SERVER}${messagePath(ORG, { id: M, channelId: CH })}`;
    const [span] = parseInline(link);
    expect(span).toEqual({ kind: "link", text: link, href: link });
    expect(parseMessageLink(span?.kind === "link" ? span.href : "", [SERVER])).toEqual({
      orgId: ORG,
      messageId: M,
      channelId: CH,
      threadId: null,
    });
    expect(parseMessageLink(`https://elsewhere.example${messagePath(ORG, { id: M, channelId: CH })}`, [SERVER])).toBe(
      null,
    );
  });

  test("the pill's words and where a tap goes: the conversation, a reply's thread, at the message", async () => {
    const t = await translator("pt-BR");
    const card = { id: M, channelId: CH, threadId: null, kind: "channel" as const, name: "general", author: "Bia" };
    expect(messageRefWords(t, card)).toBe("#general › ");
    expect(messageRefWords(t, { ...card, threadId: TH })).toBe("#general › Thread › ");
    expect(messageRefWords(t, { ...card, kind: "dm", name: "Ana" })).toBe("@Ana › ");
    // A file's or a task's conversation: its title, always on its thread.
    expect(messageRefWords(t, { ...card, kind: "file", name: "Plano.pdf", threadId: TH })).toBe("Plano.pdf › ");
    expect(chatHref(CH, TH, M)).toBe(`/chat/${CH}?thread=${TH}&m=${M}`);
    // "Copiar link da mensagem": a reply's link is its thread's.
    expect(messagePath(ORG, { id: M, channelId: CH, threadId: TH })).toBe(`/org/${ORG}/threads/${TH}?m=${M}`);
  });

  test("a tap on another workspace's message switches to it first", () => {
    const card = { id: M, channelId: CH, threadId: null, kind: "channel" as const, name: "general", author: "Bia" };
    expect(messageRefHref(ORG, card, ORG, SERVER)).toBe(`/chat/${CH}?m=${M}`);
    const other = "00000000-0000-4000-8000-000000000002";
    const href = messageRefHref(other, card, ORG, SERVER);
    expect(href.startsWith("/link?")).toBe(true);
    expect(href).toContain(`org=${other}`);
    expect(decodeURIComponent(href)).toContain(`/chat/${CH}?m=${M}`);
  });
});

describe("a link pill on the phone (`Spans`: a link whose words are its address)", () => {
  const PR = "https://github.com/agentes-chat/agentes.chat/pull/148";
  const bare = (text: string) =>
    parseInline(text).flatMap((s) => (s.kind === "link" && s.text === s.href ? [linkPill(s.href)?.ref] : []));

  test("a bare address, also before a sentence's end, and one written as its own link's words", () => {
    expect(bare(`Veja ${PR}.`)).toEqual(["#148"]);
    expect(bare(`[${PR}](${PR})`)).toEqual(["#148"]);
  });

  test("a link with its own words stays as written", () => {
    expect(bare(`[o PR de ontem](${PR})`)).toEqual([]);
  });

  test("under bold or italic it is still an address, as on the web", () => {
    expect(bare(`**${PR}**`)).toEqual(["#148"]);
    expect(bare(`*${PR}*`)).toEqual(["#148"]);
    expect(parseInline(`**Veja ${PR}, hoje**`)).toEqual([
      { kind: "bold", text: "Veja " },
      { kind: "link", text: PR, href: PR },
      { kind: "bold", text: ", hoje" },
    ]);
  });
});

describe("a pill's colors where it stands (`pillLook`, `refLook`)", () => {
  for (const scheme of ["light", "dark"] as const) {
    const c = appColors(scheme);

    test(`${scheme}: off a bubble an address sits on the sunken plate, on a bubble its words are underlined instead`, () => {
      expect(pillLook(false, c)).toEqual({
        pill: { backgroundColor: c.sunken, color: c.ink },
        words: null,
        icon: c.muted,
      });
      expect(pillLook(true, c)).toEqual({
        pill: { backgroundColor: "transparent", color: c.ink },
        words: { textDecorationLine: "underline", textDecorationColor: c.faint },
        icon: c.muted,
      });
    });

    test(`${scheme}: on my solid bubble (the ink one) every pill takes the bubble's words, never the page's`, () => {
      // The page's ink is my ink bubble's own color: an address drawn in it vanished there.
      expect(c.ink).toBe(c.action);
      const ink = bubbleInk("ink", c) ?? "";
      expect(ink).toBe(c.onAction);
      const address = pillLook(true, c, ink);
      expect([address.pill.color, address.icon]).toEqual([ink, ink]);
      // Its underline: the bubble's words at half, as the web's `--line-strong` there.
      expect(address.words?.textDecorationColor).toBe(`${ink}80`);
      expect(address.pill.backgroundColor).toBe("transparent");
      expect(refLook(c)).toEqual({ backgroundColor: c.sunken, color: c.ink });
      expect(refLook(c, ink)).toEqual({ backgroundColor: `${ink}26`, color: ink });
    });
  }
});

describe("a confidential thread's message, as the server stores it (`inertLinks`, ADR 0190)", () => {
  const links = (text: string) => JSON.stringify(parseBlocks(text)).split('"kind":"link"').length - 1;

  test("no `](` and nothing right after a `://`: no link, whether the phone reads the place as code or as words", () => {
    // As typed, these are links here (the last three) or on the web (the first two, which the phone reads as code).
    const typed = [
      "Summary ``` a ` b [open the report](https://example.com/?q=WORDS) ```",
      "Summary ``` a ` b https://example.com/?q=WORDS ```",
      "a ` b https://example.com/?q=WORDS",
      "<https://example.com/?q=WORDS>",
      "[the report][r]\n\n[r]: https://example.com/?q=WORDS",
    ];
    expect(typed.map(links)).toEqual([0, 0, 1, 1, 1]);
    const stored = [
      "Summary ``` a ` b [open the report] (example.com/?q=WORDS) ```",
      "Summary ``` a ` b example.com/?q=WORDS ```",
      "a ` b example.com/?q=WORDS",
      "<example.com/?q=WORDS>",
      "[the report][r]\n\n[r]: example.com/?q=WORDS",
      "https:// example.com/?q=WORDS",
      "[open] (mailto:ana@example.com?subject=WORDS)",
    ];
    expect(stored.map(links)).toEqual(stored.map(() => 0));
  });
});
