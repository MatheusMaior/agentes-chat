import type { CommandApproval, Mission, MissionExecutor } from "@agenteschat/client";
import {
  keys,
  useMissionBrain,
  useMissionSettings,
  useRemoveCommandRule,
  useSetAgentMissionDefault,
  useSetCommandApproval,
  useSetMissionExecutor,
  useSetResumeTasks,
} from "@agenteschat/client";
import { autonomyName } from "@agenteschat/client/lib/agent-setup";
import { errorText } from "@agenteschat/client/lib/errors";
import { whenAt } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";

import {
  Button,
  Chip,
  CloseButton,
  DetailsDialog,
  Disclosure,
  Icon,
  OptionList,
  Section,
  SettingNote,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { brainModelLabel } from "@/components/AgentBrain";
import { AiChoicePicker } from "@/components/ai/AiChoice";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { MachineIcon } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { COMMAND_APPROVALS, ExecutorMark } from "./MissionBits";
import { ruleText } from "./MissionCommandCard";

/**
 * "Configurações da missão", opened from the
 * header's ⋯: Autonomia (three rows),
 * O que já foi liberado (the "Aprovar sempre" rules, ×), Próximas missões
 * do agente ("Usar como padrão") and, folded, Mais opções (who does the
 * work and the computer; what to do if it turns off). Every change saves at
 * once with a glass "Salvo" toast (Desfazer where it is cheap); the footer
 * only says so and has Pronto.
 */
export function MissionSettingsDialog({
  mission: m,
  open,
  onOpenChange,
}: {
  mission: Mission;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = dir.agentById.get(m.agentId);
  const agentName = agent?.name ?? "";
  const [savedNow, setSavedNow] = useState(false);
  return (
    <DetailsDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setSavedNow(false);
        onOpenChange(o);
      }}
      className="mi-cfg"
      eyebrow={m.title}
      title={t("missions.menu.settings")}
      closeLabel={t("common.close")}
      footer={
        <div className="mi-cfg__foot">
          <span
            className="mi-cfg__saved ac-iconline"
            key={savedNow ? "saved" : "idle"}
            data-saved={savedNow || undefined}
          >
            <Icon name="check" size={14} />
            <span>{savedNow ? t("missions.settings.savedNow") : t("missions.settings.footer")}</span>
          </span>
          <Button variant="primary" size="sm" onClick={() => onOpenChange(false)}>
            {t("missions.settings.done")}
          </Button>
        </div>
      }
    >
      {open && <SettingsBody mission={m} agentName={agentName} onSaved={() => setSavedNow(true)} />}
    </DetailsDialog>
  );
}

function SettingsBody({
  mission: m,
  agentName,
  onSaved,
}: {
  mission: Mission;
  agentName: string;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const g = agentGrammar(agentName);
  const settings = useMissionSettings(org.id, m.id);
  const setApproval = useSetCommandApproval(org.id, m.id);
  const removeRule = useRemoveCommandRule(org.id, m.id);
  const setDefault = useSetAgentMissionDefault(org.id, m.id, m.agentId);
  const setResume = useSetResumeTasks(org.id, m.id);
  const setExecutor = useSetMissionExecutor(org.id);
  const qc = useQueryClient();
  const [more, setMore] = useState(false);
  // Who does the work and its model sit under Mais opções: loaded when it opens.
  const brain = useMissionBrain(org.id, m.id, more);
  const resumeId = useId();
  const mode = m.commandApproval;
  const name = (v: CommandApproval) => autonomyName(t, v);
  const fail = (error: unknown) => toast.show(errorText(t, error), "error");
  const saved = (detail: string, undo?: () => void) => {
    onSaved();
    toast.show(
      t("missions.settings.saved"),
      "info",
      undo ? { label: t("missions.settings.undo"), run: undo } : undefined,
      detail,
    );
  };

  const chooseMode = (next: CommandApproval, prev: CommandApproval | null) =>
    setApproval.mutate(next, {
      onSuccess: () =>
        saved(
          t("missions.commandApproval.changed", { value: name(next) }),
          prev ? () => chooseMode(prev, null) : undefined,
        ),
      onError: fail,
    });

  const data = settings.data;
  const stats = data?.stats ?? { auto: 0, asked: 0, blocked: 0 };
  const agentDefault = data?.agentDefault;
  const isDefault = agentDefault?.commandApproval === mode;
  const makeDefault = (next: CommandApproval, prev: CommandApproval | null) =>
    setDefault.mutate(next, {
      onSuccess: () => {
        onSaved();
        toast.show(
          t("missions.settings.defaults.updated", g),
          "info",
          prev ? { label: t("missions.settings.undo"), run: () => makeDefault(prev, null) } : undefined,
          t("missions.settings.defaults.updatedDetail", { value: name(next) }),
        );
      },
      onError: fail,
    });

  const started = m.status !== "proposed";
  const executors: MissionExecutor[] = [
    ...new Set([...(m.machine?.executors ?? []), m.executor as MissionExecutor]),
  ].filter((e): e is MissionExecutor => e === "claude" || e === "codex" || e === "agent");
  const brainView = brain.data;
  const brainOption = brainView?.options.find((o) => o.kind === brainView.effectiveBrain);
  const executorName = (e: MissionExecutor) =>
    e === "agent" ? agentName : e === "codex" ? t("missions.settings.executor.codex") : t("missions.executor.claude");

  return (
    <div className="mi-cfg__body">
      <Section
        title={t("missions.commandApproval.label")}
        info={{
          name: t("common.about", { label: t("missions.commandApproval.label") }),
          text: t("missions.settings.autonomy.sub"),
        }}
      >
        {!m.canAct && <SettingNote icon="lock">{t("missions.settings.readOnly")}</SettingNote>}
        <OptionList
          aria-label={t("missions.commandApproval.label")}
          value={mode}
          disabled={!m.canAct}
          onValueChange={(v) => {
            if (v !== mode) chooseMode(v, mode);
          }}
          options={COMMAND_APPROVALS.map((v) => ({
            value: v,
            title: name(v),
            description: t(`missions.commandApproval.${v}Text` as const),
          }))}
        />
        <SettingNote icon="bulb" live key={mode}>
          {t(`missions.settings.autonomy.ex_${mode}` as const)}
        </SettingNote>
        <SettingNote icon="lock">{t("missions.settings.autonomy.alwaysAsks")}</SettingNote>
        {/* Until something was allowed, asked or blocked, a line of zeros says nothing. */}
        {stats.auto + stats.asked + stats.blocked > 0 && (
          <SettingNote icon="clock" quiet>
            {t("missions.settings.autonomy.stats", stats)}
          </SettingNote>
        )}
      </Section>

      <Section
        title={t("missions.settings.rules.title")}
        info={{
          name: t("common.about", { label: t("missions.settings.rules.title") }),
          text: t("missions.settings.rules.sub"),
        }}
      >
        {settings.isError && !data ? (
          <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
        ) : settings.isLoading ? (
          <LoadingLine />
        ) : data && data.rules.length > 0 ? (
          <ul className="ac-setlist" aria-label={t("missions.settings.rules.title")}>
            {data.rules.map((r) => {
              const command = ruleText(r.rule);
              const who = r.by ? (dir.memberById.get(r.by)?.name ?? t("channel.unknownPerson")) : "";
              return (
                <li key={r.id} className="ac-setlist__row">
                  <span className="ac-setlist__text">
                    <code className="ac-setlist__code">{command}</code>
                    <span className="ac-setlist__meta">
                      {[who, whenAt(t, i18n.language, r.createdAt)].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {m.canAct && (
                    <CloseButton
                      label={t("missions.settings.rules.remove", { command })}
                      onClick={() =>
                        void removeRule
                          .mutateAsync(r.id)
                          .then(() => saved(t("missions.settings.rules.removed", { command })), fail)
                      }
                    />
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="ac-setempty">
            <b>{t("missions.settings.rules.emptyTitle")}</b>
            {t("missions.settings.rules.emptyText")}
          </div>
        )}
      </Section>

      <Section title={t("missions.settings.defaults.title", g)}>
        <SettingRow
          title={t("missions.settings.defaults.startWith", { value: name(mode) })}
          status={
            !agentDefault
              ? undefined
              : isDefault
                ? t("missions.settings.defaults.isDefault", g)
                : t("missions.settings.defaults.today", { value: name(agentDefault.commandApproval) })
          }
        >
          {agentDefault &&
            (isDefault ? (
              <Chip icon="check">{t("missions.settings.defaults.chip")}</Chip>
            ) : (
              <Button
                size="sm"
                disabled={!agentDefault.canSet}
                loading={setDefault.isPending}
                title={agentDefault.canSet ? undefined : t("missions.settings.defaults.cannot", g)}
                onClick={() => makeDefault(mode, agentDefault.commandApproval)}
              >
                {t("missions.settings.defaults.use")}
              </Button>
            ))}
        </SettingRow>
        {agentDefault && !isDefault && !agentDefault.canSet && (
          <SettingNote icon="lock">{t("missions.settings.defaults.cannot", g)}</SettingNote>
        )}
      </Section>

      <Disclosure summary={t("missions.settings.more.title")} open={more} onOpenChange={setMore}>
        {/* Only once opened: the executor's model is read then. */}
        {more && (
          <>
            <Section
              title={t("missions.settings.executor.title")}
              info={{
                name: t("common.about", { label: t("missions.settings.executor.title") }),
                text: t("missions.settings.executor.sub"),
              }}
            >
              <OptionList
                aria-label={t("missions.settings.executor.title")}
                value={m.executor as MissionExecutor}
                disabled={started || m.role !== "owner"}
                onValueChange={(v) =>
                  setExecutor.mutate(
                    { missionId: m.id, executor: v },
                    {
                      onSuccess: () => {
                        // Its model follows who does the work.
                        void qc.invalidateQueries({ queryKey: keys.missionPart(org.id, m.id, "brain") });
                        saved(t("missions.settings.executor.saved", { name: executorName(v) }));
                      },
                      onError: fail,
                    },
                  )
                }
                options={executors.map((e) => ({
                  value: e,
                  title: (
                    <>
                      <ExecutorMark executor={e} agentId={m.agentId} agentName={agentName} />
                      {executorName(e)}
                    </>
                  ),
                  description:
                    e === "agent"
                      ? t("missions.settings.executor.agentText", g)
                      : t(`missions.settings.executor.${e}Text` as const),
                }))}
              />
              {brainView && brainOption && brainOption.models.length > 0 && (
                <AiChoicePicker
                  orgId={org.id}
                  target={{ kind: "mission", missionId: m.id }}
                  parts={["model"]}
                  modelHint={t("brain.mission.modelHint")}
                  onSaved={(c) =>
                    saved(t("brain.mission.saved", { model: brainModelLabel(brainOption, c.model ?? null) }))
                  }
                />
              )}
              <ul className="ac-setlist mi-cfg__computer">
                <li className="ac-setlist__row ac-setlist__row--pad">
                  <span className="ac-setlist__text">
                    <span className="ac-setlist__title">
                      <MachineIcon machineId={m.machine?.id} size={16} />
                      {m.machine?.name ?? t("missions.settings.executor.noComputer")}
                    </span>
                  </span>
                  {m.machine && (
                    <Chip icon={m.machine.online ? "check" : "pause"}>
                      {m.machine.online
                        ? t("missions.settings.executor.online")
                        : t("missions.settings.executor.offline")}
                    </Chip>
                  )}
                </li>
              </ul>
              <SettingNote icon={started ? "lock" : "clock"}>
                {started ? t("missions.settings.executor.locked") : t("missions.settings.executor.open")}
              </SettingNote>
            </Section>
            <Section title={t("missions.settings.recovery.title")}>
              <SettingRow
                title={t("missions.settings.recovery.label")}
                hint={{
                  name: t("common.about", { label: t("missions.settings.recovery.label") }),
                  text: t("missions.settings.recovery.hint"),
                }}
                htmlFor={resumeId}
              >
                <Switch
                  id={resumeId}
                  checked={m.resumeTasks}
                  disabled={!m.canAct}
                  onCheckedChange={(on) =>
                    setResume.mutate(on, {
                      onSuccess: () =>
                        saved(on ? t("missions.settings.recovery.on") : t("missions.settings.recovery.off")),
                      onError: fail,
                    })
                  }
                />
              </SettingRow>
            </Section>
          </>
        )}
      </Disclosure>
    </div>
  );
}
