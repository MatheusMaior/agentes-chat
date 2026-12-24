import type { MachineAccount } from "@agenteschat/client";
import { keys, useAiAccounts, useMachines } from "@agenteschat/client";
import { accountInLine, againLogin, groupPlans } from "@agenteschat/client/lib/ai-accounts";
import { type AiChoice, planOfAccount } from "@agenteschat/client/lib/no-ai";
import { isPlanId, signInProviderOf } from "@agenteschat/client/lib/plans";
import { isRightHand, sceneTeam } from "@agenteschat/client/lib/right-hand";
import { AvatarStack } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { PlanHold, usePlanHold } from "@/components/ai/plan-hold";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { AddAccount } from "./AddAccountFlow";
import { BandDialog } from "./BandDialog";

type Login = MachineAccount & { machineId: string; computer: string };

/** Faces beside the account's name, under the sky that already draws them. */
const FACES = 4;

/**
 * "Entrar de novo" (a coding plan: its new key) on one of the person's accounts, from wherever it is said to be out: the
 * narrow dialog that adds an AI (ADR 0061, addendum of 2026-12-21), on that account alone, with the agents that think
 * with it asleep under the sky. The key goes to every login of the account, a sign-in to its first login out (else one
 * unchecked, else its first). Closes once each login took it.
 */
export function SignInAgain({
  accountId,
  onClose,
  onDone,
  gone,
}: {
  /** Any login of the account. */
  accountId: string;
  onClose: () => void;
  /** It thinks again: what waited for it goes on. */
  onDone?: (choice: AiChoice) => void;
  /** The account isn't there any more (disconnected meanwhile): what opens in its place. */
  gone: ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const qc = useQueryClient();
  const toast = useToast();
  const hold = usePlanHold();
  const { data, isPending } = useAiAccounts(org.id);
  const accounts = data?.accounts;
  const machines = useMachines(org.id);
  const [footAt, setFootAt] = useState<HTMLElement | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const added = useRef(new Set<string>());
  // The login it began on is the one it ends on: signing in changes which one is out.
  const kept = useRef<{ login: Login; logins: Login[] }>(undefined);
  if (!kept.current && accounts) {
    const group = groupPlans<Login>(accounts.filter((a) => a.mine)).find((g) =>
      g.logins.some((l) => l.id === accountId),
    );
    const login = group && againLogin(group);
    if (group && login) kept.current = { login, logins: group.logins };
  }
  if (!kept.current) return isPending ? null : gone;
  const { login: a, logins } = kept.current;
  const key = isPlanId(a.provider);
  const targets = key ? logins.map((l) => ({ id: l.id, again: l.id })) : undefined;
  const brand = a.kind === "antigravity" ? "Google" : t(`aiAccounts.connect.${a.kind}`);
  const using = new Set(logins.flatMap((l) => l.usedByIds ?? []));
  const agents = dir.agents.filter((x) => using.has(x.id));
  const lead = agents.find((x) => isRightHand(x));
  const cast = sceneTeam(agents, lead);
  const provider = signInProviderOf(a.provider);
  return (
    <BandDialog
      title={t(key ? "aiAccounts.page.newKey" : "agentPage.work.brain.add.againTitle", { brand })}
      screen="steps"
      onClose={onClose}
      actsRef={setFootAt}
      scene={{
        agents: cast,
        lead: lead?.id,
        awake: false,
        day: 0,
        more: agents.length - cast.length,
        mark: planOfAccount(a),
        trail: signingIn ? "walk" : undefined,
      }}
    >
      {hold ? (
        <PlanHold hold={hold} />
      ) : (
        <div className="arrival-main__steps">
          <div className="arrival-forline">
            {agents.length > 0 && (
              <AvatarStack>
                {agents.slice(0, FACES).map((x) => (
                  <AgentAvatar key={x.id} agentId={x.id} name={x.name} size="xs" />
                ))}
              </AvatarStack>
            )}
            <b>{accountInLine(t, a)}</b>
          </div>
          <AddAccount
            machineId={a.machineId}
            kind={a.kind}
            computer={a.computer || (machines.data?.find((m) => m.id === a.machineId)?.name ?? "")}
            again={a.id}
            email={a.email}
            actionsAt={footAt}
            {...(provider ? { provider } : {})}
            {...(targets ? { fanOut: targets } : {})}
            onSigningIn={setSigningIn}
            onAdded={(_, login) => {
              added.current.add(login ?? a.id);
              if (added.current.size < (targets?.length ?? 1)) return;
              for (const k of [
                keys.aiAccounts(org.id),
                keys.planUsage(org.id),
                keys.agents(org.id),
                keys.agentPages(org.id),
                keys.aiStatus(org.id),
              ])
                void qc.invalidateQueries({ queryKey: k });
              toast.show(t("aiFlow.connected", { name: accountInLine(t, a) }));
              onClose();
              onDone?.(planOfAccount(a));
            }}
          />
        </div>
      )}
    </BandDialog>
  );
}
