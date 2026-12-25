import { useApprovals, useDecideApprovals } from "@agenteschat/client";
import type { ApprovalsCard } from "@agenteschat/client/lib/action-cards";
import { digestCounts, digestGroups, digestRows } from "@agenteschat/client/lib/approval-card";
import { approvalDetail } from "@agenteschat/client/lib/approval-review";
import { digestLine } from "@agenteschat/client/lib/approval-words";
import { errorText } from "@agenteschat/client/lib/errors";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { EventPillAction, EventPillText, Pressable, Text, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { approvalTitleText, useApprovalSources } from "../approvals/parts";
import { WhenAsksLink } from "../approvals/when-asks";
import { AskWaiting } from "../chat/asks";
import { parseInline } from "../chat/logic";
import { Spans } from "../chat/MessageSpans";
import { useDirectory } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { OfferShell } from "./OfferShell";

/**
 * The right hand's approvals card (ADR 0137 §4) as a waiting pill that opens the next one still waiting. Its digest
 * (ADR 0177 §4), while the server calls two or more of them routine, is one summary: the line that counts what waits,
 * the routine ones by name with the agent that asked and where they act under it as on the web (the ones of one agent
 * that read the same on one row with how many, the first rows only until "See the other N"), one action that approves
 * them all as whoever taps (the server decides only the ones it still calls routine), and the way to read each. When
 * one agent asked them all, when it asks closes the digest in the words of the request's screen (`WhenAsksLink`).
 */
export function OfferApprovals({ card }: { card: ApprovalsCard }) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const dir = useDirectory();
  const approvals = useApprovals(orgId);
  const decide = useDecideApprovals(orgId);
  const [all, setAll] = useState(false);
  const rows = card.approvalIds.map((id) => approvals.data?.find((a) => a.id === id));
  const listed = rows.flatMap((a) => a ?? []);
  const routine = card.digest ? digestGroups(listed).routine : [];
  const sourceOf = useApprovalSources(routine);
  const next = rows.find((a) => a?.status === "pending");
  const open = () => router.push(`/approval/${next?.id ?? ""}` as never);
  if (routine.length > 0) {
    const count = routine.length;
    // Under each row, where its requests act in words: a connector's place, else its service's name (the pill draws no
    // mark); never the values they run with, which each request's screen lists.
    const group = digestRows(
      routine,
      (a) => approvalTitleText(t, a),
      (a) => approvalDetail(a, { t, title: approvalTitleText(t, a), service: sourceOf(a).name }),
      all,
    );
    // When to ask is one agent's choice ("Ask before acting: Only what is risky", as on the request's screen): several
    // agents' requests leave it to each request's screen.
    const decider = routine.find((a) => a.canDecide);
    const oneAgent = decider && routine.every((a) => a.agentId === decider.agentId) ? decider : undefined;
    return (
      <AskWaiting
        forMe
        mark="shield"
        words={digestLine(t, digestCounts(listed))}
        actions={
          <>
            <EventPillAction
              primary
              label={t("rightHand.digest.approve", { count })}
              loading={decide.isPending}
              onPress={() =>
                decide.mutate(
                  { ids: routine.map((a) => a.id), decision: "approve", only: "routine" },
                  {
                    // The same answer as the conversation's "Aprovar tudo". The agents are several: no name under it.
                    onSuccess: () => {
                      successHaptic();
                      toast({ title: t("mobile.approval.approved") });
                    },
                    onError: (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }),
                  },
                )
              }
            />
            <EventPillAction label={t("rightHand.digest.each")} disabled={decide.isPending} onPress={open} />
          </>
        }
        below={
          <EventPillText>
            <View style={styles.items}>
              {group.rows.map((row) => {
                const under = [dir.anyAgent(row.agentId)?.name, row.detail].filter(Boolean).join(" · ");
                return (
                  <View key={row.id}>
                    <Text variant="footnote">{row.count > 1 ? `${row.title} × ${row.count}` : row.title}</Text>
                    {under ? (
                      <Text variant="footnote" tone="muted">
                        <Spans inline={parseInline(under)} />
                      </Text>
                    ) : null}
                    {row.why ? (
                      <Text variant="footnote" tone="muted">
                        <Spans inline={parseInline(row.why)} />
                      </Text>
                    ) : null}
                  </View>
                );
              })}
              {group.folds ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: all }}
                  hitSlop={8}
                  onPress={() => setAll((v) => !v)}
                  style={({ pressed }) => [styles.more, pressed && styles.pressed]}
                >
                  <Text variant="footnote" style={styles.semibold}>
                    {all ? t("folded.less") : t("rightHand.digest.more", { count: group.hidden })}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            <Text variant="footnote" tone="muted">
              {t("rightHand.digest.help")}
            </Text>
            {oneAgent ? <WhenAsksLink approval={oneAgent} /> : null}
          </EventPillText>
        }
      />
    );
  }
  const titles = rows
    .map((a) => a?.title)
    .filter(Boolean)
    .join(", ");
  return (
    <OfferShell
      icon="shield"
      title={t("rightHand.approvals.title")}
      why={card.why}
      detail={titles}
      done={approvals.isSuccess && !next ? `${t("rightHand.approvals.done")}: ${titles}` : null}
      action={next ? t("rightHand.open.open") : null}
      onAction={open}
      blocked=""
    />
  );
}

const styles = StyleSheet.create({
  // Each request and its line read as one, apart from the next.
  items: { gap: 4 },
  more: { alignSelf: "flex-start", minHeight: 28, justifyContent: "center" },
  semibold: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
});
