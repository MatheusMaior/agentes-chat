import { describe, expect, test } from "bun:test";
import type { Proposal } from "@agenteschat/client";
import { changeBubbleWords, proposalOutcome } from "../../src/features/agents/logic";
import { PREVIEW_PROPOSALS } from "../../src/features/preview/team-week-states";
import { translator } from "./fixtures";

/**
 * A change the agents' review weighed, as a row of the week's card and of a card of several changes says it (ADR 0219):
 * how it ended, the review's why in at most three lines, then its action ("Make the change", Undo) under the words, at
 * their start. Beside them, the action took half the row and wrapped a long why every two or three words.
 */

describe("the review's why on the phone", () => {
  const ended = (patch: Partial<Proposal>): Proposal =>
    ({
      status: "refused",
      stale: false,
      decidedBy: null,
      decidedByAgent: { agentId: "lodi", name: "Lodi" },
      reviewed: true,
      undoneBy: null,
      undoneAt: null,
      decidedAt: "2026-12-01T12:00:00.000Z",
      target: { type: "agent_settings", agentId: "theo" },
      review: null,
      ...patch,
    }) as Proposal;

  test("a line from before, in English and naming the setting by its id: only how it ended", async () => {
    const pt = await translator("pt-BR");
    const [old] = PREVIEW_PROPOSALS;
    if (!old) throw new Error("no stand-in");
    const outcome = proposalOutcome(pt, old, "me");
    expect(outcome.words).toBe("Não aplicado pelo Lodi");
    expect(outcome.why).toBeNull();
    // The same with a language of its own but the setting's id in it: never shown.
    expect(proposalOutcome(pt, { ...old, reviewLocale: "pt-BR" }, "me").why).toBeNull();
  });

  test("a line written for people shows as it is; the server's own from before, in the reader's language", async () => {
    const pt = await translator("pt-BR");
    const why = "A Ada parou no limite só uma vez nesta semana.";
    expect(proposalOutcome(pt, ended({ review: why, reviewLocale: "pt-BR" }), "me").why).toBe(why);
    expect(proposalOutcome(pt, ended({ review: "Nobody in the workspace may make this change." }), "me").why).toBe(
      "Ninguém no workspace pode fazer essa mudança.",
    );
  });

  test("an unavailable review from before gives just the cause after the outcome", async () => {
    const legacy = ended({ review: "It couldn't be reviewed now, so it wasn't applied." });
    const pt = await translator("pt-BR");
    expect(changeBubbleWords(pt, "pt-BR", [legacy], "me").state).toBe(
      "Não aplicado: não foi possível revisar a alteração naquele momento.",
    );
    expect(proposalOutcome(pt, legacy, "me")).toMatchObject({
      words: "Não aplicado pelo Lodi",
      why: "Não foi possível revisar a alteração naquele momento.",
    });
    expect(proposalOutcome(await translator("en"), legacy, "me")).toMatchObject({
      words: "Left out by Lodi",
      why: "The change couldn't be reviewed at the time.",
    });
  });
});
