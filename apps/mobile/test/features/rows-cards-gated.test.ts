import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("an agent's row mounts only the cards its message carries", () => {
  const row = src("features/chat/MessageRow.tsx");
  // Whitespace-blind: the formatter rewraps a gate when the row's nesting changes.
  const flatRow = row.replace(/\s+/g, " ");

  test("each card with queries, the directory or a clock of its own is drawn only on a message that has it", () => {
    for (const gate of [
      "{isAgent && noAiCardOf(meta) ? <NoAiCard message={m} /> : null}",
      "{isAgent && stretchCardOf(meta) ? <StretchCard message={m} /> : null}",
      "{isAgent && costlyProposalOf(meta) ? <CostlyProposalCard message={m} /> : null}",
      "{isAgent && usagePauseCardOf(meta) ? <UsagePauseCard message={m} /> : null}",
      "{isAgent && usageWaitOf(meta) ? <UsageWaitCancel message={m} /> : null}",
      "{isAgent && messageToolOff(meta) ? <WaitToolOffAction message={m} /> : null}",
      "{isAgent && replyChipsOf(meta) ? <ReplyChips message={m} /> : null}",
      "{isAgent && filesTextOnlyOf(meta) ? <FilesTextOnlyFix message={m} /> : null}",
      "{isAgent && settingsCard ? <SettingsProposals message={m} /> : null}",
      "{isAgent && feedbackOfferOf(meta) ? <FeedbackOfferRow message={m} /> : null}",
      // Cards that return nothing for a message without them are not mounted at all on one: a scroll mounted them
      // under every agent's row.
      "{isAgent && handedTasksOf(meta).length > 0 ? <HandedTaskChips message={m} /> : null}",
      "{isAgent && viewRefsOf(meta).length > 0 ? <ViewChips message={m} /> : null}",
      "{isAgent && teamChecksOf(meta, m.author.id).length > 0 ? <TeamChecks message={m} /> : null}",
      "{isAgent && reachOf(meta).length > 0 ? <ReachLines message={m} /> : null}",
      "{!m.local && works?.length ? <HandedWorkLines message={m} works={works} before={before} /> : null}",
      "{isAgent && agentProposalOf(meta) ? <ProposalCard message={m} /> : null}",
      "{isAgent && teamProposalOf(meta) ? <TeamCard message={m} /> : null}",
      "{isAgent && actionCardOf(meta) ? <OfferCard message={m} /> : null}",
      "{isAgent && messageProposalCards(meta).length > 0 ? <InstructionProposals message={m} /> : null}",
      "{summary ? cardAt(<TeamWeek message={m} />, summaryIndex) : null}",
    ])
      expect({ gate, drawn: flatRow.includes(gate) }).toEqual({ gate, drawn: true });
    expect(row).toContain(
      'actionKind === "settings_proposal" || actionKind === "workspace_action" || actionKind === "rule_choice";',
    );
  });

  test("each gate is the card's own first check: a card never misses a message that carries it", () => {
    const card = (file: string) => src(`features/${file}`);
    expect(card("ai/NoAiCard.tsx")).toMatch(/const card = noAiCardOf\(m\.meta\);\s*if \(!card \|\| /);
    expect(card("ai/StretchCard.tsx")).toMatch(/const card = stretchCardOf\(m\.meta\);\s*if \(!card \|\| /);
    expect(card("ai/CostlyProposalCard.tsx")).toMatch(/const card = costlyProposalOf\(m\.meta\);\s*if \(!card \|\| /);
    expect(card("ai/UsagePauseCard.tsx")).toContain("const card = usagePauseCardOf(m.meta);");
    expect(card("ai/UsagePauseCard.tsx")).toContain(
      "if (!wait || (!skipped && (wait.canceled || wait.ended))) return null;",
    );
    expect(card("devices/ToolOneClick.tsx")).toContain("const off = messageToolOff(message.meta);");
    expect(card("right-hand/TeamCard.tsx")).toMatch(/const chips = replyChipsOf\(m\.meta\);\s*if \(!chips \|\| /);
    expect(card("chat/AgentReceipts.tsx")).toContain("failedRunFix(filesTextOnlyOf(m.meta), {");
    expect(card("right-hand/SettingsCard.tsx")).toContain(
      'const ids = card?.kind === "settings_proposal" ? card.proposalIds : [];',
    );
    expect(card("right-hand/SettingsCard.tsx")).toContain('if (card?.kind === "workspace_action")');
    expect(card("chat/FeedbackOffer.tsx")).toContain("feedbackOfferFor(m.meta, meId)");
    expect(card("chat/issue-work.tsx")).toMatch(
      /const tasks = handedTasksOf\(message\.meta\);\s*if \(tasks\.length === 0\)/,
    );
    expect(card("chat/issue-work.tsx")).toMatch(
      /const views = viewRefsOf\(message\.meta\);\s*if \(views\.length === 0\)/,
    );
    expect(card("chat/TeamChecks.tsx")).toContain('if (m.author.type !== "agent" || list.length === 0) return null;');
    expect(card("chat/TeamChecks.tsx")).toContain("const list = teamChecksOf(m.meta, m.author.id);");
    expect(card("chat/ReachLines.tsx")).toContain("const list = reachOf(m.meta);");
    expect(card("agents/ProposalCard.tsx")).toMatch(/const card = agentProposalOf\(m\.meta\);\s*if \(!card \|\| /);
    expect(card("right-hand/TeamCard.tsx")).toMatch(/const card = teamProposalOf\(m\.meta\);\s*if \(!card \|\| /);
    expect(card("ai/OfferCard.tsx")).toMatch(
      /const card = actionCardOf\(m\.meta\);\s*if \(m\.author\.type !== "agent" \|\| !card\)/,
    );
    expect(card("agents/InstructionProposalCard.tsx")).toContain("{messageProposalCards(m.meta).map((ids) => (");
    expect(card("right-hand/TeamWeekCard.tsx")).toContain(
      'const card = m.author.type === "agent" ? teamWeekCardOf(m.meta) : null;',
    );
  });

  test("its reactions are read once, with no query or mutation of its own", () => {
    // The cache's reactions through one listener for every row (`useCachedReactions`), its own and the one above's.
    expect(row.match(/useCachedReactions\(orgId, m\.id\)/g)?.length).toBe(1);
    expect(row).toContain("const aboveReactions = useCachedReactions(orgId, above?.id);");
    expect(row).not.toContain("useReactions(");
    expect(row).not.toContain("useQuery(");
    expect(row).toContain("hangsUnder(m, Boolean(thread || replying), cachedReactions, meId)");
    // The toggle mounts with the row's first reaction.
    expect(row).not.toContain("useToggleReaction(");
    expect(row.match(/useRowReactionToggle\(m\.id\)/g)?.length).toBe(1);
    const reactions = src("features/chat/row-reactions.tsx");
    expect(reactions).toContain(
      "node: armed ? <ReactionWrites messageId={messageId} into={writes} queued={queued} /> : null,",
    );
    expect(reactions).toContain("const toggle = useToggleReaction(orgId, messageId).mutate;");
    // The cache's listener tells only the rows of that message, after the write, as a query's observers are told.
    expect(reactions).toContain("for (const l of [...hit]) notifyManager.schedule(l);");
    // The pills take the row's reactions and its toggle.
    expect(row).toContain(
      "<Reactions message={m} reactions={reactions} meId={meId} end={onRight} onToggle={reacting.toggle} />",
    );
  });
});

describe("a reply's buttons to the pages it sent on the outside chat open the same pages in the app", () => {
  const chips = src("features/chat/issue-work.tsx");

  test("the board, a task by its number and an agent's computer, each under the app's own rule", () => {
    expect(chips).toContain('router.push("/issues")');
    expect(chips).toMatch(/router\.push\(`\/issues\/\$\{number\}`\)/);
    expect(chips).toContain("onPress={() => openComputer(agentId)}");
    // A screen only for whoever may watch it, as the DM header's computer entry; a task only while they may open it.
    expect(chips).toMatch(
      /const computer = useWatchableComputer\(agentId\);\s*if \(!agent \|\| !computer\) return null;/,
    );
    expect(chips).toContain("if (!issue.data || issue.data.id !== id) return null;");
    // A long title wraps whole, never cut (it is what the button opens), a path in it after its slashes.
    expect(chips).toMatch(/style=\{\[styles\.fit, styles\.bold\]\}>\s*\{breaksAfterSlashes\(title\)\}/);
  });
});
