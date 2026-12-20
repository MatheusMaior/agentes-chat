import { type PackageCard, type PackageDetails, useDecidePackage, usePackageReview } from "@agenteschat/client";
import { packageWords } from "@agenteschat/client/lib/action-cards";
import { errorText } from "@agenteschat/client/lib/errors";
import { takenHandles } from "@agenteschat/client/lib/new-agent";
import {
  type AgentEdit,
  agentsAs,
  type PackageChoice,
  packageChoices,
  packageRenames,
  renameMentions,
  routineWhen,
  skillText,
} from "@agenteschat/client/lib/package-choices";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput } from "react-native";
import { AgentAvatar } from "@/agent/AgentAvatar";
import {
  Button,
  fieldText,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Locked,
  SheetBar,
  SheetScreen,
  SkeletonList,
  Text,
  useTheme,
} from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { useDirectory, useOrgId } from "../shared/hooks";
import { useSheet } from "../shared/SheetHost";
import { TextArea } from "../shared/TextArea";
import { usePackageChoice } from "./package-choice";

type PackageAgent = PackageCard["agents"][number];
type Places = "skills" | "pages" | "tasks" | "routines";

/** Every @ an agent of the package can't take here: the workspace's agents (and the ones they had) and its people. */
export function useTakenHandles() {
  const dir = useDirectory();
  return useMemo(
    () => takenHandles([...dir.agentById.values()], [...dir.memberById.values()]),
    [dir.agentById, dir.memberById],
  );
}

export const packageLook = (agent: Pick<PackageAgent, "appearance">) => ({
  color: agent.appearance.color ?? "sky",
  eyes: agent.appearance.eyes ?? "round",
  accessory: agent.appearance.accessory,
});

/** An item left out comes back, one in goes out. */
const flipped = (out: number[], index: number) =>
  out.includes(index) ? out.filter((i) => i !== index) : [...out, index];

/**
 * The web's review (ADR 0301, addendum of 2026-12-17) as the phone's lists: a group per kind and a row per item, each
 * checked while it comes, its whole text under its ⓘ as it will be written, and each agent edited on a sheet of its own
 * (Editar). Taking an agent out takes its routines with it, and its tasks come with no one on them. Installing from
 * here installs what is checked.
 */
export function PackageReviewSheet({ messageId, card }: { messageId: string; card: PackageCard }) {
  const { t, i18n } = useTranslation();
  const sheet = useSheet();
  const orgId = useOrgId();
  const details = usePackageReview(orgId, messageId, true);
  const decide = useDecidePackage(orgId, messageId, card.digest);
  const taken = useTakenHandles();
  const [choice] = usePackageChoice(messageId);
  const { notes } = packageWords(t, card);
  return (
    <SheetScreen>
      <SheetBar inset title={card.name} onClose={sheet.back} />
      {details.isError ? (
        <LoadFailed onRetry={() => void details.refetch()} />
      ) : !details.data ? (
        <SkeletonList rows={4} />
      ) : (
        <>
          <Text variant="footnote" tone="muted">
            {t("agentPackage.reviewHint")}
          </Text>
          <ReviewLists messageId={messageId} card={card} details={details.data} taken={taken} />
          {notes.length > 0 ? (
            <Text variant="footnote" tone="muted">
              {notes.join(" ")}
            </Text>
          ) : null}
          {decide.isError ? <Text tone="danger">{errorText(t, decide.error, i18n.language)}</Text> : null}
          <Locked when={decide.isPending}>
            <Button
              wide
              wrap
              variant="primary"
              label={t("agentPackage.install")}
              loading={decide.isPending}
              onPress={() =>
                decide.mutate(
                  { decision: "install", choices: packageChoices(card, choice, taken) },
                  { onSuccess: () => sheet.back() },
                )
              }
            />
          </Locked>
        </>
      )}
    </SheetScreen>
  );
}

function ReviewLists({
  messageId,
  card,
  details,
  taken,
}: {
  messageId: string;
  card: PackageCard;
  details: PackageDetails;
  taken: ReadonlySet<string>;
}) {
  const { t, i18n } = useTranslation();
  const sheet = useSheet();
  const [choice, setChoice] = usePackageChoice(messageId);
  const as = agentsAs(card.agents, choice, taken);
  const renames = packageRenames(as, choice);
  const written = (text: string) => renameMentions(text, renames);
  const out = (handle: string) => choice.skip.includes(handle);
  const coming = details.agents.filter((agent) => !out(agent.handle));
  const skillsIn = new Set(details.skills.flatMap((skill, i) => (choice.skills.includes(i) ? [] : [skill.name])));
  const flip = (key: Places, index: number) =>
    setChoice((was): PackageChoice => ({ ...was, [key]: flipped(was[key], index) }));
  // The small line under an item's name, and the ⓘ after the name that opens its whole text under its row, where the
  // web's arrow does (beside an ⓘ the small line is the row's `status`).
  const lines = (name: string, line: string, text: string) =>
    text.trim()
      ? { hint: { name: t("agentPackage.showText", { name }), text }, ...(line ? { status: line } : {}) }
      : line
        ? { sub: line }
        : {};
  const board = details.board;
  return (
    <>
      <GroupedHeader>{t("agentPackage.agents")}</GroupedHeader>
      <GroupedList>
        {details.agents.map((agent) => {
          const now = as.get(agent.handle) ?? agent;
          const off = out(agent.handle);
          const skills = agent.skills.filter((name) => skillsIn.has(name));
          const edited = choice.edits[agent.handle]?.instructions;
          return (
            <GroupedRow
              key={agent.handle}
              label={now.name}
              {...lines(
                now.name,
                [
                  now.role,
                  `@${now.handle}`,
                  skills.length > 0 ? t("agentPackage.skillsOf", { names: skills.join(", ") }) : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
                edited?.trim() ? edited : written(agent.instructions),
              )}
              subLines={0}
              media
              leading={<AgentAvatar agent={packageLook(agent)} size={GROUPED_ROW.lead} live={false} name={now.name} />}
              checked={!off}
              many
              faint={off}
              // The last agent in stays: a package installs at least one.
              onPress={
                !off && coming.length === 1
                  ? undefined
                  : () =>
                      setChoice((was) => ({
                        ...was,
                        skip: off ? was.skip.filter((h) => h !== agent.handle) : [...was.skip, agent.handle],
                      }))
              }
              action={
                off
                  ? undefined
                  : {
                      label: t("agentPackage.edit"),
                      onPress: () => sheet.push(<PackageAgentSheet messageId={messageId} card={card} agent={agent} />),
                    }
              }
            />
          );
        })}
      </GroupedList>
      {details.skills.length > 0 ? (
        <>
          <GroupedHeader>{t("skills.title")}</GroupedHeader>
          <GroupedList>
            {details.skills.map((skill, i) => (
              <GroupedRow
                key={skill.name}
                label={skill.name}
                {...lines(skill.name, written(skill.description), skillText(i18n.language, skill, written(skill.body)))}
                subLines={0}
                checked={!choice.skills.includes(i)}
                many
                onPress={() => flip("skills", i)}
              />
            ))}
          </GroupedList>
        </>
      ) : null}
      {details.wiki.length > 0 ? (
        <>
          <GroupedHeader>{t("wiki.title")}</GroupedHeader>
          <GroupedList>
            {details.wiki.map((page, i) => (
              <GroupedRow
                // biome-ignore lint/suspicious/noArrayIndexKey: a package's pages are fixed by its digest, and their titles may repeat
                key={i}
                label={page.title}
                {...lines(page.title, page.folder, written(page.body))}
                checked={!choice.pages.includes(i)}
                many
                onPress={() => flip("pages", i)}
              />
            ))}
          </GroupedList>
        </>
      ) : null}
      {board ? (
        <>
          <GroupedHeader>{t("issues.board")}</GroupedHeader>
          <GroupedList>
            <GroupedRow
              label={board.name}
              sub={board.columns.map((column) => column.name).join(", ")}
              subLines={0}
              checked={!choice.noBoard}
              many
              onPress={() => setChoice((was) => ({ ...was, noBoard: !was.noBoard }))}
            />
          </GroupedList>
        </>
      ) : null}
      {board && board.tasks.length > 0 ? (
        <>
          <GroupedHeader>{t("issues.title")}</GroupedHeader>
          <GroupedList>
            {board.tasks.map((task, i) => (
              <GroupedRow
                // biome-ignore lint/suspicious/noArrayIndexKey: a package's tasks are fixed by its digest, and their titles may repeat
                key={i}
                label={written(task.title)}
                {...lines(
                  task.title,
                  choice.noBoard
                    ? t("agentPackage.withBoard")
                    : `${task.column} · ${
                        task.agent && !out(task.agent) ? `@${as.get(task.agent)?.handle}` : t("agentPackage.nobody")
                      }`,
                  written(task.description),
                )}
                subLines={0}
                checked={!choice.noBoard && !choice.tasks.includes(i)}
                many
                disabled={choice.noBoard}
                onPress={() => flip("tasks", i)}
              />
            ))}
          </GroupedList>
        </>
      ) : null}
      {details.routines.length > 0 ? (
        <>
          <GroupedHeader>{t("routines.title")}</GroupedHeader>
          <GroupedList>
            {details.routines.map((routine, i) => {
              const away = out(routine.agent);
              return (
                <GroupedRow
                  // biome-ignore lint/suspicious/noArrayIndexKey: a package's routines are fixed by its digest
                  key={i}
                  label={routine.name}
                  {...lines(
                    routine.name,
                    away
                      ? t("agentPackage.onlyWith", { name: as.get(routine.agent)?.name ?? routine.agent })
                      : `@${as.get(routine.agent)?.handle} · ${routineWhen(t, i18n.language, routine)}`,
                    written(routine.prompt),
                  )}
                  subLines={0}
                  checked={!away && !choice.routines.includes(i)}
                  many
                  disabled={away}
                  onPress={() => flip("routines", i)}
                />
              );
            })}
          </GroupedList>
        </>
      ) : null}
    </>
  );
}

/**
 * One of the package's agents, edited before it is installed: its name (its @ follows it, under the field), its role
 * and its instructions. Every keystroke is kept in the review's choices, and a field emptied shows what the package
 * says, which is what the agent gets.
 */
function PackageAgentSheet({
  messageId,
  card,
  agent,
}: {
  messageId: string;
  card: PackageCard;
  agent: PackageDetails["agents"][number];
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const sheet = useSheet();
  const taken = useTakenHandles();
  const [choice, setChoice] = usePackageChoice(messageId);
  const as = agentsAs(card.agents, choice, taken);
  const now = as.get(agent.handle) ?? agent;
  const packaged = renameMentions(agent.instructions, packageRenames(as, choice));
  const edit = choice.edits[agent.handle] ?? {};
  const set = (patch: AgentEdit) =>
    setChoice((was) => ({ ...was, edits: { ...was.edits, [agent.handle]: { ...was.edits[agent.handle], ...patch } } }));
  const field = [styles.field, fieldText("body"), { color: c.ink }];
  return (
    <SheetScreen>
      <SheetBar inset icon="back" title={now.name} onClose={sheet.back} />
      <GroupedHeader>{t("agentPackage.name")}</GroupedHeader>
      <GroupedList>
        <TextInput
          value={edit.name ?? agent.name}
          placeholder={agent.name}
          placeholderTextColor={c.faint}
          onChangeText={(name) => set({ name })}
          maxLength={80}
          autoCorrect={false}
          accessibilityLabel={t("agentPackage.name")}
          style={field}
        />
      </GroupedList>
      <GroupedFooter>{`@${now.handle}`}</GroupedFooter>
      <GroupedHeader>{t("agentPackage.role")}</GroupedHeader>
      <GroupedList>
        <TextInput
          value={edit.role ?? agent.role}
          placeholder={agent.role}
          placeholderTextColor={c.faint}
          onChangeText={(role) => set({ role })}
          maxLength={200}
          accessibilityLabel={t("agentPackage.role")}
          style={field}
        />
      </GroupedList>
      <GroupedHeader>{t("agentPackage.instructions")}</GroupedHeader>
      <GroupedList>
        <TextArea
          value={edit.instructions ?? packaged}
          placeholder={packaged}
          onChangeText={(instructions) => set({ instructions })}
          limit={{ max: 50_000 }}
          accessibilityLabel={t("agentPackage.instructions")}
          minHeight={180}
          scrollEnabled={false}
          style={styles.bare}
        />
      </GroupedList>
      <Button wide variant="primary" label={t("agentPackage.done")} onPress={sheet.back} />
    </SheetScreen>
  );
}

const styles = StyleSheet.create({
  field: {
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
    paddingVertical: GROUPED_ROW.tallPadY,
  },
  bare: { borderWidth: 0, borderRadius: 0, backgroundColor: "transparent" },
});
