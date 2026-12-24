import type { ConnectIntent } from "@agenteschat/client";
import { useApi } from "@agenteschat/client";
import type { AiChoice as AgentAiChoice } from "@agenteschat/client/lib/ai-choice";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { type AiChoice, hasAiToAdd } from "@agenteschat/client/lib/no-ai";
import type { AiSource } from "@agenteschat/client/lib/who-uses";
import { createContext, type ReactNode, Suspense, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ConnectStart } from "@/components/devices/ConnectDialog";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { lazyDialog } from "@/lib/lazy-dialog";
import { useOpenParam } from "@/lib/open-param";
import { useToast } from "@/lib/toast";

/*
 * "Conectar uma IA" (ADR 0061) as the workspace's shell holds it: who may connect, the request and its provider. The
 * dialog itself (`ConnectAi.tsx`, with every plan's steps and the phone and computer pairing) comes when it opens. For
 * agents that wait for an AI it is Connect, which knows whom; anything else is "Adicionar IA", which asks who uses it.
 */

const LazyConnectAiDialog = lazyDialog(() => import("./ConnectAi").then((m) => m.ConnectAiDialog));
const LazyConnectDialog = lazyDialog(() => import("./devices/ConnectDialog").then((m) => m.ConnectDialog));

export interface ConnectAiRequest {
  /** The step the message asked for (Jev); `any`, `task` or none: the first step. */
  intent?: ConnectIntent;
  /** With `api_key`: the provider it named. */
  provider?: string;
  /** The agent to connect: the dialog is for it alone. */
  agentId?: string;
  /** The agents to choose from (an agent's card names them); `agentId` is chosen first. */
  agentIds?: string[];
  /** The no-AI card or the person's message: once connected, it is answered ("Responder agora"). */
  from?: string;
  /** A key pasted in the composer. */
  apiKey?: string;
  /** Opened by itself (Jev), not by a click: never over a dialog already open. */
  auto?: boolean;
  /** Opened because the workspace's computer just got ready (its email, its notification): a plan's panel says so. */
  ready?: boolean;
  /**
   * Opened over the form of an agent still being made: "Adicionar IA" for that agent, so nothing asks who uses it. The
   * form under it stays as it was, and starts the agent on what was added (`onAdded`).
   */
  forNewAgent?: boolean;
  /** With `forNewAgent`: the AI just added. */
  onAdded?: (ai: AgentAiChoice) => void;
  /**
   * Opened from the agent's own conversation (the notice over the composer, its setup card), for an agent of the
   * person's with no AI: the sky over a narrow dialog, what they already have to pick from first, and for every agent
   * of theirs with no AI unless they narrow it to this one (ADR 0160, addendum).
   */
  chat?: boolean;
  /**
   * The AI already picked, over `intent` (the onboarding's AI step, a new agent's plan, a card's "Sign in again" on the
   * agent's own): it opens on that AI's steps, a key's too, and Back leads to every other. With `agentId`, for that
   * agent alone.
   */
  start?: AiChoice;
  /**
   * What was connected here, each time something is (a plan, a key, an account the person already had): the
   * onboarding's AI step names it, which may not be the card it opened on, since Back leads to every other choice.
   */
  onConnected?: (choice: AiChoice) => void;
  /** Opened from another dialog that closed for it ("Quem pensa"): its first screen's Back opens that one again. */
  onBack?: () => void;
  /**
   * "Adicionar IA" (`AddAccountDialog`): which AI, its sign-in or key, then who uses it. With `start`, on that maker's
   * sign-in, or on the API key (with `provider` picked); with `agentIds`, those agents start checked. A key asked for
   * or pasted and an agent being made are this too, whatever opened them (`addsAi`).
   */
  account?: boolean;
  /** With `account`: one more for when another reaches its limit, so nobody starts checked ("Deixar de reserva"). */
  spare?: boolean;
  /** Only "Quem usa?", for an AI already there ("Usar em mais agentes"). */
  who?: AiSource;
  /** Only the sign-in again of this account of the person's (a coding plan: its new key), nothing else asked. */
  again?: string;
}

/** How "Responder agora" went for a message, in this tab. */
export type AnswerState = "pending" | "answering" | "still_missing";

export interface ConnectAi {
  open(request: ConnectAiRequest): void;
  /** "Responder agora" (`from`: the no-AI card or the person's message). */
  answer(from: string): Promise<void>;
  answered: Record<string, AnswerState>;
  /** "Connect a device", over the page (over this dialog too, for the computer a plan signs in on). */
  pairComputer(): void;
}

const ConnectAiContext = createContext<ConnectAi | null>(null);

/** Null outside the workspace shell (an isolated page in a test): no Connect there. */
export const useConnectAi = () => useContext(ConnectAiContext);

/**
 * Whether this person has an AI to add (`hasAiToAdd`). Yes until the agents are known, so nobody reads "who connects
 * it" for a moment.
 */
export function useMayConnectAi() {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  return dir.loading || hasAiToAdd(org, me.user.id, dir.agents);
}

export function ConnectAiProvider({
  children,
  poll,
  settingUp = false,
}: {
  children: ReactNode;
  /**
   * Where no socket keeps them current (the onboarding, ADR 0162): how often the dialog reads the AI status, the
   * computers and the plans' state again while it is open.
   */
  poll?: number;
  /**
   * On the onboarding: the workspace's pages don't open until it ends (the org route sends them back to it), so the
   * dialog offers no way out to one (Computers, the keys), saying what comes after instead.
   */
  settingUp?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  // Each opening is its own dialog (`n`): what was chosen in another one doesn't carry over.
  const [request, setRequest] = useState<(ConnectAiRequest & { n: number }) | null>(null);
  const [answered, setAnswered] = useState<Record<string, AnswerState>>({});
  const open = useCallback((next: ConnectAiRequest) => {
    setRequest((current) => (current && next.auto ? current : { ...next, n: (current?.n ?? 0) + 1 }));
  }, []);
  // A link that asks for it (the computer ready email's "Connect your AI"): open once, then drop it from the address.
  const [asked, clearAsked] = useOpenParam("connect");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per link
  useEffect(() => {
    if (asked !== "ai") return;
    open({ ready: true });
    clearAsked(null);
  }, [asked]);
  const answer = useCallback(
    async (from: string) => {
      setAnswered((a) => ({ ...a, [from]: "pending" }));
      try {
        await api.chat.answerNow(org.id, from);
        setAnswered((a) => ({ ...a, [from]: "answering" }));
      } catch (error) {
        const missing = errorCode(error) === "ai.still_missing";
        setAnswered((a) => {
          const { [from]: _pending, ...rest } = a;
          return missing ? { ...rest, [from]: "still_missing" } : rest;
        });
        if (!missing) toast.show(errorText(t, error), "error");
      }
    },
    [api, org.id, toast, t],
  );
  // From a plan's panel: once the computer pairs, the panel signs the plan in there.
  const [pairing, setPairing] = useState(false);
  const pairComputer = useCallback(() => setPairing(true), []);
  const value = useMemo(() => ({ open, answer, answered, pairComputer }), [open, answer, answered, pairComputer]);
  return (
    <ConnectAiContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        {request && (
          <LazyConnectAiDialog
            key={request.n}
            request={request}
            poll={poll ?? false}
            settingUp={settingUp}
            onClose={() => setRequest(null)}
            onConnected={(choice) => {
              if (request.from) void answer(request.from);
              request.onConnected?.(choice);
            }}
            onPairComputer={pairComputer}
          />
        )}
        {pairing && <LazyConnectDialog start={PAIR_START} onClose={() => setPairing(false)} />}
      </Suspense>
    </ConnectAiContext.Provider>
  );
}

const PAIR_START: ConnectStart = { step: "choose" };
