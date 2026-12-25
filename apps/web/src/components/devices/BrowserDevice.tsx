import type { BrowserPairing, ComputerDevice, DevicesList, PersonalBrowser } from "@agenteschat/client";
import {
  BROWSER_EXTENSION_STORE_URL,
  EXTENSION_OPENS,
  EXTENSION_PAIRING,
} from "@agenteschat/client/lib/browser-extension";
import {
  browserAccess,
  browserHostChoices,
  browserLine,
  browserName,
  browserPairingText,
  browserStatus,
  deviceName,
  LINK_POLL_MS,
} from "@agenteschat/client/lib/devices";
import { errorText } from "@agenteschat/client/lib/errors";
import { isHandheld } from "@agenteschat/client/lib/machines";
import { can } from "@agenteschat/client/lib/permissions";
import { plainHttpServer } from "@agenteschat/client/lib/server";
import {
  Button,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  GroupHeading,
  Icon,
  Input,
  Locked,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  Select,
  SettingRow,
  SettingRows,
  Stack,
  Switch,
  useNow,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { HelpLink } from "@/components/HelpLink";
import { ErrorState, LoadingList } from "@/components/Loading";
import { CommandBlock } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { connectBrowserLink, useExtension, useExtensionOffer } from "@/lib/browser-extension";
import { inDesktopApp, takesSignedInLink } from "@/lib/desktop";
import { isLoopbackOrigin, ownOrigins } from "@/lib/public-origin";
import { useToast } from "@/lib/toast";
import type { FlowProps } from "./flow";
import { StatusPill } from "./parts";
import { useDevices, usePairBrowser, useRemoveBrowser, useUpdateBrowser } from "./queries";

type Details = { browser: PersonalBrowser; list: DevicesList };

type BrowserAgent = NonNullable<DevicesList["browserAgents"]>[number];

type BrowserStep = "start" | "agents" | "pair" | "code";

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

/** The extension's Chrome Web Store page in a new tab. A phone can't install it, so it copies the link instead. */
export function ExtensionStore({
  variant = "default",
  size,
  onOpen,
}: {
  variant?: "primary" | "default";
  size?: "sm";
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  if (isHandheld(navigator.userAgent)) {
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(BROWSER_EXTENSION_STORE_URL);
        toast.show(t("common.copied"));
      } catch {
        toast.show(t("common.unknownError"), "error");
      }
    };
    return (
      <Button size={size} icon="copy" onClick={() => void copy()}>
        {t("devices.browser.copyLink")}
      </Button>
    );
  }
  return (
    <Button asChild size={size} variant={variant}>
      <a href={BROWSER_EXTENSION_STORE_URL} target="_blank" rel="noopener noreferrer" onClick={onOpen}>
        <Icon name="external" /> {t("devices.browser.store")}
      </a>
    </Button>
  );
}

/**
 * Connects a browser: the extension, the agents, then the person's yes in the extension. The agents go with the code, so
 * the extension is ready as it connects and nobody has to come back here, or sign in to the web app, to choose them.
 * In the browser itself the extension says it is here (`useExtension`), opens on this dialog's button and reads the
 * code from it. The desktop app sends the person to a page of this server in their browser (ConnectBrowserPage). The
 * code by hand is what is left for any other browser. Only a redemption of this very code advances the dialog, even
 * with another profile joining concurrently.
 */
export function BrowserFlow({ onClose, setTitle }: FlowProps) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const make = usePairBrowser(org.id);
  const pair = make.data;
  const desktop = inDesktopApp();
  const handheld = isHandheld(navigator.userAgent);
  const extension = useExtension();
  const [steps, setSteps] = useState<BrowserStep[]>([desktop ? "agents" : "start"]);
  // Back from the store, "I've installed it" is the next thing to press.
  const [storeOpened, setStoreOpened] = useState(false);
  const [chosen, setChosen] = useState<string[]>();
  const now = useNow(pair ? 1000 : false);
  const expired = !!pair && Date.parse(pair.expiresAt) <= now;
  const list = useDevices(org.id, pair && !expired ? LINK_POLL_MS : false);
  const browser = list.data?.browsers?.find((b) => b.id === pair?.id);
  const agents = list.data?.browserAgents ?? [];
  const offered = agents.map((a) => a.id);
  // They start on, as on a browser connected by code alone: the person switches off the ones they don't want here.
  const allowed = (chosen ?? offered).filter((id) => offered.includes(id));
  const at = steps.at(-1) ?? "start";
  // The extension is in this browser already, or was just installed: nothing to say about it.
  const step = at === "start" && extension?.state === "ready" ? "agents" : at;
  // Joined with its agents. Without any (none to offer, or a server that doesn't take them with the code), it asks now.
  const ready = !!browser?.agentIds.length && !!make.variables?.agentIds?.length;
  const title = t((browser && !ready) || step === "agents" ? "devices.browser.choose" : "devices.browser.connect");
  useEffect(() => setTitle(title), [title, setTitle]);
  // The extension says so before the next look at the list.
  const joined = !!pair && extension?.browser === pair.id;
  const { refetch } = list;
  useEffect(() => {
    if (joined) void refetch();
  }, [joined, refetch]);

  const pairing = step === "pair" || step === "code";
  // In development Vite proxies the API on the same computer. The extension opens the signed-in web app there.
  const local = pair && isLoopbackOrigin(pair.server) && isLoopbackOrigin(location.origin);
  const server = !pair || local || plainHttpServer(pair.server) ? location.origin : pair.server;
  const here = !!pair && server === location.origin && !desktop && !handheld;
  const text = pair && !expired ? browserPairingText({ ...pair, server }) : undefined;
  // What the extension reads here: nothing yet while the code is on its way, so it doesn't ask for a server meanwhile.
  const offer = browser ? undefined : make.isPending ? "" : pairing && here ? text : undefined;
  useExtensionOffer(offer);

  if (browser && list.data)
    return ready ? (
      <BrowserReady agents={browserAccess(list.data, browser)} onClose={onClose} />
    ) : (
      <BrowserSettings browser={browser} list={list.data} onClose={onClose} joining />
    );
  // The extension takes https, or this same computer: on any other server it would only refuse the code.
  if (ownOrigins().every(plainHttpServer))
    return (
      <>
        <DialogBody>
          <p>
            {t("devices.browser.https")}{" "}
            <HelpLink slug="install-on-a-server" section="reach">
              {t("devices.choose.httpHow")}
            </HelpLink>
          </p>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>{t("common.close")}</Button>
        </DialogFooter>
      </>
    );
  if (!list.data)
    return (
      <DialogBody>
        {list.isError ? <ErrorState error={list.error} onRetry={() => void refetch()} /> : <LoadingList count={3} />}
      </DialogBody>
    );

  const push = (next: BrowserStep) => setSteps((stack) => [...stack, next]);
  /** The page that connects the browser it opens in: the desktop app hands any address of the site's there to it. */
  const openBrowser = (made: BrowserPairing) =>
    window.location.assign(
      connectBrowserLink(server, {
        id: made.id,
        code: made.code,
        org: org.id,
        workspace: org.name,
        agent: allowed.length === 1 ? allowed[0] : undefined,
        until: Date.parse(made.expiresAt),
        app: true,
      }),
    );
  const connect = () => {
    if (step === "start" && agents.length) return push("agents");
    // Only the screen before the code moves on, once, and only while it still shows: an expired code is replaced in place.
    const proceed = (made: BrowserPairing) => {
      // This browser is another workspace's, or connected already: the code is for one somewhere else.
      const next = extension?.state === "connected" ? "code" : "pair";
      setSteps((current) => (current !== steps || pairing ? current : [...steps, next]));
      if (desktop && step !== "code") openBrowser(made);
    };
    if (pair && !expired && sameIds(make.variables?.agentIds ?? [], allowed)) proceed(pair);
    else make.mutate({ agentIds: allowed, desktopApp: desktop && takesSignedInLink() }, { onSuccess: proceed });
  };
  const showCode = step === "code" || !(here || desktop);
  const leads = step === "start" && !storeOpened;
  const store = <ExtensionStore variant={leads ? "primary" : "default"} onOpen={() => setStoreOpened(true)} />;
  // The click that opens the extension's panel, beside this page. The browser takes it from the person alone.
  const opens = extension ? { [EXTENSION_OPENS]: "" } : {};
  const openExtension = <Button {...opens}>{t("devices.browser.open")}</Button>;
  const oneClick = (step === "agents" || step === "pair") && extension?.state === "ready";
  const next =
    step === "start" && !handheld
      ? "devices.browser.installed"
      : oneClick
        ? "devices.browser.go"
        : desktop && step !== "code"
          ? "devices.browser.inBrowser"
          : step === "agents" || (step === "start" && agents.length)
            ? "common.continue"
            : "devices.browser.generate";
  const nextAction = (
    <Button
      variant={leads && !handheld ? "ghost" : "primary"}
      loading={make.isPending}
      disabled={step === "agents" && agents.length > 0 && !allowed.length}
      onClick={connect}
      {...(oneClick ? opens : {})}
    >
      {t(next)}
    </Button>
  );
  const confirm = desktop
    ? {
        title: t("devices.browser.inBrowser"),
        text: t("devices.browser.inBrowserText"),
        action: <Button onClick={() => pair && openBrowser(pair)}>{t("devices.browser.again")}</Button>,
      }
    : extension
      ? { title: t("devices.browser.confirmHere"), text: t("devices.browser.confirmText"), action: openExtension }
      : { title: t("devices.browser.confirm"), text: t("devices.browser.toolbar"), action: store };
  return (
    <>
      <DialogBody {...(offer === undefined ? {} : { [EXTENSION_PAIRING]: offer, "data-workspace": org.name })}>
        {pairing && !text ? (
          <div className="dv-browser-step">
            <EmptyState
              size="panel"
              title={<span role="status">{t("devices.browser.expired")}</span>}
              actions={!desktop && !extension && store}
            />
          </div>
        ) : pairing && text ? (
          <div className="ac-form dv-browser-step" key={showCode ? "code" : "extension"} data-private="">
            {showCode ? (
              <>
                <CommandBlock command={text} labelled />
                <p className="small muted">{t("devices.browser.paste")}</p>
                <div>{store}</div>
              </>
            ) : (
              <EmptyState size="panel" agent mood="thinking" title={confirm.title} actions={confirm.action}>
                {confirm.text}
              </EmptyState>
            )}
          </div>
        ) : step === "agents" ? (
          <Locked when={make.isPending}>
            <BrowserAgents agents={agents} allowed={allowed} onChange={setChosen} />
          </Locked>
        ) : extension?.state === "connected" ? (
          <div className="dv-browser-step">
            <EmptyState
              agent
              size="panel"
              title={t("devices.browser.busy")}
              actions={
                <Stack gap={2} align="center">
                  {openExtension}
                  <Button variant="ghost" loading={make.isPending} onClick={connect}>
                    {t("devices.browser.another")}
                  </Button>
                </Stack>
              }
            >
              {t(
                list.data.browsers?.some((b) => b.id === extension.browser)
                  ? "devices.browser.access"
                  : "devices.browser.busyText",
              )}
            </EmptyState>
          </div>
        ) : (
          <div className="dv-browser-step">
            <EmptyState
              agent
              size="panel"
              title={t("devices.browser.line")}
              actions={
                <Stack gap={2} align="center">
                  {handheld ? nextAction : store}
                  {handheld ? store : nextAction}
                </Stack>
              }
            >
              {t(handheld ? "devices.browser.setup" : "devices.browser.private")}
            </EmptyState>
          </div>
        )}
        {make.isError && <p role="alert">{errorText(t, make.error)}</p>}
        {pair && list.isError && <p role="alert">{errorText(t, list.error)}</p>}
      </DialogBody>
      {step !== "start" && (
        <DialogFooter
          note={
            steps.length > 1 && (
              <Button variant="ghost" icon="chevronLeft" stops onClick={() => setSteps(steps.slice(0, -1))}>
                {t("common.back")}
              </Button>
            )
          }
        >
          {!pairing || !text ? (
            nextAction
          ) : showCode ? (
            <Button onClick={onClose}>{t("common.close")}</Button>
          ) : (
            <Button onClick={() => push("code")}>{t("devices.browser.useCode")}</Button>
          )}
        </DialogFooter>
      )}
    </>
  );
}

/** The extension used the code: what to do next, right here in the app where the agents are. */
function BrowserReady({ agents, onClose }: { agents: BrowserAgent[]; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const only = agents.length === 1 ? agents[0] : undefined;
  return (
    <>
      <DialogBody>
        <div className="dv-browser-step">
          <EmptyState
            size="panel"
            agent
            mood="celebrate"
            title={<span role="status">{t("devices.browser.ready")}</span>}
          >
            {t("devices.browser.access")}
          </EmptyState>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant={only ? "default" : "primary"} onClick={onClose}>
          {t("common.close")}
        </Button>
        {only && (
          <Button asChild variant="primary">
            <Link to="/org/$orgId/dm/agent/$agentId" params={{ orgId: org.id, agentId: only.id }} onClick={onClose}>
              {t("devices.browser.talk", { name: only.name })}
            </Link>
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

/** The agents that may use a browser of the person's, before its code is made and any time after. */
function BrowserAgents({
  agents,
  allowed,
  onChange,
  titled,
}: {
  agents: BrowserAgent[];
  allowed: string[];
  onChange: (ids: string[]) => void;
  /** With its own heading, where the dialog's title says something else. */
  titled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="ac-form dv-browser-step" aria-label={t("devices.browser.agents")}>
      <div>
        {titled && <GroupHeading level={3} title={t("devices.browser.agents")} />}
        <p className="dv-browser-description small muted">{t("devices.browser.access")}</p>
      </div>
      {agents.length ? (
        <Card aria-label={t("devices.browser.agents")}>
          <SettingRows>
            {agents.map((agent) => (
              <SettingRow
                key={agent.id}
                title={agent.name}
                lead={<AgentAvatar agent={agent} name={agent.name} size="sm" />}
              >
                <Switch
                  checked={allowed.includes(agent.id)}
                  onCheckedChange={(on) =>
                    onChange(on ? [...allowed, agent.id] : allowed.filter((id) => id !== agent.id))
                  }
                />
              </SettingRow>
            ))}
          </SettingRows>
        </Card>
      ) : (
        <p className="small muted">{t("devices.browser.empty")}</p>
      )}
    </section>
  );
}

/**
 * A browser in the list, as a phone is: under the computer it runs on (`nested`), or on its own with that computer in
 * its line. Its name, its agents, its state and its ⋯ menu.
 */
export function BrowserRow({
  browser,
  list,
  host,
  nested,
}: Details & { host: ComputerDevice | null; nested: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<"settings" | "remove" | null>(null);
  const agents = browserAccess(list, browser);
  const hostName = host ? deviceName(t, host) : null;
  const name = browserName(t, browser, hostName);
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: Matches the kit List and its other device rows. */}
      <div
        role="listitem"
        className={
          nested
            ? "ac-list__row dv-row dv-row--phone dv-row--browser dv-row--child"
            : "ac-list__row dv-row dv-row--phone dv-row--browser"
        }
      >
        <span className="dv-pic">
          <Icon name="globe" size={20} />
        </span>
        <span className="dv-row__main">
          <Button variant="bare" className="dv-row__name machine-row__name" onClick={() => setOpen("settings")}>
            {name}
          </Button>
          <span className="dv-row__kind">{browserLine(t, browser, agents.length, nested ? null : hostName)}</span>
        </span>
        <span className="dv-row__status">
          <StatusPill status={browserStatus(browser)} />
        </span>
        <span className="dv-row__end">
          <MoreMenu label={t("devices.menu", { name })}>
            <MenuItem icon="settings" onSelect={() => setOpen("settings")}>
              {t("devices.settings")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon="trash" danger onSelect={() => setOpen("remove")}>
              {t("devices.remove")}
            </MenuItem>
          </MoreMenu>
        </span>
      </div>
      <Dialog
        open={open !== null}
        onOpenChange={(on) => setOpen(on ? "settings" : null)}
        title={name}
        closeLabel={t("common.close")}
      >
        {open && (
          <BrowserSettings browser={browser} list={list} removing={open === "remove"} onClose={() => setOpen(null)} />
        )}
      </Dialog>
    </>
  );
}

function BrowserSettings({
  browser,
  list,
  onClose,
  joining,
  removing = false,
}: Details & { onClose: () => void; joining?: boolean; removing?: boolean }) {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const toast = useToast();
  const save = useUpdateBrowser(org.id);
  const remove = useRemoveBrowser(org.id);
  const [deleting, setDeleting] = useState(removing);
  const hosts = browserHostChoices(list.devices, me.user.id);
  const [machineId, setMachineId] = useState(() => hosts.find((h) => h.id === browser.machineId)?.id ?? "");
  const shown = (id: string) => {
    const host = hosts.find((h) => h.id === id);
    return browserName(t, browser, host ? deviceName(t, host) : null);
  };
  const [name, setName] = useState(() => shown(machineId));
  const saved = shown(browser.machineId ?? "");
  const [allowed, setAllowed] = useState(() => browserAccess(list, browser).map((a) => a.id));
  const agents = list.browserAgents ?? [];
  const error = deleting ? remove.error : save.error;
  const editable = can(org, "pair_computers");
  const busy = save.isPending || remove.isPending;
  return (
    <>
      <DialogBody>
        {deleting ? (
          <div>
            <GroupHeading level={3} title={t("devices.removeTitle", { name: saved })} />
            <p className="dv-browser-description">{t("devices.browser.remove")}</p>
          </div>
        ) : (
          <Locked when={busy || !editable}>
            {!joining && (
              <Field label={t("devices.name")} id="browser-name">
                <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
              </Field>
            )}
            {hosts.length > 0 && (
              <Field label={t("devices.browser.runsOn")} id="browser-host">
                <Select
                  value={machineId}
                  onValueChange={(id) => {
                    // A name that still reads as its computer's follows the new one.
                    if (name === shown(machineId)) setName(shown(id));
                    setMachineId(id);
                  }}
                  options={[
                    ...hosts.map((h) => ({ value: h.id, label: deviceName(t, h) })),
                    { value: "", label: t("devices.browser.otherComputer") },
                  ]}
                />
              </Field>
            )}
            <BrowserAgents agents={agents} allowed={allowed} onChange={setAllowed} titled={!joining} />
          </Locked>
        )}
        {error && <p role="alert">{errorText(t, error)}</p>}
      </DialogBody>
      {deleting ? (
        <DialogFooter>
          <Button disabled={busy} onClick={() => (removing ? onClose() : setDeleting(false))}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(browser.id, {
                onSuccess: () => {
                  toast.show(t("devices.removed", { name: saved }));
                  onClose();
                },
              })
            }
          >
            {t("devices.remove")}
          </Button>
        </DialogFooter>
      ) : (
        <DialogFooter
          note={
            !joining && (
              <Button variant="ghost" icon="trash" disabled={busy} onClick={() => setDeleting(true)}>
                {t("devices.remove")}
              </Button>
            )
          }
        >
          <Button disabled={busy} onClick={onClose}>
            {t(joining ? "common.close" : "common.cancel")}
          </Button>
          {editable && (
            <Button
              variant="primary"
              disabled={!name.trim() || (joining && !allowed.length)}
              loading={save.isPending}
              onClick={() =>
                save.mutate(
                  {
                    id: browser.id,
                    agentIds: allowed,
                    // Its computer's name stays automatic: only a name the person typed is saved.
                    ...(name.trim() !== shown(machineId) ? { name: name.trim() } : {}),
                    ...(machineId !== (browser.machineId ?? "") ? { machineId: machineId || null } : {}),
                  },
                  { onSuccess: onClose },
                )
              }
            >
              {t("common.save")}
            </Button>
          )}
        </DialogFooter>
      )}
    </>
  );
}
