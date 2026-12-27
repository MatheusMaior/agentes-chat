import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { Message } from "../src/api/types";
import {
  failedRunFix,
  filesTextOnlyOf,
  PLAN_NO_ACCESS,
  planLinkOf,
  runErrorText,
  runErrorWords,
  runFailureLine,
  runFailureParts,
} from "../src/lib/errors";
import { receiptBesideWork, workFailuresShown } from "../src/lib/long-work";
import { serverBody } from "../src/lib/message-body";
import { applyReceiptEvent, failureSaidUnder, seedReceipt } from "../src/realtime/receipts";

const handled = {
  type: "message.handled" as const,
  channelId: "c1",
  messageId: "m1",
  agentId: "ada",
  runId: "r1",
  status: "failed" as const,
};

describe("a visible work failure owns the recovery action", () => {
  const end = { status: "failed", errorCode: "run.provider_down" };
  const row = { author: { type: "agent" as const, id: "ada" }, agentRunId: "r1", meta: { workEnd: end } };
  const receipt = applyReceiptEvent({}, { ...handled, errorCode: end.errorCode }).m1;

  test("only the exact report displaces retry, before and after Continue", () => {
    expect(receipt?.runOf).toEqual({ ada: "r1" });
    for (const workEnd of [end, { ...end, continuedRunId: "r2" }]) {
      expect(receiptBesideWork(receipt, workFailuresShown([{ ...row, meta: { workEnd } }]))).toBeUndefined();
    }
    expect(receiptBesideWork(receipt, workFailuresShown([]))).toBe(receipt);
    expect(receiptBesideWork(receipt, workFailuresShown([{ ...row, agentRunId: "other" }]))).toBe(receipt);
    expect(receipt?.agents).toEqual([["ada", "failed"]]);
  });

  test("a pending, unrelated, or non-recoverable message cannot hide a real failure", () => {
    expect(
      workFailuresShown([
        { ...row, local: "pending" },
        { ...row, author: { type: "person", id: "u" } },
        { ...row, agentRunId: null },
        { ...row, meta: { workEnd: { ...end, errorCode: "run.stuck" } } },
        { ...row, meta: { workEnd: { ...end, status: "done" } } },
      ]),
    ).toBeUndefined();
    const shown = workFailuresShown([row]);
    const unknown = { routed: true, agents: receipt?.agents ?? [] };
    expect(receiptBesideWork(unknown, shown)).toBe(unknown);
    const newer = { ...unknown, runOf: { ada: "r2" } };
    expect(receiptBesideWork(newer, shown)).toBe(newer);
    expect(receiptBesideWork({ ...unknown, agents: [["ada", "no_ai"]], runOf: { ada: "r1" } }, shown)?.agents).toEqual([
      ["ada", "no_ai"],
    ]);
  });

  test("other agents keep their own failures and work in progress", () => {
    const shown = workFailuresShown([row]);
    for (const phase of ["failed", "claimed", "handled", "queued", "no_ai"] as const) {
      const other = receiptBesideWork(
        {
          routed: true,
          agents: [
            ["ada", "failed"],
            ["ben", phase],
          ],
          runOf: { ada: "r1", ben: "r3" },
        },
        shown,
      );
      expect(other?.agents).toEqual([["ben", phase]]);
    }
    expect(
      receiptBesideWork(
        {
          routed: true,
          agents: [
            ["ada", "failed"],
            ["ben", "seen"],
          ],
          runOf: { ada: "r1" },
        },
        shown,
      ),
    ).toBeUndefined();
  });
});

test("a failed run's reason stays on the receipt, from the event and from the list", () => {
  const heard = applyReceiptEvent({}, { ...handled, errorCode: "run.computer_failed", errorParams: { code: "x" } });
  expect(heard.m1?.failures).toEqual({ ada: { code: "run.computer_failed", params: { code: "x" } } });
  const message = {
    id: "m1",
    author: { type: "person", id: "u1" },
    mentionedAgentIds: [],
    receipts: {
      seenBy: [],
      pickedBy: ["ada"],
      handled: [{ agentId: "ada", runId: "r1", status: "failed", errorCode: "run.our_error" }],
      blocked: [],
    },
  } as unknown as Message;
  expect(seedReceipt({}, message).m1?.failures).toEqual({ ada: { code: "run.our_error" } });
});

test("a run that failed for want of an AI, or didn't fail, keeps no reason", () => {
  expect(applyReceiptEvent({}, { ...handled, reason: "no_ai" }).m1?.failures).toBeUndefined();
  expect(applyReceiptEvent({}, { ...handled, status: "done" }).m1?.failures).toBeUndefined();
});

test("a failed run's one fix: a key for a missing, revoked or wrong one, another model or account for one gone, else none", () => {
  const everyone = { keys: true, admin: true, owner: true };
  for (const code of [
    "run.missing_credential",
    "run.credential_revoked",
    "run.credential_unreadable",
    "run.credential_wrong_provider",
  ])
    expect(failedRunFix(code, everyone)).toBe("useKey");
  for (const code of ["account", "no_credit", "invalid_key", "no_access"])
    expect(failedRunFix(`run.provider_${code}`, everyone)).toBe("useKey");
  expect(failedRunFix("run.provider_model_unavailable", everyone)).toBe("changeModel");
  for (const code of ["rate_limit", "down", "timeout", "unreachable", "said"])
    expect(failedRunFix(`run.provider_${code}`, everyone)).toBeNull();
  expect(failedRunFix("run.provider_said", everyone, { why: "small_context" })).toBe("changeModel");
  expect(failedRunFix("run.model_unlisted", everyone)).toBe("changeModel");
  // A model that wrote no words even when asked: another model, as its line says.
  for (const code of ["run.empty_reply", "run.empty_reply_limit"])
    expect(failedRunFix(code, everyone)).toBe("changeModel");
  expect(failedRunFix("run.computer_failed", everyone)).toBeNull();
  expect(failedRunFix(undefined, everyone)).toBeNull();
  // Only for who can do it: a key is who manages them, a model the agent's owner or who manages agents.
  const nobody = { keys: false, admin: false, owner: false };
  expect(failedRunFix("run.missing_credential", nobody)).toBeNull();
  expect(failedRunFix("run.missing_credential", { ...nobody, owner: true })).toBeNull();
  expect(failedRunFix("run.model_unlisted", nobody)).toBeNull();
  expect(failedRunFix("run.model_unlisted", { ...nobody, owner: true })).toBe("changeModel");
  // A reply whose file reached a text-only connection: another AI, for the same people.
  expect(failedRunFix(filesTextOnlyOf({ filesTextOnly: true }), { ...nobody, admin: true })).toBe("changeModel");
  expect(failedRunFix(filesTextOnlyOf({ filesTextOnly: true }), nobody)).toBeNull();
  expect(filesTextOnlyOf({})).toBeNull();
  expect(failedRunFix("run.account_missing", everyone)).toBe("changeAccount");
  expect(failedRunFix("run.account_missing", nobody)).toBeNull();
  // An account that doesn't answer who asked: another account for the agent.
  expect(failedRunFix("run.plan_not_shared", { ...nobody, owner: true })).toBe("changeAccount");
  expect(failedRunFix("run.plan_not_shared", nobody)).toBeNull();
  // A plan sign-in its provider refused: another account, never a key.
  expect(failedRunFix(PLAN_NO_ACCESS, everyone)).toBe("changeAccount");
  expect(failedRunFix(PLAN_NO_ACCESS, { ...nobody, keys: true })).toBeNull();
});

describe("a plan sign-in its provider refused", () => {
  const instance = i18next.createInstance();
  void instance.init({
    lng: "pt-BR",
    fallbackLng: "en",
    resources,
    initAsync: false,
    interpolation: { escapeValue: false },
  });
  const real = instance.t.bind(instance) as TFunction;
  const link = "https://accounts.google.com/signin/continue?ref=x";
  const failure = {
    code: PLAN_NO_ACCESS,
    params: { provider: "Gemini", detail: `Not eligible yet. Confirm it at ${link}`, link },
  };

  test("its line says the short reason, never the raw words with the link; the full words stay for the ⓘ", () => {
    expect(runFailureParts(real, "Ana", failure, "pt-BR")).toEqual({
      lead: "Ana não conseguiu responder:",
      why: "a conta do Gemini foi recusada por enquanto",
    });
    expect(runFailureLine(real, "Ana", failure, "pt-BR")).toBe(
      "Ana não conseguiu responder: a conta do Gemini foi recusada por enquanto",
    );
    expect(runErrorText(real, failure.code, failure.params)).toBe(
      `O Gemini recusou esta conta por enquanto: Not eligible yet. Confirm it at ${link}`,
    );
  });

  test("its link opens from a button, only an https one the server read, only for this failure", () => {
    expect(planLinkOf(failure)).toBe(link);
    expect(planLinkOf({ ...failure, params: { ...failure.params, link: "javascript:alert(1)" } })).toBeNull();
    expect(planLinkOf({ code: "run.provider_no_access", params: failure.params })).toBeNull();
    expect(planLinkOf({ code: PLAN_NO_ACCESS, params: { provider: "Gemini", detail: "x" } })).toBeNull();
    expect(planLinkOf(undefined)).toBeNull();
  });
});

describe("a failed run as one line (runFailureLine)", () => {
  const instance = i18next.createInstance();
  void instance.init({ lng: "pt-BR", fallbackLng: "en", resources, initAsync: false });
  const real = instance.t.bind(instance) as TFunction;

  test("says the reason as part of the sentence, on the phone and the web alike", () => {
    expect(
      runFailureLine(real, "Ada", { code: "run.computer_failed", params: { code: "codex_failed" } }, "pt-BR"),
    ).toBe("Ada não conseguiu responder: o computador teve um problema e parou");
    expect(runFailureLine(real, "Ada", { code: "run.our_error" }, "pt-BR")).toBe(
      "Ada não conseguiu responder: algo deu errado do nosso lado e a tarefa parou. Peça de novo daqui a pouco",
    );
    expect(runFailureLine(real, "Ada", { code: "run.account_missing" }, "pt-BR")).toContain(
      "a conta escolhida para este agente não está mais no computador dele",
    );
  });

  test("a CLI's own failure names the CLI and what it said, never the computer that ran it", () => {
    const cli = (code: string, params: Record<string, string>) =>
      runFailureLine(real, "Nick", { code, params }, "pt-BR");
    expect(cli("run.cli_failed", { brain: "Claude Code", detail: "prompt is too long: 215000 tokens" })).toBe(
      "Nick não conseguiu responder: o Claude Code parou com um erro: prompt is too long: 215000 tokens",
    );
    expect(cli("run.cli_stopped", { brain: "Claude Code" })).toBe(
      "Nick não conseguiu responder: o Claude Code parou com um erro",
    );
    expect(cli("run.cli_closed", { brain: "Codex" })).toBe("Nick não conseguiu responder: o Codex fechou de repente");
    for (const code of ["run.cli_failed", "run.cli_stopped", "run.cli_closed"])
      expect(cli(code, { brain: "Claude Code", detail: "x" })).not.toContain("computador");
    // The computer's own failure still says so.
    expect(cli("run.computer_failed", { code: "runner_error" })).toContain("o computador teve um problema");
    // English keeps the CLI's capitals, though the reason goes on as part of the sentence.
    const en = i18next.createInstance();
    void en.init({ lng: "en", resources, initAsync: false });
    expect(
      runFailureLine(
        en.t.bind(en) as TFunction,
        "Nick",
        { code: "run.cli_stopped", params: { brain: "Claude Code" } },
        "en",
      ),
    ).toBe("Nick couldn't answer: the Claude Code program stopped with an error");
  });

  test("a provider's failure names it and keeps its name's capitals; a wait note says the same in the chat", () => {
    const params = { provider: "OpenRouter", detail: "Insufficient credits" };
    expect(runFailureLine(real, "Ada", { code: "run.provider_no_credit", params }, "pt-BR")).toBe(
      "Ada não conseguiu responder: sem crédito no OpenRouter. Adicione crédito lá ou use outra chave",
    );
    expect(runFailureLine(real, "Ada", { code: "run.provider_said", params }, "pt-BR")).toBe(
      "Ada não conseguiu responder: a resposta de OpenRouter: Insufficient credits",
    );
    // A model server's window too small for an agent: the cause and the way out, not the server's words.
    const small = {
      code: "run.provider_said",
      params: { ...params, provider: "127.0.0.1:8080", why: "small_context" },
    };
    const line =
      "Ada não conseguiu responder: o servidor de modelos em 127.0.0.1:8080 dá a este modelo pouco contexto para um agente. Aumente o tamanho do contexto lá (recomendamos pelo menos 32.000 tokens) ou escolha outro modelo";
    expect(runFailureLine(real, "Ada", small, "pt-BR")).toBe(line);
    const parts = runFailureParts(real, "Ada", small, "pt-BR");
    expect(`${parts.lead} ${parts.why}`).toBe(line);
    const note = { bodyCode: "provider_wait_rate_limit", bodyParams: params };
    expect(serverBody(real, "fallback", note)).toBe(
      "OpenRouter está limitando os pedidos desta chave agora. Respondo assim que liberar.",
    );
    expect(serverBody(real, "fallback", { ...note, bodyCode: "provider_back" })).toBe("Minha IA voltou.");
  });

  test("a restriction in its own words, a busy computer, and nothing when no reason has words", () => {
    expect(runFailureLine(real, "Ada", { code: "run.agent_paused" })).toContain("Ada não respondeu.");
    expect(runFailureLine(real, "Ada", { code: "run.computer_busy" })).toContain("Ada");
    expect(runFailureLine(real, "Ada", { code: "run.failed", params: { detail: "x" } })).toBeNull();
    expect(runFailureLine(real, "Ada", {})).toBeNull();
  });
});

describe("a failed run on the line under its message (runFailureParts)", () => {
  const instance = i18next.createInstance();
  void instance.init({ lng: "pt-BR", fallbackLng: "en", resources, initAsync: false });
  const real = instance.t.bind(instance) as TFunction;

  test("who, then the reason in a few words where the line's action is the fix", () => {
    expect(
      runFailureParts(
        real,
        "Iris",
        { code: "run.provider_model_unavailable", params: { provider: "Gemini" } },
        "pt-BR",
      ),
    ).toEqual({ lead: "Iris não conseguiu responder:", why: "modelo indisponível no Gemini" });
    expect(
      runFailureParts(real, "Ada", { code: "run.provider_no_credit", params: { provider: "OpenRouter" } }),
    ).toEqual({ lead: "Ada não conseguiu responder:", why: "sem crédito no OpenRouter" });
    // Never the computer's fault when the account leaves out who asked.
    expect(runFailureParts(real, "Ada", { code: "run.plan_not_shared" }, "pt-BR")).toEqual({
      lead: "Ada não conseguiu responder:",
      why: "a conta de IA dele não atende quem pediu",
    });
  });

  test("any other reason as the run's words; a restriction as not answering; no words, only who", () => {
    expect(runFailureParts(real, "Ada", { code: "run.computer_failed", params: { code: "x" } }, "pt-BR")).toEqual({
      lead: "Ada não conseguiu responder:",
      why: "o computador teve um problema e parou",
    });
    expect(runFailureParts(real, "Ada", { code: "run.agent_paused" }).lead).toBe("Ada não respondeu:");
    expect(runFailureParts(real, "Ada", { code: "run.failed", params: { detail: "x" } })).toEqual({
      lead: "Ada não conseguiu responder",
      why: null,
    });
    expect(runFailureParts(real, "Ada", undefined)).toEqual({ lead: "Ada não conseguiu responder", why: null });
  });
});

test("a failed run is said under its message only when that receipt follows the run and it alone failed there", () => {
  const asked = { type: "message.claimed" as const, channelId: "c1", messageId: "m1", agentId: "ada", runId: "r1" };
  const following = applyReceiptEvent(applyReceiptEvent({}, asked), handled);
  expect(failureSaidUnder(following, { runId: "r1", agentId: "ada" })).toBe(true);
  // Another run of hers (an earlier try), or another agent's run.
  expect(failureSaidUnder(following, { runId: "r0", agentId: "ada" })).toBe(false);
  expect(failureSaidUnder(following, { runId: "r1", agentId: "atlas" })).toBe(false);
  // Still at work there: nothing failed yet.
  expect(failureSaidUnder(applyReceiptEvent({}, asked), { runId: "r1", agentId: "ada" })).toBe(false);
  // Two agents failed: the line only names them, so each run's row says its own why.
  const both = applyReceiptEvent(applyReceiptEvent(following, { ...asked, agentId: "atlas", runId: "r2" }), {
    ...handled,
    agentId: "atlas",
    runId: "r2",
  });
  expect(failureSaidUnder(both, { runId: "r1", agentId: "ada" })).toBe(false);
});

test("a failed run's stored text stands as its reason only when it's words, never a bare code", () => {
  expect(runErrorWords("unsupported")).toBeNull();
  expect(runErrorWords("tools_not_locked")).toBeNull();
  expect(runErrorWords("run.cli_failed")).toBeNull();
  expect(runErrorWords(null)).toBeNull();
  expect(runErrorWords("OpenCode stopped the turn by itself.")).toBe("OpenCode stopped the turn by itself.");
});

test("a question's card whose answer was deleted or came back is no news of its run: a done receipt stays done", () => {
  const seeded = seedReceipt({}, {
    id: "m1",
    author: { type: "person", id: "u1" },
    mentionedAgentIds: ["ada"],
  } as unknown as Message);
  const done = applyReceiptEvent(seeded, { ...handled, status: "done" });
  const card = {
    id: "q1",
    threadId: null,
    agentRunId: "r1",
    author: { type: "agent", id: "ada" },
  } as unknown as Message;
  const redrawn = {
    type: "message.created",
    channelId: "c1",
    messageId: "q1",
    threadId: null,
    agentRunId: null,
  } as const;
  expect(applyReceiptEvent(done, { ...redrawn, changed: true, changedMessage: card })).toBe(done);
});
