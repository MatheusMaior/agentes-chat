import type { Agent, AgentOwnMcp, AgentOwnMcpServer } from "@agenteschat/client";
import { useComputer, useSetAgentOwnMcp } from "@agenteschat/client";
import {
  ownMcpAddable,
  ownMcpKeyChoices,
  ownMcpLocked,
  ownMcpNote,
  ownMcpPicks,
  ownMcpPlanNote,
  ownMcpServerStatus,
  ownMcpSummary,
  ownMcpToolsLine,
} from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  CheckboxPill,
  CloseButton,
  Dialog,
  DialogBody,
  Disclosure,
  Icon,
  InfoHint,
  Select,
  type SelectOption,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GlyphTile } from "@/components/AccessLevels";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

type Change = { on?: boolean; keys?: string[]; hidden?: string[] };

/**
 * Apps › the MCP servers on the computer of the person the agent works with (ADR 0032): how many it uses, on a row that
 * opens them. There, only the ones it uses, each with one status line, its tools to choose from and its keys under
 * Advanced, and a picker for the others. Whoever connected the computer adds a server, a key or a tool; anyone who
 * manages the agent takes one away. Saved at once. Nothing for an agent on no such computer.
 */
export function ToolServersRow({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const pc = useComputer(org.id, agent.id);
  const set = useSetAgentOwnMcp(org.id, agent.id);
  const value = pc.data?.ownMcp;
  const target = pc.data?.target;
  if (!value || target?.kind !== "machine") return null;
  const machine = target.name;
  const title = t("agentPage.toolServers.title", { machine });
  const about = [
    value.servers ? t("agentPage.toolServers.hint", { machine, name: agent.name }) : "",
    ownMcpPlanNote(t, value),
  ]
    .filter(Boolean)
    .join(" ");
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  return (
    <>
      <SettingRow
        id="agent-tool-servers"
        mark={<GlyphTile icon="plug" />}
        title={title}
        value={
          value.servers
            ? t("agentPage.overview.builtinCount", {
                count: value.servers.filter((s) => s.on).length,
                total: value.servers.length,
              })
            : ownMcpSummary(t, value)
        }
        onOpen={() => setOpen(true)}
      />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        description={agent.name}
        descriptionAside={about && <InfoHint name={t("common.about", { label: title })}>{about}</InfoHint>}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          {value.servers ? (
            <ServerList
              agent={agent}
              machine={machine}
              value={value}
              servers={value.servers}
              failed={failed}
              set={set}
            />
          ) : (
            <SettingRow
              title={t("agentPage.computer.ownMcp.title")}
              htmlFor={`own-mcp-${agent.id}`}
              hint={{
                name: t("common.about", { label: t("agentPage.computer.ownMcp.title") }),
                text: t("agentPage.computer.ownMcp.hint", { machine, name: agent.name }),
              }}
              status={value.blocked ? t(`agentPage.computer.ownMcp.blocked.${value.blocked}`, { machine }) : undefined}
            >
              <Switch
                id={`own-mcp-${agent.id}`}
                checked={value.on}
                disabled={set.isPending || ownMcpLocked(value)}
                onCheckedChange={(on) => set.mutate(on, { onError: failed })}
              />
            </SettingRow>
          )}
        </DialogBody>
      </Dialog>
    </>
  );
}

function ServerList({
  agent,
  machine,
  value,
  servers,
  failed,
  set,
}: {
  agent: Agent;
  machine: string;
  value: AgentOwnMcp;
  servers: AgentOwnMcpServer[];
  failed: (e: unknown) => void;
  set: ReturnType<typeof useSetAgentOwnMcp>;
}) {
  const { t } = useTranslation();
  const used = servers.filter((s) => s.on);
  const addable = ownMcpAddable(value);
  const note = ownMcpNote(t, value, machine);
  const save = (name: string, change: Change) =>
    set.mutate({ servers: ownMcpPicks(servers, name, change) }, { onError: failed });
  const options: SelectOption[] = addable.map((s) => ({ value: s.name, label: s.name }));
  return (
    <div className="stack-4" style={{ gap: 12 }}>
      {note && <p className="small muted">{note}</p>}
      {used.length === 0 && !note && (
        <p className="small muted">{t("agentPage.toolServers.none", { name: agent.name })}</p>
      )}
      {used.map((server) => (
        <ServerBlock
          key={server.name}
          agent={agent}
          machine={machine}
          value={value}
          server={server}
          pending={set.isPending}
          onChange={(change) => save(server.name, change)}
        />
      ))}
      {options.length > 0 && (
        <Select
          aria-label={t("agentPage.toolServers.add")}
          placeholder={t("agentPage.toolServers.add")}
          value={undefined}
          options={options}
          disabled={set.isPending}
          onValueChange={(name) => save(name, { on: true })}
        />
      )}
    </div>
  );
}

/** One server the agent uses: its status line, "Choose tools" and "Advanced" (its Vault keys). */
function ServerBlock({
  agent,
  machine,
  value,
  server,
  pending,
  onChange,
}: {
  agent: Agent;
  machine: string;
  value: AgentOwnMcp;
  server: AgentOwnMcpServer;
  pending: boolean;
  onChange: (change: Change) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const hidden = server.hidden ?? [];
  const missing = server.missing ?? [];
  const tools = server.tools ?? [];
  const toolsLine = ownMcpToolsLine(t, server);
  return (
    <div className="stack-4" style={{ gap: 4 }} data-own-mcp-server={server.name}>
      <SettingRow title={<code>{server.name}</code>} status={ownMcpServerStatus(t, server, machine)}>
        <CloseButton
          label={t("agentPage.toolServers.remove", { server: server.name })}
          disabled={pending}
          onClick={() => onChange({ on: false })}
        />
      </SettingRow>
      {missing.length > 0 &&
        (value.vaultKeys === null ? (
          <span className="small muted">{t("agentPage.computer.ownMcp.keys.vaultOff")}</span>
        ) : (
          <Link
            className="ac-link small"
            to="/org/$orgId/settings/$section"
            params={{ orgId: org.id, section: "vault" }}
          >
            {t("agentPage.toolServers.openVault")}
          </Link>
        ))}
      <Disclosure
        summary={
          toolsLine
            ? `${t("agentPage.toolServers.chooseTools")} · ${toolsLine}`
            : t("agentPage.toolServers.chooseTools")
        }
      >
        {tools.length === 0 ? (
          <p className="small muted">{t("agentPage.toolServers.toolsUnknown", { name: agent.name })}</p>
        ) : (
          <div className="stack-4" style={{ gap: 8 }}>
            <span className="small muted">{t("agentPage.toolServers.toolsHint", { name: agent.name })}</span>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {tools.map((tool) => {
                const on = !hidden.includes(tool);
                return (
                  <CheckboxPill
                    key={tool}
                    id={`own-mcp-${agent.id}-${server.name}-${tool}`}
                    checked={on}
                    // Hiding is open to whoever manages the agent; showing one again only to the computer's owner.
                    disabled={pending || (!on && !value.canAdd)}
                    onCheckedChange={(next) =>
                      onChange({ hidden: next ? hidden.filter((h) => h !== tool) : [...hidden, tool] })
                    }
                  >
                    {tool}
                  </CheckboxPill>
                );
              })}
            </div>
          </div>
        )}
      </Disclosure>
      {server.type === "stdio" && (
        <Disclosure summary={t("agentPage.toolServers.advanced")}>
          <ServerKeys agent={agent} value={value} server={server} pending={pending} onChange={onChange} />
        </Disclosure>
      )}
    </div>
  );
}

/** A server's Vault keys: the ones linked by name, those picked by hand (each removable), and the picker. */
function ServerKeys({
  agent,
  value,
  server,
  pending,
  onChange,
}: {
  agent: Agent;
  value: AgentOwnMcp;
  server: AgentOwnMcpServer;
  pending: boolean;
  onChange: (change: Change) => void;
}) {
  const { t } = useTranslation();
  const title = t("agentPage.computer.ownMcp.keys.title");
  const auto = server.auto ?? [];
  const options: SelectOption[] = ownMcpKeyChoices(value, server).map((k) => ({ value: k, label: k }));
  return (
    <SettingRow
      title={title}
      hint={{ name: t("common.about", { label: title }), text: t("agentPage.computer.ownMcp.keys.hint") }}
      status={
        value.vaultKeys === null
          ? t("agentPage.computer.ownMcp.keys.vaultOff")
          : auto.length
            ? t("agentPage.toolServers.linked", { names: auto.join(", ") })
            : value.canAdd && value.vaultKeys?.length === 0 && server.keys.length === 0
              ? t("agentPage.computer.ownMcp.keys.none", { name: agent.name })
              : undefined
      }
    >
      {server.keys.map((k) => (
        <Button
          key={k}
          size="sm"
          variant="ghost"
          aria-label={t("agentPage.computer.ownMcp.keys.remove", { name: k })}
          disabled={pending}
          onClick={() => onChange({ keys: server.keys.filter((x) => x !== k) })}
        >
          <code>{k}</code> <Icon name="close" size={14} />
        </Button>
      ))}
      {options.length > 0 && (
        <Select
          size="sm"
          aria-label={t("agentPage.computer.ownMcp.keys.add")}
          placeholder={t("agentPage.computer.ownMcp.keys.add")}
          value={undefined}
          options={options}
          disabled={pending}
          onValueChange={(k) => onChange({ keys: [...server.keys, k] })}
        />
      )}
    </SettingRow>
  );
}
