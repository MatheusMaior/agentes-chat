import { type Approval, useAskedMeansApproved, useChangeWhenAsks, useUndoWhenAsks } from "@agenteschat/client";
import {
  APPROVALS_LEVELS,
  approvalsLevelOf,
  approvalsLevelText,
  changesWhenAsks,
  followsWorkspace,
} from "@agenteschat/client/lib/approvals-level";
import { can } from "@agenteschat/client/lib/permissions";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native";
import { useOrg } from "@/providers/org";
import { Pressable, Text, useToast } from "@/ui";
import { useFailed } from "../routines/hooks";
import { useDirectory, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";

/**
 * When an agent asks for approval (ADR 0173), changed from one of its waiting requests, as the web's "Change when it
 * asks": for who decides it and may set its agent's level (who manages that agent, the server's `canManage`), the
 * agent's three choices in the picker sheet. Choosing approves nothing. Who may set the workspace's level gets "For
 * every agent in the workspace" under them. A toast says the new choice, with Undo.
 *
 * The choice now, in the words of the row that shows it ("Ask before acting", with the picker's own verb): `value`, the
 * level in a word or two ("Only what is risky"), the one asked for while it saves and then the saved one, which the
 * agents' list holds from the save on (`changeWhenAsksMutation`), so the old one never shows again in between; `note`,
 * "like the workspace" while the agent follows the workspace's choice (a choice for every agent, saving, is one).
 */
export function useWhenAsks(approval: Approval | undefined) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const failed = useFailed();
  const change = useChangeWhenAsks(orgId);
  const undo = useUndoWhenAsks(orgId);
  const asked = useAskedMeansApproved();
  const agent = approval ? dir.agentById.get(approval.agentId) : undefined;
  const shown = Boolean(approval && agent && changesWhenAsks(agent, approval));
  const open = async () => {
    if (!agent) return;
    const level = approvalsLevelOf(agent);
    let everyAgent = false;
    const picked = await pickOne({
      title: `${t("approvalsLevel.title")} · ${agent.name}`,
      value: level,
      options: APPROVALS_LEVELS.map((value) => ({
        key: value,
        label: t(`approvalsLevel.${value}.title`),
        // Whole: "Never"'s exception is part of the choice.
        sub: approvalsLevelText(t, value, asked),
        subLines: 0,
      })),
      // The workspace's level reaches private agents too: owners and administrators only (ADR 0085 addendum of
      // 2026-11-17, the server's `setWorkspaceApprovalsLevel`).
      ...(can(org, "administrator")
        ? { toggle: { label: t("approvalsLevel.everyAgent"), onChange: (on: boolean) => (everyAgent = on) } }
        : {}),
    });
    const next = APPROVALS_LEVELS.find((value) => value === picked);
    if (!next || (next === level && !everyAgent)) return;
    change.mutate(
      { agentId: agent.id, level: next, everyAgent },
      {
        onSuccess: (before) => {
          const words = t(`approvalsLevel.${next}.title`);
          toast({
            title: everyAgent
              ? t("approvalsLevel.nowEveryAgent", { level: words })
              : t("approvalsLevel.now", { name: agent.name, level: words }),
            agentId: agent.id,
            action: {
              label: t("approvalsLevel.undo"),
              onPress: () => undo.mutate({ before, everyAgent }, { onError: failed }),
            },
          });
        },
        onError: failed,
      },
    );
  };
  const level = (change.isPending ? change.variables?.level : undefined) ?? approvalsLevelOf(agent);
  const follows = change.isPending ? Boolean(change.variables?.everyAgent) : followsWorkspace(agent);
  return {
    shown,
    value: t(`approvalsLevel.${level}.when`),
    note: follows ? t("approvalsLevel.likeWorkspace") : undefined,
    /** The choice as the picker words it ("Só o arriscado") and what it does, for a row of its own (its details). */
    title: t(`approvalsLevel.${level}.title`),
    text: approvalsLevelText(t, level, asked),
    follows,
    open: () => void open(),
    pending: change.isPending || undo.isPending,
  };
}

/**
 * Under the right hand's digest of routine requests, when one agent asked them all: the row of the request's screen in
 * the digest's own shape, one line of words as its "See the other N" (wrapping, never cut), what it sets and the choice
 * now ("Ask before acting: Only what is risky", "· like the workspace" while the agent follows it). A tap opens the same
 * choices. A conversation's approval card has none: its request's screen holds the row (`ApprovalSheet`).
 */
export function WhenAsksLink({ approval }: { approval: Approval }) {
  const { t } = useTranslation();
  const when = useWhenAsks(approval);
  if (!when.shown) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: when.pending }}
      disabled={when.pending}
      hitSlop={8}
      onPress={when.open}
      style={({ pressed }) => [styles.line, (pressed || when.pending) && styles.dim]}
    >
      <Text variant="footnote" style={styles.semibold}>
        {t("approvalsLevel.whenAsksLine", { level: [when.value, when.note].filter(Boolean).join(" · ") })}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // From the digest's edge, as wide as its words, as tall as its "See the other N".
  line: { alignSelf: "flex-start", minHeight: 28, justifyContent: "center" },
  semibold: { fontWeight: "600" },
  dim: { opacity: 0.6 },
});
