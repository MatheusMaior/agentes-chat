import type { ApprovalsLevel } from "@agenteschat/client";
import { useAgentDetail, useAiChoice, useChangeWhenAsks, useUndoWhenAsks, useUsage } from "@agenteschat/client";
import { APPROVALS_LEVELS, approvalsLevelOf } from "@agenteschat/client/lib/approvals-level";
import { managesAgent } from "@agenteschat/client/lib/audience";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatMonth, formatPercent, formatUsd } from "@agenteschat/client/lib/format";
import {
  Button,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  PlanMeter,
  ProviderLogo,
  SearchSelect,
  Segmented,
  Select,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { usd } from "@/components/AgentFields";
import { rowName, useAiChoicePick } from "@/components/ai/AiChoice";
import { useConnectAi } from "@/components/connect-ai-context";
import { useOrg } from "@/components/org-context";
import { useComputerEdition } from "@/components/WorkspaceComputer";
import { ownsOrManages } from "@/lib/agent-edit";
import { planMeterText, usageShown } from "@/lib/plan-usage";
import { useToast } from "@/lib/toast";
import { useWork } from "./brain/work";
import { ComputerNow } from "./ComputerNow";
import { CardHead, useAgentEdit } from "./context";
import { EditDialog } from "./EditDialog";
import { BudgetEditor } from "./SettingsTab";
import { useBrainLine, useWhere, WorkNotes } from "./Work";

/**
 * Overview › How it works: when it asks before acting, who thinks (the model and its effort changed right there, the
 * rest of the choice in "Quem pensa"), its computer, where it works and the browser, then its usage. A choice made in
 * a row saves at once, outside the page's save bar; the approvals level says so in a toast with "Desfazer". Who may
 * not change a row reads its value.
 */
export function HowItWorks() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { g, viewer, can, openWork } = useAgentEdit();
  const edition = useComputerEdition(org.id);
  const work = useWork();
  const where = useWhere();
  const member = !ownsOrManages(viewer);
  return (
    <>
      <Card as="section" className="agp-card" aria-labelledby="ov-works">
        <CardHead id="ov-works" icon="settings" title={t("agentPage.work.cell.label", g)} />
        <SettingRows>
          <AsksRow />
          <BrainRows />
          <ComputerNow />
          {/* The Cloud's agents all work on the workspace's own computer, whose state the row above says: nothing to
              pick, so no row. "Trabalha no" with no computer too: it says so. */}
          {!member && edition === "selfhost" && (
            <SettingRow
              id="agent-works-on"
              title={t("agentPage.work.cell.computer")}
              value={where.name}
              status={where.waiting ? t(where.waiting.chipKey) : undefined}
              onOpen={can("machine") ? () => openWork("computer") : undefined}
            />
          )}
          {!member && (
            <SettingRow
              id="agent-browser"
              title={t("agentPage.work.cell.browser")}
              value={t(`agentPage.work.browser.${work.browserWord}`)}
              onOpen={() => openWork("browser")}
            />
          )}
          <UsageRow />
        </SettingRows>
      </Card>
      <WorkNotes />
    </>
  );
}

/**
 * "Perguntar antes de agir" (ADR 0173): its three choices, for who manages the agent, the chosen one's sentence under
 * the title. A choice saves at once and its toast takes it back. Anyone else reads the choice.
 */
function AsksRow() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { agent } = useAgentEdit();
  const change = useChangeWhenAsks(org.id);
  const undo = useUndoWhenAsks(org.id);
  const level = (change.isPending ? change.variables?.level : undefined) ?? approvalsLevelOf(agent);
  const title = t("approvalsLevel.whenAsks");
  const choose = (next: ApprovalsLevel) => {
    if (next === level || change.isPending || undo.isPending) return;
    change.mutate(
      { agentId: agent.id, level: next },
      {
        onSuccess: (before) =>
          toast.show(t("approvalsLevel.now", { name: agent.name, level: t(`approvalsLevel.${next}.title`) }), "info", {
            label: t("approvalsLevel.undo"),
            run: () => undo.mutate({ before }, { onError: (e) => toast.show(errorText(t, e), "error") }),
          }),
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );
  };
  // "Nunca" in its first sentence, its one exception behind the title's ⓘ.
  const text = level === "never" ? t("approvalsLevel.never.short") : t(`approvalsLevel.${level}.text`);
  const hint =
    level === "never"
      ? { name: t("common.about", { label: title }), text: t("approvalsLevel.never.exception") }
      : undefined;
  if (!managesAgent(agent))
    return (
      <SettingRow
        id="agent-when-asks"
        title={title}
        hint={hint}
        status={text}
        value={t(`approvalsLevel.${level}.when`)}
      />
    );
  return (
    <SettingRow id="agent-when-asks" title={title} hint={hint} status={text} fit>
      <Segmented
        size="sm"
        label={title}
        value={level}
        onValueChange={choose}
        options={APPROVALS_LEVELS.map((l) => ({ value: l, label: t(`approvalsLevel.${l}.when`) }))}
      />
    </SettingRow>
  );
}

/**
 * Who thinks. Who may change it picks the model and its effort right there, and opens "Quem pensa" from the account
 * for the rest (another account, a key, a computer's own AI). Anyone else reads it. With no AI: a way to connect one.
 */
function BrainRows() {
  const { t } = useTranslation();
  const { agent, can, openWork } = useAgentEdit();
  const connect = useConnectAi();
  const line = useBrainLine();
  // On a billing hold an AI comes after the plan: no "Sem IA" or Connect here, as on its chip.
  if (line.noAi && line.held) return null;
  if (line.noAi) {
    // Who may change its AI adds an account or a key in "Quem pensa"; anyone else reads in Connect who does.
    const open = can("brain")
      ? () => openWork("brain")
      : connect
        ? () => connect.open({ agentId: agent.id })
        : undefined;
    return (
      <SettingRow
        id="agent-brain"
        title={t("agentPage.work.cell.brain")}
        status={t("connectAi.title.any")}
        value={t("noAi.chip")}
        onOpen={open}
      />
    );
  }
  if (can("brain")) return <BrainChoiceRows />;
  return (
    <SettingRow
      id="agent-brain"
      title={line.label}
      lead={line.mark ? <ProviderLogo id={line.mark} size="sm" /> : undefined}
      status={line.sub}
      value={[line.model, line.more].filter(Boolean).join(" · ")}
    />
  );
}

/** Its model and effort as two selects that save at once, and its account, which opens "Quem pensa". */
function BrainChoiceRows() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent, openWork } = useAgentEdit();
  const line = useBrainLine();
  const state = useAiChoice(org.id, { kind: "agent", agentId: agent.id });
  const pick = useAiChoicePick(state);
  const modelLabel = t("agentPage.work.brain.planModel");
  const effortLabel = t("agentPage.work.brain.effort");
  // A model of its own on a plan without a list, or the list still on its way: its name and effort, as the line says.
  const listed = pick.models.length > 0 && !state.loading;
  // Rápida spends the plan faster (ADR 0149): said where it applies, as the line did.
  const speed = agent.brain?.speed ? t("agentPage.work.brain.speeds.fast") : undefined;
  const account = pick.row ? rowName(t, pick.row) : line.account;
  return (
    <>
      <SettingRow
        id="agent-brain"
        title={line.label}
        lead={line.mark ? <ProviderLogo id={line.mark} size="sm" /> : undefined}
        status={listed ? speed : undefined}
        value={listed ? undefined : [line.model, line.more].filter(Boolean).join(" · ")}
      >
        {listed && (
          <SearchSelect
            size="sm"
            aria-label={modelLabel}
            value={pick.model}
            onValueChange={pick.pickModel}
            options={pick.modelOptions}
            disabled={pick.locked}
            labels={{
              search: t("models.search"),
              searchPlaceholder: t("models.search"),
              noResults: t("aiHub.choice.noModel"),
              list: modelLabel,
            }}
          />
        )}
      </SettingRow>
      {listed && pick.choices.length > 1 && (
        <SettingRow id="agent-effort" title={effortLabel} nested>
          <Select
            size="sm"
            aria-label={effortLabel}
            value={pick.effort ?? undefined}
            onValueChange={pick.pickEffort}
            options={pick.effortOptions}
            placeholder={pick.effortPlaceholder}
            disabled={pick.locked}
          />
        </SettingRow>
      )}
      <SettingRow
        id="agent-account"
        title={t("agentPage.work.brain.account")}
        nested
        // Near or at its plan's limit, said beside the account ("Trabalho · No limite até 15:00").
        value={account ? [account, line.limit].filter(Boolean).join(" · ") : line.sub}
        onOpen={() => openWork("brain")}
      />
    </>
  );
}

/**
 * Its usage: its plan's limits (and the budget once it spent through the API), or the budget alone; each opens its
 * dialog, the budget's to change it for who may.
 */
function UsageRow() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org } = useOrg();
  const { agent, viewer } = useAgentEdit();
  const detail = useAgentDetail(org.id, agent.id);
  const usage = useUsage(org.id);
  const [open, setOpen] = useState<"usage" | "budget" | null>(null);
  /* Its plan's limits, the budget once it spent through the API (ADR 0063 §5). */
  const used = detail.data?.budgetUsedPercent ?? 0;
  const shown = usageShown(agent.brain, used);
  const spent = usage.data?.find((u) => u.agentId === agent.id)?.costUsd;
  const limit = detail.data?.monthlyBudgetUsd ?? detail.data?.defaultBudgetUsd;
  const money = viewer === "admin" && spent !== undefined && limit !== undefined;
  const budgetLine = money
    ? `${formatUsd(locale, spent)} ${t("agentPage.stats.of", { amount: usd(t, locale, limit) })}`
    : t("agentPage.numbers.budget", { percent: formatPercent(locale, used) });
  return (
    <>
      {shown.plan ? (
        <SettingRow
          id="agent-usage"
          title={t("agentPage.tabs.usage")}
          value={
            // The budget, once it spent through the API, as a second short line after the plan's (ADR 0063 §5).
            <span className="agp-budget">
              <PlanMeter compact usage={shown.plan.usage} text={planMeterText(t, locale)} label={shown.plan.account} />
              {shown.budget && <span>{budgetLine}</span>}
            </span>
          }
          onOpen={() => setOpen("usage")}
        />
      ) : (
        shown.budget && (
          // How much of it went, in words as its siblings' values: its dialog draws the meter.
          <SettingRow
            id="agent-budget"
            title={t("agentPage.settings.budget")}
            value={budgetLine}
            onOpen={() => setOpen("budget")}
          />
        )
      )}
      <Dialog
        open={open === "usage"}
        onOpenChange={(o) => !o && setOpen(null)}
        title={t("agentPage.tabs.usage")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <UsageBody />
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setOpen(null)}>{t("common.close")}</Button>
          <GoButton tab="usage" label={t("agentPage.overview.seeAll")} onGo={() => setOpen(null)} />
        </DialogFooter>
      </Dialog>
      <EditDialog
        open={open === "budget"}
        onClose={() => setOpen(null)}
        title={t("agentPage.settings.budget")}
        fields={["budget"]}
      >
        <BudgetEditor />
      </EditDialog>
    </>
  );
}

/** A tab of the page, from a dialog: the dialog closes first. */
function GoButton({ tab, label, onGo }: { tab: "usage"; label: string; onGo: () => void }) {
  const { goTo } = useAgentEdit();
  return (
    <Button
      variant="primary"
      onClick={() => {
        onGo();
        goTo(tab);
      }}
    >
      {label}
    </Button>
  );
}

/** Usage: its plan's limits (and the budget once it spent through the API), or the budget alone. */
function UsageBody() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { org } = useOrg();
  const { agent, viewer } = useAgentEdit();
  const detail = useAgentDetail(org.id, agent.id);
  const usage = useUsage(org.id);
  const used = detail.data?.budgetUsedPercent ?? 0;
  const shown = usageShown(agent.brain, used);
  const spent = usage.data?.find((u) => u.agentId === agent.id)?.costUsd;
  const limit = detail.data?.monthlyBudgetUsd ?? detail.data?.defaultBudgetUsd;
  const budgetText =
    viewer === "admin" && spent !== undefined && limit !== undefined
      ? t("agentPage.overview.spentOf", {
          spent: formatUsd(locale, spent),
          limit: usd(t, locale, limit),
          month: formatMonth(locale, new Date()),
        })
      : t(detail.data?.monthlyBudgetUsd === null ? "agentPage.overview.percentDefault" : "agentPage.overview.percent", {
          percent: formatPercent(locale, used),
        });
  return (
    <div className="agp-budget">
      {shown.plan && (
        <PlanMeter compact usage={shown.plan.usage} text={planMeterText(t, locale)} label={shown.plan.account} />
      )}
      {shown.budget && <span className="small muted">{budgetText}</span>}
    </div>
  );
}
