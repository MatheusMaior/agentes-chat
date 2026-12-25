import { ALL_AGENTS, type RunnerFolderGrant } from "@agenteschat/adapters/machine-protocol";
import {
  Button,
  Checkbox,
  Dialog,
  DialogFooter,
  Menu,
  MenuItem,
  MoreMenu,
  Popover,
  Section,
  SettingRow,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../../app";
import { ControlError } from "../../control/client";
import { type Home, orgName, pairedHomes } from "../../control/store";
import { usePending } from "../../hooks";
import { AgentFace, HelpLink, OrgTile } from "../../ui/bits";
import { useFailed, useToast } from "../../ui/Toast";
import { baseName, listNames, shortPath } from "../../ui/time";

/**
 * Folders and tools › Allowed folders: every workspace's folders on this computer in one list, each with its path, its
 * workspace (when several use this computer) and the agents that use it; "Allow another folder" picks one for a
 * workspace (asked first when several use this computer). Each workspace allows its own folders.
 */
export function Folders() {
  const { t } = useTranslation();
  const host = useHost();
  const store = useStore();
  const snap = useSnapshot();
  const toast = useToast();
  const homes = pairedHomes(snap);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ home: Home; folder: RunnerFolderGrant } | null>(null);
  const [pending, run] = usePending<"add" | "remove">();
  const multi = homes.length > 1;

  const add = async (home: Home) => {
    const path = await host.pickFolder().catch(() => null);
    if (!path) return;
    // Every agent of the workspace uses it until the person narrows it in the list that opens next.
    const agents = (home.status?.agents ?? []).map((a) => a.id);
    try {
      await store.request(home.homeId, { type: "folders.add", path, agents });
      toast(
        agents.length > 0
          ? t("desktop.tray.allowedAll", { folder: baseName(path) })
          : t("desktop.prefs.folders.added", { folder: baseName(path) }),
        "drive",
      );
      setOpenFor(`${home.homeId} ${path}`);
    } catch (err) {
      toast(
        err instanceof ControlError && err.code === "invalid_path"
          ? t("desktop.prefs.folders.invalid")
          : t("desktop.common.error"),
        "alert",
      );
    }
  };

  const remove = async () => {
    if (!removing) return;
    try {
      await store.request(removing.home.homeId, { type: "folders.remove", path: removing.folder.path });
      toast(t("desktop.prefs.folders.removed"));
    } catch {
      toast(t("desktop.common.error"), "alert");
    }
    setRemoving(null);
  };

  // The shared folder (ADR 0115) is every agent's, always: nothing to choose here.
  const rows = homes.flatMap((home) =>
    (home.access?.folders ?? []).filter((f) => !f.agents.includes(ALL_AGENTS)).map((folder) => ({ home, folder })),
  );
  const [only] = homes;
  const choose = multi ? (
    <Menu
      align="end"
      label={t("desktop.settings.access.addTitle")}
      trigger={
        <Button size="sm" loading={pending === "add"}>
          {t("desktop.settings.access.addTitle")}
        </Button>
      }
    >
      {homes.map((h) => (
        <MenuItem key={h.homeId} onSelect={() => void run("add", () => add(h))}>
          {t("desktop.settings.access.addFor", { org: orgName(h) })}
        </MenuItem>
      ))}
    </Menu>
  ) : only ? (
    <Button size="sm" loading={pending === "add"} onClick={() => void run("add", () => add(only))}>
      {t("desktop.settings.access.addTitle")}
    </Button>
  ) : undefined;

  return (
    <>
      <Section title={t("desktop.settings.access.folders")} action={choose}>
        {rows.map(({ home, folder }) => {
          const key = `${home.homeId} ${folder.path}`;
          return (
            <FolderRow
              key={key}
              home={home}
              folder={folder}
              org={multi ? orgName(home) : undefined}
              open={openFor === key}
              onOpenChange={(o) => setOpenFor(o ? key : null)}
              onRemove={() => setRemoving({ home, folder })}
            />
          );
        })}
        <p className="dk-help">
          <HelpLink slug="computers" section="folders">
            {t("desktop.prefs.folders.how")}
          </HelpLink>
        </p>
      </Section>

      <Dialog
        open={!!removing}
        onOpenChange={(o) => !o && pending !== "remove" && setRemoving(null)}
        title={t("desktop.prefs.folders.removeTitle", { folder: removing ? baseName(removing.folder.path) : "" })}
        description={t("desktop.prefs.folders.removeBody")}
        size="sm"
      >
        <DialogFooter bar>
          <Button disabled={pending === "remove"} onClick={() => setRemoving(null)}>
            {t("desktop.common.cancel")}
          </Button>
          <Button variant="danger" loading={pending === "remove"} onClick={() => void run("remove", remove)}>
            {t("desktop.common.remove")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

function FolderRow({
  home,
  folder,
  org,
  open,
  onOpenChange,
  onRemove,
}: {
  home: Home;
  folder: RunnerFolderGrant;
  /** Its workspace, said when several use this computer. */
  org?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const store = useStore();
  const toast = useToast();
  const agents = home.status?.agents ?? [];
  const name = baseName(folder.path);
  const using = agents.filter((a) => folder.agents.includes(a.id));
  // Each change sends the whole list: the next waits for the one before it.
  const [pending, run] = usePending<"agents">();

  const toggle = async (agentId: string, on: boolean) => {
    const next = on ? [...new Set([...folder.agents, agentId])] : folder.agents.filter((id) => id !== agentId);
    try {
      await store.request(home.homeId, { type: "folders.setAgents", path: folder.path, agents: next });
    } catch {
      toast(t("desktop.common.error"), "alert");
    }
  };

  return (
    <SettingRow
      // Its whole path on hover: the folder's own name is what the person knows it by.
      title={<span title={shortPath(folder.path)}>{name}</span>}
      status={
        <>
          {org && <span>{org}</span>}
          <span className="dk-folder__agents">
            {using.length > 0 ? (
              <>
                <span className="dk-avs">
                  {using.map((a) => (
                    <AgentFace key={a.id} agent={a} size="xs" />
                  ))}
                </span>
                {listNames(
                  using.map((a) => a.name),
                  i18n.language,
                )}
              </>
            ) : (
              <span className="dk-faint">{t("desktop.prefs.folders.noAgents")}</span>
            )}
          </span>
        </>
      }
    >
      <Popover
        label={t("desktop.prefs.folders.whoUses", { folder: name })}
        side="bottom"
        align="end"
        open={open}
        onOpenChange={onOpenChange}
        // The ⋯ only places the list: its Agents item opens it.
        anchor
        trigger={
          <MoreMenu label={name}>
            <MenuItem icon="members" onSelect={() => onOpenChange(true)}>
              {t("desktop.prefs.folders.agents")}
            </MenuItem>
            <MenuItem icon="trash" danger onSelect={onRemove}>
              {t("desktop.common.remove")}
            </MenuItem>
          </MoreMenu>
        }
      >
        <div className="dk-drop">
          <div className="dk-drop__cap">{t("desktop.prefs.folders.whoUses", { folder: name })}</div>
          {agents.length === 0 && <p className="dk-help dk-drop__empty">{t("desktop.prefs.folders.noOrgAgents")}</p>}
          {agents.map((a) => {
            const id = `fa-${home.homeId}-${a.id}-${name}`.replace(/[^\w-]/g, "");
            return (
              <label key={a.id} htmlFor={id} className="dk-drop__row">
                <Checkbox
                  id={id}
                  checked={folder.agents.includes(a.id)}
                  disabled={pending !== null}
                  onCheckedChange={(on) => void run("agents", () => toggle(a.id, on))}
                />
                <AgentFace agent={a} size="xs" />
                <b>{a.name}</b>
              </label>
            );
          })}
        </div>
      </Popover>
    </SettingRow>
  );
}

/** Each workspace's agents' folder on this computer: where their files land, to open. */
export function AgentFolders() {
  const { t } = useTranslation();
  const host = useHost();
  const failed = useFailed();
  const homes = pairedHomes(useSnapshot());
  return (
    <Section
      title={t("desktop.prefs.advanced.folder")}
      info={{
        name: t("common.about", { label: t("desktop.prefs.advanced.folder") }),
        text: t("desktop.prefs.advanced.folderDesc"),
      }}
    >
      {homes.map((h) => (
        <SettingRow
          key={h.homeId}
          lead={<OrgTile logo={h.logo} size="md" />}
          title={orgName(h)}
          status={h.status?.workspace && <span className="dk-path">{shortPath(h.status.workspace)}</span>}
        >
          {h.status?.workspace && (
            <Button size="sm" onClick={() => void host.revealFolder(h.status?.workspace ?? "").catch(failed)}>
              {t("desktop.common.open")}
            </Button>
          )}
        </SettingRow>
      ))}
    </Section>
  );
}
