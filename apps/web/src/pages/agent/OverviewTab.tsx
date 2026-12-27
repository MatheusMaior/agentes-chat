import { useAgentDetail } from "@agenteschat/client";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { excerpt } from "@agenteschat/client/lib/text";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { Button, Card, Icon, Locked, Textarea } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentSetupCard } from "@/components/AgentSetup";
import { SignedOutLines } from "@/components/NoAi";
import { useOrg } from "@/components/org-context";
import { useTextLimit } from "@/hooks/useTextLimit";
import { AppsCard } from "./AppsCard";
import { CardHead, useAgentEdit } from "./context";
import { HowItWorks } from "./HowItWorks";
import { ReadOnlyNote } from "./pieces";
import { WithWho } from "./WithWho";

/** "What it does": the start of its instructions in plain words, up to three lines and this many characters. */
const DOES_PREVIEW = 280;

/**
 * Overview: the agent's quick edits. What waits on someone, what it does (its instructions, edited right there), the
 * apps it uses at their levels, how it works (when it asks, who thinks, its computer) and who it works with. Wide, how
 * it works is a column on the right; narrow (the panel, below 1100px), one column in that order.
 */
export function OverviewTab() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent, viewer } = useAgentEdit();
  const detail = useAgentDetail(org.id, agent.id);
  const approvals = detail.data?.pendingApprovals ?? 0;
  return (
    <>
      {/* A new agent's checklist (ADR 0155 §2), while something is left. */}
      <AgentSetupCard agent={agent} place="profile" />
      <SignedOutLines agentIds={[agent.id]} />
      {viewer === "member" && <ReadOnlyNote />}
      <div className="agp-overview">
        {approvals > 0 && (
          <div className="agp-attns">
            <div className="agp-attn ac-mediarow">
              <span className="ac-mediarow__face">
                <span className="agp-ib agp-ib--warn">
                  <Icon name="lock" size={16} />
                </span>
              </span>
              <span className="ac-mediarow__head">
                <b>{t("agentPage.overview.approvals", { count: approvals })}</b>
              </span>
              <span className="ac-mediarow__end ac-mediarow__end--wrap">
                <Button asChild size="sm">
                  <Link to="/org/$orgId/approvals" params={{ orgId: org.id }}>
                    {t("agentPage.overview.seeApprovals")}
                  </Link>
                </Button>
              </span>
            </div>
          </div>
        )}
        <DoesCard />
        <AppsCard overview />
        <div className="agp-col agp-overview__side">
          <HowItWorks />
        </div>
        <WithWho />
      </div>
    </>
  );
}

/**
 * What it does: the start of its instructions; "Editar" opens them right there, saved with Salvar (the page's save, as
 * the save bar's) or put back with Cancelar, and the Instruções tab for more room. Who can't edit them reads them all
 * there.
 */
function DoesCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent, g, draft, set, revert, can, goTo, save, saving } = useAgentEdit();
  const limit = useTextLimit(FIELD_LIMITS.instructions);
  const [editing, setEditing] = useState(false);
  const editable = can("instructions");
  const cancel = () => {
    revert("instructions");
    setEditing(false);
  };
  const done = () =>
    void save().then((ok) => {
      if (ok) setEditing(false);
    });
  return (
    <Card as="section" className="agp-card" aria-labelledby="ov-does">
      <CardHead
        id="ov-does"
        icon="document"
        title={t("agentPage.overview.does", g)}
        hint={{
          name: t("common.about", { label: t("agentPage.overview.does", g) }),
          text: t(modeKey(org, "agent.instructionsHelp"), { ...g, org: org.name }),
        }}
        action={
          editing ? undefined : (
            <Button variant="link" onClick={() => (editable ? setEditing(true) : goTo("instructions"))}>
              {editable ? t("agent.edit") : t("agentPage.overview.readAll")}
            </Button>
          )
        }
      />
      {editing ? (
        <div className="agp-does">
          <Locked when={saving}>
            <Textarea
              rows={5}
              autoGrow
              autoFocus
              limit={limit}
              aria-label={t("agent.instructions")}
              placeholder={t("newAgent.instructionsPlaceholder")}
              value={draft.instructions}
              onChange={(e) => set("instructions", e.target.value)}
            />
          </Locked>
          <div className="agp-does__foot">
            <Button variant="link" onClick={() => goTo("instructions")}>
              {t("agentPage.overview.openInInstructions")}
            </Button>
            <span className="ac-acts">
              <Button onClick={cancel}>{t("common.cancel")}</Button>
              <Button variant="primary" loading={saving} onClick={done}>
                {t("common.save")}
              </Button>
            </span>
          </div>
        </div>
      ) : agent.instructions.trim() ? (
        <p className="agp-prose">{excerpt(agent.instructions, DOES_PREVIEW)}</p>
      ) : (
        <p className="muted">{t("agent.noInstructions", g)}</p>
      )}
    </Card>
  );
}
