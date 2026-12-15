import { type Agent, useArchiveAgent, useArchiveImpact, useUnarchiveAgent } from "@agenteschat/client";
import {
  ARCHIVE_NOBODY,
  type ArchiveGroup,
  archiveChoices,
  archiveGroupText,
  defaultTakeover,
  hasDependents,
} from "@agenteschat/client/lib/archive";
import { errorText } from "@agenteschat/client/lib/errors";
import { joinSentences } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { surfaceMarkUrl } from "@agenteschat/client/lib/surface-links";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { serverUrl } from "@/lib/server";
import { Button, GroupedFooter, GroupedList, GroupedRow, type IconName, useToast } from "@/ui";
import { iconUri } from "../connectors/logic";
import { AgentFace } from "../shared/Face";
import { useDirectory, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { SheetTitle } from "../shared/PromptForm";

/**
 * "Arquivar agente" on the phone, as the web's dialog: what depends on the agent, a group a list, its count at the
 * row's end and a few names under it; under each group that would stop, its own row with who takes over (the suggested
 * agent first, a sheet of the choices on a tap); what happens to the rest under their words; what stays; then Arquivar
 * over Cancelar. Nothing depending on it: the short confirm. A server without the read archives as before. `onDone`
 * closes the sheet it is in.
 */
export function ArchiveAgentSheet({ agent, onDone }: { agent: { id: string; name: string }; onDone: () => void }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const dir = useDirectory();
  const impact = useArchiveImpact(orgId, agent.id);
  const archive = useArchiveAgent(orgId);
  const unarchive = useUnarchiveAgent(orgId);
  const [picked, setPicked] = useState<Partial<Record<ArchiveGroup, string>>>({});
  const g = agentGrammar(agent.name);
  const seen = impact.data;
  const successors = (seen?.successors ?? []).flatMap((id) => {
    const a = dir.agentById.get(id);
    return a ? [a] : [];
  });
  const choice = (group: ArchiveGroup) => picked[group] ?? (seen ? defaultTakeover(seen, successors) : ARCHIVE_NOBODY);

  const confirm = () => {
    // The call's own promise, not `mutate`'s callbacks: those never run once this sheet closes and unmounts.
    void archive.mutateAsync({ agentId: agent.id, ...(seen ? { choices: archiveChoices(choice) } : {}) }).then(
      (done) => {
        const said = t("agentPage.archive.done", g);
        const kept = done ? done.routinesKept : 0;
        toast({
          title: kept > 0 ? joinSentences(t, said, t("agentPage.archive.routinesKept", { count: kept })) : said,
          action: {
            label: t("agentPage.undo"),
            onPress: () =>
              void unarchive.mutateAsync(agent.id).catch((e: unknown) => toast({ title: errorText(t, e), icon: "x" })),
          },
        });
      },
      (e: unknown) => toast({ title: errorText(t, e), icon: "x" }),
    );
    onDone();
  };

  /** A group that would stop: its row, then the row of who takes it over, or what happens with nobody to. */
  const takeover = (group: ArchiveGroup, title: string, nobody: string, label: (a: Agent) => string) => {
    if (successors.length === 0) return null;
    const now = choice(group);
    const who = successors.find((a) => a.id === now);
    const pick = () =>
      void pickOne({
        title: t("agentPage.archive.who", { group: title }),
        value: now,
        options: [
          ...successors.map((a) => ({
            key: a.id,
            label: label(a),
            leading: { kind: "agent" as const, agentId: a.id },
          })),
          { key: ARCHIVE_NOBODY, label: nobody, leading: { kind: "icon" as const, name: "pause" as const } },
        ],
      }).then((key) => {
        if (key !== null) setPicked((p) => ({ ...p, [group]: key }));
      });
    return (
      <GroupedRow
        {...(who ? { leading: <AgentFace agentId={who.id} size={28} live={false} /> } : { icon: "pause" as const })}
        label={who ? label(who) : nobody}
        menu
        onPress={pick}
      />
    );
  };
  const handTo = (a: Agent) => t("agentPage.archive.handTo", agentGrammar(a.name));
  const text = seen ? archiveGroupText(t, seen) : null;
  const group = (
    key: string,
    look: { icon: IconName } | { mark: string | null },
    title: string,
    count: number | null,
    sub: string | undefined,
    after: { outcome: string } | { choice: ReturnType<typeof takeover>; nobody: string },
  ) => {
    const outcome = "outcome" in after ? after.outcome : after.choice ? undefined : after.nobody;
    return (
      <GroupedList key={key}>
        <GroupedRow
          {...("icon" in look ? { icon: look.icon } : { icon: "phone" as const, mark: look.mark })}
          label={title}
          {...(count !== null ? { value: String(count), figure: true } : {})}
          {...(sub ? { sub, subLines: 2 } : {})}
          {...(outcome ? { belowText: outcome } : {})}
        />
        {"choice" in after ? after.choice : null}
      </GroupedList>
    );
  };
  const groups =
    seen && text
      ? [
          seen.routines.count > 0 &&
            group(
              "routines",
              { icon: "clock" },
              t("agentPage.archive.groups.routines"),
              seen.routines.count,
              text.routines,
              {
                choice: takeover(
                  "routines",
                  t("agentPage.archive.groups.routines"),
                  t("agentPage.archive.keepPaused"),
                  handTo,
                ),
                nobody: t("agentPage.archive.keepPaused"),
              },
            ),
          seen.widgets.count > 0 &&
            group(
              "widgets",
              { icon: "chart" },
              t("agentPage.archive.groups.widgets"),
              seen.widgets.count,
              text.widgets,
              {
                outcome: t("agentPage.archive.outcome.widgets"),
              },
            ),
          seen.tasks.count > 0 &&
            group("tasks", { icon: "issue" }, t("agentPage.archive.groups.tasks"), seen.tasks.count, text.tasks, {
              choice: takeover("tasks", t("agentPage.archive.groups.tasks"), t("agentPage.archive.unassigned"), handTo),
              nobody: t("agentPage.archive.unassigned"),
            }),
          seen.channels.count > 0 &&
            group(
              "channels",
              { icon: "hash" },
              t("agentPage.archive.groups.channels"),
              seen.channels.count,
              text.channels,
              {
                choice: takeover(
                  "channels",
                  t("agentPage.archive.groups.channels"),
                  t("agentPage.archive.nobody"),
                  (a) => t("agentPage.archive.takesOver", { name: a.name }),
                ),
                nobody: t("agentPage.archive.nobody"),
              },
            ),
          seen.approvals.count > 0 &&
            group(
              "approvals",
              { icon: "wait" },
              t("agentPage.archive.groups.approvals"),
              seen.approvals.count,
              text.approvals,
              {
                outcome: t("agentPage.archive.outcome.approvals"),
              },
            ),
          seen.surfaces.length > 0 &&
            group(
              "surfaces",
              { mark: iconUri(serverUrl(), surfaceMarkUrl(seen.surfaces[0]?.plugin ?? "")) },
              text.surfacesTitle,
              null,
              text.surfaces,
              { outcome: t("agentPage.archive.outcome.surfaces") },
            ),
        ]
      : [];
  const intro = impact.isError
    ? t("agentPage.archive.text", g)
    : seen
      ? t(hasDependents(seen) ? "agentPage.archive.intro" : "agentPage.archive.alone", g)
      : undefined;

  return (
    <View style={styles.sheet}>
      <SheetTitle
        leading={<AgentFace agentId={agent.id} size={40} />}
        title={t("agentPage.archive.title", g)}
        {...(intro ? { subtitle: intro } : {})}
      />
      {impact.isPending ? <ActivityIndicator style={styles.wait} /> : null}
      {groups}
      {seen ? <GroupedFooter>{t("agentPage.archive.kept")}</GroupedFooter> : null}
      <View style={styles.acts}>
        <Button
          variant="secondary"
          danger
          wide
          label={t("agentPage.archive.button")}
          disabled={impact.isPending}
          onPress={confirm}
        />
        <Button variant="ghost" wide label={t("common.cancel")} onPress={onDone} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: 16 },
  wait: { paddingVertical: 24 },
  acts: { gap: 8, paddingTop: 8 },
});
