import { CLI_GIT_MISSING, type CliName as Cli, type RunnerTools } from "@agenteschat/adapters/machine-protocol";
import type { AppProgram, AppProgramInfo } from "@agenteschat/adapters/runner-control";
import { GIT_FOR_WINDOWS_URL } from "@agenteschat/client/lib/machines";
import {
  Button,
  Dialog,
  DialogFooter,
  Disclosure,
  Icon,
  type IconName,
  InfoHint,
  MenuItem,
  MoreMenu,
  ProviderLogo,
  Section,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../../app";
import { canInstall, programDetail, programName, usePrograms } from "../../control/programs";
import { type Home, orgName, pairedHomes } from "../../control/store";
import { CLI_INSTALL, toolsHere } from "../../control/this-mac";
import { usePending } from "../../hooks";
import { OrgTile } from "../../ui/bits";
import { ProgramHelp } from "../../ui/ProgramHelp";
import { hintFor, SettingsSummary } from "../../ui/settings";
import { useToast } from "../../ui/Toast";
import { ToolAccounts } from "./Accounts";

/** The coding programs agents think with, each with a switch of its own. */
export const CLIS: { tool: Cli; kind: string }[] = [
  { tool: "claude", kind: "claude_code" },
  { tool: "codex", kind: "codex" },
  { tool: "cursor", kind: "cursor" },
  { tool: "opencode", kind: "opencode" },
  { tool: "grok", kind: "grok" },
  { tool: "antigravity", kind: "antigravity" },
  { tool: "devin", kind: "devin" },
];

/** A program's switch; one a runner stored no switch for follows Codex's, as the runner and the server read it. */
export const cliOn = (tools: RunnerTools, tool: Cli) => (tools[tool] ?? tools.codex) === true;

const toolIcon = (name: IconName) => (
  <span className="dk-tool-mark" aria-hidden="true">
    <Icon name={name} size={20} />
  </span>
);

/**
 * Folders and tools › Tools: the browser, Commands and the coding programs. The coding programs and the browser are
 * for the whole computer: every organization gets the same switch. Commands are each organization's own, since they
 * reach everything the person can on this computer. Installation and permission are independent: a program may
 * be allowed before it is installed, or installed while blocked.
 */
export function Tools() {
  const { t, i18n } = useTranslation();
  const programs = usePrograms();
  const host = useHost();
  const store = useStore();
  const snap = useSnapshot();
  const toast = useToast();
  const homes = pairedHomes(snap);
  const paired = homes.length > 0;
  const { tools } = toolsHere(homes);
  const executors = homes.find((h) => h.status)?.status?.executors ?? {};
  // Turning Commands on asks first, every time: what they reach is said once more before it happens.
  const [asking, setAsking] = useState<Home | null>(null);

  // One change at a time: its switch, and the others, wait for it.
  const [pending, run] = usePending<string>();
  const set = (tool: keyof RunnerTools, on: boolean) =>
    run(tool, async () => {
      try {
        await store.requestAll({ type: "tools.set", tool, on });
      } catch {
        toast(t("desktop.common.error"), "alert");
      }
    });
  const setCommands = (home: Home, on: boolean) =>
    run(`commands:${home.homeId}`, async () => {
      try {
        await store.request(home.homeId, { type: "tools.set", tool: "commands", on });
        if (on) toast(t("desktop.prefs.tools.commandsOn"), "code");
      } catch {
        toast(t("desktop.common.error"), "alert");
      }
      setAsking(null);
    });
  const flipCommands = (home: Home, on: boolean) => (on ? setAsking(home) : void setCommands(home, false));
  const rowFor = (id: AppProgram) => programs.rows?.find((row) => row.id === id);
  // Search targets the switch when there is one, otherwise the tool's name.
  const toolTitle = (id: AppProgram) => {
    const name = programName(t, id);
    return paired && id !== "tools" ? name : <span data-focus={`tool-${id}`}>{name}</span>;
  };
  const permission = (allowed: boolean) => t(allowed ? "desktop.tools.allowed" : "desktop.tools.blocked");
  const allowUse = (name: string) => t("desktop.tools.allowUse", { name });
  const checkLabel = t("desktop.tools.checkAgain");
  const check = () =>
    run("check", async () => {
      await programs.check();
      await programs.refreshHomes();
    });
  const installing = (id: AppProgram) => programs.pending.includes(id);
  const install = async (row: AppProgramInfo) => {
    if (await programs.install([row])) toast(t("desktop.programs.installed", { name: programName(t, row.id) }));
  };
  const status = (id: AppProgram) => {
    if (installing(id)) return t("desktop.prefs.updates.installing");
    if (programs.failed.includes(id))
      return (
        <span className="dk-state-waiting" role="alert">
          {t("desktop.programs.failed")}
        </span>
      );
    if (rowFor(id)?.state === "manual") return t("desktop.programs.manual");
    return null;
  };
  const installState = (label: string, ready = false) => (
    <span className="dk-tool-install dk-tool-state">
      {ready && <Icon name="check" size={16} />}
      {label}
    </span>
  );
  const installButton = (row?: AppProgramInfo) => {
    if (!row) return programs.checking ? null : installState(t("desktop.tools.unavailable"));
    if (row.state === "ready") {
      if (row.id === "tools") return installState(t("desktop.tools.toolsInstalled"), true);
      if (row.id === "desktop") return installState(t("desktop.tools.desktopInstalled"), true);
      return installState(t("desktop.tools.installed"), true);
    }
    if (row.state === "manual")
      return (
        <ProgramHelp row={row} className="dk-tool-install" fallback={installState(t("desktop.tools.manualInstall"))} />
      );
    const action = t(programs.failed.includes(row.id) ? "desktop.common.retry" : "desktop.tools.install");
    return (
      <Button
        className="dk-tool-install"
        size="sm"
        icon="download"
        aria-label={`${action} · ${programName(t, row.id)}`}
        wrap
        loading={installing(row.id)}
        disabled={programs.checking || programs.busy || pending !== null}
        onClick={() => void install(row)}
      >
        {action}
      </Button>
    );
  };
  const copyCommand = (command: string) =>
    void navigator.clipboard
      .writeText(command)
      .then(() => toast(t("desktop.common.copied"), "copy"))
      .catch(() => toast(t("desktop.common.error"), "alert"));

  const cliRow = ({ tool: cli, kind }: (typeof CLIS)[number]) => {
    const row = rowFor(cli);
    const info = executors[cli];
    const said = executors.broken?.[cli];
    const needsGit = row?.needsGitBash || said === CLI_GIT_MISSING;
    const name = programName(t, cli);
    const devinOff = cli === "devin" && host.platform === "windows";
    const command =
      cli in CLI_INSTALL && !(cli === "antigravity" && host.platform === "windows") && !devinOff
        ? CLI_INSTALL[cli as keyof typeof CLI_INSTALL]
        : undefined;
    const available = !!info || row?.state === "ready";
    const allowed = cliOn(tools, cli);
    const note = devinOff
      ? t("desktop.tools.devinWindows")
      : (status(cli) ??
        (needsGit ? (
          t("desktop.tools.gitMissing", { tool: name })
        ) : said ? (
          t("desktop.tools.cantStart", { message: said })
        ) : info?.loggedIn === false ? (
          <span className="dk-state-waiting">{t("desktop.tools.loggedOut")}</span>
        ) : null));
    return (
      <SettingRow
        key={cli}
        lead={<ProviderLogo id={kind} size="sm" off={!available} />}
        htmlFor={paired ? `tool-${cli}` : undefined}
        title={toolTitle(cli)}
        hint={hintFor(t, name, t(`desktop.tools.${cli}Desc`))}
        status={note}
        value={paired && permission(allowed)}
      >
        {!available && command && (
          <MoreMenu label={t("desktop.common.moreFor", { name })}>
            <MenuItem icon="copy" onSelect={() => copyCommand(command)}>
              {t("desktop.tools.copyInstall")}
            </MenuItem>
          </MoreMenu>
        )}
        <span className="dk-tool-actions">
          {devinOff
            ? installState(t("desktop.tools.unavailable"))
            : info && !said && !needsGit
              ? installState(t("desktop.tools.installed"), true)
              : installButton(row)}
          {needsGit && !installing(cli) && (!row || !canInstall(row) || programs.failed.includes(cli)) && (
            <Button
              size="sm"
              icon="external"
              onClick={() =>
                void host.openExternal(GIT_FOR_WINDOWS_URL).catch(() => toast(t("desktop.common.error"), "alert"))
              }
            >
              {t("desktop.tools.getGit")}
            </Button>
          )}
        </span>
        {paired && (
          <Switch
            id={`tool-${cli}`}
            aria-label={allowUse(name)}
            checked={allowed}
            disabled={pending !== null}
            onCheckedChange={(on) => void set(cli, on)}
          />
        )}
      </SettingRow>
    );
  };
  // Keep the first run's choices in sight even before a workspace is connected.
  const visible = (cli: Cli) => cli === "claude" || cli === "codex" || executors[cli] || rowFor(cli)?.state === "ready";
  const here = CLIS.filter((p) => visible(p.tool));
  const away = CLIS.filter((p) => !visible(p.tool));
  const systemRow = (id: "tools" | "desktop") => {
    const row = rowFor(id);
    if (!row) return null;
    const name = programName(t, id);
    const detail = programDetail(i18n.language, row);
    const note = status(id);
    const needsInstall = !tools.desktop && row.state !== "ready";
    const access =
      id === "tools"
        ? t("desktop.tools.noSwitch")
        : needsInstall
          ? t("desktop.tools.installFirst")
          : permission(tools.desktop === true);
    return (
      <SettingRow
        lead={toolIcon(id === "tools" ? "code" : "computer")}
        title={toolTitle(id)}
        hint={hintFor(t, name, t(id === "tools" ? "desktop.tools.developerAbout" : "desktop.tools.desktopAbout"))}
        htmlFor={paired && id === "desktop" ? "tool-desktop" : undefined}
        value={paired && access}
        status={
          <>
            {detail}
            {note && (
              <>
                <br />
                {note}
              </>
            )}
          </>
        }
      >
        <span className="dk-tool-actions">
          {installButton(row)}
          {programs.failed.includes(id) && row.aptCommand && row.state !== "manual" && <ProgramHelp row={row} />}
        </span>
        {paired && id === "desktop" && (
          <Switch
            id="tool-desktop"
            aria-label={allowUse(name)}
            checked={tools.desktop === true}
            disabled={pending !== null || needsInstall}
            onCheckedChange={(on) => void set("desktop", on)}
          />
        )}
      </SettingRow>
    );
  };

  const commandsSwitch = (home: Home, id: string) => (
    <Switch
      id={id}
      aria-label={allowUse(`${t("desktop.tools.commandsName")} (${orgName(home)})`)}
      checked={home.access?.tools.commands === true}
      disabled={!home.access || pending !== null}
      onCheckedChange={(on) => flipCommands(home, on)}
    />
  );
  // One organization: its switch on the Commands row itself. Several: a row of their own each.
  const only = homes.length === 1 ? homes[0] : undefined;

  return (
    <>
      <Section
        alignRows
        className="dk-tools"
        title={t("desktop.settings.access.tools")}
        action={
          <span className="dk-checkline">
            <Button
              size="sm"
              icon="refresh"
              loading={programs.checking || pending === "check"}
              disabled={programs.busy || pending !== null}
              onClick={() => void check()}
            >
              {checkLabel}
            </Button>
            <InfoHint centred name={t("common.about", { label: checkLabel })}>
              {t(host.platform === "windows" ? "desktop.tools.lookPathWindows" : "desktop.tools.lookPath")}
            </InfoHint>
          </span>
        }
      >
        <p className="dk-tool-lead">{t(paired ? "desktop.tools.accessHelp" : "desktop.tools.beforePairing")}</p>
        {!programs.checking && !programs.rows && (
          <p role="alert" className="dk-honest">
            {t("desktop.programs.checkFailed")}
          </p>
        )}
        <div className="dk-tool-columns" aria-hidden="true">
          <span>{t("desktop.prefs.thisMac.placeHere")}</span>
          <span>{t("desktop.tools.installation")}</span>
          {paired && <span>{t("desktop.tools.agentAccess")}</span>}
        </div>
        <SettingRow
          lead={toolIcon("globe")}
          status={status("browser") ?? t("desktop.tools.browserUse")}
          value={paired && permission(tools.browser === true)}
          htmlFor={paired ? "tool-browser" : undefined}
          title={toolTitle("browser")}
          hint={hintFor(t, t("desktop.tools.browserName"), t("desktop.tools.browserLogins"))}
        >
          {installButton(rowFor("browser"))}
          {paired && (
            <Switch
              id="tool-browser"
              aria-label={allowUse(t("desktop.tools.browserName"))}
              checked={tools.browser === true}
              disabled={pending !== null}
              onCheckedChange={(on) => void set("browser", on)}
            />
          )}
        </SettingRow>
        {paired && (
          <SettingRow
            lead={toolIcon("computerLinux")}
            htmlFor={only ? "tool-commands" : undefined}
            title={<span data-focus="commands">{t("desktop.tools.commandsName")}</span>}
            status={t("desktop.tools.commandUse")}
            value={only ? permission(only.access?.tools.commands === true) : t("desktop.tools.byWorkspace")}
            hint={hintFor(t, t("desktop.tools.commandsName"), t("desktop.tools.commandsAbout"))}
            under={
              !only && (
                <div className="dk-under-rows">
                  {homes.map((h) => (
                    <SettingRow
                      key={h.homeId}
                      nested
                      lead={
                        <span className="dk-tool-mark">
                          <OrgTile logo={h.logo} />
                        </span>
                      }
                      htmlFor={`tool-commands-${h.homeId}`}
                      title={orgName(h)}
                      value={permission(h.access?.tools.commands === true)}
                    >
                      {commandsSwitch(h, `tool-commands-${h.homeId}`)}
                    </SettingRow>
                  ))}
                </div>
              )
            }
          >
            {installState(t("desktop.tools.included"), true)}
            {only && commandsSwitch(only, "tool-commands")}
          </SettingRow>
        )}
        {systemRow("tools")}
        {systemRow("desktop")}
        {here.map(cliRow)}
        {away.length > 0 && (
          <Disclosure
            summary={
              <SettingsSummary icon="download" label={t("desktop.settings.access.notHere")} count={away.length} />
            }
          >
            <Section alignRows>{away.map(cliRow)}</Section>
          </Disclosure>
        )}
      </Section>

      {paired && <ToolAccounts homes={homes} executors={executors} />}

      <Dialog
        open={!!asking}
        onOpenChange={(open) => !open && pending === null && setAsking(null)}
        title={t("desktop.tools.commandsAsk", { org: asking ? orgName(asking) : "" })}
        description={t("desktop.tools.commandsReach")}
        size="sm"
      >
        <DialogFooter bar>
          <Button disabled={pending !== null} onClick={() => setAsking(null)}>
            {t("desktop.common.cancel")}
          </Button>
          <Button variant="primary" loading={pending !== null} onClick={() => asking && void setCommands(asking, true)}>
            {t("desktop.tools.commandsTurnOn")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
