import type { ComputerDevice, DeviceAudience, DevicesList, Member, OrgRole, PhoneDevice } from "@agenteschat/client";
import {
  audienceWords,
  iosOf,
  iphoneOverWifi,
  powerChoice,
  reasonText,
  sameAudience,
  statusDetail,
  statusLook,
  statusPill,
} from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Avatar,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Disclosure,
  Icon,
  type IconName,
  MenuItem,
  MoreMenu,
  PixelSpinner,
  SearchField,
  Section,
  Select,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useStore } from "../../app";
import { androidStepsUrl, deviceServer, isSignedOut, siteApi, thisComputer } from "../../control/devices";
import { type LocalServerStatus, serverPlace } from "../../control/local-server";
import { type PairTarget, pairWithSession, targetKey } from "../../control/pair";
import { homeServer, serverName } from "../../control/server";
import { type Home, orgName } from "../../control/store";
import { visibleInterval } from "../../control/visible-interval";
import { agentOf, useLocalServer, usePending, useWifiIphones } from "../../hooks";
import type { Host } from "../../host/types";
import { AgentFace, OrgTile } from "../../ui/bits";
import { hintFor, SettingsSummary } from "../../ui/settings";
import { useFailed, useToast } from "../../ui/Toast";
import { InternetRow } from "../../windows/InternetRow";

/**
 * How often the devices are asked while Settings shows (the runner's own phone changes ask at once): each ask is a
 * request to each home's server, with the window's session.
 */
const POLL_MS = 30_000;

/** The iPhone setup, the app layer's sheet. */
export function openIphoneSetup(host: Host) {
  void host.showLayer({ screen: "iphone" }).catch(() => {});
}

interface Target {
  homeId: string;
  server: string | null;
  orgId: string | null;
}
type Answer = { list?: DevicesList; error?: unknown };

/** Each home's devices on its server, asked together, again every `POLL_MS` and right after its phones changed. */
function useDevices(homes: readonly Home[]) {
  const host = useHost();
  const local = useLocalServer();
  const targets: Target[] = homes.map((h) => ({
    homeId: h.homeId,
    server: deviceServer(h, local),
    orgId: h.status?.org?.id ?? null,
  }));
  const key = JSON.stringify(targets);
  const phones = JSON.stringify(homes.map((h) => h.status?.phones ?? []));
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const load = useCallback(async () => {
    const asked = JSON.parse(key) as Target[];
    const got = await Promise.all(
      asked.map(async (a): Promise<[string, Answer]> => {
        if (!a.server || !a.orgId) return [a.homeId, {}];
        try {
          return [a.homeId, { list: await siteApi(host, a.server).devices.list(a.orgId) }];
        } catch (error) {
          return [a.homeId, { error }];
        }
      }),
    );
    setAnswers(Object.fromEntries(got));
  }, [host, key]);
  useEffect(() => {
    void load();
    return visibleInterval(load, POLL_MS);
  }, [load]);
  // The runner saw a phone come, go or change state: its server heard it at the same moment (skip initial mount duplicate).
  const prevPhones = useRef(phones);
  useEffect(() => {
    if (prevPhones.current === phones) return;
    prevPhones.current = phones;
    const timer = setTimeout(() => void load(), 800);
    return () => clearTimeout(timer);
  }, [phones, load]);
  return { answers, load, targets };
}

const AUDIENCE_ICON: Record<DeviceAudience["mode"], IconName> = {
  owner: "audienceOwner",
  everyone: "audienceEveryone",
  people: "audiencePeople",
};

/** Show a connection state only when the workspace is not online. */
function connectionWords(t: (key: string) => string, home: Home): { text: string; tone: "muted" | "warn" } | null {
  const s = home.status;
  if (!home.running || !s) return { text: t("desktop.status.starting"), tone: "muted" };
  if (s.paused.paused) return { text: t("desktop.status.paused"), tone: "muted" };
  switch (s.connection) {
    case "online":
      return null;
    case "connecting":
      return { text: t("desktop.status.connecting"), tone: "muted" };
    case "refused":
      return { text: t("desktop.status.refused"), tone: "warn" };
    case "outdated":
      return { text: t("desktop.status.outdated"), tone: "warn" };
    default:
      return { text: t("desktop.status.offline"), tone: "warn" };
  }
}

/** Stable targets for search, including identically named workspaces on different servers. */
export const workspaceAccessId = (workspace: Home | PairTarget) =>
  "homeId" in workspace ? `mac-agents-${workspace.homeId}` : `mac-allow-${encodeURIComponent(targetKey(workspace))}`;

/** Show the same server in the list and its search results, including the local server's friendly name. */
export function workspacePlace(t: (key: string) => string, local: LocalServerStatus, server: string | null) {
  const where = serverPlace(local, server);
  if (where === "here") return t("desktop.prefs.thisMac.placeHere");
  if (where === "cloud") return t("desktop.prefs.thisMac.placeCloud");
  return server ? serverName(server) : "";
}

/**
 * Workspace access in the Overview. Paired workspaces come first. Each one pauses and
 * resumes with its switch, and its ⋯ opens it, says who can use this computer there (a dialog) and disconnects it; one
 * this computer doesn't work for yet shows Allow, which pairs it after the system's dialog (filled on the first one
 * when `primary`). Show offers right away for a new computer, otherwise behind their own disclosure.
 */
export function WhoUses({
  homes,
  offers,
  primary = false,
}: {
  homes: Home[];
  offers: PairTarget[];
  primary?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const store = useStore();
  const toast = useToast();
  const local = useLocalServer();
  const { answers, load, targets } = useDevices(homes);
  const [pending, run] = usePending<string>();
  const [who, setWho] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<Home | null>(null);
  const [busy, setBusy] = useState(false);
  const user = homes.find((h) => h.status?.user)?.status?.user;

  const setAgents = (home: Home, on: boolean) =>
    run(home.homeId, async () => {
      try {
        await store.request(home.homeId, on ? { type: "resume" } : { type: "pause", until: null });
      } catch {
        toast(t("desktop.common.error"), "alert");
      }
    });
  const pair = (target: PairTarget) =>
    run(targetKey(target), async () => {
      try {
        if (!(await host.askToPair(target.server, target.name))) return;
        await pairWithSession(host, store, target);
        // Its agents work while the app runs.
        await host.setAutostart(true).catch(() => {});
        toast(t("desktop.pair.done", { org: target.name }));
      } catch (err) {
        toast(errorText(t, err, i18n.language), "alert");
      }
    });
  const leave = async () => {
    if (!leaving) return;
    const org = orgName(leaving);
    setBusy(true);
    try {
      await store.request(leaving.homeId, { type: "unpair" }).catch(() => {});
      await store.removeHome(leaving.homeId);
      toast(t("desktop.prefs.general.left", { org }));
      setLeaving(null);
    } catch {
      toast(t("desktop.common.error"), "alert");
    } finally {
      setBusy(false);
    }
  };
  const whoHome = homes.find((h) => h.homeId === who);
  const whoTarget = whoHome ? targets[homes.indexOf(whoHome)] : undefined;
  const whoComputer = whoHome ? thisComputer(answers[whoHome.homeId]?.list, whoHome) : null;

  const available = offers.map((o, i) => {
    const key = targetKey(o);
    return (
      <SettingRow
        key={key}
        fit
        lead={<OrgTile logo={o.logo} size="md" />}
        title={o.name}
        status={workspacePlace(t, local, o.server)}
      >
        <Button
          id={workspaceAccessId(o)}
          size="sm"
          aria-label={`${t("desktop.pair.allow")} ${o.name}`}
          variant={primary && i === 0 ? "primary" : "default"}
          loading={pending === key}
          disabled={pending !== null && pending !== key}
          onClick={() => void pair(o)}
        >
          {t("desktop.pair.allow")}
        </Button>
      </SettingRow>
    );
  });

  return (
    <>
      <Section>
        {homes.map((h, i) => {
          const org = orgName(h);
          const id = workspaceAccessId(h);
          const agents = h.status?.agents ?? [];
          const server = homeServer(h);
          const orgId = h.status?.org?.id;
          const here = serverPlace(local, server) === "here";
          const state = connectionWords(t, h);
          return (
            <SettingRow
              key={h.homeId}
              lead={<OrgTile logo={h.logo} size="md" />}
              htmlFor={id}
              title={org}
              status={
                <>
                  <span>
                    {[
                      workspacePlace(t, local, server),
                      agents.length || state ? null : t("desktop.prefs.general.noAgents"),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    {state && (
                      <span className={state.tone === "warn" ? "dk-state-waiting" : undefined}>
                        {" · "}
                        {state.text}
                      </span>
                    )}
                  </span>
                  {/* After the words: a face's hat reaches up past its tile, into the title's line, not its tile. */}
                  {/* How many can use it, on the faces' hover. */}
                  {agents.length > 0 && (
                    <span className="dk-avs" title={t("desktop.prefs.general.agents", { count: agents.length })}>
                      {agents.slice(0, 5).map((a) => (
                        <AgentFace key={a.id} agent={a} size="xs" />
                      ))}
                    </span>
                  )}
                </>
              }
            >
              <Switch
                id={id}
                checked={h.status?.paused?.paused !== true}
                disabled={pending !== null}
                onCheckedChange={(on) => void setAgents(h, on)}
              />
              <MoreMenu label={t("desktop.prefs.thisMac.more", { org })}>
                {server && orgId && (
                  <MenuItem
                    icon="external"
                    onSelect={() => void host.openExternal(`${server}/org/${encodeURIComponent(orgId)}`).catch(failed)}
                  >
                    {t("desktop.common.open")}
                  </MenuItem>
                )}
                {targets[i]?.server && targets[i]?.orgId && (
                  <MenuItem icon="audienceEveryone" onSelect={() => setWho(h.homeId)}>
                    {t("desktop.prefs.thisMac.who")}
                  </MenuItem>
                )}
                {/* The server here's own organizations work here by its rule (its computer, ADR 0060). */}
                {!here && (
                  <MenuItem icon="arrowRight" danger onSelect={() => setLeaving(h)}>
                    {t("desktop.prefs.general.leave")}
                  </MenuItem>
                )}
              </MoreMenu>
            </SettingRow>
          );
        })}
        {offers.length > 0 &&
          (homes.length ? (
            <Disclosure
              summary={
                <SettingsSummary
                  icon="lock"
                  label={t("desktop.settings.overview.withoutAccess")}
                  count={offers.length}
                />
              }
            >
              {available}
            </Disclosure>
          ) : (
            available
          ))}
      </Section>

      {whoHome && whoTarget?.server && whoTarget.orgId && (
        <Dialog
          open
          onOpenChange={(open) => !open && setWho(null)}
          title={t("desktop.prefs.thisMac.pickTitle")}
          size="sm"
        >
          <DialogBody>
            <Section>
              <WhoRow
                home={whoHome}
                server={whoTarget.server}
                orgId={whoTarget.orgId}
                computer={thisComputer(answers[whoHome.homeId]?.list, whoHome)}
                error={answers[whoHome.homeId]?.error}
                user={user}
                onChanged={load}
              />
              {whoComputer && (
                <InternetRow
                  server={whoTarget.server}
                  orgId={whoTarget.orgId}
                  computer={whoComputer}
                  onChanged={load}
                />
              )}
            </Section>
          </DialogBody>
        </Dialog>
      )}

      <Dialog
        open={!!leaving}
        onOpenChange={(open) => !open && !busy && setLeaving(null)}
        title={t("desktop.prefs.general.leaveTitle", { org: leaving ? orgName(leaving) : "" })}
        description={t("desktop.prefs.general.leaveBody", { org: leaving ? orgName(leaving) : "" })}
        size="sm"
      >
        <DialogFooter bar>
          <Button onClick={() => setLeaving(null)} disabled={busy}>
            {t("desktop.common.cancel")}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => void leave()}>
            {t("desktop.prefs.general.leaveConfirm")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/**
 * Folders and tools › the phones plugged into this computer, from every workspace's list on its server: each with its
 * state and one way out (Stop, Start, Show me how), the iPhones on this Mac's Wi-Fi, and the steps to add one.
 */
export function Phones({ homes }: { homes: Home[] }) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const { answers, load, targets } = useDevices(homes);
  const multi = homes.length > 1;
  const phoneHomes = homes.flatMap((h, i) => {
    const target = targets[i];
    const computer = thisComputer(answers[h.homeId]?.list, h);
    return target?.server && target.orgId && computer && !answers[h.homeId]?.error
      ? [{ home: h, server: target.server, orgId: target.orgId, computer }]
      : [];
  });
  // One line for the phones, with the first workspace's Android steps: the phone plugs into this computer either way.
  const stepsAt = phoneHomes[0];
  const phonesShown = targets.some((target) => target.server && target.orgId);
  if (!phonesShown) return null;
  return (
    <div className="dk-group" data-focus="phone">
      <Section title={t("desktop.prefs.thisMac.phones")}>
        {homes.map((h, i) => {
          const { server, orgId } = targets[i] ?? {};
          const error = answers[h.homeId]?.error;
          return server && orgId && error ? (
            <ServerErrorRow
              key={h.homeId}
              lead={<OrgTile logo={h.logo} size="md" />}
              title={orgName(h)}
              server={server}
              orgId={orgId}
              error={error}
              signIn={t("desktop.prefs.thisMac.phonesSignedOut", { server: serverName(server) })}
              onRetry={load}
            />
          ) : null;
        })}
        {phoneHomes.flatMap(({ home, server, orgId, computer }) =>
          computer.phones.map((p) => (
            <PhoneRow
              key={`${home.homeId} ${p.id}`}
              phone={p}
              computer={computer}
              home={home}
              server={server}
              orgId={orgId}
              org={multi ? orgName(home) : undefined}
              onChanged={load}
            />
          )),
        )}
        {host.platform === "mac" &&
          phoneHomes.map(({ home, server, orgId, computer }) => (
            <WifiIphones
              key={home.homeId}
              computer={computer}
              server={server}
              orgId={orgId}
              org={multi ? orgName(home) : undefined}
              onChanged={load}
            />
          ))}
        <p className="dk-help">
          {t("desktop.prefs.thisMac.plug")}{" "}
          {stepsAt && (
            <button
              type="button"
              className="ac-link dk-link"
              onClick={() =>
                void host
                  .openExternal(androidStepsUrl(stepsAt.server, stepsAt.orgId, stepsAt.computer.id))
                  .catch(failed)
              }
            >
              {t("desktop.prefs.thisMac.androidSteps")}
            </button>
          )}
          {host.platform === "mac" && (
            <>
              {stepsAt && " · "}
              <button type="button" className="ac-link dk-link" onClick={() => openIphoneSetup(host)}>
                {t("desktop.prefs.thisMac.iphoneSteps")}
              </button>
            </>
          )}
        </p>
      </Section>
    </div>
  );
}

/** A workspace whose server didn't answer, or where the person isn't signed in: what happened and its one way out. */
function ServerErrorRow({
  lead,
  title,
  server,
  orgId,
  error,
  signIn,
  onRetry,
}: {
  lead: ReactNode;
  title: string;
  server: string;
  orgId: string;
  error: unknown;
  /** What signing in there would show. */
  signIn: string;
  onRetry: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const [pending, run] = usePending<"retry">();
  const signedOut = isSignedOut(error);
  return (
    <SettingRow
      lead={lead}
      title={title}
      status={signedOut ? signIn : t("desktop.prefs.thisMac.unreachable", { server: serverName(server) })}
    >
      {signedOut ? (
        <Button
          size="sm"
          onClick={() => void host.openExternal(`${server}/org/${encodeURIComponent(orgId)}`).catch(failed)}
        >
          {t("desktop.common.open")}
        </Button>
      ) : (
        <Button size="sm" icon="refresh" loading={pending !== null} onClick={() => void run("retry", onRetry)}>
          {t("desktop.common.retry")}
        </Button>
      )}
    </SettingRow>
  );
}

/** Who in `home` may point their agents at this computer, the web's three choices; people and roles in a dialog. */
function WhoRow({
  home,
  server,
  orgId,
  computer,
  error,
  user,
  onChanged,
}: {
  home: Home;
  server: string;
  orgId: string;
  computer: ComputerDevice | null;
  error: unknown;
  user: string | undefined;
  onChanged: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const org = orgName(home);
  const title = org;
  const lead = <OrgTile logo={home.logo} size="lg" />;
  const id = `who-${home.homeId}`;

  if (error) {
    return (
      <ServerErrorRow
        lead={lead}
        title={title}
        server={server}
        orgId={orgId}
        error={error}
        signIn={t("desktop.prefs.thisMac.signedOut", { server: serverName(server) })}
        onRetry={onChanged}
      />
    );
  }
  if (!computer) {
    return (
      <SettingRow lead={lead} title={title}>
        <PixelSpinner size={16} />
      </SettingRow>
    );
  }

  const audience = computer.audience;
  const save = async (next: DeviceAudience) => {
    if (sameAudience(next, audience)) return true;
    setSaving(true);
    try {
      await siteApi(host, server).devices.updateComputer(orgId, computer.id, { audience: next });
      await onChanged();
      toast(t("desktop.prefs.thisMac.saved"));
      return true;
    } catch (err) {
      toast(errorText(t, err, i18n.language), "alert");
      return false;
    } finally {
      setSaving(false);
    }
  };
  // Someone else's agents on a computer where every agent is this OS user: what they can reach, said once.
  const wider = audience.mode !== "owner" && !computer.systemMode && user;

  return (
    <>
      <SettingRow
        lead={lead}
        htmlFor={id}
        title={title}
        hint={hintFor(
          t,
          title,
          wider ? t("desktop.prefs.thisMac.wider", { user }) : t("desktop.prefs.thisMac.whoDesc"),
        )}
        status={
          audience.mode === "people" ? (
            <>
              {audienceWords(t, { audience, ownerName: null }).text}
              {computer.mayManage && (
                <>
                  {" · "}
                  <button type="button" className="ac-link dk-link" onClick={() => setPicking(true)}>
                    {t("desktop.prefs.thisMac.edit")}
                  </button>
                </>
              )}
            </>
          ) : undefined
        }
      >
        <Select
          id={id}
          size="sm"
          align="end"
          value={audience.mode}
          disabled={!computer.mayManage || saving}
          onValueChange={(mode) => {
            if (mode === "people") setPicking(true);
            else void save({ mode, userIds: [], roleIds: [] });
          }}
          options={(["owner", "everyone", "people"] as const).map((mode) => ({
            value: mode,
            label:
              mode === "everyone" ? t("desktop.prefs.thisMac.everyone", { org }) : t(`desktop.prefs.thisMac.${mode}`),
            leading: <Icon name={AUDIENCE_ICON[mode]} size={16} />,
          }))}
        />
      </SettingRow>
      {picking && (
        <PeoplePicker
          server={server}
          orgId={orgId}
          ownerUserId={computer.ownerUserId}
          value={audience.mode === "people" ? audience : { mode: "people", userIds: [], roleIds: [] }}
          saving={saving}
          onCancel={() => setPicking(false)}
          onSave={async (next) => {
            if (await save(next)) setPicking(false);
          }}
        />
      )}
    </>
  );
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** "Specific people or roles": the workspace's people (the owner always can) and roles, ticked. */
export function PeoplePicker({
  server,
  orgId,
  ownerUserId,
  value,
  saving,
  onCancel,
  onSave,
}: {
  server: string;
  orgId: string;
  ownerUserId: string | null;
  value: DeviceAudience;
  saving: boolean;
  onCancel: () => void;
  onSave: (next: DeviceAudience) => void;
}) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const [people, setPeople] = useState<Member[] | null>(null);
  const [roles, setRoles] = useState<OrgRole[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [userIds, setUserIds] = useState(() => new Set(value.userIds));
  const [roleIds, setRoleIds] = useState(() => new Set(value.roleIds));
  const api = useMemo(() => siteApi(host, server), [host, server]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is Try again
  useEffect(() => {
    let live = true;
    setFailed(null);
    Promise.all([api.orgs.members(orgId), api.roles.list(orgId)])
      .then(([members, list]) => {
        if (!live) return;
        setPeople(members.filter((m) => m.userId !== ownerUserId));
        setRoles(list.roles.filter((r) => r.kind === "custom"));
      })
      .catch((err) => live && setFailed(errorText(t, err, i18n.language)));
    return () => {
      live = false;
    };
  }, [api, orgId, ownerUserId, t, i18n.language, attempt]);
  const q = fold(query.trim());
  const shown = (people ?? []).filter((m) => !q || fold(m.name).includes(q) || fold(m.email).includes(q));
  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !saving && onCancel()}
      title={t("desktop.prefs.thisMac.pickTitle")}
      description={t("desktop.prefs.thisMac.ownerAlways")}
      size="sm"
    >
      <DialogBody className="dk-pick">
        {failed ? (
          <p className="dk-honest" role="alert">
            {failed}{" "}
            <button type="button" className="ac-link dk-link" onClick={() => setAttempt((n) => n + 1)}>
              {t("desktop.common.retry")}
            </button>
          </p>
        ) : !people ? (
          <PixelSpinner size={16} />
        ) : (
          <>
            <SearchField
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onClear={() => setQuery("")}
              clearLabel={t("filters.clearSearch")}
              placeholder={t("desktop.prefs.thisMac.search")}
              aria-label={t("desktop.prefs.thisMac.search")}
            />
            <h4 className="dk-ctitle">{t("audience.people")}</h4>
            <div className="dk-pick__list">
              {shown.length === 0 && <p className="dk-help">{t("common.noMatch", { q: query.trim() })}</p>}
              {shown.map((m) => (
                <div key={m.userId} className="dk-pick__row ac-iconline">
                  <Checkbox
                    id={`pick-person-${m.userId}`}
                    checked={userIds.has(m.userId)}
                    onCheckedChange={(on) => setUserIds((s) => toggle(s, m.userId, on))}
                  />
                  <label htmlFor={`pick-person-${m.userId}`} className="ac-iconline">
                    <Avatar kind="person" size="xs" name={m.name} imageUrl={m.avatarUrl ?? m.image} />
                    <span>{m.name}</span>
                  </label>
                </div>
              ))}
            </div>
            {roles.length > 0 && (
              <>
                <h4 className="dk-ctitle">{t("audience.roles")}</h4>
                <div className="dk-pick__list">
                  {roles.map((r) => (
                    <div key={r.id} className="dk-pick__row ac-iconline">
                      <Checkbox
                        id={`pick-role-${r.id}`}
                        checked={roleIds.has(r.id)}
                        onCheckedChange={(on) => setRoleIds((s) => toggle(s, r.id, on))}
                      />
                      <label htmlFor={`pick-role-${r.id}`}>{r.name}</label>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </DialogBody>
      <DialogFooter bar>
        <Button onClick={onCancel} disabled={saving}>
          {t("desktop.common.cancel")}
        </Button>
        <Button
          variant="primary"
          loading={saving}
          disabled={!people}
          onClick={() => onSave({ mode: "people", userIds: [...userIds], roleIds: [...roleIds] })}
        >
          {t("desktop.prefs.thisMac.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** On a Mac, the iPhones on its Wi-Fi that trust it, each with Use over Wi-Fi (for who may manage it). */
function WifiIphones({
  computer,
  server,
  orgId,
  org,
  onChanged,
}: {
  computer: ComputerDevice;
  server: string;
  orgId: string;
  org?: string;
  onChanged: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const near = useWifiIphones({ server, orgId, machineId: computer.id }, computer.mayManage);
  const pickIt = async (serial: string) => {
    try {
      await near.pick(serial);
      await onChanged();
    } catch (err) {
      toast(errorText(t, err, i18n.language), "alert");
    }
  };
  return near.available.map((p) => (
    <SettingRow
      key={p.serial}
      title={t("devices.iphone.wifi.also", { name: p.name ?? p.model })}
      status={org}
      hint={hintFor(t, t("devices.iphone.wifi.use"), t("devices.iphone.wifi.hint"))}
    >
      <Button
        size="sm"
        loading={near.using === p.serial}
        disabled={near.using !== null}
        onClick={() => void pickIt(p.serial)}
      >
        {t("devices.iphone.wifi.use")}
      </Button>
    </SettingRow>
  ));
}

/** One phone on this computer: its state, who can use it, and its one way out (Stop, Show me how). */
function PhoneRow({
  phone,
  computer,
  home,
  server,
  orgId,
  org,
  onChanged,
}: {
  phone: PhoneDevice;
  computer: ComputerDevice;
  home: Home;
  server: string;
  orgId: string;
  /** With more than one workspace here: whose list the phone is in. */
  org?: string;
  onChanged: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const toast = useToast();
  const [stopping, setStopping] = useState(false);
  const s = phone.status;
  const look = statusLook(s);
  const holder = s.kind === "in_use" && s.agentId ? agentOf(home, { id: s.agentId, name: s.agentName ?? "" }) : null;
  const who =
    phone.audience === null
      ? audienceWords(t, { audience: null, ownerName: null, short: true }).text
      : t("desktop.prefs.thisMac.phoneWho", {
          who:
            phone.audience.mode === "owner"
              ? t("desktop.prefs.thisMac.owner")
              : audienceWords(t, { audience: phone.audience, ownerName: null }).text,
        });
  const line =
    s.kind === "needs_you"
      ? reasonText(t, s.reason)
      : [org, statusDetail(t, i18n.language, s, { host: computer.name, ios: iosOf(phone) }), who]
          .filter(Boolean)
          .join(" · ");
  const icon: IconName | undefined =
    look === "ready"
      ? "check"
      : look === "needs"
        ? "alert"
        : look === "offline"
          ? "dash"
          : look === "paused"
            ? "pause"
            : undefined;
  const lead = holder ? (
    <AgentFace agent={holder} size="xs" />
  ) : look === "preparing" || look === "busy" ? (
    <PixelSpinner size={14} />
  ) : undefined;
  const howTo = phone.platform === "ios" ? look === "needs" || look === "preparing" : look === "needs";

  // An iPhone over Wi-Fi is let go here, and comes back only if picked again.
  const letGo = async () => {
    setStopping(true);
    try {
      await siteApi(host, server).devices.forgetPhone(orgId, phone.id);
      toast(t("devices.iphone.wifi.stopped", { name: phone.name }));
      await onChanged();
    } catch (err) {
      toast(errorText(t, err, i18n.language), "alert");
    } finally {
      setStopping(false);
    }
  };

  const powers = powerChoice(phone);
  const power = async (on: boolean) => {
    setStopping(true);
    try {
      await siteApi(host, server).devices.powerPhone(orgId, phone.id, on);
      toast(t(on ? "devices.power.starting" : "devices.power.stopped", { name: phone.name }));
      await onChanged();
    } catch (err) {
      toast(errorText(t, err, i18n.language), "alert");
    } finally {
      setStopping(false);
    }
  };

  const stop = async () => {
    setStopping(true);
    try {
      await siteApi(host, server).devices.stopPhone(orgId, phone.id);
      toast(t("devices.stopped", { name: phone.name }));
      await onChanged();
    } catch (err) {
      toast(errorText(t, err, i18n.language), "alert");
    } finally {
      setStopping(false);
    }
  };

  return (
    <SettingRow
      title={phone.name}
      hint={
        phone.platform === "android"
          ? hintFor(t, t("devices.who.title"), t("devices.who.phoneHint", { host: computer.name }))
          : undefined
      }
      status={
        <>
          {/* Its state in words first. */}
          <span className="dk-sx__state" data-tone={look === "needs" ? "warn" : undefined}>
            {lead ?? (icon && <Icon name={icon} size={14} />)}
            {statusPill(t, s)}
          </span>
          {line && <> · {line}</>}
        </>
      }
    >
      {s.kind === "in_use" ? (
        <Button size="sm" icon="stop" loading={stopping} onClick={() => void stop()}>
          {t("devices.stop")}
        </Button>
      ) : powers ? (
        <Button
          size="sm"
          icon={powers === "start" ? "play" : "power"}
          loading={stopping}
          onClick={() => void power(powers === "start")}
        >
          {t(powers === "start" ? "devices.power.start" : "devices.power.stop")}
        </Button>
      ) : howTo ? (
        <Button
          size="sm"
          onClick={() =>
            phone.platform === "ios"
              ? openIphoneSetup(host)
              : void host.openExternal(androidStepsUrl(server, orgId, computer.id)).catch(failed)
          }
        >
          {t("devices.showMe")}
        </Button>
      ) : iphoneOverWifi(phone) && computer.mayManage ? (
        <Button size="sm" loading={stopping} onClick={() => void letGo()}>
          {t("devices.iphone.wifi.stop")}
        </Button>
      ) : undefined}
    </SettingRow>
  );
}
