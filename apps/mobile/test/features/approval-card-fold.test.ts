import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { approvalDetail, approvalPlace, whereOnCard } from "@agenteschat/client/lib/approval-review";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import type { AskKind } from "../../src/features/chat/ask-store";
import { askTitleOf, askWaitingLine } from "../../src/features/chat/logic";
import { hasOwnMark } from "../../src/features/connectors/logic";
import { APPROVAL_STATES, PREVIEW_APPROVALS } from "../../src/features/preview/approval-states";
import { translator } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");
/** A function's source, up to the next declaration at the file's top level. */
const fn = (source: string, name: string) => {
  const start = source.indexOf(`function ${name}(`);
  expect({ name, found: start >= 0 }).toEqual({ name, found: true });
  const ends = ["\nfunction ", "\nexport ", "\nconst "].map((next) => source.indexOf(next, start + 1));
  return source.slice(start, Math.min(...ends.filter((at) => at > 0)));
};
/** A style's line in a file's `StyleSheet`. */
const style = (source: string, name: string) => {
  const start = source.indexOf(`\n  ${name}: {`);
  expect({ name, found: start >= 0 }).toEqual({ name, found: true });
  return source.slice(start, source.indexOf("},\n", start) + 1);
};
/** The source between two of its own lines, both of which must be there. */
const between = (source: string, from: string, to: string) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  expect({ from, found: start >= 0 }).toEqual({ from, found: true });
  expect({ to, found: end > start }).toEqual({ to, found: true });
  return source.slice(start, end);
};

describe("the approval card in a conversation", () => {
  test("the first line: in a conversation what it asks, nothing before it; away from one the agent's face and its words", () => {
    const cards = src("chat/cards.tsx");
    // The card of one request and the card of several say it away from a conversation ("Asks for your approval"), in
    // the past once decided: "your" for whom it's asked, or who decided it.
    for (const name of ["ApprovalAsk", "ApprovalGroupAsk"]) {
      const card = fn(cards, name);
      expect([name, /\bheadless\b/.test(card)]).toEqual([name, false]);
      expect([name, card.includes("mine={")]).toEqual([name, true]);
      for (const gone of ["kindNote", "asker=", "ASK_ICON"])
        expect([name, gone, card.includes(gone)]).toEqual([name, gone, false]);
    }
    const asks = src("chat/asks.tsx");
    expect(asks).not.toContain("ASK_ICON");
    expect(fn(asks, "askWords")).toContain("if (!ended) return askKindWords(t, kind, mine);");
    const card = fn(asks, "AskCard");
    // In a conversation the row says who asks (its name over the card, in Bolhas its face at the card's foot): the title
    // leads, the card's one strong line, with no face, wait mark or mark before it, so it, what is under it and the
    // decision share one edge (ADR 0273, addendum of 2026-12-14, the second round).
    const line = between(card, "<View style={styles.titleLine}>", "{chevron || shut ? (");
    for (const gone of ["<AgentFace", "<WaitMark", "<LineIcon", "<Icon"])
      expect([gone, line.includes(gone)]).toEqual([gone, false]);
    expect(card).toContain("const titled = askTitleOf({ kind, heading: Boolean(heading), lead, headless });");
    // Away from one (a screen of its own) the agent's face, then what it asks in words.
    const away = between(card, "const awayTop =", "const awayHeading =");
    expect(away).toContain("<AgentFace agentId={agentId} size={ASK_FACE} live={false} />");
    expect(away.indexOf("<AgentFace")).toBeLessThan(away.indexOf("{kindNote ?"));
  });

  test("what titles a request: what it asks for, else the agent's words when they ask, else its kind's words", () => {
    const card = (kind: AskKind, heading: boolean, lead: string, headless = false) =>
      askTitleOf({ kind, heading, lead, headless });
    // An action, a secret's label: what it asks for, whatever the agent said.
    expect(card("approval", true, "Pra liberar o deploy")).toBe("heading");
    expect(card("secret", true, "")).toBe("heading");
    // A question, the browser it needs you in, with no heading: the agent's words are what it asks.
    for (const kind of ["question", "location", "browser", "desktop", "code", "approval", "secret"] as const)
      expect([kind, card(kind, false, "Qual o nome do cliente?")]).toEqual([kind, "lead"]);
    // A card that offers a change: its kind titles it, the agent's words go under it.
    for (const kind of ["proposal", "agent", "team", "firstTask"] as const)
      expect([kind, card(kind, false, "Posso criar um agente de vendas?")]).toEqual([kind, "kind"]);
    // No words to title it: the kind's, or nothing when what it holds already says what happened.
    expect(card("question", false, "")).toBe("kind");
    expect(card("team", false, "Convites enviados", true)).toBeNull();
  });

  test("a secret's card keeps its kind words: its title is the agent's own label, which needn't say a secret is asked", () => {
    const secret = src("chat/SecretCard.tsx");
    expect(secret).toContain('kind="secret"');
    expect(secret).not.toMatch(/\bheadless\b/);
    expect(secret).toContain("heading={{ title: label, where: where || null }}");
  });

  test("“Change when it asks” is behind Details, as on the web's card: never a ⋯ or a link of its own on the card", () => {
    const cards = src("chat/cards.tsx");
    for (const gone of ["WhenAsksLink", "when-asks", "useApprovalEntries(", "more={"])
      expect([gone, cards.includes(gone)]).toEqual([gone, false]);
    const entries = src("approvals/ApprovalDecision.tsx");
    expect(entries).toContain("const when = useWhenAsks(a);");
    expect(entries).toContain('label: t("approvalsLevel.change"), value: when.value');
  });

  test("when its agent asks is in the request's details: its group, the choice and what it does, for the next ones", async () => {
    const details = src("approvals/RequestScreens.tsx");
    const group = between(details, "{pending && when.shown ? (", ") : null}");
    expect(group).toContain('t("mobile.approval.sheet.whenAsks", { name })');
    expect(group).toContain("label={when.title}");
    expect(group).toContain("sub={when.text}");
    // While the agent follows the workspace's choice, the line under it says so.
    expect(group).toContain('when.follows ? t("mobile.approval.sheet.nextOnesLikeWorkspace")');
    // It changes in its row through the picker (the up-down mark), never on a screen of its own.
    expect(group).toContain("menu");
    expect(group).not.toContain("chevron");
    expect(group).toContain("onPress={when.open}");
    // The request's own sheet has no row for it.
    expect(src("approvals/ApprovalSheet.tsx")).not.toContain("useWhenAsks");
    // While a choice saves, the row says the one asked for, a choice for every agent following the workspace; saved,
    // the agents' list already holds it (`changeWhenAsksMutation`), so the old one never shows again in between.
    const when = src("approvals/when-asks.tsx");
    expect(when).toContain(
      "const level = (change.isPending ? change.variables?.level : undefined) ?? approvalsLevelOf(agent);",
    );
    expect(when).toContain(
      "const follows = change.isPending ? Boolean(change.variables?.everyAgent) : followsWorkspace(agent);",
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the component's own template, read as source text
    expect(when).toContain("value: t(`approvalsLevel.${level}.when`),");
    expect(when).toContain('note: follows ? t("approvalsLevel.likeWorkspace") : undefined,');
    // The cards lead there: the card of one request by "See the whole request", each one on a card of several by its
    // words.
    const cards = src("chat/cards.tsx");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the component's own template, read as source text
    const opens = "onPress: () => router.push(`/approval/${a.id}`)";
    expect(fn(cards, "ApprovalAsk")).toContain(`see={{ label: t("approval.seeDetails"), ${opens} }}`);
    const item = fn(cards, "ApprovalGroupItem");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the component's own template, read as source text
    expect(item).toContain("onPress={() => router.push(`/approval/${a.id}`)}");
    expect(item).toContain('accessibilityHint={t("common.details")}');
    // In words a person reads: the label and the value one plain sentence, with the picker's own verb (its choices
    // "Always ask" and "Never ask"), the workspace's choice said after it.
    const pt = await translator("pt-BR");
    const en = await translator("en");
    const levels = ["always", "risky", "never"] as const;
    const said = (tr: typeof pt) =>
      levels.map((level) => [tr("approvalsLevel.whenAsks"), tr(`approvalsLevel.${level}.when`)]);
    expect(said(pt)).toEqual([
      ["Perguntar antes de agir", "Sempre"],
      ["Perguntar antes de agir", "Só o arriscado"],
      ["Perguntar antes de agir", "Nunca"],
    ]);
    expect(said(en)).toEqual([
      ["Ask before acting", "Always"],
      ["Ask before acting", "Only what is risky"],
      ["Ask before acting", "Never"],
    ]);
    for (const [tr, verb] of [
      [pt, /pergunt/i],
      [en, /\bask\b/i],
    ] as const) {
      expect(tr("approvalsLevel.whenAsks")).toMatch(verb);
      for (const level of ["always", "never"] as const) expect(tr(`approvalsLevel.${level}.title`)).toMatch(verb);
    }
    expect([pt("approvalsLevel.likeWorkspace"), en("approvalsLevel.likeWorkspace")]).toEqual([
      "como o workspace",
      "like the workspace",
    ]);
  });

  test("under the right hand's digest, the same words on one line that wraps, with the choice now", async () => {
    const link = fn(src("approvals/when-asks.tsx"), "WhenAsksLink");
    expect(link).toContain(
      't("approvalsLevel.whenAsksLine", { level: [when.value, when.note].filter(Boolean).join(" · ") })',
    );
    // The digest's own shape: a line of words as its "See the other N", never a button that cuts a long sentence.
    expect(link).toContain('<Text variant="footnote" style={styles.semibold}>');
    expect(link).not.toContain("<Button");
    expect(link).not.toContain("numberOfLines");
    expect(link).toContain("onPress={when.open}");
    expect(link).not.toContain("approvalsLevel.change");
    expect(src("ai/OfferApprovals.tsx")).toContain("{oneAgent ? <WhenAsksLink approval={oneAgent} /> : null}");
    const pt = await translator("pt-BR");
    const en = await translator("en");
    expect(pt("approvalsLevel.whenAsksLine", { level: "Só o arriscado · como o workspace" })).toBe(
      "Perguntar antes de agir: Só o arriscado · como o workspace",
    );
    expect(en("approvalsLevel.whenAsksLine", { level: "Never" })).toBe("Ask before acting: Never");
  });

  test("no time on the card: it reads as a message; decided, its result line says when it ended", () => {
    const card = fn(src("chat/asks.tsx"), "AskCard");
    // The first line holds no time: the name line over the card keeps the message's, a bubble's is on the pull.
    expect(card).not.toContain("bubbleHead");
    expect(between(card, "const titleLine =", "const whereLine =")).not.toContain(".time");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the component's own template, read as source text
    expect(fn(src("chat/asks.tsx"), "AskResult")).toContain("`${answer.words} ${when}`");
    // A decision's own time, or an expired one's deadline (expiring records no decision), as the web dates it.
    const answer = fn(src("chat/cards.tsx"), "useApprovalAnswer");
    expect(answer).toContain("const endedAt = approvalEndedAt(a);");
    expect(answer).toContain("time: endedAt ? when.short(endedAt) : undefined,");
  });

  test("a card of several: each decided request says how it ended and when, the card itself no time", () => {
    const cards = src("chat/cards.tsx");
    const group = fn(cards, "ApprovalGroupAsk");
    // Decided once none waits: each request stays its own card, how it ended and when in the buttons' place.
    expect(group).toContain("if (waiting.length === 0)");
    expect(group).toContain("<ApprovalAsk key={a.id} approval={a} />");
    expect(group).not.toContain("answer=");
    for (const gone of ["dated", "timed="]) expect([gone, group.includes(gone)]).toEqual([gone, false]);
    // While others wait, a decided one's line says how it ended, with its time: its decision's, or its deadline.
    const item = fn(cards, "ApprovalGroupItem");
    expect(item).toContain("const answer = useApprovalAnswer(a);");
    const decided = between(item, "if (answer) {", "<Pressable");
    expect(decided).toContain(
      '<AskResult answer={notRun ? { ...answer, note: [notRun, answer.note].filter(Boolean).join("\\n") } : answer} />',
    );
  });

  test("in chat a decision and its reason share the title's edge, alone or grouped", () => {
    const asks = src("chat/asks.tsx");
    const card = fn(asks, "AskCard");
    // What it did stays to read: what it asked for, where it acted, "Details" on the title line; the agent's words and
    // the notice go (its callers pass no words once decided).
    expect(card).toContain(
      "inRow && heading?.where ? <WhereLine where={heading.where} mark={heading.mark} text={quietSize} /> : null;",
    );
    expect(card).toContain("{heading.where ? <WhereLine where={heading.where} mark={heading.mark} /> : null}");
    expect(card).toContain(
      'const chevron = see ? <IconButton icon="right" small label={see.label} onPress={see.onPress} /> : null;',
    );
    expect(card).toContain("{notice && !ended ? <View style={part}>{notice}</View> : null}");
    // How it ended where the buttons were: last, after what it did.
    const folded = between(card, "const last = answer ? (", ") : waits && !foot && !inRow ? (");
    expect(folded).toContain("<AskResult answer={answer} column={!inRow && (marked || !headless)} />");
    expect(folded).not.toContain("styles.edge");
    expect(card.indexOf("{last}")).toBeGreaterThan(card.indexOf("{body ? ("));
    // No sky on a request card: its words are the card's.
    expect(card).not.toContain("<CardSky");
    // Both group items and individual cards use the row context to leave the entire text column free in chat.
    const result = fn(asks, "AskResult");
    expect(result).toContain("const tone = answer.done ? c.ok : answer.refused ? c.danger : c.muted;");
    expect(result).toContain("const inRow = useContext(RowPartContext) !== null;");
    expect(result).toContain("const ink = inRow ? c.muted : tone;");
    expect(result).toContain("const under = inRow ? undefined :");
    expect(result).toContain("{inRow ? null : answer.done && answer.celebrate ?");
    expect(result).toContain('name={answer.done ? "check" : "x"} size={RESULT_MARK} color={tone}');
    expect(result).not.toContain("styles.edge");
    // Nothing to decide on it any more, and no hairline over the decision while it waits either. With nothing to
    // decide no empty slot stays: the card ends at its words, as far from its edge as its title from the top.
    expect(card).toContain(") : ended || !foot ? null : (");
    expect(card).toContain("exiting={reduced ? undefined : FADE_OUT}");
    const cards = src("chat/cards.tsx");
    expect(fn(cards, "useApprovalAnswer")).toContain('refused: a.status === "refused",');
    // A decided approval stays its card (the second round's decided card): its title, its why and Details kept, how it
    // ended in the buttons' place, nothing left to decide.
    const ask = fn(cards, "ApprovalAsk");
    expect(ask).toContain("const answer = useApprovalAnswer(a);");
    expect(ask).toContain("answer={answer}");
    expect(ask).toContain("const footShown = !answer && (a.canDecide || !owner);");
    expect(cards).not.toContain("ApprovalDone");
  });

  test("on a card of several, a decided request folds as the card of one: its title, one result line and its time", () => {
    const item = fn(src("chat/cards.tsx"), "ApprovalGroupItem");
    const decided = between(item, "if (answer) {", "<Pressable");
    // The card of one request's answer (who decided, when, in its state's color, what can still be done), with the
    // line saying an approved one never ran under it.
    expect(decided).toContain("<AskResult");
    expect(decided).toContain('t("approval.line.notRun")');
    // Neither where it acts, nor its why, nor its buttons once decided.
    for (const gone of ["<WhereLine", "own.why", "styles.itemActs", "<Button"])
      expect([gone, decided.includes(gone)]).toEqual([gone, false]);
  });

  test("a card of several: who asks and how many, one line per request opening its sheet, the decision for all at its foot", () => {
    const cards = src("chat/cards.tsx");
    expect(cards).not.toContain("ACT_LINE");
    const group = fn(cards, "ApprovalGroupAsk");
    expect(group).toContain('heading={{ title: t("approval.groupHead", { count: waiting.length');
    // No runs folded into one, and no request's own buttons on the card: its sheet holds them.
    for (const gone of ["approvalRuns", "runKeys", "approval.run."])
      expect([gone, cards.includes(gone)]).toEqual([gone, false]);
    const item = fn(cards, "ApprovalGroupItem");
    const live = item.slice(item.indexOf("<Pressable"));
    expect(live).toContain("{title}");
    expect(live).not.toContain("<ApprovalDecision");
    expect(live).not.toContain("numberOfLines");
    expect(style(cards, "itemWords")).toContain('alignSelf: "stretch"');
    // "Approve all" and "Refuse all" over two or more; the one left alone, its own buttons there.
    expect(group).toContain("<GroupDecision list={items} busy={all.isPending} onDecide={decideMany} />");
    expect(group).toContain("<LoneDecision approval={lone} />");
  });

  test("a card of several says where each request acts as the card of one does: in words, never its raw values", async () => {
    const cards = src("chat/cards.tsx");
    const item = fn(cards, "ApprovalGroupItem");
    // The card of one request's title and where, from the same helpers: the raw values ("Owner: acme · Repo: loja ·
    // Pull number: 131") came from the values helper, which no card here reads any more.
    expect(item).toContain("const title = approvalHeadline(t, a, i18n.language);");
    expect(item).toContain("const where = useApprovalWhere(a, title);");
    expect(item).toContain("mark={where.marked ? <ApprovalMark approval={a} size={WHERE_MARK} bare /> : null}");
    expect(fn(cards, "ApprovalAsk")).toContain("const where = useApprovalWhere(a, title);");
    for (const gone of ["approvalSummary", "approvalDetail", "approvalValues", "approvalTable"])
      expect([gone, cards.includes(gone)]).toEqual([gone, false]);
    // One line for both, the mark at the text's size on the words' first line.
    const line = fn(src("chat/asks.tsx"), "WhereLine");
    expect(line).toContain('<LineIcon variant="footnote" size={WHERE_MARK} {...(text ? { text } : {})}>');
    expect(item).toContain("<WhereLine");
    // State 9's change to a pull request: "acme/loja" after GitHub's mark, and the same words from the line every list
    // of requests reads (its values, "Owner: acme · Repo: loja · Pull number: 131 · Title: …", came from there).
    const change = APPROVAL_STATES.find((s) => s.name === "9-several")?.also?.find((a) => a.connector === "github");
    if (!change) throw new Error("state 9 holds a connector's change");
    const title = approvalTitle(await translator("pt-BR"), change);
    expect(title).toBe("Renomear o PR #131");
    expect(whereOnCard(approvalPlace(change), title, { kind: "connector", name: "GitHub", logo: true })).toEqual({
      card: "acme/loja",
      marked: true,
    });
    expect(approvalDetail(change, { title, service: "GitHub" })).toBe("acme/loja");
    expect(approvalDetail(change)).toBe("acme/loja");
  });

  test("no phone card shows the values a request runs with: a connector's line says where it acts, in words", async () => {
    const pt = await translator("pt-BR");
    // Every connector's request the preview draws: its line is the card's own where, never a list of its values.
    const github = { kind: "connector" as const, name: "GitHub", logo: true };
    const connectors = PREVIEW_APPROVALS.filter((a) => a.connector);
    expect(connectors.length).toBeGreaterThanOrEqual(4);
    for (const a of connectors) {
      const title = approvalTitle(pt, a);
      const line = approvalDetail(a, { title, service: "GitHub" });
      expect([a.id, line]).toEqual([a.id, whereOnCard(approvalPlace(a), title, github).card]);
      expect([a.id, /: |=/.test(line)]).toEqual([a.id, false]);
    }
    // The Drive permission notice also appears in the conversation. It names the public audience and duration
    // without exposing the identifiers or approval snapshot that the server needs to run the request.
    const permission = approvalDetail(
      {
        tool: "request_public_link",
        detail: "internal description",
        params: {
          file_id: "private-id",
          minutes: 90,
          snapshot: { title: "Reel.mp4", count: 1, digest: "private-hash" },
        },
      },
      { t: pt },
    );
    expect(permission).toContain("Reel.mp4");
    expect(permission).toContain("sem login");
    expect(permission).toContain("90 min");
    expect(permission).not.toMatch(/private-|internal description/);
    for (const [snapshot, duration] of [
      [{ title: "Reel.mp4" }, "60 min"], // already pending under the old default
      [{ name: "Reel.mp4", minutes: 1440 }, "24 horas"],
      [{ name: "Reel.mp4", minutes: "never" }, "Sem expiração"],
    ] as const) {
      const line = approvalDetail(
        {
          tool: "request_public_link",
          detail: "internal description",
          params: { snapshot: { ...snapshot, count: 1, digest: "private-hash", replaces: true } },
        },
        { t: pt },
      );
      expect(line).toContain(duration);
      expect(line).toContain("sem login");
      expect(line).toContain("substitui");
      expect(line).not.toMatch(/private-|internal description/);
    }
    const root = join(import.meta.dir, "../../src");
    const sources = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
    const read = (f: string) => readFileSync(join(root, f), "utf8");
    for (const f of sources) expect([f, read(f).includes("approvalSummary")]).toEqual([f, false]);
    expect(sources.filter((f) => read(f).includes("approvalDetail(")).sort()).toEqual([
      "features/ai/OfferApprovals.tsx",
      "features/approvals/RequestScreens.tsx",
      "features/approvals/parts.tsx",
      "features/task-manager/TaskScreen.tsx",
    ]);
    const ask = fn(src("task-manager/TaskScreen.tsx"), "AskOk");
    expect(ask).toContain("const where = useApprovalWhere(a, title);");
    expect(ask).toContain("const detail = a.connector ? null : approvalDetail(a, { t });");
    expect(ask).toContain("mark={where.marked ? <ApprovalMark approval={a} size={WHERE_MARK} bare /> : null}");
    expect(ask.indexOf("<WhereLine")).toBeLessThan(ask.indexOf("{detail}"));
    const details = src("approvals/RequestScreens.tsx");
    expect(details).toContain("const detail = !a.connector && !a.email && !command ? approvalDetail(a, { t }) : null;");
    expect(details).toContain("const facts = approvalTable({ ...a, params }, Number.POSITIVE_INFINITY, nameOf, true);");
  });

  test("the first line wraps instead of cutting: the title by words, its ends on its first line; away, the words whole", () => {
    const asks = src("chat/asks.tsx");
    const card = fn(asks, "AskCard");
    // In a conversation the title wraps by words, never cut, beside what ends its first line ("Details"), centred on
    // that line and never making it taller.
    const title = between(card, "<View style={styles.titleLine}>", "{chevron || shut ? (");
    expect(title).not.toContain("numberOfLines");
    expect(style(asks, "titleLine")).toContain('alignItems: "flex-start"');
    expect(card).toContain("{ height: titleLineHeight },");
    // Away from one the face keeps its line and the words go under it whole when they don't fit beside it.
    expect(style(asks, "head")).toContain('flexWrap: "wrap"');
    const words = between(card, '<Text variant="cardKind" tone="ink2" style={styles.shrink}>', "</Text>");
    expect(words).not.toContain("numberOfLines");
    for (const gone of ["headRest", "headEnd"]) expect([gone, asks.includes(gone)]).toEqual([gone, false]);
  });

  test("only other approvers need a waiting line, with all names and only while the request waits", () => {
    const names = "esperando Rui, João e a equipe de engenharia";
    expect(askWaitingLine(names, false)).toBe("Esperando Rui, João e a equipe de engenharia");
    expect(askWaitingLine(names, true)).toBeNull();
    expect(askWaitingLine("you", false)).toBeNull();
    expect(askWaitingLine(null, false)).toBeNull();
  });

  test("no tile and no plate: a connector's mark at the text's size, the app's own tools and a mailbox bare", () => {
    const asks = src("chat/asks.tsx");
    const card = fn(asks, "AskCard");
    for (const gone of ["plate", "heading.tile", '<Text variant="callout"'])
      expect([gone, card.includes(gone)]).toEqual([gone, false]);
    expect(card).toContain('<Text variant="cardTitle">{heading.title}</Text>');
    expect(asks).toContain("export const WHERE_MARK = 14;");
    // No message on a plate inside a request of a card of several: the request's screen shows it whole.
    const item = fn(src("chat/cards.tsx"), "ApprovalGroupItem");
    for (const gone of ["ApprovalLetter", "sunken", "borderRadius"])
      expect([gone, item.includes(gone)]).toEqual([gone, false]);
    // Where: only a connector's, only what the title doesn't say, its own name after its mark; the app's own tools and
    // a mailbox, nothing.
    const github = { kind: "connector" as const, name: "GitHub", logo: true };
    const own = { kind: "builtin" as const, name: "agentes.chat tool" };
    const mail = { kind: "mail" as const, name: "ana@acme.com" };
    expect(whereOnCard("acme/loja", "Atualizar a descrição do PR #128", github)).toEqual({
      card: "acme/loja",
      marked: true,
    });
    expect(whereOnCard("acme/app", "Rodar deploy em acme/app", github)).toEqual({ card: "GitHub", marked: true });
    expect(whereOnCard(null, "Rodar código python", own)).toEqual({ card: null, marked: false });
    expect(whereOnCard("#geral", "Postar em #geral", own)).toEqual({ card: null, marked: false });
    expect(whereOnCard("vendas.csv", "Rodar o script", own)).toEqual({ card: null, marked: false });
    expect(whereOnCard(null, "Responder a ana@acme.com", mail)).toEqual({ card: null, marked: false });
    // The request's screen keeps the mailbox it goes from.
    const where = fn(src("approvals/parts.tsx"), "useApprovalWhere");
    expect(where).toContain("return { card: null, marked: false, target: from };");
  });

  test("a service with no mark of its own goes by its name, never by a letter on a colored tile", () => {
    // A server with no icon, or the catalog still loading: its name in the words, once, and no mark.
    const acme = { kind: "connector" as const, name: "Acme", logo: false };
    expect(whereOnCard("projeto-x", "Sincronizar a base", acme)).toEqual({ card: "projeto-x · Acme", marked: false });
    expect(whereOnCard(null, "Sincronizar a base", acme)).toEqual({ card: "Acme", marked: false });
    // What has a mark: the catalog's one-color icon, its maker's own, a server's uploaded icon.
    expect(hasOwnMark({ iconUrl: "/connectors/acme.svg" })).toBe(true);
    expect(hasOwnMark({ iconUrl: "/brands/acme.svg" })).toBe(true);
    const uploaded =
      "/api/app/connector-icons/0f8fad5b-d9cb-469f-a165-70867728950e/7c9e6679-7425-40de-944b-e07fc1f90ae7/0123456789abcdef.png";
    expect(hasOwnMark(null, uploaded)).toBe(true);
    for (const none of [null, { iconUrl: null }, { iconUrl: "https://example.com/x.svg" }])
      expect([none, hasOwnMark(none)]).toEqual([none, false]);
    // The source says it, and the card and each request of a card of several draw a mark only then.
    expect(src("approvals/parts.tsx")).toContain("logo: hasOwnMark(def, custom?.image) };");
  });

  test("on a card of several, no mark beside a run or a request: a connector's only, on its line of where it acts", () => {
    const cards = src("chat/cards.tsx");
    for (const name of ["ApprovalGroupAsk", "ApprovalGroupItem"]) {
      const body = fn(cards, name);
      for (const gone of ["<ApprovalMark approval={a} size={20}", "<ApprovalMark approval={lead}", "itemMark", "tile:"])
        expect([name, gone, body.includes(gone)]).toEqual([name, gone, false]);
    }
    // A connector's own mark at the text's size, before where it acts, and only there.
    const item = fn(cards, "ApprovalGroupItem");
    expect(item.match(/<ApprovalMark /g)).toHaveLength(1);
    expect(item).toContain("<ApprovalMark approval={a} size={WHERE_MARK} bare />");
    // A run with no mark: its title and details from the card's edge.
    const asks = src("chat/asks.tsx");
    expect(asks).toContain("{well.tile ? <View style={styles.lineMark}>{well.tile}</View> : null}");
    expect(asks).toContain("untiled: { marginLeft: 0 },");
  });

  test("every state the preview draws has a title that says what will happen, never a bare verb", async () => {
    const pt = await translator("pt-BR");
    const titles = PREVIEW_APPROVALS.map((a) => approvalTitle(pt, a));
    for (const title of titles) expect(["Aprovar", "Publicar", ""]).not.toContain(title.trim());
    // The agent's own request reads as its summary.
    const asked = APPROVAL_STATES.find((s) => s.name === "3-waiting-bare-title")?.approval;
    expect(asked && approvalTitle(pt, asked)).toBe("Dar 15% de desconto na renovação anual da Loja Exemplo");
    const canceled = APPROVAL_STATES.find((s) => s.name === "6-cancelled")?.approval;
    expect(canceled && approvalTitle(pt, canceled)).toBe("Publicar a página de preços nova");
  });
});
