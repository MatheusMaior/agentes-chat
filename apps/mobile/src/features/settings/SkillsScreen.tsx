import type {
  Connection,
  SkillAgentChange,
  SkillChoice,
  SkillDetail,
  SkillFile,
  SkillSkipped,
  SkillSourceUpdate,
  SkillVia,
} from "@agenteschat/client";
import {
  keys,
  useAgents,
  useCatalog,
  useGitHubRepos,
  useMe,
  useMembers,
  useProposeSkillChange,
  useSaveSkillText,
  useSkill,
  useSkillAction,
  useSkillSettings,
  useSkills,
  useSkillUsage,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  formatBytes,
  SKILL_ASSET_MB,
  SKILL_TEXT_MB,
  SKILL_ZIP_BYTES,
  SKILL_ZIP_MB,
} from "@agenteschat/client/lib/files";
import { formatPercent, relativeTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { ownerTabOf } from "@agenteschat/client/lib/owner-split";
import { can } from "@agenteschat/client/lib/permissions";
import { RIGHT_HAND_DEFAULT, rightHandOf } from "@agenteschat/client/lib/right-hand";
import {
  changedByText,
  changesSinceLink,
  githubRepoLink,
  hiddenRepoOf,
  hiddenRepoText,
  pickSkills,
  relightsSkillUpdate,
  SKILL_FILES_SHOWN,
  SKILL_UPDATE_TOAST,
  type SkillText,
  searchRepos,
  skillBodyToRead,
  skillChangedMeanwhile,
  skillPendingViews,
  skillPickOf,
  skillRefusalText,
  skillRemovalText,
  skillScopes,
  skillSourceViaText,
  skillsSplit,
  skillTextOn,
  skillUpdateErrorText,
  skillUpdateWords,
  skillViaText,
  skippedSkillText,
} from "@agenteschat/client/lib/skills";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { diffLines } from "@agenteschat/ui/diff";
import { useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  DiffView,
  EmptyState,
  Filters,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  rowFace,
  SCREEN_X,
  SearchField,
  Segmented,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { SocialMark } from "@/ui/auth/SocialMarks";
import { router } from "@/ui/navigation";
import { Note } from "../ai/parts";
import { MessageText } from "../chat/MessageText";
import { useConnectNow } from "../connectors/connect";
import { AgentFace } from "../shared/Face";
import { FirstUse, LoadFailed, NoResults } from "../shared/FirstUse";
import { useColors, useDirectory, useErrorToast } from "../shared/hooks";
import { useKeptText } from "../shared/kept-text";
import { goBack, successHaptic } from "../shared/parts";
import { SheetHostProvider } from "../shared/SheetHost";
import { TextArea } from "../shared/TextArea";
import { useStepText } from "./hooks";
import { isGithubSkillLink, SKILLS_INLINE, searchSkills, skillLine, skillSourceKey } from "./logic";
import { confirmAction, Gap, NEXT_FIELD, SettingsPage, useUnsavedGuard } from "./parts";

/** Opens a skill of the library (its page). */
const openSkill = (id: string) => router.push(`/settings/skills/${id}`);

/**
 * The change to skill `id` an action is saving, if that's what it does: a switch shows it at once. The action stays
 * pending until the library is read again (`useSkillAction` waits for it), so the saved value takes over unseen.
 */
function pendingPatch(action: ReturnType<typeof useSkillAction>, id: string) {
  const v = action.isPending ? action.variables : undefined;
  return v?.type === "update" && v.id === id ? v.patch : undefined;
}

type SkillScope = "team" | "personal";

/** Whether skills split into Equipe and Pessoal here, and the person's own id (`skillsSplit`, as the web's). */
function useSkillScopes(orgId: string) {
  const members = useMembers(orgId);
  const skills = useSkills(orgId);
  const me = useMe().data?.user.id ?? "";
  const all = skills.data ?? [];
  return { skills, me, split: skillsSplit(members.data?.length ?? 0, all), ...skillScopes(all, me) };
}

/**
 * Skills, as the web's, for every member: the team's library (who manages agents changes it) and, where the
 * workspace has more than one person, "Equipe | Pessoal" as the Vault has (ADR 0144). Each skill with what it is for,
 * where it came from, its version and how many agents use it; a list under a large title, "Instalar skill" as the
 * bar's "+", a search first once the library is long. Who manages agents also sees others' personal skills under the
 * team's, name and person only, each taken out with its row's ×.
 */
export function SkillsScreen() {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const admin = can(org, "manage_agents");
  const { skills, split, team, mine, others } = useSkillScopes(orgId);
  const [picked, setPicked] = useState<SkillScope | null>(null);
  const scope: SkillScope = ownerTabOf(split, picked, admin, { team: team.length, mine: mine.length });
  const list = scope === "team" ? team : mine;
  const usage = useSkillUsage(orgId, admin && list.length > 0);
  const settings = useSkillSettings(orgId, admin);
  const action = useSkillAction(orgId);
  // What is being saved shows at once: the switch moves as it is tapped (the action stays pending until the library is
  // read again, so the saved value takes over with no flicker).
  const pendingSettings =
    action.isPending && action.variables?.type === "settings" ? action.variables.settings : undefined;
  const improves = pendingSettings?.agentsImprove ?? settings.data?.agentsImprove ?? true;
  const failed = useErrorToast();
  const dir = useDirectory();
  const [q, setQ] = useState("");
  const unavailable = skills.isError && (skills.error as { status?: number }).status === 404;
  const failedToLoad = skills.isError && !skills.data;
  const shown = searchSkills(list, q);
  const none = skills.isSuccess && list.length === 0;
  const mayInstall = admin || scope === "personal";
  const install = () => router.push({ pathname: "/settings/skills/new", params: split ? { scope } : {} });
  const removeOthers = (id: string, name: string) =>
    confirmAction({
      title: t("skills.removeTitle", { name }),
      text: skillRemovalText(t, [], { theirs: true }),
      action: t("skills.remove"),
      cancel: t("common.cancel"),
      onConfirm: () => action.mutate({ type: "remove", id }, { onSuccess: successHaptic, onError: failed }),
    });
  // The search shows by the whole library's size, not the shown scope's, so switching Equipe | Pessoal never moves it.
  const searchable = team.length + mine.length > SKILLS_INLINE;
  return (
    <SettingsPage
      title={t("skills.title")}
      largeTitle
      // The search's results make room for the keyboard; a pull reads the library again.
      keyboard={searchable}
      onRefresh={() => Promise.allSettled([skills.refetch(), settings.refetch()])}
      // Installing lives in the bar, as every list's "+"; an empty list's own button says it there.
      {...(mayInstall && !unavailable && skills.isSuccess && !none
        ? { actions: [{ icon: "plus", sf: "plus", label: t("skills.install"), onPress: install }] }
        : {})}
    >
      {searchable ? (
        <View style={styles.search}>
          <SearchField
            value={q}
            onChangeText={setQ}
            placeholder={t("skills.search")}
            accessibilityLabel={t("skills.search")}
          />
        </View>
      ) : null}
      {split && skills.isSuccess ? (
        <View style={styles.tabs}>
          <Segmented
            wide
            size="page"
            items={[
              { key: "team", label: t(modeKey(org, "vault.tab.team")), count: team.length },
              { key: "personal", label: t("vault.tab.personal"), count: mine.length },
            ]}
            value={scope}
            onChange={(k) => setPicked(k as SkillScope)}
          />
        </View>
      ) : null}
      {/* Why there is nothing to do here, in the footer's column under it (an icon's note started elsewhere). */}
      {!mayInstall && none ? (
        <GroupedFooter>{t("settings.readOnly")}</GroupedFooter>
      ) : unavailable ? (
        <GroupedFooter>{t("skills.unavailable")}</GroupedFooter>
      ) : (
        <>
          {scope === "team" && settings.data && !failedToLoad ? (
            <>
              <Gap />
              <GroupedList>
                <GroupedRow
                  label={t("skills.agentsImprove")}
                  labelLines={2}
                  hint={{
                    name: t("common.about", { label: t("skills.agentsImprove") }),
                    text: t("skills.agentsImproveHelp"),
                  }}
                  toggle={improves}
                  onPress={() =>
                    action.mutate({ type: "settings", settings: { agentsImprove: !improves } }, { onError: failed })
                  }
                />
              </GroupedList>
            </>
          ) : null}
          <Gap />
          {skills.isLoading ? <SkeletonList rows={4} /> : null}
          {failedToLoad ? <LoadFailed onRetry={() => void skills.refetch()} /> : null}
          {none && scope === "personal" ? (
            <FirstUse
              place="skills"
              size="panel"
              acts
              label={t("skills.install")}
              onPress={install}
              copy={{ title: "skills.personal.emptyTitle", text: "skills.personal.emptyText" }}
            />
          ) : none ? (
            <FirstUse place="skills" size="panel" acts label={t("skills.install")} onPress={install} />
          ) : null}
          {list.length > 0 && shown.length === 0 ? (
            <NoResults
              title={t("common.noMatch", { q: q.trim() })}
              label={t("filters.clearSearch")}
              onPress={() => setQ("")}
            />
          ) : null}
          {shown.length > 0 ? (
            <GroupedList>
              {shown.map((s) => (
                <GroupedRow
                  key={s.id}
                  label={s.name}
                  sub={s.description}
                  subLines={2}
                  below={
                    <Text variant="caption" tone="faint" numberOfLines={1}>
                      {skillLine(t, s, usage.get(s.id)?.length ?? 0)}
                    </Text>
                  }
                  chevron
                  onPress={() => openSkill(s.id)}
                />
              ))}
            </GroupedList>
          ) : null}
          {/* Personal's rule under its skills, as a group's footer (Connectors says its own the same way). */}
          {scope === "personal" && shown.length > 0 ? <GroupedFooter>{t("skills.personal.note")}</GroupedFooter> : null}
          {scope === "team" && others.length > 0 ? (
            <>
              <GroupedHeader>{`${t("skills.personal.others")} · ${others.length}`}</GroupedHeader>
              <GroupedList>
                {others.map((s) => (
                  <GroupedRow
                    key={s.id}
                    icon="lock"
                    label={s.name}
                    sub={t("skills.personal.of", {
                      name: dir.memberById.get(s.ownerUserId ?? "")?.name ?? t("channel.unknownPerson"),
                    })}
                    below={
                      <Text variant="caption" tone="faint" numberOfLines={1}>
                        {t("skills.usedBy", { count: s.agentsCount ?? 0 })}
                      </Text>
                    }
                    // The row's ×: who manages agents takes it out (the system's confirmation first).
                    {...(action.isPending
                      ? {}
                      : { remove: { label: t("skills.remove"), onPress: () => removeOthers(s.id, s.name) } })}
                  />
                ))}
              </GroupedList>
            </>
          ) : null}
        </>
      )}
    </SettingsPage>
  );
}

/**
 * A skill's page (the web's sheet): where it came from, its version and when it changed under the title; what it is
 * for; its SKILL.md drawn or edited (Ler / Editar, as the web's: the text over its preview, saved as a new version with
 * Desfazer); "Pedir ao Lodi", whose change shows as a diff and saves nothing until it is applied; its files (scripts
 * run on the agent's computer); then "Atualizar do link" for a skill that came from a link, and Remover (the
 * confirmation names the agents that lose it).
 */
export function SkillScreen({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const admin = can(org, "manage_agents");
  const meId = useMe().data?.user.id;
  const skill = useSkill(orgId, id || null);
  const action = useSkillAction(orgId);
  const usage = useSkillUsage(orgId, admin);
  const s = skill.data;
  // A personal skill is its person's to change; a team one, who manages agents'. Everyone else reads it.
  const manages = s ? (s.ownerUserId ? s.ownerUserId === meId : admin) : false;
  const users = usage.get(id) ?? [];
  const saveText = useSaveSkillText(orgId, id);
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [draft, setDraft] = useState<VersionedText | null>(null);
  // The skill's text the draft was begun on (kept through every refused save), and what changed past it since.
  const [base, setBase] = useState<VersionedText | null>(null);
  const [meanwhile, setMeanwhile] = useState<{ before: VersionedText; after: VersionedText } | null>(null);
  const dirty = Boolean(s && draft && (draft.description !== s.description || draft.body !== s.body));
  useUnsavedGuard(dirty);
  // From Lodi's proposal ("Editar antes") too: what is typed on top is a typed save, so `words` is left behind.
  const edit = (from?: VersionedText) => {
    if (!s) return;
    if (from || !draft) {
      setBase(skillTextOn(s));
      setMeanwhile(null);
    }
    setDraft(from ? skillTextOn(from) : (draft ?? skillTextOn(s)));
    setMode("edit");
  };
  const stopEditing = () => {
    setDraft(null);
    setBase(null);
    setMeanwhile(null);
    setMode("read");
  };
  const undoText = () =>
    action.mutate(
      { type: "undoUpdate", id },
      { onSuccess: () => toast({ title: t("skills.one.undone", { name: s?.name ?? "" }), icon: "check" }) },
    );
  /** Saves `text`; refused as changed meanwhile, `moved` gets the skill's new text to move the change onto. */
  const save = (
    text: VersionedText & { words?: string },
    done: string,
    after?: () => void,
    moved?: (fresh: VersionedText) => void,
  ) =>
    saveText.mutate(text, {
      onSuccess: () => {
        successHaptic();
        after?.();
        toast({ title: done, icon: "check", action: { label: t("skills.undo"), onPress: undoText } });
      },
      onError: async (e) => {
        toast({ title: errorText(t, e), icon: "x" });
        const fresh = (await skill.refetch()).data;
        if (fresh && skillChangedMeanwhile(e)) moved?.(skillTextOn(fresh));
      },
    });
  const saveDraft = () => {
    if (!s || !draft || !dirty || saveText.isPending) return;
    save(
      skillTextOn(draft),
      t("skills.saved", { name: s.name }),
      stopEditing,
      // The typed text stays, moved onto the new version beside what changed, so saving again works.
      (fresh) => {
        if (base) setMeanwhile({ before: base, after: fresh });
        setDraft((d) => d && { ...d, version: fresh.version });
      },
    );
  };
  const via = s ? skillSourceViaText(t, s) : null;
  // What it is for, then where it came from, its version and when it changed: one block under the title.
  const subtitle = s
    ? [
        s.description,
        [
          t(`skills.source.${skillSourceKey(s)}`),
          t("skills.version", { version: s.version }),
          t("skills.updated", { when: relativeTime(t, i18n.language, s.updatedAt) }),
        ].join(" · "),
      ]
        .filter(Boolean)
        .join("\n")
    : undefined;
  const failed = useErrorToast();

  const refresh = (item: SkillDetail) =>
    action.mutate(
      { type: "updateFromSource", id: item.id },
      {
        onSuccess: (r) => {
          successHaptic();
          toast({ title: t(SKILL_UPDATE_TOAST[(r as SkillSourceUpdate).status], { name: item.name }), icon: "check" });
        },
        // A repository none of the workspace's GitHub reads, as Instalar skill says it.
        onError: (e) => toast({ title: skillRefusalText(t, e, can(org, "manage_connectors")), icon: "x" }),
      },
    );
  const remove = (item: SkillDetail) =>
    confirmAction({
      title: t("skills.removeTitle", { name: item.name }),
      text: skillRemovalText(t, users),
      action: t("skills.remove"),
      cancel: t("common.cancel"),
      onConfirm: () =>
        action.mutate(
          { type: "remove", id: item.id },
          {
            onSuccess: () => {
              // This screen is gone by the time it is pressed: only the promise still says that it failed.
              const undo = () => void action.mutateAsync({ type: "restore", id: item.id }).catch(failed);
              toast({
                title: t("skills.removed", { name: item.name }),
                icon: "check",
                action: { label: t("skills.undo"), onPress: undo },
              });
              goBack();
            },
            onError: failed,
          },
        ),
    });
  const fileFacts = (f: SkillFile): { value: string; sub?: string } =>
    f.status === "script"
      ? { value: t("skills.runsOnPc") }
      : f.status === "ignored"
        ? {
            value: t("skills.needsSandbox"),
            sub: t("common.joinSentences", {
              a: t("skills.reinstall"),
              b: t("skills.assetLimit", { max: SKILL_ASSET_MB }),
            }),
          }
        : { value: f.mime };

  return (
    <SettingsPage
      title={s?.name ?? t("skills.title")}
      subtitle={subtitle}
      {...(s && mode === "edit" && dirty
        ? {
            action: {
              label: t("skills.one.saveAs", { version: s.version + 1 }),
              disabled: saveText.isPending,
              onPress: saveDraft,
            },
          }
        : {})}
      locked={saveText.isPending}
      toolbar={mode === "edit"}
    >
      {skill.isLoading ? <SkeletonList rows={3} /> : null}
      {skill.isError && !s ? <LoadFailed onRetry={() => void skill.refetch()} /> : null}
      {s ? (
        <>
          {via ? (
            <View style={styles.note}>
              <Note icon={<SocialMark provider="github" color={c.muted} size={15} />}>{via}</Note>
            </View>
          ) : null}
          {manages && admin ? <SkillAgents skill={s} users={users} /> : null}
          {manages ? <SourceUpdate skill={s} /> : null}
          {manages ? <AgentImprove skill={s} /> : null}
          <Gap />
          {manages ? (
            <View style={styles.tabs}>
              <Segmented
                wide
                items={[
                  { key: "read", label: t("skills.one.read") },
                  { key: "edit", label: t("skills.one.edit") },
                ]}
                value={mode}
                onChange={(k) => (k === "edit" ? edit() : setMode("read"))}
              />
            </View>
          ) : null}
          {mode === "edit" && draft ? (
            <>
              {meanwhile ? (
                <>
                  <GroupedHeader>{t("skills.one.changes")}</GroupedHeader>
                  <TextDiff before={meanwhile.before} after={meanwhile.after} />
                </>
              ) : null}
              <GroupedHeader>{t("skills.description")}</GroupedHeader>
              <TextArea
                value={draft.description}
                onChangeText={(description) => setDraft({ ...draft, description })}
                minHeight={64}
                {...NEXT_FIELD}
                accessibilityLabel={t("skills.description")}
              />
              <GroupedHeader
                {...(s.source === "url"
                  ? {
                      hint: {
                        name: t("common.about", { label: t("skills.one.text") }),
                        text: t("skills.editLinkNote"),
                      },
                    }
                  : {})}
              >
                {t("skills.one.text")}
              </GroupedHeader>
              <TextArea
                value={draft.body}
                onChangeText={(body) => setDraft({ ...draft, body })}
                minHeight={240}
                autoCapitalize="none"
                accessibilityLabel={t("skills.one.text")}
              />
              <GroupedHeader>{t("skills.one.preview")}</GroupedHeader>
              <GroupedList>
                <View style={styles.page}>
                  <MessageText body={draft.body} />
                </View>
              </GroupedList>
              {dirty ? (
                <>
                  <Gap />
                  <GroupedList>
                    <GroupedRow
                      icon="x"
                      label={t("edit.discard")}
                      disabled={saveText.isPending}
                      onPress={stopEditing}
                    />
                  </GroupedList>
                </>
              ) : null}
            </>
          ) : (
            <>
              {/* "Read | Edit" stands clear of the text it switches, as of what is above it. */}
              {manages ? <Gap /> : null}
              <GroupedList>
                <View style={styles.page}>
                  <MessageText body={skillBodyToRead(s.body, s.name)} />
                </View>
              </GroupedList>
            </>
          )}
          {/* One change at a time, as the web's: "Editar antes" would replace unsaved text. */}
          {manages && mode === "read" && !dirty ? (
            <AskLodi
              skill={s}
              applying={saveText.isPending}
              onEdit={edit}
              onApply={(p, saved, moved) =>
                save(p, t("skills.one.changed", { name: s.name }), saved, (fresh) => moved(fresh.version))
              }
            />
          ) : null}
          {s.files.length > 0 ? (
            <>
              <GroupedHeader>{t("skills.files")}</GroupedHeader>
              <GroupedList>
                {s.files.slice(0, SKILL_FILES_SHOWN).map((f) => (
                  <GroupedRow key={f.path} label={f.path} labelLines={2} {...fileFacts(f)} />
                ))}
                {s.files.length > SKILL_FILES_SHOWN ? (
                  <GroupedRow label={t("skills.moreFiles", { count: s.files.length - SKILL_FILES_SHOWN })} />
                ) : null}
              </GroupedList>
            </>
          ) : null}
          {manages ? (
            <>
              <Gap />
              <GroupedList>
                {s.ownerUserId ? null : (
                  <GroupedRow
                    label={t("skills.defaultForNew")}
                    labelLines={2}
                    toggle={pendingPatch(action, s.id)?.defaultForNewAgents ?? s.defaultForNewAgents}
                    disabled={action.isPending}
                    onPress={() =>
                      action.mutate(
                        { type: "update", id: s.id, patch: { defaultForNewAgents: !s.defaultForNewAgents } },
                        { onError: failed },
                      )
                    }
                  />
                )}
                {s.source === "url" && s.sourceUrl ? (
                  <GroupedRow
                    icon="down"
                    label={t("skills.refresh")}
                    disabled={action.isPending}
                    onPress={() => refresh(s)}
                  />
                ) : null}
                <GroupedRow
                  icon="x"
                  label={t("skills.remove")}
                  danger
                  disabled={action.isPending}
                  onPress={() => remove(s)}
                />
              </GroupedList>
            </>
          ) : null}
        </>
      ) : null}
    </SettingsPage>
  );
}

/**
 * "Pedir ao Lodi", as the web's: the words, then Lodi's change as a diff that saves nothing; Aplicar como vN saves it
 * (Desfazer on its toast), Editar antes opens it in the editor, Descartar drops it.
 */
function AskLodi({
  skill: s,
  applying,
  onEdit,
  onApply,
}: {
  skill: SkillDetail;
  applying: boolean;
  onEdit: (text: VersionedText) => void;
  /** Kept until `saved`; refused as changed meanwhile, `moved` puts it on the new version, diffed against it. */
  onApply: (text: VersionedText & { words: string }, saved: () => void, moved: (version: number) => void) => void;
}) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const propose = useProposeSkillChange(orgId, s.id);
  const lodiName = rightHandOf(useDirectory().agents)?.name ?? RIGHT_HAND_DEFAULT.name;
  const grammar = agentGrammar(lodiName);
  const { text: ask, write: setAsk } = useKeptText(`skill-ask:${s.id}`);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<(VersionedText & { words: string }) | null>(null);
  const send = () => {
    const words = ask.trim();
    if (!words || propose.isPending) return;
    setError(null);
    propose.mutate(words, {
      onSuccess: (p) => {
        setAsk("");
        setProposal({ ...p, words });
      },
      onError: (e) => setError(errorText(t, e)),
    });
  };
  const same = proposal ? proposal.body === s.body && proposal.description === s.description : false;
  return (
    <>
      {proposal ? (
        <>
          <GroupedHeader>{t("skills.one.proposal", grammar)}</GroupedHeader>
          <GroupedFooter>{t("skills.one.proposalAsked", { words: proposal.words })}</GroupedFooter>
          <TextDiff before={s} after={proposal} />
          <Gap />
          <GroupedList>
            {same ? null : (
              <>
                <GroupedRow
                  icon="check"
                  label={t("skills.one.applyAs", { version: s.version + 1 })}
                  disabled={applying}
                  onPress={() =>
                    onApply(
                      proposal,
                      () => setProposal(null),
                      (version) => setProposal((p) => p && { ...p, version }),
                    )
                  }
                />
                <GroupedRow
                  icon="pen"
                  label={t("skills.one.editFirst")}
                  disabled={applying}
                  onPress={() => {
                    onEdit(proposal);
                    setProposal(null);
                  }}
                />
              </>
            )}
            <GroupedRow icon="x" label={t("edit.discard")} disabled={applying} onPress={() => setProposal(null)} />
          </GroupedList>
        </>
      ) : null}
      <GroupedHeader>{t("skills.one.askLodi", grammar)}</GroupedHeader>
      <TextArea
        value={ask}
        onChangeText={setAsk}
        minHeight={64}
        editable={!propose.isPending}
        placeholder={t("skills.one.askPlaceholder")}
        accessibilityLabel={t("skills.one.askLodi", grammar)}
      />
      <View style={styles.ask}>
        <Button
          variant="primary"
          wide
          label={t("skills.one.askSend")}
          loading={propose.isPending}
          disabled={!ask.trim() || propose.isPending}
          onPress={send}
        />
      </View>
      {error ? (
        <View style={styles.error}>
          <Note icon="x">{error}</Note>
        </View>
      ) : null}
    </>
  );
}

/** Which agents have the skill on, each switched on or off here as on its agent's page (the web's "Escolher agentes"). */
function SkillAgents({ skill, users }: { skill: SkillDetail; users: { id: string }[] }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const dir = useDirectory();
  const action = useSkillAction(orgId);
  const failed = useErrorToast();
  const on = new Set(users.map((u) => u.id));
  const v = action.isPending && action.variables?.type === "assign" ? action.variables : undefined;
  return (
    <>
      <GroupedHeader>{t("skills.agents.title")}</GroupedHeader>
      {dir.agents.length === 0 ? (
        <GroupedFooter>{t("skills.agents.none")}</GroupedFooter>
      ) : (
        <GroupedList>
          {dir.agents.map((a) => {
            // What is being saved shows at once, as the library's switches do.
            const saving = v?.agentId === a.id ? v.skills[0]?.enabled : undefined;
            const checked = saving ?? on.has(a.id);
            return (
              <GroupedRow
                key={a.id}
                label={a.name}
                leading={<AgentFace agentId={a.id} size={rowFace(36)} live={false} />}
                toggle={checked}
                disabled={action.isPending}
                onPress={() =>
                  action.mutate(
                    { type: "assign", agentId: a.id, skills: [{ skillId: skill.id, enabled: !checked }] },
                    { onError: failed },
                  )
                }
              />
            );
          })}
        </GroupedList>
      )}
    </>
  );
}

/** A diff on the page: one code block on the cards' surface, its hairline alone being lost on the grouped gray. */
function SurfaceDiff(props: ComponentProps<typeof DiffView>) {
  const c = useColors();
  return (
    <View style={[styles.surface, { backgroundColor: c.raised }]}>
      <DiffView {...props} />
    </View>
  );
}

/** A skill's text and the version it is on: a draft, Lodi's proposal, or the skill read again. */
type VersionedText = SkillText & { version: number };

/** A line diff of two texts, as the web's: what it is for (when it changed) over its SKILL.md. */
function TextDiff({ before, after }: { before: SkillText; after: SkillText }) {
  const { t } = useTranslation();
  if (before.description === after.description && before.body === after.body)
    return <GroupedFooter>{t("skills.diff.same")}</GroupedFooter>;
  return (
    <View style={styles.diff}>
      {before.description !== after.description ? (
        <SurfaceDiff prose lines={diffLines([before.description], [after.description])} />
      ) : null}
      {before.body !== after.body ? (
        <SurfaceDiff lines={diffLines(before.body.split("\n"), after.body.split("\n"))} />
      ) : null}
    </View>
  );
}

/** What the waiting update changes, as the web's: the ways to read it as pills, then each file that runs. */
function PendingDiff({ skill: s }: { skill: SkillDetail }) {
  const { t } = useTranslation();
  const views = skillPendingViews(s);
  const [tab, setTab] = useState<string>(views[0]?.id ?? "link");
  if (!s.pending) return <GroupedFooter>{t("skills.diff.unavailable")}</GroupedFooter>;
  const view = views.find((v) => v.id === tab) ?? views[0];
  return (
    <>
      {views.length > 1 ? (
        <View style={styles.bleed}>
          <Filters
            items={views.map((v) => ({ key: v.id, label: t(`skills.diff.${v.id}`) }))}
            value={view?.id ?? "link"}
            onChange={setTab}
          />
        </View>
      ) : null}
      {view ? <TextDiff before={view.before} after={view.after} /> : null}
      {s.pending.files.length > 0 ? (
        <>
          <GroupedHeader>{t("skills.diff.files")}</GroupedHeader>
          {s.pending.files.map((f) => (
            <View key={f.path} style={styles.diff}>
              <Text variant="caption" tone="muted">
                {`${f.path} · ${t(f.before === null && !f.large ? "skills.diff.newFile" : "skills.diff.changedFile")}`}
              </Text>
              {f.large || f.after === null ? (
                <Text variant="caption" tone="faint">
                  {t("skills.diff.large")}
                </Text>
              ) : (
                <SurfaceDiff lines={diffLines(f.before?.split("\n") ?? [], f.after.split("\n"))} />
              )}
            </View>
          ))}
        </>
      ) : null}
    </>
  );
}

/**
 * A skill from a link, as the web's sheet: an update waiting because it changes files that run or would replace what
 * agents changed, with what changed on each side, who changed it and when, and the choice (Usar a versão do link,
 * Manter a dos agentes); after either, a row with Desfazer; why its last update failed; "Atualizar sozinha".
 */
function SourceUpdate({ skill: s }: { skill: SkillDetail }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const failed = useErrorToast();
  const { orgId } = useOrg();
  const action = useSkillAction(orgId);
  const agents = useAgents(orgId);
  if (s.source !== "url" || !s.sourceUrl) return null;
  // "Update by itself" shows what is being saved at once (the action stays pending until the skill is read again).
  const autoUpdate = pendingPatch(action, s.id)?.autoUpdate ?? s.autoUpdate ?? false;
  const words = skillUpdateWords(t, i18n.language, s);
  const waiting = words.waiting;
  const nameOf = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? t("channel.unknownAgent");
  const by = changedByText(t, i18n.language, changesSinceLink(s), nameOf);
  const said = (title: string) => {
    successHaptic();
    toast({ title, icon: "check" });
  };
  const reopened = () => said(t("skills.pending.reopened", { name: s.name }));
  const undo = () =>
    action.mutate(
      { type: "undoUpdate", id: s.id },
      {
        onSuccess: () =>
          s.lastUpdate?.waited
            ? reopened()
            : said(t("skills.undone", { name: s.name, version: s.lastUpdate?.fromVersion ?? 0 })),
        onError: failed,
      },
    );
  return (
    <>
      {waiting ? (
        <>
          <View style={styles.note}>
            <Note icon="shield">{waiting.title}</Note>
          </View>
          <Gap />
          <GroupedList>
            <GroupedRow icon="down" label={waiting.since} labelLines={2} />
            {by ? <GroupedRow icon="agent" label={by} labelLines={3} /> : null}
          </GroupedList>
          <PendingDiff skill={s} />
          <Gap />
          <GroupedList>
            <GroupedRow
              icon="check"
              label={waiting.apply}
              disabled={action.isPending}
              onPress={() =>
                action.mutate(
                  { type: "approveUpdate", id: s.id },
                  {
                    onSuccess: (r) =>
                      said(
                        (r as SkillSourceUpdate).status === "waiting"
                          ? t("skills.pending.changedAgain", { name: s.name })
                          : t(waiting.applied, { name: s.name }),
                      ),
                    onError: failed,
                  },
                )
              }
            />
            <GroupedRow
              icon="x"
              label={waiting.keep}
              disabled={action.isPending}
              onPress={() =>
                action.mutate(
                  { type: "dismissUpdate", id: s.id },
                  { onSuccess: () => said(t(waiting.kept, { name: s.name })), onError: failed },
                )
              }
            />
          </GroupedList>
          <GroupedFooter>{waiting.lead}</GroupedFooter>
        </>
      ) : null}
      {words.kept ? (
        <>
          <Gap />
          <GroupedList>
            <GroupedRow
              icon="undo"
              label={t("skills.undo")}
              sub={words.kept}
              disabled={action.isPending}
              onPress={() =>
                action.mutate({ type: "reopenUpdate", id: s.id }, { onSuccess: reopened, onError: failed })
              }
            />
          </GroupedList>
        </>
      ) : null}
      {s.updateError ? (
        <View style={styles.note}>
          <Note icon="x">{skillUpdateErrorText(t, s.updateError)}</Note>
        </View>
      ) : null}
      {s.updateError && relightsSkillUpdate(s.updateError) ? (
        <GroupedList>
          <GroupedRow
            icon="replay"
            label={t("skills.updateFailed.relight")}
            disabled={action.isPending}
            onPress={() =>
              action.mutate({ type: "update", id: s.id, patch: { autoUpdate: true } }, { onError: failed })
            }
          />
        </GroupedList>
      ) : null}
      <Gap />
      <GroupedList>
        <GroupedRow
          label={t("skills.autoUpdate")}
          hint={{ name: t("common.about", { label: t("skills.autoUpdate") }), text: t("skills.autoUpdateHelp") }}
          toggle={autoUpdate}
          onPress={() =>
            action.mutate({ type: "update", id: s.id, patch: { autoUpdate: !autoUpdate } }, { onError: failed })
          }
        />
        {words.last ? (
          <GroupedRow
            icon="undo"
            label={words.last.undo}
            sub={words.last.line}
            disabled={action.isPending}
            onPress={undo}
          />
        ) : null}
      </GroupedList>
    </>
  );
}

/**
 * One change an agent made, as the web's: who and when; a tap pushes its diff on a screen of its own (a diff opened
 * inside the list grew the card under the finger and pushed everything after it down).
 */
function ChangeRow({ skillId, change: c, agent }: { skillId: string; change: SkillAgentChange; agent: string }) {
  const { t, i18n } = useTranslation();
  return (
    <GroupedRow
      icon="eye"
      label={t("skills.agentChange", { agent, when: relativeTime(t, i18n.language, c.at) })}
      labelLines={2}
      {...(c.undone ? { sub: t("skills.history.undone") } : {})}
      chevron
      onPress={() => router.push({ pathname: "/settings/skills/change", params: { id: skillId, change: c.id } })}
    />
  );
}

/**
 * What an agent changed in a skill, pushed from its page's history: who and when under the title, then the diff of
 * its instructions, as the web's sheet draws it.
 */
export function SkillChangeScreen({ id, changeId }: { id: string; changeId: string }) {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const skill = useSkill(orgId, id || null);
  const agents = useAgents(orgId);
  const change = skill.data?.changes?.find((x) => x.id === changeId);
  const agent = change ? (agents.data?.find((a) => a.id === change.agentId)?.name ?? t("channel.unknownAgent")) : "";
  // Who and when under the title, and that it was undone, as its row in the history says it.
  const line = change
    ? [
        t("skills.agentChange", { agent, when: relativeTime(t, i18n.language, change.at) }),
        change.undone ? t("skills.history.undone") : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;
  return (
    <SettingsPage title={skill.data?.name ?? t("skills.history.title")} subtitle={line}>
      {change ? (
        <View style={styles.diff}>
          <SurfaceDiff lines={diffLines(change.before.split("\n"), change.after.split("\n"))} />
        </View>
      ) : skill.isLoading ? (
        <SkeletonList rows={3} />
      ) : skill.isError ? (
        <LoadFailed onRetry={() => void skill.refetch()} />
      ) : (
        <EmptyState size="inline" title={t("common.gone")} />
      )}
    </SettingsPage>
  );
}

/**
 * A person's skill as agents improve it, as the web's sheet: its own "Agentes melhoram esta skill sozinhos" (the
 * workspace's until set), and what the agents changed, newest first, each opening its diff, Desfazer for the newest
 * while it is still the skill's version.
 */
function AgentImprove({ skill: s }: { skill: SkillDetail }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const failed = useErrorToast();
  const { orgId } = useOrg();
  const action = useSkillAction(orgId);
  const settings = useSkillSettings(orgId);
  const agents = useAgents(orgId);
  if (s.origin === "agent") return null;
  const change = s.lastUpdate?.agentId ? s.lastUpdate : null;
  const nameOf = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? t("channel.unknownAgent");
  // What is being saved shows at once, as the library's switch does.
  const saving = pendingPatch(action, s.id)?.agentsImprove;
  const on = (typeof saving === "boolean" ? saving : s.agentsImprove) ?? settings.data?.agentsImprove ?? true;
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow
          label={t("skills.agentsImproveThis")}
          labelLines={2}
          toggle={on}
          onPress={() =>
            action.mutate({ type: "update", id: s.id, patch: { agentsImprove: !on } }, { onError: failed })
          }
        />
        {change ? (
          <GroupedRow
            icon="undo"
            label={t("skills.undoAgentChange")}
            sub={t("skills.agentChange", {
              agent: change.agentId ? nameOf(change.agentId) : t("channel.unknownAgent"),
              when: relativeTime(t, i18n.language, change.at),
            })}
            disabled={action.isPending}
            onPress={() =>
              action.mutate(
                { type: "undoUpdate", id: s.id },
                {
                  onSuccess: () => {
                    successHaptic();
                    toast({ title: t("skills.undone", { name: s.name, version: change.fromVersion }), icon: "check" });
                  },
                  onError: failed,
                },
              )
            }
          />
        ) : null}
      </GroupedList>
      {s.changes ? (
        <>
          <GroupedHeader>{t("skills.history.title")}</GroupedHeader>
          {s.changes.length === 0 ? (
            <GroupedFooter>{t("skills.history.empty")}</GroupedFooter>
          ) : (
            <GroupedList>
              {s.changes.map((c) => (
                <ChangeRow key={c.id} skillId={s.id} change={c} agent={nameOf(c.agentId)} />
              ))}
            </GroupedList>
          )}
        </>
      ) : null}
    </>
  );
}

type InstallTab = "github" | "zip" | "write";

/** How many of the connected GitHub's repositories show at once: the search finds the rest. */
const REPOS_SHOWN = 30;

/**
 * "Instalar skill", as the web's dialog: from a GitHub link, a .zip from Arquivos, or written here. "Instalar" in the
 * bar; while it works, the step it is on; done, the skill's page in its place. A link holding several skills lists
 * them under the field, each checked to install, and "Instalar" installs those. Those it holds that can't be installed
 * follow, with why. With GitHub connected, its repositories follow the field ("Do GitHub conectado"): one tapped is
 * read to pick its skills. A private repository is read through the workspace's GitHub, and the screen says which
 * connection read it; when none can, "Conectar o GitHub" goes straight to GitHub's page (or it says whom to ask),
 * and the link is read again once GitHub is connected.
 */
export function InstallSkillScreen({
  initialUrl,
  initialFile,
  forAgentId,
  scope,
}: {
  initialUrl?: string;
  /** A .zip sent in a conversation (an agent's card): read on the server from Drive, its skills listed to pick. */
  initialFile?: { id: string; name: string };
  forAgentId?: string;
  scope?: SkillScope;
}) {
  return (
    <SheetHostProvider>
      <InstallSkill initialUrl={initialUrl} initialFile={initialFile} forAgentId={forAgentId} startScope={scope} />
    </SheetHostProvider>
  );
}

/**
 * `forAgentId`: opened from that agent's card, a row (on by default) turns what installs on for it, as on the web, only
 * from the card's own link: one typed over it or a repository picked instead goes on for nobody. Where skills split
 * into the team's and each person's, "Para quem" starts at `startScope` (Equipe only for who manages agents).
 */
function InstallSkill({
  initialUrl,
  initialFile,
  forAgentId,
  startScope,
}: {
  initialUrl?: string;
  initialFile?: { id: string; name: string };
  forAgentId?: string;
  startScope?: SkillScope;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const toast = useToast();
  const qc = useQueryClient();
  const connectNow = useConnectNow();
  const { orgId, org } = useOrg();
  const action = useSkillAction(orgId);
  const admin = can(org, "manage_agents");
  const { split } = useSkillScopes(orgId);
  const [scope, setScope] = useState<SkillScope>(startScope ?? (admin ? "team" : "personal"));
  // Who doesn't manage agents is in a workspace of more than one person: theirs is always personal.
  const mine = scope === "personal" && (split || !admin) ? { personal: true } : {};
  const repos = useGitHubRepos(orgId);
  const catalog = useCatalog();
  const github = catalog.data?.connectors.find((d) => d.id === "github");
  const [hidden, setHidden] = useState<ReturnType<typeof hiddenRepoOf>>(null);
  const [via, setVia] = useState<SkillVia | null>(null);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<InstallTab>("github");
  const [url, setUrl] = useState("");
  const [zip, setZip] = useState<{ uri: string; name: string; size: number | undefined } | null>(null);
  const tooBig = (zip?.size ?? 0) > SKILL_ZIP_BYTES;
  /** A .zip on its way: the share of it sent, from the moment it's read for sending until the server answers. */
  const [sending, setSending] = useState<number | null>(null);
  /** Stops the .zip on its way: Cancelar in the bar, or leaving the screen. */
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const [form, setForm] = useState({ name: "", description: "", body: "" });
  const leave = useUnsavedGuard(Object.values(form).some((text) => text.trim() !== ""));
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<SkillChoice[] | null>(null);
  const [skipped, setSkipped] = useState<SkillSkipped[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [turnOn, setTurnOn] = useState(true);
  const dir = useDirectory();
  // Only a live agent the server would turn it on for: not one archived or gone since its card.
  const forName = forAgentId ? dir.agentById.get(forAgentId)?.name : undefined;
  const cardLink = forAgentId && forName ? initialUrl?.trim() : undefined;
  const forCard = cardLink !== undefined && url.trim() === cardLink;
  /** The agent what installs from `link` goes on for, when the row shows it and is checked. */
  const sendFor = (link: string) =>
    turnOn && cardLink !== undefined && link.trim() === cardLink ? forAgentId : undefined;
  /** The list is the card's .zip (`initialFile`), read on the server: its picks name it again. */
  const [fileListed, setFileListed] = useState(false);
  /** The card's .zip is the one on the zip tab (no other file picked), and the row for its agent shows. */
  const cardFile = initialFile && !zip ? initialFile : undefined;
  const forFileCard = Boolean(cardFile && forAgentId && forName);
  const busy = action.isPending || sending !== null;
  const timerStep = useStepText(busy && sending === null, [
    t("skills.installStep.fetching"),
    t("skills.installStep.reading"),
    t("skills.installStep.saving"),
  ]);
  const step =
    sending === null
      ? timerStep
      : sending < 1
        ? t("skills.zipSending", { percent: formatPercent(i18n.language, sending * 100) })
        : t("skills.installStep.saving");

  // Installed, the screen leaves without asking, whatever was left in "Write": the skill is in.
  const done = (skill: unknown) => {
    const s = skill as SkillDetail;
    leave();
    successHaptic();
    toast({ title: t("skills.installed", { name: s.name }), icon: "check" });
    router.replace(`/settings/skills/${s.id}`);
  };
  /** The ones picked of a link's or a .zip's: one opens its page, several go back to the list. */
  const donePicked = (installed: unknown) => {
    const list = installed as SkillDetail[];
    if (list.length === 1) return done(list[0]);
    leave();
    successHaptic();
    toast({ title: t("skills.installedMany", { count: list.length }), icon: "check" });
    goBack();
  };
  const onError = (e: unknown) => setError(errorText(t, e));
  const togglePick = (paths: string[], on: boolean) => setPicked(pickSkills(picked, paths, on));
  /** Reads a GitHub link: one skill installs at once, unless `list`; several (or `list`) are listed to pick. */
  const read = (link: string, list = false) => {
    setError(null);
    setHidden(null);
    const forAgent = sendFor(link);
    action.mutate(
      {
        type: "import",
        input: list
          ? { url: link, list, ...mine }
          : { url: link, ...(forAgent ? { forAgentId: forAgent } : {}), ...mine },
      },
      {
        onSuccess: (result) => {
          const found = skillPickOf(result);
          if (!found) return done(result);
          setChoices(found.choices);
          setSkipped(found.skipped);
          setVia(found.via);
          setPicked(new Set());
        },
        onError: (e) => {
          const missing = hiddenRepoOf(e);
          if (missing) setHidden(missing);
          else onError(e);
        },
      },
    );
  };
  /** Reads the card's .zip on the server and lists its skills to pick (one picked already). */
  const readFile = (fileId: string) => {
    setError(null);
    action.mutate(
      { type: "import", input: { fileId, list: true, ...mine } },
      {
        onSuccess: (result) => {
          const found = skillPickOf(result);
          if (!found) return done(result);
          setChoices(found.choices);
          setSkipped(found.skipped);
          setVia(null);
          setFileListed(true);
          setPicked(new Set(found.choices.length === 1 ? found.choices.map((c) => c.path) : []));
        },
        onError: (e) => setError(errorText(t, e, i18n.language, { maxMb: SKILL_ZIP_MB })),
      },
    );
  };
  // An agent's card: its link or its .zip read once, its skills listed to pick.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on opening only
  useEffect(() => {
    if (initialFile) {
      setTab("zip");
      readFile(initialFile.id);
      return;
    }
    if (!initialUrl || !isGithubSkillLink(initialUrl)) return;
    setUrl(initialUrl);
    read(initialUrl, true);
  }, []);
  const pickRepo = (fullName: string) => {
    const link = githubRepoLink(fullName);
    setUrl(link);
    setChoices(null);
    read(link, true);
  };
  const mayConnect = can(org, "manage_connectors") && Boolean(github);
  const said = hidden ? hiddenRepoText(t, hidden, mayConnect) : null;
  const connect = () => {
    if (!github) return;
    const link = url.trim();
    // Straight to GitHub's page (or the agentes.chat app), even over a connection GitHub refuses; back with GitHub
    // connected, the link again, to pick.
    void connectNow.run({ def: github }).then(() => {
      const now = qc.getQueryData<Connection[]>(keys.connections(orgId)) ?? [];
      if (now.some((x) => x.connector === "github" && !x.revokedAt)) read(link, true);
    });
  };
  const found = searchRepos(repos.data, q).flatMap((a) => a.repositories);
  const total = (repos.data?.accounts ?? []).reduce((n, a) => n + a.repositories.length, 0);
  /** The skills a link or the card's .zip holds, each checked to install, and those that can't be, with why. */
  const pickRows = choices ? (
    <GroupedList>
      <GroupedRow
        label={t("skills.pickAll")}
        checked={picked.size === choices.length}
        many
        onPress={() =>
          togglePick(
            choices.map((c) => c.path),
            picked.size < choices.length,
          )
        }
      />
      {choices.map((c) => (
        <GroupedRow
          key={c.path}
          label={c.name}
          sub={
            c.replaces
              ? `${t(c.replaces === "removed" ? "skills.pickReplacesRemoved" : "skills.pickReplaces", { name: c.name })}\n${c.description}`
              : c.description
          }
          subLines={c.replaces ? 3 : 2}
          checked={picked.has(c.path)}
          many
          onPress={() => togglePick([c.path], !picked.has(c.path))}
        />
      ))}
      {skipped.map((s) => (
        <GroupedRow key={s.path} label={s.path} sub={skippedSkillText(t, s)} subLines={3} disabled />
      ))}
    </GroupedList>
  ) : null;
  const pickZip = async () => {
    const res = await DocumentPicker.getDocumentAsync({
      type: ["application/zip", "application/x-zip-compressed"],
      copyToCacheDirectory: true,
      multiple: false,
    });
    const a = res.canceled ? null : res.assets[0];
    if (!a) return;
    setZip({ uri: a.uri, name: a.name, size: a.size });
    setError(null);
    // Another .zip in place of the card's: its list goes.
    setChoices(null);
    setFileListed(false);
  };
  const submit = async () => {
    if (busy) return;
    setError(null);
    if (tab === "github") {
      if (!isGithubSkillLink(url)) {
        setError(t("skills.githubInvalid"));
        return;
      }
      if (!choices) {
        read(url.trim());
        return;
      }
      if (picked.size === 0) {
        setError(t("skills.pickMissing"));
        return;
      }
      const paths = choices.map((c) => c.path).filter((p) => picked.has(p));
      action.mutate(
        { type: "importPicked", url: url.trim(), paths, forAgentId: sendFor(url), ...mine },
        { onSuccess: donePicked, onError },
      );
      return;
    }
    if (tab === "zip" && cardFile) {
      if (!choices || !fileListed) {
        readFile(cardFile.id);
        return;
      }
      if (picked.size === 0) {
        setError(t("skills.pickMissing"));
        return;
      }
      const paths = choices.map((c) => c.path).filter((p) => picked.has(p));
      action.mutate(
        {
          type: "importPickedFile",
          fileId: cardFile.id,
          paths,
          ...(turnOn && forFileCard ? { forAgentId } : {}),
          ...mine,
        },
        {
          onSuccess: donePicked,
          onError,
        },
      );
      return;
    }
    if (tab === "zip") {
      if (!zip) {
        setError(t("skills.zipMissing"));
        return;
      }
      if (tooBig) return;
      const stopper = new AbortController();
      stop.current = stopper;
      setSending(0);
      let zipBase64: string;
      try {
        zipBase64 = await new File(zip.uri).base64();
      } catch {
        setSending(null);
        setError(t("common.unknownError"));
        return;
      }
      if (stopper.signal.aborted) {
        setSending(null);
        return;
      }
      action.mutate(
        { type: "import", input: { zipBase64, ...mine }, upload: { signal: stopper.signal, onProgress: setSending } },
        {
          // A .zip of several skills answers with them to pick: picked on the web's dialog, for now.
          onSuccess: (result) => {
            const found = skillPickOf(result);
            if (!found) return done(result);
            setError(t("skills.zipManyHere", { count: found.choices.length }));
          },
          onError: (e) => {
            if (!stopper.signal.aborted) setError(errorText(t, e, i18n.language, { maxMb: SKILL_ZIP_MB }));
          },
          onSettled: () => setSending(null),
        },
      );
      return;
    }
    if (!(form.name.trim() && form.description.trim() && form.body.trim())) {
      setError(t("skills.writeMissing"));
      return;
    }
    action.mutate(
      {
        type: "create",
        input: { name: form.name.trim(), description: form.description.trim(), body: form.body, ...mine },
      },
      {
        onSuccess: done,
        onError,
      },
    );
  };

  return (
    <SettingsPage
      title={t("skills.install")}
      action={
        sending !== null
          ? { label: t("common.cancel"), onPress: () => stop.current?.abort() }
          : {
              label: t("skills.installSubmit"),
              // Off with no link to read, as the zip's is with a file too big.
              disabled: busy || (tab === "zip" && tooBig) || (tab === "github" && !url.trim()),
              onPress: () => void submit(),
            }
      }
      locked={busy}
      // Writing one is a form of three fields: the system's bar over the keyboard walks them (‹ › and Done).
      toolbar={tab === "write"}
    >
      <View style={styles.tabs}>
        <Segmented
          wide
          items={[
            { key: "github", label: t("skills.tab.github") },
            { key: "zip", label: t("skills.tab.zip") },
            { key: "write", label: t("skills.tab.write") },
          ]}
          value={tab}
          onChange={(k) => {
            setTab(k as InstallTab);
            setError(null);
          }}
        />
      </View>
      {split && admin ? (
        <>
          <GroupedHeader>{t("skills.personal.forWhom")}</GroupedHeader>
          <View style={styles.tabs}>
            <Segmented
              wide
              items={[
                { key: "personal", label: t("vault.tab.personal") },
                { key: "team", label: t(modeKey(org, "vault.tab.team")) },
              ]}
              value={scope}
              onChange={(k) => {
                setScope(k as SkillScope);
                setChoices(null);
              }}
            />
          </View>
        </>
      ) : split ? (
        <View style={styles.note}>
          <Note icon="lock">{t("skills.personal.note")}</Note>
        </View>
      ) : null}
      {tab === "github" ? (
        <>
          <GroupedHeader
            hint={{ name: t("common.about", { label: t("skills.githubUrl") }), text: t("skills.githubHelp") }}
          >
            {t("skills.githubUrl")}
          </GroupedHeader>
          <TextArea
            value={url}
            onChangeText={(next) => {
              setUrl(next);
              setChoices(null);
              setHidden(null);
            }}
            placeholder="https://github.com/…"
            multiline={false}
            minHeight={50}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
            accessibilityLabel={t("skills.githubUrl")}
          />
          {choices && !fileListed ? (
            <GroupedFooter>{t("skills.pickLead", { count: choices.length + skipped.length })}</GroupedFooter>
          ) : null}
          {said ? (
            <View style={styles.hidden}>
              <Note icon="lock" live>
                {said.text}
              </Note>
              {said.connect ? (
                <Button
                  variant="secondary"
                  size="sm"
                  label={t("skills.hidden.connectButton")}
                  leading={(color) => <SocialMark provider="github" color={color} size={16} />}
                  onPress={connect}
                />
              ) : null}
            </View>
          ) : null}
          {choices && via ? (
            <View style={styles.note}>
              <Note icon={<SocialMark provider="github" color={c.muted} size={15} />}>{skillViaText(t, via, url)}</Note>
            </View>
          ) : null}
          {choices && !fileListed ? (
            pickRows
          ) : admin && repos.data?.connected ? (
            <>
              <GroupedHeader>{t("skills.connectedRepos")}</GroupedHeader>
              {total > SKILLS_INLINE ? (
                <View style={styles.search}>
                  <SearchField
                    value={q}
                    onChangeText={setQ}
                    placeholder={t("repos.search")}
                    accessibilityLabel={t("repos.search")}
                  />
                </View>
              ) : null}
              {found.length > 0 ? (
                <GroupedList>
                  {found.slice(0, REPOS_SHOWN).map((r) => (
                    <GroupedRow
                      key={r.fullName}
                      icon={r.private ? "lock" : "globe"}
                      label={r.fullName}
                      sub={r.private ? t("repos.private") : t("repos.public")}
                      chevron
                      disabled={busy}
                      onPress={() => pickRepo(r.fullName)}
                    />
                  ))}
                </GroupedList>
              ) : (
                <GroupedFooter>{q.trim() ? t("common.noMatch", { q: q.trim() }) : t("repos.none")}</GroupedFooter>
              )}
              {found.length > REPOS_SHOWN ? <GroupedFooter>{t("skills.reposMore")}</GroupedFooter> : null}
            </>
          ) : null}
          {forCard ? (
            <GroupedList>
              <GroupedRow
                label={t("skills.forAgent", { agent: forName, count: Math.max(picked.size, 1) })}
                checked={turnOn}
                many
                onPress={() => setTurnOn((on) => !on)}
              />
            </GroupedList>
          ) : null}
        </>
      ) : tab === "zip" ? (
        <>
          <Gap />
          <GroupedList>
            <GroupedRow
              icon="file"
              label={t("skills.zipPick")}
              sub={
                zip
                  ? zip.size === undefined
                    ? zip.name
                    : `${zip.name} · ${formatBytes(i18n.language, zip.size)}`
                  : (cardFile?.name ?? t("skills.zipNone"))
              }
              chevron
              onPress={() => void pickZip()}
            />
          </GroupedList>
          {choices && fileListed ? (
            <>
              <GroupedFooter>{t("skills.pickLeadZip", { count: choices.length + skipped.length })}</GroupedFooter>
              {pickRows}
            </>
          ) : null}
          {forFileCard && fileListed ? (
            <GroupedList>
              <GroupedRow
                label={t("skills.forAgent", { agent: forName, count: Math.max(picked.size, 1) })}
                checked={turnOn}
                many
                onPress={() => setTurnOn((on) => !on)}
              />
            </GroupedList>
          ) : null}
          <GroupedFooter
            hint={{
              name: t("common.about", { label: t("skills.tab.zip") }),
              text: t("skills.zipAbout", { text: SKILL_TEXT_MB, assets: SKILL_ASSET_MB }),
            }}
          >
            {t("skills.zipHelp", { max: SKILL_ZIP_MB })}
          </GroupedFooter>
          {zip && tooBig ? (
            <View style={styles.hidden}>
              <Note icon="x" live>
                {t("skills.zipTooLarge", {
                  name: zip.name,
                  size: formatBytes(i18n.language, zip.size ?? 0),
                  max: SKILL_ZIP_MB,
                })}
              </Note>
              <Button
                variant="secondary"
                size="sm"
                label={t("skills.zipUseLink")}
                leading={(color) => <SocialMark provider="github" color={color} size={16} />}
                onPress={() => setTab("github")}
              />
            </View>
          ) : null}
        </>
      ) : (
        <>
          <GroupedHeader>{t("skills.name")}</GroupedHeader>
          <TextArea
            value={form.name}
            onChangeText={(name) => setForm((f) => ({ ...f, name }))}
            multiline={false}
            minHeight={50}
            {...NEXT_FIELD}
            accessibilityLabel={t("skills.name")}
          />
          <GroupedHeader
            hint={{ name: t("common.about", { label: t("skills.description") }), text: t("skills.descriptionHelp") }}
          >
            {t("skills.description")}
          </GroupedHeader>
          <TextArea
            value={form.description}
            onChangeText={(description) => setForm((f) => ({ ...f, description }))}
            minHeight={64}
            accessibilityLabel={t("skills.description")}
          />
          <GroupedHeader hint={{ name: t("common.about", { label: t("skills.body") }), text: t("skills.bodyHelp") }}>
            {t("skills.body")}
          </GroupedHeader>
          <TextArea
            value={form.body}
            onChangeText={(body) => setForm((f) => ({ ...f, body }))}
            minHeight={220}
            autoCapitalize="none"
            accessibilityLabel={t("skills.body")}
          />
        </>
      )}
      {error ? (
        <Text variant="footnote" tone="danger" style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      {step ? <GroupedFooter>{step}</GroupedFooter> : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 4, paddingTop: 10 },
  search: { paddingTop: 4, paddingBottom: 8 },
  page: { paddingHorizontal: 16, paddingVertical: 14 },
  diff: { gap: 8, paddingTop: 10, paddingHorizontal: 4 },
  // The diff's own corner, so the surface ends where its hairline does.
  surface: { borderRadius: 14 },
  tabs: { paddingTop: 8 },
  // Under the page's 16 at its sides: the chips' own row runs from edge to edge.
  bleed: { paddingTop: 10, marginHorizontal: -SCREEN_X },
  error: { paddingTop: 8, paddingHorizontal: 16 },
  hidden: { gap: 12, paddingHorizontal: 4, paddingTop: 10, alignItems: "flex-start" },
  ask: { paddingTop: 10 },
});
