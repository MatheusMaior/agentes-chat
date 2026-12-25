import { type SecretRequest, useSavedForSecret } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { whenAt } from "@agenteschat/client/lib/format";
import {
  openItemStep,
  secretItemLabel,
  secretItemSteps,
  secretItemsOutcome,
} from "@agenteschat/client/lib/secret-items";
import {
  latestSecret,
  secretClosedBy,
  secretLabel,
  secretValueProblem,
  siteHost,
} from "@agenteschat/client/lib/secret-requests";
import { secretAsksAgain, secretEndedAt } from "@agenteschat/client/lib/secret-words";
import { Button, Input } from "@agenteschat/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useDirectory } from "@/hooks/useDirectory";
import { useLive, useLiveStore } from "@/realtime/context";
import { AskAgentButton } from "./ApprovalAsk";
import { SiteIcon } from "./browser/SiteIcon";
import { useOrg } from "./org-context";
import { type RequestAnswer, RequestCard, RequestChoices, useExpired } from "./RequestCard";
import { SecretInput } from "./SecretInput";

/** On a request that ran out of time: a message to the agent, where it asked, to open it again. */
export function AskSecretAgain({ request, title }: { request: SecretRequest; title: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const agent = useDirectory(org.id).agentById.get(request.agentId);
  if (!agent) return null;
  return (
    <AskAgentButton request={request} icon="repeat" body={t("secret.againBody", { handle: agent.handle, title })}>
      {t("approvals.again")}
    </AskAgentButton>
  );
}

/**
 * An agent asks for several logins and keys at once (`request_secret` with `items`): one card that walks the person
 * through them, one a step ("2 of 3"), with Back and Skip. Each value is kept in their Vault as they save it, shared
 * with the agent that asked, which never sees it. What the Vault already shared with the agent isn't asked; what the
 * person keeps there but hasn't shared with it is offered first, as on the card for one. Everyone else sees who was
 * asked.
 */
export function SecretItemsCard({ request, runId = null }: { request: SecretRequest; runId?: string | null }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const live = useLiveStore();
  const current = latestSecret(
    useLive((s) => s.secrets[request.id]),
    request,
  );
  const agent = dir.anyAgent(request.agentId);
  const agentName = agent?.name ?? t("channel.unknownAgent");
  const mine = current.requestedForUserId === me.user.id;
  const person = dir.memberById.get(current.requestedForUserId)?.name ?? t("channel.unknownPerson");
  const expired = useExpired(current.status === "pending" ? current.expiresAt : null);
  const pending = current.status === "pending" && !expired;
  const steps = secretItemSteps(current);
  const [step, setStep] = useState(() => openItemStep(current));
  const index = steps[step] ?? -1;
  const item = current.items?.[index];
  const [value, setValue] = useState("");
  const [username, setUsername] = useState(item?.username ?? "");
  const [error, setError] = useState<string | null>(null);
  const { saved, loading: looking } = useSavedForSecret(org.id, current.id, mine && pending);
  const offers = item && !item.state ? saved.filter((s) => s.index === index) : [];
  const [another, setAnother] = useState(false);
  const typing = offers.length === 0 || another;
  // Each step starts clean: its own username, no value or error of another.
  const goTo = (r: SecretRequest, next: number) => {
    setStep(next);
    setAnother(false);
    setValue("");
    setUsername(r.items?.[secretItemSteps(r)[next] ?? -1]?.username ?? "");
    setError(null);
  };
  useEffect(() => {
    if (!pending) setValue("");
  }, [pending]);

  const failed = async (err: unknown) => {
    if ((err as { status?: number }).status !== 409) return setError(errorText(t, err, i18n.language));
    const fresh = await api.secrets.get(org.id, current.id).catch(() => null);
    const closed = secretClosedBy(err, current, fresh);
    if (closed) return live.secretAnswered(closed);
    if (fresh) live.secretAnswered(fresh);
    setError(t("secret.changed"));
  };
  const answer = useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: (input: { value: string; username?: string } | { skip: true }) => {
      if (!api.secrets.answerItem) throw new Error("This server has no Vault");
      return api.secrets.answerItem(org.id, current.id, index, input);
    },
    onMutate: () => setError(null),
    onSuccess: (res) => {
      live.secretAnswered(res);
      goTo(res, openItemStep(res, step + 1));
    },
    onError: failed,
  });
  const share = useMutation({
    meta: { silent: true },
    mutationFn: (itemId: string) => {
      if (!api.secrets.share) throw new Error("This server has no Vault");
      return api.secrets.share(org.id, current.id, itemId);
    },
    onMutate: () => setError(null),
    onSuccess: (res) => {
      live.secretAnswered(res);
      goTo(res, openItemStep(res, step + 1));
    },
    onError: failed,
  });
  const decline = useMutation({
    meta: { silent: true },
    mutationFn: () => api.secrets.decline(org.id, current.id),
    onMutate: () => setError(null),
    onSuccess: (res) => live.secretAnswered(res),
    onError: failed,
  });
  const busy = answer.isPending || share.isPending || decline.isPending;
  const save = () => {
    if (!item || item.state) return goTo(current, openItemStep(current, step + 1));
    if (!typing || looking) return;
    const problem = secretValueProblem(value);
    if (problem) return setError(t(problem));
    const input = item.kind === "login" ? { value, username: username.trim() } : { value };
    // Sent (or refused): the typed value leaves the mutation at once.
    answer.mutate(input, { onSettled: () => answer.reset() });
  };

  const label = secretLabel(t, current, agentName);
  const ended = secretEndedAt(current);
  const how: RequestAnswer | undefined = pending
    ? undefined
    : {
        done: current.status === "delivered",
        refused: current.status === "declined",
        text: secretItemsOutcome(t, current, mine, person, agentName),
        time: ended ? whenAt(t, i18n.language, ended) : undefined,
        action: secretAsksAgain(current, mine) ? <AskSecretAgain request={current} title={label} /> : undefined,
      };
  const host = item?.kind === "login" && item.site ? siteHost(item.site) : null;
  const itemLabel = item ? secretItemLabel(item) : label;
  const answered = current.items?.some((i) => i.state === "saved" || i.state === "skipped");
  return (
    <RequestCard
      id={current.id}
      kind="secret"
      agent={agent}
      runId={runId}
      label={t("secret.group", { agent: agentName })}
      mine={mine}
      waitingFor={t("ask.waitingFor", { name: person })}
      answer={how}
      lead={pending ? current.purpose : undefined}
      // While it is asked, the step's item and where it stands ("2 of 3 · site"); closed, what it asked for.
      heading={
        pending && item
          ? {
              mark: host ? <SiteIcon host={host} /> : undefined,
              title: itemLabel,
              where: [t("secret.items.step", { n: step + 1, total: steps.length }), host].filter(Boolean).join(" · "),
            }
          : { title: label }
      }
      body={
        mine && pending && item ? (
          <>
            <p className="rq__note">
              {item.purpose}
              {item.help && (
                <>
                  {" "}
                  <a className="ac-link" href={item.help} target="_blank" rel="noopener noreferrer">
                    {t("secret.items.help", { host: siteHost(item.help) })}
                  </a>
                </>
              )}
            </p>
            {offers.length > 0 && (
              <>
                <p className="rq__note">{t("vault.card.already", { agent: agentName })}</p>
                <RequestChoices
                  choices={offers.map((s) => ({
                    id: s.id,
                    label: s.username || s.title,
                    description: s.username && s.title !== host ? s.title : undefined,
                    busy: share.isPending && share.variables === s.id,
                  }))}
                  onPick={(i) => offers[i] && share.mutate(offers[i].id)}
                  disabled={busy}
                  other={another ? undefined : { label: t("vault.card.another"), onClick: () => setAnother(true) }}
                />
              </>
            )}
            {item.state ? (
              <p className="rq__note">{t(item.state === "saved" ? "secret.items.saved" : "secret.items.skipped")}</p>
            ) : (
              typing && (
                <div className="rq__field">
                  {item.kind === "login" && (
                    <Input
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={username}
                      maxLength={200}
                      placeholder={t("vault.field.usernamePlaceholder")}
                      aria-label={t("vault.field.usernamePlaceholder")}
                      onChange={(e) => setUsername(e.target.value)}
                      data-1p-ignore
                    />
                  )}
                  <SecretInput
                    value={value}
                    placeholder={t(item.kind === "login" ? "vault.field.password" : "secret.items.keyPlaceholder")}
                    aria-label={itemLabel}
                    invalid={Boolean(error)}
                    onValue={setValue}
                    data-1p-ignore
                  />
                </div>
              )
            )}
            {error && (
              <p className="rq__error" role="alert">
                {error}
              </p>
            )}
            <p className="rq__note">{t("secret.items.where", { agent: agentName })}</p>
          </>
        ) : undefined
      }
      actions={
        mine && pending && item ? (
          <>
            {(item.state || typing) && (
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={answer.isPending}
                disabled={decline.isPending || share.isPending || looking}
              >
                {t(item.state ? "secret.items.next" : "secret.items.save")}
              </Button>
            )}
            {!item.state && (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => answer.mutate({ skip: true }, { onSettled: () => answer.reset() })}
              >
                {t("secret.items.skip")}
              </Button>
            )}
            {step > 0 && (
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => goTo(current, step - 1)}>
                {t("secret.items.back")}
              </Button>
            )}
          </>
        ) : undefined
      }
      end={
        mine && pending ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={decline.isPending}
            disabled={busy}
            onClick={() => decline.mutate()}
          >
            {t(answered ? "secret.items.stop" : "secret.decline")}
          </Button>
        ) : undefined
      }
      what={label}
      onSubmit={mine && pending ? save : undefined}
      locked={busy}
    />
  );
}
