import type { AiComputer, Credential } from "@agenteschat/client";
import { ApiError, useHealth } from "@agenteschat/client";
import { existingAi, lendsOthersPlan, pickable } from "@agenteschat/client/lib/ai-accounts";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import {
  type AiChoice,
  dimmedLine,
  firstDimmed,
  gateDims,
  kindOf,
  type PlanChoice,
  planGateWithoutAgent,
  planOffSystem,
  planTitle,
} from "@agenteschat/client/lib/no-ai";
import { isPlanId } from "@agenteschat/client/lib/plans";
import { keyName, keyThinks, providerGuess } from "@agenteschat/client/lib/providers";
import type { ViewApi, ViewConnectAi } from "@agenteschat/client/lib/surface-view";
import { Button, Card, Locked, SettingNote } from "@agenteschat/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AddAccount } from "@/components/ai/AddAccountFlow";
import { ExistingList, type KeyDraft, KeyPanel } from "@/components/ai/ConnectAiSteps";
import { EndpointForm } from "@/components/ai/EndpointForm";
import { type SignInHost, SignInHostContext } from "@/components/ai/sign-in-host";
import { ConnectChoices } from "@/components/arrival/ConnectChoices";
import { haveId } from "@/components/arrival/ConnectHave";
import { ProviderKeySelect } from "@/components/ProviderKey";
import { useToast } from "@/lib/toast";
import { ConnectedSaid, Said } from "./Said";

/**
 * A `connect_ai` view (ADR 0187 §12): the app's own "Conectar uma IA", on the page's session. What the person already
 * has first (`ExistingList`, used in one tap), then the app's own choices (`ConnectChoices`), each opening its steps in
 * their place: a plan's sign-in (`AddAccount` on the workspace's computer, its code sealed here to the computer's key),
 * or the workspace's API key of any maker or its own endpoint (`KeyPanel`, `EndpointForm`), checked and sealed on our
 * server. A link made for one AI opens on that one, unless the person has some already. Nothing typed enters the chat.
 */
export function ConnectAiView({
  api,
  orgId,
  onError,
}: {
  api: ViewApi;
  /** The workspace the sign-in's code is bound to, in the sealed box's AAD. */
  orgId: string;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const page = useQuery({ queryKey: ["surface-view", "data", "connect-ai"], queryFn: api.connectAi, retry: false });
  const [done, setDone] = useState(false);
  const { error } = page;
  useEffect(() => {
    if (error) onError(error);
  }, [error, onError]);

  const data = page.data;
  if (!data) {
    if (!page.isError) return <Said title={t("surface.view.opening")} busy />;
    return (
      <Said title={t("surface.view.failed.title")}>
        <Button variant="primary" size="lg" block onClick={() => void page.refetch()}>
          {t("common.retry")}
        </Button>
      </Said>
    );
  }
  if (done) return <ConnectedSaid title={t("onboarding.celebrate.aiDoneAny")} data={data} />;
  return <ConnectAiForm api={api} orgId={orgId} data={data} onDone={() => setDone(true)} onError={onError} />;
}

/** Ends the page on what says it ended (`view.gone`, `view.done`); anything else stays on the form. */
const pageEnded = (error: unknown) =>
  error instanceof ApiError && (error.code === "view.gone" || error.code === "view.done");

function ConnectAiForm({
  api,
  orgId,
  data,
  onDone,
  onError,
}: {
  api: ViewApi;
  orgId: string;
  data: ViewConnectAi;
  onDone: () => void;
  onError: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const [draft, setDraft] = useState<KeyDraft>(() => ({
    provider: providerGuess(undefined, data.provider ?? undefined),
    apiKey: "",
  }));
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const save = useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: api.saveKey,
    onSuccess: onDone,
    onError: (error) => {
      if (pageEnded(error)) return onError(error);
      const refusal = keyRefusal(t, error);
      setRefused(refusal);
      if (!refusal) toast.show(errorText(t, error, i18n.language), "error");
    },
  });
  const saveKey = () => {
    if (draft.provider === CUSTOM_PROVIDER || !draft.apiKey.trim()) return;
    setRefused(null);
    save.mutate({ provider: draft.provider, apiKey: draft.apiKey.trim() });
  };
  // What the person already has, as the app lists it for one agent: rows that ask for one more sign-in of an account
  // stay in the app, since the page begins none but new ones.
  const rows = useMemo(
    () =>
      data.have
        ? existingAi(data.have, data.have.keys).filter(
            (r) => r.kind === "key" || (r.act !== "also" && r.act !== "again"),
          )
        : [],
    [data.have],
  );
  const some = pickable(rows).length > 0;
  const [choice, setChoice] = useState<AiChoice | null>(
    some ? null : data.what === "api_key" ? (data.canKey ? "key" : null) : data.what,
  );
  const [haveRefused, setHaveRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const use = useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: api.pickHave,
    onSuccess: onDone,
    onError: (error) => {
      if (pageEnded(error)) return onError(error);
      const refusal = keyRefusal(t, error);
      setHaveRefused(refusal);
      if (!refusal) toast.show(errorText(t, error, i18n.language), "error");
    },
  });
  const pickRow = (id: string) => {
    const r = rows.find((x) => haveId(x) === id);
    if (!r || use.isPending) return;
    setHaveRefused(null);
    use.mutate(
      r.kind === "key"
        ? { credentialId: r.key.id }
        : { account: r.choice.login.id, ...(r.act === "move" ? { move: true } : {}) },
    );
  };
  // The page's one computer, read by the app's own gate: what can sign in there, and what doesn't run on its system.
  const { computer } = data;
  const edition = useHealth().data?.edition ?? null;
  const computers = useMemo(() => (computer ? [{ ...computer, mine: false } as AiComputer] : []), [computer]);
  const gateOf = (c: PlanChoice) => planGateWithoutAgent({ choice: c, edition, setup: null, computers }).gate;
  const host = useMemo<SignInHost>(() => {
    // The page ended (another phone connected, newer opens pushed it out): it says so, not "the sign-in didn't finish".
    const ends = <T,>(call: Promise<T>) =>
      call.catch((error: unknown) => {
        if (pageEnded(error)) onError(error);
        throw error;
      });
    return {
      orgId,
      os: computer?.os ?? null,
      agents: {
        addCredential: (_org, input) => ends(api.saveKey(input)),
        endpointModels: (_org, input) => ends(api.endpointModels(input)),
      },
      machines: {
        beginAccountLogin: (_org, _machine, kind, options) =>
          ends(api.beginSignIn({ kind, ...(options?.provider ? { provider: options.provider } : {}) })),
        cancelAccountLogin: (_org, _machine, login) => ends(api.cancelSignIn(login)),
        sendAccountCode: (_org, _machine, login, box) => ends(api.sendSignInCode(login, box)),
        accountLogin: (_org, _machine, login) => ends(api.signInStatus(login)),
      },
    };
  }, [api, orgId, computer?.os, onError]);

  const plan = choice === "key" ? null : choice;
  const busy = save.isPending || use.isPending;
  const gate = plan ? gateOf(plan) : null;
  const dims = (c: PlanChoice) => gateDims(gateOf(c));
  const [one] = data.agents;
  const dimmed = firstDimmed(rows, gateOf);
  const have = some && (
    <ExistingList
      rows={rows}
      agentName={one ?? ""}
      lead={t("connectAi.have.title")}
      dims={dims}
      onPick={pickRow}
      busy={use.isPending}
      refused={haveRefused}
      why={
        dimmed && (
          <SettingNote icon="alert">
            {dimmedLine(t, dimmed.gate, { edition, kind: dimmed.kind, computer: computer?.name ?? "" })}
          </SettingNote>
        )
      }
      lends={lendsOthersPlan(rows, data.have?.ownerId)}
    />
  );
  // An endpoint none of whose models passed a test is kept and the page stays open: its form again, filled in, to fix.
  const [untested, setUntested] = useState<{ key: Credential; tries: number } | null>(null);
  const endpoint = (
    <>
      {untested && (
        <SettingNote icon="alert" live>
          {t("connectAi.key.untested", { name: keyName(untested.key) })}
        </SettingNote>
      )}
      <EndpointForm
        key={untested?.tries ?? 0}
        orgId={orgId}
        {...(untested ? { from: untested.key } : {})}
        onDone={(saved) =>
          keyThinks(saved) ? onDone() : setUntested((u) => ({ key: saved, tries: (u?.tries ?? 0) + 1 }))
        }
      />
    </>
  );
  const panel = !plan ? (
    <>
      <ProviderKeySelect
        value={draft.provider}
        disabled={save.isPending}
        onChange={(provider) => setDraft((d) => ({ ...d, provider }))}
      />
      <KeyPanel
        draft={draft}
        onDraft={setDraft}
        refused={refused}
        saving={save.isPending}
        onSave={saveKey}
        endpoint={endpoint}
      />
    </>
  ) : (
    // The page's title names the plan: no head repeating it.
    <Card as="section" className="ai-panel ai-panel--plan" aria-label={planTitle(t, plan)}>
      {computer && gate?.state === "ready" ? (
        <AddAccount
          key={plan}
          machineId={computer.machineId}
          kind={kindOf(plan)}
          computer={computer.name}
          {...(isPlanId(plan) ? { provider: plan } : {})}
          fresh
          onAdded={onDone}
        />
      ) : (
        gate?.state !== "loading" && (
          <SettingNote icon="alert">
            {gate && dimmedLine(t, gate, { edition, kind: kindOf(plan), computer: computer?.name ?? "" })}
          </SettingNote>
        )
      )}
    </Card>
  );
  if (!choice)
    return (
      <Said title={t("connectAi.title.any")}>
        <div className="ai-picker">
          {have}
          <Card as="section" aria-label={t("onboarding.keyStep.title")}>
            <Locked when={busy}>
              <ConnectChoices
                mayAddKey={data.canKey}
                dims={dims}
                offSystem={(c) => planOffSystem(t, gateOf(c))}
                onPick={setChoice}
              />
            </Locked>
          </Card>
        </div>
      </Said>
    );
  return (
    <Said title={plan ? planTitle(t, plan) : t("connectAi.key.title")}>
      <SignInHostContext.Provider value={host}>{panel}</SignInHostContext.Provider>
      <Button variant="link" className="auth__quiet" disabled={busy} onClick={() => setChoice(null)}>
        {t("common.back")}
      </Button>
    </Said>
  );
}
