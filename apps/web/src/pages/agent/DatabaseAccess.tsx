import type { AgentDatabase, DatabaseConnection, DatabasePolicy } from "@agenteschat/client";
import { useAgentDatabases, useDatabases, useSetAgentDatabase } from "@agenteschat/client";
import type { Level } from "@agenteschat/client/lib/access-levels";
import { databaseRulesCount, defaultDatabasePolicy } from "@agenteschat/client/lib/databases";
import { Alert, Button, Dialog, DialogBody, DialogFooter, Disclosure, Locked, SettingRows } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LevelSetting } from "@/components/AccessLevels";
import { DatabaseIcon } from "@/components/DatabaseConnect";
import { DatabaseRulesPanel } from "@/components/DatabaseRules";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";
import { RulesSummary } from "./MailAccess";

/** The databases of Aplicativos (ADR 0039): what this agent has of each. None on a workspace without one. */
export function useAgentDatabaseList() {
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const connections = useDatabases(org.id);
  const saved = useAgentDatabases(org.id, agent.id, (connections.data?.length ?? 0) > 0);
  const failed = saved.isError && !saved.data;
  return {
    databases: (failed ? [] : (connections.data ?? [])).map((connection) => ({
      connection,
      saved: saved.data?.find((d) => d.connectionId === connection.id) ?? null,
    })),
    loading: connections.isLoading || saved.isLoading,
    failed: failed ? saved : null,
  };
}

interface Draft {
  level: Level;
  policy: DatabasePolicy;
}

/**
 * One database of the agent, from its row: "Sem acesso" or "Ler", and its rules, saved together with Salvar, outside
 * the page's save bar, like a mailbox. Opened from "Adicionar app" it starts at Ler.
 */
export function DatabaseDialog({
  connection,
  saved,
  onClose,
}: {
  connection: DatabaseConnection;
  saved: AgentDatabase | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent, can } = useAgentEdit();
  const toast = useToast();
  const set = useSetAgentDatabase(org.id);
  const editable = can("levels");
  const base: Draft = {
    level: saved?.level === "read" ? "read" : "none",
    policy: saved?.policy ?? defaultDatabasePolicy(connection),
  };
  const [draft, setDraft] = useState<Draft>(editable ? { ...base, level: "read" } : base);
  const [error, setError] = useState<string | null>(null);
  const change = (next: Partial<Draft>) => {
    setError(null);
    setDraft((d) => ({ ...d, ...next }));
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const save = () =>
    set.mutate(
      {
        agentId: agent.id,
        connectionId: connection.id,
        input: { level: draft.level === "none" ? "none" : "read", policy: draft.policy },
      },
      {
        onSuccess: () => {
          onClose();
          toast.show(t("database.agent.saved", { name: agent.name }));
        },
        onError: () => setError(t("mail.agent.saveError.unknown")),
      },
    );
  const on = draft.level !== "none";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      leading={<DatabaseIcon />}
      title={connection.label}
      closeLabel={t("common.close")}
      unsaved={dirty}
    >
      <Locked when={set.isPending}>
        <DialogBody>
          <SettingRows dialog>
            <LevelSetting
              name={connection.label}
              hint={
                !on
                  ? undefined
                  : connection.wholeServer
                    ? draft.policy.databases?.length
                      ? t("database.agent.someDatabases", {
                          count: draft.policy.databases.length,
                          name: connection.label,
                        })
                      : t("database.agent.allDatabases", { name: connection.label })
                    : t("database.agent.levelText")
              }
              levels={["none", "read"]}
              value={draft.level}
              onChange={editable ? (level) => change({ level }) : undefined}
            />
          </SettingRows>
          {on && (
            <Disclosure summary={<RulesSummary count={databaseRulesCount(draft.policy)} />}>
              <DatabaseRulesPanel
                connection={connection}
                policy={draft.policy}
                onChange={(policy) => change({ policy })}
                disabled={!editable}
              />
            </Disclosure>
          )}
          {error && <Alert>{error}</Alert>}
        </DialogBody>
      </Locked>
      <DialogFooter>
        {editable ? (
          <>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={!dirty} loading={set.isPending} onClick={save}>
              {t("mail.agent.save")}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{t("common.close")}</Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
