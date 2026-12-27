import {
  type AgentProxyTest,
  type AgentProxyView,
  type ComputerDevice,
  proxyOf,
  proxyTestLine,
  useAgentProxies,
  useAgentProxyCheck,
  useAgentProxyMutations,
} from "@agenteschat/client";
import { deviceName } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, Card, CardHeader, Dialog, DialogFooter, Disclosure, Field, Input, SettingNote } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "../org-context";

/**
 * "Proxy para os agentes" (ADR 0262): the workspace's (`machineId` null, Settings › Computers) or one computer's (its
 * page), which wins there. What it is now and where it comes from, the order agents go out in, and, for who may set
 * it, the address (typed once, never shown again: only its scheme, host and port come back), Test (where agents come
 * out), Save and Remove. A saved one is tested as the page opens, and the card says so when it fails. The workspace's
 * also lists which of `computers` have their own.
 */
export function AgentProxyCard({
  machineId,
  canChange,
  computers,
}: {
  machineId: string | null;
  canChange?: boolean;
  computers?: ComputerDevice[];
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const proxies = useAgentProxies(org.id);
  const act = useAgentProxyMutations(org.id);
  const [url, setUrl] = useState("");
  const [test, setTest] = useState<AgentProxyTest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const may = machineId === null ? can(org, "configure") : (canChange ?? false) || can(org, "configure");
  const now = proxyOf(proxies.data, machineId);
  const own = machineId === null ? proxies.data?.workspace : proxies.data?.computers[machineId];
  const check = useAgentProxyCheck(org.id, machineId, may && !test && !act.test.isPending ? own : null);
  const busy = act.set.isPending || act.remove.isPending || act.test.isPending;
  const typed = url.trim();
  const fail = (e: unknown) => setError(errorText(t, e));
  const runTest = () => {
    setError(null);
    setTest(null);
    act.test.mutate({ machineId, ...(typed ? { url: typed } : {}) }, { onSuccess: setTest, onError: fail });
  };
  const save = () => {
    setError(null);
    act.set.mutate(
      { machineId, url: typed },
      {
        onSuccess: () => {
          setUrl("");
          runTest();
        },
        onError: fail,
      },
    );
  };
  const goesOut = (view: AgentProxyView, key: "agentProxy.uses" | "agentProxy.usesWorkspace" = "agentProxy.uses") =>
    `${t(key, { proxy: view.label })}${view.hasAuth ? ` · ${t("agentProxy.withSignIn")}` : ""}`;
  const theirOwn = (computers ?? []).flatMap((device) => {
    const view = proxies.data?.computers[device.id];
    return view
      ? [
          <p key={device.id} className="small">
            <Link
              to="/org/$orgId/settings/devices/$deviceId"
              params={{ orgId: org.id, deviceId: device.id }}
              className="ac-link"
            >
              {deviceName(t, device)}
            </Link>
            <br />
            {goesOut(view)}
          </p>,
        ]
      : [];
  });
  const heading = machineId === null ? "sec-proxy-workspace" : `sec-proxy-${machineId}`;
  const body = (
    <>
      <p className="small">
        {now
          ? goesOut(
              now.view,
              now.from === "computer" || machineId === null ? "agentProxy.uses" : "agentProxy.usesWorkspace",
            )
          : t(machineId === null ? "agentProxy.noneWorkspace" : "agentProxy.none")}
      </p>
      {own && theirOwn}
      <SettingNote icon="info" quiet>
        {t("agentProxy.order")}
      </SettingNote>
      {may && (
        <>
          <Field
            label={t(own ? "agentProxy.replace" : "agentProxy.address")}
            id={`${heading}-url`}
            hint={{ name: t("common.about", { label: t("agentProxy.address") }), text: t("agentProxy.addressHint") }}
            error={error ?? undefined}
          >
            <Input
              id={`${heading}-url`}
              value={url}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("agentProxy.example")}
              disabled={busy}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Button variant="primary" disabled={busy || !typed} loading={act.set.isPending} onClick={save}>
              {t("agentProxy.save")}
            </Button>
            <Button disabled={busy || (!typed && !own)} loading={act.test.isPending} onClick={runTest}>
              {t("agentProxy.test")}
            </Button>
            {own && !typed && (
              <Button variant="ghost" disabled={busy} onClick={() => setRemoving(true)}>
                {t("agentProxy.remove")}
              </Button>
            )}
          </div>
          <Dialog
            open={removing}
            onOpenChange={setRemoving}
            title={t("agentProxy.removeAsk.title")}
            description={t("agentProxy.removeAsk.text")}
            size="sm"
          >
            <DialogFooter>
              <Button onClick={() => setRemoving(false)}>{t("common.cancel")}</Button>
              <Button
                variant="danger"
                loading={act.remove.isPending}
                onClick={() => {
                  setTest(null);
                  setError(null);
                  act.remove.mutate(machineId, { onError: fail, onSettled: () => setRemoving(false) });
                }}
              >
                {t("agentProxy.remove")}
              </Button>
            </DialogFooter>
          </Dialog>
        </>
      )}
      {test && (
        <SettingNote icon={test.ok ? "check" : "alert"} live>
          {proxyTestLine(t, test, i18n.language)}
        </SettingNote>
      )}
      {check.data?.ok === false && !error && (
        <SettingNote icon="alert" live>
          {proxyTestLine(t, check.data, i18n.language)}
        </SettingNote>
      )}
    </>
  );
  if (proxies.isError && !proxies.data)
    return (
      <Card aria-labelledby={heading}>
        <CardHeader id={heading} title={t("agentProxy.title")} />
        <ErrorState error={proxies.error} onRetry={() => void proxies.refetch()} />
      </Card>
    );
  // While none is set at this level it is one closed line: most never set one.
  if (may && !own)
    return (
      <Card aria-label={t("agentProxy.title")}>
        <Disclosure summary={t("agentProxy.title")}>{body}</Disclosure>
        {theirOwn}
      </Card>
    );
  return (
    <Card aria-labelledby={heading}>
      <CardHeader id={heading} title={t("agentProxy.title")} />
      {body}
    </Card>
  );
}
