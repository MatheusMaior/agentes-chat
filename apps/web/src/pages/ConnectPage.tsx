import type { Machine } from "@agenteschat/client";
import { ApiError, useAuthConfig, useConfirmDevice, useDenyDevice, useMachineDevice, useMe } from "@agenteschat/client";
import { workspaceLabel, workspaceNotes } from "@agenteschat/client/lib/deletion";
import { joinLends, lendsInternet, shareInternetHint } from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { computerShape, formatUserCode, locationText } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Alert,
  Button,
  ComputerPortrait,
  FactLine,
  Field,
  FormStack,
  Input,
  Locked,
  Select,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AuthSays, AuthShell, OpenAgentesButton } from "@/components/AuthLayout";
import { useDevices, useUpdateComputer } from "@/components/devices/queries";
import { osOf } from "@/components/machine-bits";

/** A code the server no longer knows: expired, used, denied or never made. */
export const isGoneCode = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 404 || error.status === 410 || /expired|not_found|invalid/.test(error.code));

type Outcome =
  | { kind: "confirmed"; machine: Machine; orgId: string; orgName: string; reconnected: boolean }
  | { kind: "denied" }
  | null;

/**
 * `/conectar?code=` (ADR 0036 §5): a computer made a code; the person,
 * signed in, compares it, picks the organization and the computer's name,
 * and connects it, or says it wasn't them. One question on screen. A
 * computer coming back as the machine it was (`reconnect`, shown only to
 * people who may manage it) asks only "Reconectar o {nome}?": same
 * organization, name and permissions, and its agents use it again.
 */
export function ConnectPage({ code }: { code: string }) {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const auth = useAuthConfig();
  const device = useMachineDevice(code);
  const confirm = useConfirmDevice();
  const deny = useDenyDevice();
  const orgs = (me.data?.organizations ?? []).filter((o) => can(o, "pair_computers"));
  const [orgId, setOrgId] = useState<string | undefined>(undefined);
  const spill = useUpdateComputer(orgId ?? "");
  const [name, setName] = useState("");
  /** "Help when the team's computer is full or away" (`spill.own`): on, as a new computer's is, unless turned off here. */
  const [help, setHelp] = useState(true);
  /**
   * Its internet for the computers that borrow it (ADR 0237): as the server starts it unless changed here. This page
   * confirms Terminal installs (the app confirms its own), and where the server lends one on Linux is a server box,
   * which borrows instead (`joinLends`). Null: left as it starts.
   */
  const [lendSet, setLend] = useState<boolean | null>(null);
  const list = useDevices(orgId ?? "", false, !!orgId).data;
  const lends = lendsInternet(list);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = device.data;
  const lendDefault = joinLends(list, request?.os ?? "");
  const lend = lendSet ?? lendDefault;
  const reconnect =
    request?.reconnect && orgs.some((o) => o.id === request.reconnect?.orgId) ? request.reconnect : null;

  useEffect(() => {
    if (request) setName((n) => n || request.name);
  }, [request]);
  const reconnectOrg = reconnect?.orgId;
  useEffect(() => {
    if (reconnectOrg) setOrgId(reconnectOrg);
  }, [reconnectOrg]);
  useEffect(() => {
    if (!orgId && orgs[0]) setOrgId(orgs[0].id);
  }, [orgId, orgs]);
  // The code lives 10 minutes: the page says so when it runs out.
  useEffect(() => {
    if (!request || outcome) return;
    const left = Date.parse(request.expiresAt) - Date.now();
    if (Number.isNaN(left)) return;
    if (left <= 0) {
      setExpired(true);
      return;
    }
    const timer = setTimeout(() => setExpired(true), Math.min(left, 2_147_000_000));
    return () => clearTimeout(timer);
  }, [request, outcome]);

  const fail = (err: unknown) => {
    if (isGoneCode(err)) setExpired(true);
    else setError(errorText(t, err));
  };
  if (!code) return <Ended title={t("connect.missingTitle")} lead={t("connect.missingText")} />;

  if (outcome?.kind === "confirmed") {
    return (
      <Ended
        happy
        title={outcome.reconnected ? t("connect.reconnectDoneTitle") : t("connect.doneTitle")}
        lead={
          outcome.reconnected
            ? t("connect.reconnectDoneText", { name: outcome.machine.name, org: outcome.orgName })
            : t("connect.doneLine", { name: outcome.machine.name, org: outcome.orgName })
        }
      >
        <Button asChild variant="primary" size="lg" block>
          <Link
            to="/org/$orgId/settings/devices/$deviceId"
            params={{ orgId: outcome.orgId, deviceId: outcome.machine.id }}
          >
            {t("connect.openComputer")}
          </Link>
        </Button>
      </Ended>
    );
  }

  if (outcome?.kind === "denied") return <Ended title={t("connect.deniedTitle")} lead={t("connect.denied")} />;

  if (expired || (device.isError && isGoneCode(device.error)))
    return <Ended title={t("connect.expiredTitle")} lead={t("connect.expired")} />;

  if (device.isError) {
    return (
      <Ended title={errorText(t, device.error)}>
        <Button variant="primary" size="lg" block loading={device.isFetching} onClick={() => void device.refetch()}>
          {t("common.retry")}
        </Button>
      </Ended>
    );
  }

  if (device.isPending || me.isPending || !request) {
    return (
      <AuthShell>
        <div className="auth__form" aria-busy="true">
          <AuthSays title={t("connect.loading")} state="writing" />
        </div>
      </AuthShell>
    );
  }

  // Nowhere to connect it: that is the page, not a line under a form nobody can send.
  if (!reconnect && orgs.length === 0) return <Ended title={t("connect.noOrgsTitle")} lead={t("connect.noOrgsAsk")} />;

  const place = locationText(request.approxLocation);
  const org = orgs.find((o) => o.id === orgId);
  const notes = workspaceNotes(t, i18n.language, me.data?.organizations ?? []);
  const busy = confirm.isPending || deny.isPending;
  return (
    <AuthShell>
      <form
        className="auth__form connect-page"
        onSubmit={(e) => {
          e.preventDefault();
          if (!org || busy) return;
          setError(null);
          const clean = reconnect ? "" : name.trim();
          confirm.mutate(
            { orgId: org.id, userCode: code, ...(clean ? { name: clean } : {}) },
            {
              onSuccess: (machine) => {
                // A new computer's switch, said either way: on, it starts installing the CLIs their agents need
                // there. A reconnected one keeps what its owner chose.
                if (!reconnect)
                  spill.mutate({
                    id: machine.id,
                    spill: { own: help },
                    ...(lends && lend !== lendDefault ? { shareInternet: lend } : {}),
                  });
                setOutcome({
                  kind: "confirmed",
                  machine,
                  orgId: org.id,
                  orgName: org.name,
                  reconnected: !!reconnect && machine.id === reconnect.machineId,
                });
              },
              onError: fail,
            },
          );
        }}
      >
        <AuthSays
          title={reconnect ? t("connect.reconnectTitle", { name: reconnect.name }) : t("connect.title")}
          lead={reconnect ? t("connect.reconnectLead", { org: reconnect.orgName }) : t("connect.lead")}
        >
          <div className="connect-page__computer">
            <ComputerPortrait kind={computerShape(request)} state="online" />
            <b className="machine-row__name">{request.name}</b>
            <FactLine
              facts={[
                {
                  key: "os",
                  icon: "computer",
                  text: `${t(`machines.os.${osOf(request.os)}`)} · ${request.hostname}`,
                },
                ...(place ? [{ key: "place", icon: "pin", text: t("connect.near", { place }) }] : []),
              ]}
            />
          </div>
        </AuthSays>
        <div className="auth__step">
          <div className="auth__code">
            <span className="auth__codeValue" role="img" aria-label={`${t("connect.code")}: ${code}`}>
              {formatUserCode(code)}
            </span>
          </div>
          {/* One runner connection serves one workspace: confirming it in another takes it from the one it is in. */}
          {request.connected && request.connected.orgId !== (reconnect?.orgId ?? orgId) && (
            <Alert tone="neutral" icon="computer">
              {t("connect.movesAway")}
            </Alert>
          )}
          {!reconnect && (
            <FormStack>
              <Locked when={busy}>
                {/* One workspace is no choice: the title already names where it goes. */}
                {orgs.length > 1 && (
                  <Field label={t("connect.org")} id="connect-org">
                    <Select
                      value={orgId}
                      onValueChange={setOrgId}
                      options={orgs.map((o) => ({ value: o.id, label: workspaceLabel(o.name, notes.get(o.id)) }))}
                    />
                  </Field>
                )}
                <Field label={t("machines.name")} id="connect-name">
                  <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
                </Field>
                <SettingRow id="connect-spill" title={t("devices.helpUse")} hint={t("devices.spillOwnHint")}>
                  <Switch checked={help} onCheckedChange={setHelp} />
                </SettingRow>
                {lends && (
                  <SettingRow
                    id="connect-internet"
                    title={t("devices.shareInternet")}
                    hint={shareInternetHint(t, auth.data)}
                  >
                    <Switch checked={lend} onCheckedChange={setLend} />
                  </SettingRow>
                )}
              </Locked>
            </FormStack>
          )}
          {error && <Alert>{error}</Alert>}
          {/* Pairing can be phished from afar: one quiet line before the buttons, as the consent page's. */}
          <p className="connect-page__note small muted">{t("connect.warning")}</p>
          <Button type="submit" variant="primary" size="lg" block loading={confirm.isPending} disabled={busy || !org}>
            {reconnect ? t("connect.reconnectConfirm") : t("connect.confirm")}
          </Button>
          <Button
            variant="link"
            className="auth__quiet"
            loading={deny.isPending}
            disabled={busy}
            onClick={() => {
              setError(null);
              deny.mutate(code, { onSuccess: () => setOutcome({ kind: "denied" }), onError: fail });
            }}
          >
            {t("auth.desktop.confirmNo")}
          </Button>
        </div>
      </form>
    </AuthShell>
  );
}

/** Nothing left to confirm: what happened, and one way on (the app itself, unless the page gives its own). */
function Ended({
  title,
  lead,
  happy,
  children,
}: {
  title: string;
  lead?: string;
  happy?: boolean;
  children?: ReactNode;
}) {
  return (
    <AuthShell>
      <div className="auth__form connect-page">
        <AuthSays title={title} lead={lead} expression={happy ? "happy" : undefined} />
        <div className="auth__step">{children ?? <OpenAgentesButton />}</div>
      </div>
    </AuthShell>
  );
}
