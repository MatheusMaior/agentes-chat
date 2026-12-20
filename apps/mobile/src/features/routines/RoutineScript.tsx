import type { Routine, RoutineRunScript } from "@agenteschat/client";
import { useRoutineScript } from "@agenteschat/client";
import { highlightCode } from "@agenteschat/client/lib/code";
import { routineScriptWords, runScriptLine } from "@agenteschat/client/lib/routine-script";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { CARD_PAD, GroupedHeader, GroupedList, GroupedRow, LineIcon, Sheet, SheetBar, SkeletonList, Text } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { CodeText, CopyButton } from "../chat/CodeCard";
import { confirmAction } from "../settings/parts";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useOrgId } from "../shared/hooks";
import { useRoutineControls } from "./hooks";
import { runScriptIcon, SCRIPT_ICON, scriptChoices } from "./logic";

/** The confirm's words for each way back (the toast after it is `useRoutineControls`'s). */
const SEND_BACK = {
  stopTest: { title: "routines.script.stopTestTitle", body: "routines.script.stopTestBody" },
  undo: { title: "routines.script.undoTitle", body: "routines.script.undoBody" },
} as const;

/**
 * A routine's script on its screen (ADR 0317), its habit in people's words, the web's section on the phone: what it is
 * now (tested beside its agent, doing the runs without AI, or back with the agent and why), an ⓘ that says what a
 * habit is, its code in a sheet for who reads the routine's instructions and, for who changes the routine, the way
 * back, asked first ("Voltar ao agente" while it does the runs, "Parar o teste" while it is tested), then the switch
 * that allows habits at all, "Pode virar hábito" (`scriptChoices`). `title`: the routine's, `agent`: its agent's name.
 */
export function RoutineScriptSection({ routine: r, title, agent }: { routine: Routine; title: string; agent: string }) {
  const { t, i18n } = useTranslation();
  const controls = useRoutineControls(r);
  const [reading, setReading] = useState(false);
  const choices = scriptChoices(r);
  if (!choices) return null;
  const { script, back } = choices;
  const words = script ? routineScriptWords(t, script, agent, i18n.language) : null;
  return (
    <>
      {/* The ⓘ says what a habit is beside one; before there is one, the switch's line says it. */}
      <GroupedHeader
        {...(script
          ? {
              hint: {
                name: t("common.about", { label: t("routines.script.title") }),
                text: t("routines.script.hint", { needed: script.needed }),
              },
            }
          : {})}
      >
        {t("routines.script.title")}
      </GroupedHeader>
      <GroupedList>
        {script && words ? (
          <GroupedRow
            icon={SCRIPT_ICON[script.status]}
            label={words.title}
            labelLines={0}
            sub={words.line}
            subLines={0}
            media
          />
        ) : null}
        {choices.read ? (
          <GroupedRow icon="code" label={t("routines.script.see")} chevron onPress={() => setReading(true)} />
        ) : null}
        {back ? (
          <GroupedRow
            icon="undo"
            label={t(`routines.script.${back}`)}
            disabled={controls.action.isPending}
            onPress={() =>
              confirmAction({
                title: t(SEND_BACK[back].title, { name: title }),
                text: t(SEND_BACK[back].body, { agent }),
                action: t(`routines.script.${back}`),
                cancel: t("common.cancel"),
                // A choice, not a loss: the agent does the runs again, as it did before the script.
                destructive: false,
                onConfirm: () => controls.undoScript(back === "stopTest"),
              })
            }
          />
        ) : null}
        {choices.toggle ? (
          <GroupedRow
            label={t("routines.script.allow")}
            sub={t("routines.script.allowLine", { name: agent })}
            subLines={0}
            toggle={choices.allowed}
            disabled={controls.action.isPending}
            onPress={() => controls.allowHabits(!choices.allowed)}
          />
        ) : null}
      </GroupedList>
      {choices.read && script ? (
        <ScriptCode
          routine={r}
          title={title}
          summary={script.summary}
          open={reading}
          onClose={() => setReading(false)}
        />
      ) : null}
    </>
  );
}

/**
 * Its code, read when the sheet opens: what it does in its agent's words, the reads it names, then the code itself as
 * the conversation's code sheet draws it (highlighted, numbered, sideways), copied from the bar.
 */
function ScriptCode({
  routine: r,
  title,
  summary,
  open,
  onClose,
}: {
  routine: Routine;
  title: string;
  summary: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const code = useRoutineScript(useOrgId(), r.id, open);
  const text = code.data?.code ?? null;
  const lines = useMemo(() => (text === null ? [] : highlightCode(text, "js")), [text]);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      header={<SheetBar onClose={onClose} {...(text !== null ? { trailing: <CopyButton text={text} plate /> } : {})} />}
    >
      {/* The title on a row of its own under the bar: a routine's name is never cut beside the close. */}
      <Text variant="title" accessibilityRole="header">
        {t("routines.script.codeTitle", { name: title })}
      </Text>
      {summary ? <Text tone="muted">{summary}</Text> : null}
      {code.isError ? (
        <LoadFailed onRetry={() => void code.refetch()} />
      ) : code.data === undefined ? (
        <SkeletonList rows={3} />
      ) : code.data ? (
        <>
          {code.data.tools.length > 0 ? (
            <Text variant="footnote" tone="muted">
              {t("routines.script.reads", { tools: code.data.tools.join(", ") })}
            </Text>
          ) : null}
          <GroupedList>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.code}>
              <CodeText lines={lines} numbered />
            </ScrollView>
          </GroupedList>
        </>
      ) : null}
    </Sheet>
  );
}

/** What a run's script did, under the run's outcome in the routine's history; nothing for a run without one. */
export function RunScriptLine({ mark }: { mark: RoutineRunScript | undefined }) {
  const { t } = useTranslation();
  const c = useColors();
  const line = runScriptLine(t, mark);
  if (!line) return null;
  return (
    <View style={styles.run}>
      {/* On the line's first row of letters, as the routine's other notes. */}
      <LineIcon variant="footnote" name={runScriptIcon(mark)} size={14} color={c.muted} />
      <Text variant="footnote" tone="muted" style={styles.shrink}>
        {line}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  code: { paddingHorizontal: CARD_PAD, paddingVertical: SPACE[3] },
  // The web's icon line: 8 between the icon and its words.
  run: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  shrink: { flexShrink: 1, minWidth: 0 },
});
