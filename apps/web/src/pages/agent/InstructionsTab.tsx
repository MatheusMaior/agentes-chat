import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { Button, Card, diffLines, Textarea } from "@agenteschat/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InstructionTips } from "@/components/AgentFields";
import { useOrg } from "@/components/org-context";
import { ProseDiff } from "@/components/ProseDiff";
import { useDirectory } from "@/hooks/useDirectory";
import { useTextLimit } from "@/hooks/useTextLimit";
import { Markdown } from "@/lib/markdown";
import { CardHead, useAgentEdit } from "./context";

/** Instruções: the text, edited in place (admins); what changed, as a diff; tips to add a line. */
export function InstructionsTab() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const { agent, g, draft, saved, set, can, changeOf } = useAgentEdit();
  const [showDiff, setShowDiff] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const limit = useTextLimit(FIELD_LIMITS.instructions);
  const editable = can("instructions");
  const changed = Boolean(changeOf("instructions"));
  const helper =
    (agent.ownerUserId ? dir.memberById.get(agent.ownerUserId)?.name : me.user.name)?.split(/\s+/)[0] ?? me.user.name;
  return (
    <>
      {/* Who changes them is the card's own lock line: no note over it saying it again. */}
      <div className="agp-cols agp-cols--one">
        <div className="agp-col">
          <Card as="section" className="agp-card" data-changed={changed || undefined} aria-labelledby="in-title">
            <CardHead
              id="in-title"
              icon="document"
              title={t("agentPage.overview.does", g)}
              hint={{
                name: t("common.about", { label: t("agentPage.overview.does", g) }),
                text: t(modeKey(org, "agent.instructionsHelp"), { ...g, org: org.name }),
              }}
              changeKeys={["instructions"]}
              lock="instructions"
              // In the head: the save bar that comes with a change sits over whatever is low on the screen.
              action={
                changed && (
                  <Button size="sm" variant="ghost" aria-expanded={showDiff} onClick={() => setShowDiff((v) => !v)}>
                    {t(showDiff ? "agentPage.instructions.hideDiff" : "agentPage.instructions.showDiff")}
                  </Button>
                )
              }
            />
            {editable ? (
              <>
                {changed && showDiff && (
                  <ProseDiff
                    label={t("agentPage.instructions.diff")}
                    lines={diffLines(saved.instructions.split("\n"), draft.instructions.split("\n"))}
                  />
                )}
                <Textarea
                  ref={area}
                  className="newag__textarea agp-instructions"
                  rows={14}
                  limit={limit}
                  aria-label={t("agent.instructions")}
                  placeholder={t("newAgent.instructionsPlaceholder")}
                  value={draft.instructions}
                  onChange={(e) => set("instructions", e.target.value)}
                />
                <div className="newag__ta-meta" style={{ justifyContent: "flex-end" }}>
                  <span className="newag__count ac-num" aria-hidden="true">
                    {draft.instructions.length}
                  </span>
                  <span className="ac-visually-hidden">
                    {t("newAgent.characters", { count: draft.instructions.length })}
                  </span>
                </div>
                <InstructionTips
                  helper={helper}
                  onAdd={(line) => {
                    const v = draft.instructions;
                    set("instructions", (v.trim() ? `${v.replace(/\s+$/, "")}\n` : "") + line);
                    setTimeout(() => {
                      const ta = area.current;
                      ta?.focus();
                      ta?.setSelectionRange?.(ta.value.length, ta.value.length);
                    });
                  }}
                />
              </>
            ) : agent.instructions.trim() ? (
              <Markdown source={agent.instructions} variant="message" className="agp-prose" />
            ) : (
              <p className="muted">{t("agent.noInstructions", g)}</p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
