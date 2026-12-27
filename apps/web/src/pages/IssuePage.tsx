import type { Actor, Issue, IssueActivity, IssuePatch, IssuePriority, WorkView } from "@agenteschat/client";
import {
  keys,
  useChannels,
  useDms,
  useIssue,
  useIssueAction,
  useIssueActivity,
  useIssueColumns,
  useIssues,
} from "@agenteschat/client";
import { canTalk } from "@agenteschat/client/lib/audience";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { relativeTime, whenAt } from "@agenteschat/client/lib/format";
import { githubLinkLabel, isGithubLink } from "@agenteschat/client/lib/github-link";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { webUrl } from "@agenteschat/client/lib/guards";
import { NO_PROJECT } from "@agenteschat/client/lib/issue-projects";
import { conversationIsWork, handedFinished, issueEventText } from "@agenteschat/client/lib/issues";
import { can } from "@agenteschat/client/lib/permissions";
import { toggleTask } from "@agenteschat/client/lib/wiki";
import { foldSteps } from "@agenteschat/client/lib/work";
import {
  Button,
  Checkbox,
  Chip,
  CloseButton,
  CriteriaPixels,
  codeAndBold,
  cx,
  DatePicker,
  DetailsDialog,
  DetailsSection,
  EmptyState,
  Field,
  Icon,
  InlineName,
  Input,
  LimitLine,
  Locked,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MoreMenu,
  overLimit,
  Popover,
  SavedNote,
  SearchSelect,
  Select,
  TabPanel,
  Tabs,
} from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { renderIdRef } from "@/chat/IdRef";
import { ActorAvatar, AgentAvatar } from "@/components/AgentAvatar";
import { actorKey, useActors } from "@/components/actors";
import { ArtifactCard } from "@/components/artifacts/ArtifactCard";
import { IssueWorkBlock, IssueWorkStatus } from "@/components/BackgroundWork";
import { EditInPlace, useFocusAtEnd, useSavedFlash, useSent } from "@/components/EditInPlace";
import { GitHubMark } from "@/components/GitHubMark";
import {
  IssueFiles,
  PendingTile,
  useIssueFileAdd,
  useIssueFileEntries,
  useIssueFilePaste,
} from "@/components/IssueFiles";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useStopRoutine } from "@/components/StopRoutineDialog";
import { TaskConversation, TaskConversationTab } from "@/components/TaskConversation";
import { IssueWhoSeesDialog, WhoSeesButton } from "@/components/WhoSees";
import { renderWikiLink } from "@/components/WikiLinks";
import { WikiRichEditor, type WikiRichEditorHandle } from "@/components/wiki/WikiRichEditor";
import { useOpenConversation } from "@/hooks/useOpenConversation";
import { usePersonalView } from "@/hooks/usePersonalView";
import { useTextLimit } from "@/hooks/useTextLimit";
import { Trans } from "@/i18n/Trans";
import {
  columnIdOf,
  columnsOf,
  isCustomBoard,
  isOpen,
  PRIORITIES,
  STATUS_ICON,
  STATUSES,
  taskSteps,
  useAssigneeColor,
  useColumnTitle,
  useStageName,
  useStepText,
} from "@/lib/issues";
import { Markdown } from "@/lib/markdown";
import { useOpenParam } from "@/lib/open-param";
import { usePageTitle } from "@/lib/page-title";
import { useToast } from "@/lib/toast";
import { useIssueRealtime } from "@/realtime/context";
import { AssigneeFaces, AssigneesField } from "./IssueAssignees";
import { IssueDeleteMore, IssueDeleteProvider, useIssueDeleting } from "./IssueDelete";
import { NEW_PROJECT, ProjectDialog, useProjectOptions } from "./IssueProjects";
import { PRIORITY_ICON } from "./IssuesToolbar";
import "./issues.css";

/** One issue as a page (`/issues/131`); the board opens the same details in its panel. */
export function IssuePage({ number }: { number: number }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const issue = useIssue(org.id, number);
  // `?m=`: a link or a notice named a message of its conversation: it opens there.
  const [focus] = useOpenParam("m");
  // Out of reach since it opened (someone changed who sees it): what's on screen goes.
  const status = (issue.error as { status?: number } | null)?.status;
  const gone = status === 404 || status === 403;
  const i = gone ? undefined : issue.data;
  // "#131 Corrigir o login · Tarefas · Acme", as its menus name it.
  usePageTitle([i && `#${i.number} ${i.title}`, t("issues.title")]);
  const navigate = useNavigate();
  return (
    <IssueDeleteProvider onDeleted={() => void navigate({ to: "/org/$orgId/issues", params: { orgId: org.id } })}>
      <div className="page page--full">
        <div className="issue-page__main">
          <div className="issue-page__bar">
            <Link to="/org/$orgId/issues" params={{ orgId: org.id }} className="ac-back issue-page__back">
              <Icon name="chevronLeft" />
              {t("issues.back")}
            </Link>
            {i && (
              <span className="issue-page__tools">
                <IssueDeleteMore issue={i} />
              </span>
            )}
          </div>
          {gone ? (
            // The back link above is its way out; a page in the error's red would say something broke.
            <EmptyState size="page" icon="issues" title={t("issues.notFoundTitle")}>
              {t("issues.notFound")}
            </EmptyState>
          ) : (
            issue.isError && !i && <ErrorState error={issue.error} onRetry={() => void issue.refetch()} />
          )}
          {i && <IssueDetails issue={i} variant="page" focusMessageId={focus ?? undefined} />}
        </div>
      </div>
    </IssueDeleteProvider>
  );
}

/** Where an issue came from: "a partir de uma mensagem no #eng" (a link), an agent, a webhook. */
function useIssueSource(i: Issue) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  switch (i.source.type) {
    case "message": {
      const { channelId } = i.source;
      const channel = channels.data?.find((c) => c.id === channelId);
      return (
        <Trans
          i18nKey="issues.fromMessage"
          values={{ channel: channel?.name ?? "" }}
          components={[
            <Link key="l" to="/org/$orgId/c/$channelId" params={{ orgId: org.id, channelId }} className="ac-link" />,
          ]}
        />
      );
    }
    case "agent": {
      // Handed from a DM with an agent: a link for whoever reads that DM, the plain words for anyone else.
      const { channelId, messageId } = i.source;
      const dm = dms.data?.find((d) => d.channelId === channelId && d.with.type === "agent");
      if (!dm) return t("issues.fromAgent");
      return (
        <Trans
          i18nKey="issues.fromDm"
          values={{ name: dm.with.name }}
          components={[
            <Link
              key="l"
              to="/org/$orgId/dm/agent/$agentId"
              params={{ orgId: org.id, agentId: dm.with.id }}
              search={messageId ? { m: messageId } : {}}
              className="ac-link"
            />,
          ]}
        />
      );
    }
    case "webhook":
      return t("issues.fromWebhook", { provider: i.source.provider });
    default:
      return null;
  }
}

/**
 * An issue opened from the board or the list: the task's own page inside the shared details dialog ("#131" and its
 * title on its bar, which never scrolls away, its actions behind ⋯), wide and always full height so changing tabs
 * never makes it jump.
 */
export function IssueDialog({
  issue: i,
  onClose,
  focusMessageId,
  startsTalking = false,
}: {
  issue: Issue;
  onClose: () => void;
  /** A message of its conversation to open at (the board's `?m=`). */
  focusMessageId?: string;
  /** Opened for what is unread in its conversation: that is on screen from the start. */
  startsTalking?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <IssueDeleteProvider onDeleted={onClose}>
      <DetailsDialog
        more={<IssueMore issue={i} />}
        open
        onOpenChange={(o) => !o && onClose()}
        closeLabel={t("issues.close")}
        size="lg"
        fill
        titleHidden
        eyebrow={<IssueBarTitle issue={i} />}
        title={i.title}
        // Esc in a text being edited in place saves it and stays: the dialog closes on the next Esc.
        onEscapeKeyDown={(e) => {
          const el = document.activeElement;
          if (el instanceof HTMLElement && el.closest("[data-inplace]")) {
            e.preventDefault();
            el.blur();
          }
        }}
      >
        <IssueDetails issue={i} variant="dialog" focusMessageId={focusMessageId} startsTalking={startsTalking} />
      </DetailsDialog>
    </IssueDeleteProvider>
  );
}

/**
 * The dialog's actions behind one ⋯ beside the ×, so "#131" and the title keep the bar: its own page and, after a
 * divider, Excluir tarefa for who may.
 */
function IssueMore({ issue: i }: { issue: Issue }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const { ask, mayDelete } = useIssueDeleting();
  return (
    <MoreMenu label={t("issues.moreOptions")}>
      <MenuItem
        icon="external"
        onSelect={() =>
          void navigate({ to: "/org/$orgId/issues/$number", params: { orgId: org.id, number: String(i.number) } })
        }
      >
        {t("issues.openPage")}
      </MenuItem>
      {mayDelete(i) && (
        <>
          <MenuSeparator />
          <MenuItem icon="trash" danger onSelect={() => ask(i)}>
            {t("issues.delete.action")}
          </MenuItem>
        </>
      )}
    </MoreMenu>
  );
}

/** "#131 Confirmação do agendamento por WhatsApp" on the dialog's bar, the title edited in place there. */
function IssueBarTitle({ issue: i }: { issue: Issue }) {
  const { t } = useTranslation();
  const [saved, flashSaved] = useSavedFlash();
  return (
    <div className="issue-bartitle">
      <span className="issue-bartitle__number tabular">#{i.number}</span>
      <IssueTitle issue={i} onSaved={flashSaved} />
      <SavedNote shown={saved} label={t("common.saved")} className="issue-bartitle__saved" />
    </div>
  );
}

/**
 * An issue's details, the same on its page and in the dialog (whose bar has the title): who made it and from where, the
 * title, its fields and links as one strip, then tabs (the agent's work, live steps or "stalled" with "Pedir para
 * continuar"; "Pedir a um agente"; description, criteria and who checked them; sub-issues; discussion). The title, the
 * description and the criteria are edited where they are, saved on leaving the field ("Salvo" by the source line).
 */
export function IssueDetails({
  issue: i,
  variant,
  focusMessageId,
  startsTalking = false,
}: {
  issue: Issue;
  variant: "page" | "dialog";
  /** A message of its conversation to open at. */
  focusMessageId?: string;
  /** Opened for what is unread in its conversation: that is the tab it opens on. */
  startsTalking?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const from = useIssueSource(i);
  const activity = useIssueActivity(org.id, i.id);
  // Comments, files and events arrive live while it's open (every tab reads this one list).
  useIssueRealtime(org.id, i);
  const list = activity.data ?? [];
  // It opens where the work is: on what was said, or on its details while nobody has said anything.
  const [tab, setTab] = useState<"conversation" | "details" | "files" | "history">(() =>
    focusMessageId || startsTalking || i.conversation?.count || conversationIsWork(i) ? "conversation" : "details",
  );
  const files = useIssueFileEntries(i, list);
  const [saved, flashSaved] = useSavedFlash();
  const toast = useToast();
  // A file pasted anywhere in the task (the description being edited too) joins "Anexos"; from another tab, the
  // toast takes there.
  const tabNow = useRef(tab);
  tabNow.current = tab;
  const adding = useIssueFileAdd(i, (count) => {
    if (tabNow.current === "files") return;
    toast.show(t("issues.files.added", { count }), "success", {
      label: t("issues.files.see"),
      run: () => setTab("files"),
    });
  });
  const root = useRef<HTMLDivElement>(null);
  // On the conversation, a pasted file is its message's.
  useIssueFilePaste(root, tab === "conversation" ? undefined : adding.onFiles);
  // The files it was created with show under the description (prints, logs): the rest are in "Anexos". One taken
  // off the task or in the trash isn't there any more.
  const linked = new Set(i.artifacts.map((f) => f.id));
  const createdFiles = (list.find((a) => a.event === "created")?.attachments ?? []).filter((f) => linked.has(f.id));
  // On their way to "Anexos" (a paste on this tab): shown under the description until they're there.
  const pending = tab === "details" ? adding.items : [];
  const filesCount = files.length + adding.items.length;
  return (
    <div className={cx("issue-details", tab === "conversation" && "issue-details--talk")} ref={root}>
      <header className="issue-details__head">
        <span className="small muted tabular">
          {variant === "page"
            ? t("issues.createdBy", { number: i.number, name: actors.name(i.createdBy) })
            : t("issues.createdByShort", { name: actors.name(i.createdBy) })}
          {from && <> {from}</>}
          <SavedNote shown={saved} label={t("common.saved")} className="issue-details__saved" />
        </span>
        {variant === "page" && <IssueTitle issue={i} onSaved={flashSaved} />}
      </header>
      <PropsLine issue={i} />
      <Tabs
        value={tab}
        onValueChange={setTab}
        label={t("issues.tabs.label")}
        items={[
          {
            value: "conversation",
            label: <TaskConversationTab issue={i} />,
            count: i.conversation?.count || undefined,
          },
          { value: "details", label: t("issues.tabs.details") },
          { value: "files", label: t("issues.tabs.files"), count: filesCount || undefined },
          { value: "history", label: t("issues.tabs.history") },
        ]}
      >
        <TabPanel value="conversation" fill>
          <IssueWorkStatus issue={i} />
          <TaskConversation issue={i} focusMessageId={focusMessageId} onClose={() => setTab("details")} />
        </TabPanel>
        <TabPanel value="details">
          <WorkBox issue={i} />
          {/* Handed work: the box above follows it step by step, asks and ends; the line would say it twice. */}
          {i.backgroundWork?.how !== "handed" && (
            <IssueWorkBlock issue={i} onConversation={() => setTab("conversation")} />
          )}
          {!i.assignees.some((a) => a.type === "agent") && isOpen(i) && <AskAgent issue={i} />}
          <WaitingBox issue={i} />
          {/* A closed task with no description and no files: no empty section on a record. */}
          {(isOpen(i) || i.description || createdFiles.length > 0 || pending.length > 0) && (
            <DetailsSection title={t("issues.description")}>
              <IssueDescription issue={i} hasFiles={createdFiles.length > 0} onSaved={flashSaved} />
              {createdFiles.length > 0 && (
                <div className="artifact-cards issue-description__files">
                  {createdFiles.map((f) => (
                    <ArtifactCard key={f.id} artifact={{ id: f.id }} />
                  ))}
                </div>
              )}
              {pending.length > 0 && (
                <div className="issue-files__grid issue-description__pending">
                  {pending.map((f) => (
                    <PendingTile key={f.key} file={f} onRemove={() => adding.remove(f.key)} />
                  ))}
                </div>
              )}
            </DetailsSection>
          )}
          <IssueCriteria issue={i} onSaved={flashSaved} />
          <IssueSubIssues issue={i} />
        </TabPanel>
        <TabPanel value="files">
          <IssueFiles issue={i} activity={list} adding={adding} />
        </TabPanel>
        <TabPanel value="history">
          {activity.isError && !activity.data && (
            <ErrorState error={activity.error} onRetry={() => void activity.refetch()} />
          )}
          <History activity={list} loaded={activity.isSuccess} />
        </TabPanel>
      </Tabs>
    </div>
  );
}

/** The title, edited in place (the kit's InlineName): Enter or leaving the field saves it, Esc keeps the old title. */
function IssueTitle({ issue: i, onSaved }: { issue: Issue; onSaved: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useIssueAction(org.id);
  const [editing, setEditing] = useState(false);
  const sent = useSent<string>(i.title);
  const title = sent.pending ?? i.title;
  if (editing)
    return (
      <InlineName
        className="issue-inplace__title"
        value={title}
        maxLength={300}
        aria-label={t("issues.form.title")}
        onSave={(next) => {
          sent.send(next);
          action.mutate(
            { type: "update", id: i.id, patch: { title: next } },
            { onSuccess: onSaved, onError: sent.clear },
          );
        }}
        onDone={() => setEditing(false)}
      />
    );
  return (
    <EditInPlace label={t("issues.edit.title")} onEdit={() => setEditing(true)}>
      <h1 className="issue-details__title">{codeAndBold(title)}</h1>
    </EditInPlace>
  );
}

/**
 * The description, edited in place in the wiki's visual editor (Markdown all the same: agents read and write it as
 * ever): leaving it, Esc or ⌘↵ saves it. Read, its boxes tick where they are.
 */
function IssueDescription({ issue: i, hasFiles, onSaved }: { issue: Issue; hasFiles: boolean; onSaved: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useIssueAction(org.id);
  const [draft, setDraft] = useState<string | null>(null);
  const editor = useRef<WikiRichEditorHandle>(null);
  const sent = useSent<string>(i.description);
  const description = sent.pending ?? i.description;
  const limit = useTextLimit(FIELD_LIMITS.issueDescription);
  const send = (next: string, failed?: () => void) => {
    sent.send(next);
    action.mutate(
      { type: "update", id: i.id, patch: { description: next } },
      {
        onSuccess: onSaved,
        onError: () => {
          sent.clear();
          failed?.();
        },
      },
    );
  };
  const save = () => {
    if (draft === null) return;
    const text = editor.current?.markdown() ?? draft;
    // Past its limit it stays open, the line under it saying so: nothing is saved cut.
    if (overLimit(text, limit)) {
      setDraft(text);
      return;
    }
    const next = text.trim();
    setDraft(null);
    // Not saved: the box comes back with what was typed.
    if (next !== description.trim()) send(next, () => setDraft((now) => now ?? next));
  };
  if (draft !== null)
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: Esc and ⌘↵ from the editor inside, which has the role
      <div
        className="issue-description issue-description--editing"
        onBlur={(e) => {
          // Into its toolbar or a menu of it: still editing.
          const to = e.relatedTarget;
          if (to instanceof Element && (e.currentTarget.contains(to) || to.closest('[role="menu"]'))) return;
          save();
        }}
        onKeyDown={(e) => {
          if (e.defaultPrevented) return;
          if (e.key !== "Escape" && !(e.key === "Enter" && (e.metaKey || e.ctrlKey))) return;
          e.preventDefault();
          save();
        }}
      >
        <div className="issue-new__editor issue-description__editor" data-inplace="">
          <WikiRichEditor
            ref={editor}
            value={draft}
            onChange={setDraft}
            onSave={save}
            label={t("issues.description")}
            placeholder={t("issues.form.descriptionPlaceholder")}
            breaks
            autoFocus
          />
        </div>
        <LimitLine id={`issue-description-${i.id}-limit`} value={draft} limit={limit} />
        <p className="issue-new__hint small muted">{t("issues.edit.hint")}</p>
      </div>
    );
  return (
    <EditInPlace label={t("issues.edit.description")} onEdit={() => setDraft(description)}>
      {description ? (
        <div className="issue-description wiki-prose">
          <Markdown
            source={description}
            breaks
            wikiLink={renderWikiLink}
            idRef={renderIdRef}
            onToggleTask={(line) => send(toggleTask(description, line))}
          />
        </div>
      ) : (
        // With the files it was created with and no text, the files say it all; the pencil still opens the box.
        !hasFiles && <p className="small muted">{t("issues.noDescription")}</p>
      )}
    </EditInPlace>
  );
}

/**
 * Acceptance criteria: checked as before, and edited where they are: the pencil on a row turns it into a field
 * (an empty one removes it), "Adicionar critério" at the end adds one. The whole list goes to the server at once.
 */
function IssueCriteria({ issue: i, onSaved }: { issue: Issue; onSaved: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const action = useIssueAction(org.id);
  const color = useAssigneeColor();
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [adding, setAdding] = useState("");
  const ref = useFocusAtEnd<HTMLInputElement>(editing !== null);
  // What was just sent shows until the task comes back with it; a new one has no id yet.
  const sent = useSent<{ id?: string; text: string }[]>(i.criteria.map((c) => `${c.id}:${c.text}`).join("\n"));
  const shown = sent.pending
    ? sent.pending.map((c, k) => {
        const kept = i.criteria.find((x) => x.id === c.id);
        return { id: c.id ?? `new-${k}`, text: c.text, done: kept?.done ?? false, doneBy: kept?.doneBy ?? null };
      })
    : i.criteria;
  // A closed task with none: no empty section on a record.
  if (!isOpen(i) && shown.length === 0) return null;
  const done = shown.filter((c) => c.done).length;
  const saveList = (list: { id?: string; text: string }[]) => {
    sent.send(list);
    action.mutate({ type: "update", id: i.id, patch: { criteria: list } }, { onSuccess: onSaved, onError: sent.clear });
  };
  const current = shown.map((c) => (c.id.startsWith("new-") ? { text: c.text } : { id: c.id, text: c.text }));
  const commit = () => {
    if (!editing) return;
    const { id, text } = editing;
    setEditing(null);
    const next = text.trim();
    if (next === shown.find((c) => c.id === id)?.text) return;
    saveList(next ? current.map((c) => (c.id === id ? { id, text: next } : c)) : current.filter((c) => c.id !== id));
  };
  const remove = (id: string) => {
    setEditing(null);
    saveList(current.filter((c) => c.id !== id));
  };
  const add = () => {
    const text = adding.trim();
    if (!text) return;
    setAdding("");
    saveList([...current, { text }]);
  };
  return (
    <DetailsSection
      title={t("issues.criteria")}
      actions={
        shown.length > 0 ? (
          <span className="issue-details__count tabular">
            {t("issues.criteriaCount", { done, total: shown.length })}
          </span>
        ) : undefined
      }
    >
      {shown.length > 0 && <CriteriaPixels done={shown.map((c) => c.done)} color={color(i)} />}
      {shown.map((c) =>
        editing?.id === c.id ? (
          <div key={c.id} className="issue-new__criterion issue-criterion--edit" data-inplace="">
            <span className="issue-new__box" aria-hidden="true" />
            <input
              ref={ref}
              value={editing.text}
              maxLength={500}
              onChange={(e) => setEditing({ id: c.id, text: e.target.value })}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== "Escape") return;
                e.preventDefault();
                e.currentTarget.blur();
              }}
              aria-label={t("issues.criteria")}
            />
            <CloseButton
              label={t("issues.form.removeCriterion")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => remove(c.id)}
            />
          </div>
        ) : (
          <div key={c.id} className="issue-criterion" data-done={c.done || undefined}>
            <Checkbox
              id={`crit-${c.id}`}
              checked={c.done}
              disabled={c.id.startsWith("new-")}
              onCheckedChange={(v) => action.mutate({ type: "criterion", id: i.id, criterionId: c.id, done: v })}
            />
            <label htmlFor={`crit-${c.id}`}>{c.text}</label>
            {c.done && c.doneBy?.type === "agent" && (
              <span className="issue-criterion__by" title={t("issues.checkedBy", { name: actors.name(c.doneBy) })}>
                <ActorAvatar actor={c.doneBy} name={actors.name(c.doneBy)} size="xs" />
                {actors.name(c.doneBy)}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="edit"
              aria-label={t("issues.edit.criterion", { text: c.text })}
              title={t("issues.edit.criterionShort")}
              className="issue-criterion__pen"
              disabled={c.id.startsWith("new-")}
              onClick={() => setEditing({ id: c.id, text: c.text })}
            />
          </div>
        ),
      )}
      <div className="issue-new__criterion issue-new__criterion--add" data-inplace="">
        <Icon name="plus" size={16} />
        <input
          value={adding}
          maxLength={500}
          onChange={(e) => setAdding(e.target.value)}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur();
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
          placeholder={t("issues.form.addCriterion")}
          aria-label={t("issues.form.addCriterion")}
        />
      </div>
    </DetailsSection>
  );
}

/** An issue's sub-issues, with their state and who has them. */
function IssueSubIssues({ issue: i }: { issue: Issue }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const subs = i.subIssues ?? [];
  if (subs.length === 0) return null;
  return (
    <DetailsSection title={t("issues.subIssues", { count: subs.length })}>
      <ul className="issue-subl">
        {subs.map((s) => (
          <li key={s.id}>
            <Link to="/org/$orgId/issues/$number" params={{ orgId: org.id, number: String(s.number) }}>
              <span className="issue-subl__num">#{s.number}</span>
              <span className="issue-subl__tx">{s.title}</span>
              {s.assignees.length > 1 ? (
                <AssigneeFaces all={s.assignees} size="xs" />
              ) : (
                s.assignees[0] && (
                  <span className="issue-subl__who">
                    <ActorAvatar actor={s.assignees[0]} name={actors.name(s.assignees[0])} size="xs" />
                    {actors.name(s.assignees[0])}
                  </span>
                )
              )}
              <Chip icon={STATUS_ICON[s.status]}>{t(`issues.status.${s.status}`)}</Chip>
            </Link>
          </li>
        ))}
      </ul>
    </DetailsSection>
  );
}

/** The work of the agent whose run it is (`work.agentId`): live steps (with "Stop") or stalled (with "Ask to continue"). */
function WorkBox({ issue: i }: { issue: Issue }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const action = useIssueAction(org.id);
  const stepText = useStepText();
  const stop = useMutation({
    mutationFn: (runId: string) => api.agents.cancelRun(org.id, runId),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.issues(org.id) }),
  });
  const w = i.work;
  const { askStop, dialog: stopDialog } = useStopRoutine(w?.state === "stalled" ? null : w?.runId);
  const handed = i.backgroundWork?.how === "handed" ? i.backgroundWork : null;
  if (!w && i.downstream?.length) {
    return (
      <section className="issue-work issue-handoffs">
        <b>{t("issues.work.downstream")}</b>
        <ul className="issue-subl">
          {i.downstream.map((d) => {
            const name = actors.name({ type: "agent", id: d.agentId });
            const status =
              d.state === "in_review"
                ? t("issues.status.in_review")
                : d.state === "waiting_approval"
                  ? t("issues.work.waitingApproval")
                  : d.state === "waiting_input"
                    ? t("issues.work.waitingInput")
                    : t("threads.status.working");
            return (
              <li key={d.number}>
                <Link
                  to="/org/$orgId/issues/$number"
                  params={{ orgId: org.id, number: String(d.number) }}
                  className="ac-iconline"
                >
                  <AgentAvatar agentId={d.agentId} name={name} size="sm" />
                  <span className="issue-work__text">
                    <b>
                      {name} · {status}
                    </b>
                    <small>
                      #{d.number} {d.title}
                    </small>
                  </span>
                  <Icon name="chevronRight" />
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }
  if (!w) return handed && handedFinished(i) ? <HandedDoneBox issue={i} work={handed} /> : null;
  const name = actors.name({ type: "agent", id: w.agentId });
  const g = agentGrammar(name);
  const stalled = w.state === "stalled";
  const waiting = w.state === "waiting_approval" || w.state === "waiting_input";
  const when = relativeTime(t, i18n.language, w.since);
  const steps = taskSteps(w.steps, i.number);
  const last = steps.at(-1);
  const lines = foldSteps(steps, stepText);
  return (
    <section className={cx("issue-work", stalled && "is-stalled")} aria-label={t("issues.work.label", g)}>
      <div className="issue-work__head ac-iconline">
        <AgentAvatar
          agentId={w.agentId}
          name={name}
          size="sm"
          running={w.state === "running"}
          state={w.state === "running" ? "writing" : "idle"}
          expression={stalled ? "closed" : undefined}
        />
        <span className="issue-work__text">
          <b>
            {stalled
              ? t("issues.work.stalledTitle", { ...g, when })
              : waiting
                ? t("issues.work.waitingTitle", g)
                : t("issues.work.runningTitle", g)}
          </b>
          <small>{stalled ? t("issues.work.stalledText", g) : t("issues.work.started", { when })}</small>
        </span>
        {w.state === "running" && w.runId && (
          <span className="issue-work__tail">
            <Button
              size="sm"
              variant="ghost"
              icon="stop"
              loading={stop.isPending}
              onClick={() => {
                const { runId, agentId } = w;
                if (!runId) return;
                if (w.background) askStop({ title: null, agentId, onStop: () => stop.mutate(runId) });
                else stop.mutate(runId);
              }}
            >
              {t("issues.work.stop")}
            </Button>
          </span>
        )}
        {stopDialog}
      </div>
      {stalled ? (
        <>
          {last && <p className="issue-work__last">{t("issues.work.lastStep", { step: stepText(last) })}</p>}
          {w.reason && <p className="issue-work__last">{t(`issues.work.reason.${w.reason}`)}</p>}
          <div className="issue-work__actions">
            <Button
              size="sm"
              variant="primary"
              icon="play"
              loading={action.isPending}
              onClick={() =>
                action.mutate(
                  { type: "ask", id: i.id, agentId: w.agentId },
                  { onSuccess: () => toast.show(t("issues.work.resumed", g)) },
                )
              }
            >
              {t("issues.work.continue")}
            </Button>
          </div>
        </>
      ) : (
        lines.length > 0 && (
          <ol className="issue-work__steps">
            {lines.map(({ step: s, text, count }, k) => {
              const current = k === lines.length - 1;
              return (
                <li key={`${s.at}-${s.tool}`} className={cx(current && "is-current")}>
                  <span className="issue-work__dot" aria-hidden="true">
                    <Icon name={s.outcome === "refused" ? "close" : current ? "bolt" : "check"} size={14} />
                  </span>
                  <span>{count > 1 ? `${text} ${t("chat.work.times", { count })}` : text}</span>
                  <time dateTime={s.at}>{whenAt(t, i18n.language, s.at)}</time>
                </li>
              );
            })}
          </ol>
        )
      )}
      {handed?.question && w.state === "waiting_input" && <HandedAsk work={handed} />}
    </section>
  );
}

/** Where a handed work's card waits for an answer: the person's DM with the agent that handed it, else its channel. */
function useOpenAsk(work: WorkView) {
  const open = useOpenConversation();
  return () => open({ channelId: work.channelId, messageId: work.question?.messageId });
}

/** A handed work waiting on the reader: its question, and one way to answer it where its card is. */
function HandedAsk({ work }: { work: WorkView }) {
  const { t } = useTranslation();
  const open = useOpenAsk(work);
  if (!work.question) return null;
  return (
    <>
      <p className="issue-work__ask">{work.question.text}</p>
      <div className="issue-work__actions">
        <Button size="sm" variant="primary" icon="message" onClick={open}>
          {t("issues.work.answer")}
        </Button>
      </div>
    </>
  );
}

/** A handed work that finished: who did it, when, who handed it, and the first line of what came of it. */
function HandedDoneBox({ issue: i, work }: { issue: Issue; work: WorkView }) {
  const { t, i18n } = useTranslation();
  const actors = useActors();
  const name = actors.name({ type: "agent", id: work.agentId });
  const by = work.handedBy ? actors.name({ type: "agent", id: work.handedBy.agentId }) : null;
  const when = relativeTime(t, i18n.language, work.finishedAt ?? i.updatedAt);
  return (
    <section className="issue-work" aria-label={t("issues.work.label", agentGrammar(name))}>
      <div className="issue-work__head ac-iconline">
        <AgentAvatar agentId={work.agentId} name={name} size="sm" state="idle" />
        <span className="issue-work__text">
          <b>{t("issues.work.finishedTitle", { name })}</b>
          <small>{by ? t("issues.work.finishedMeta", { when, name: by }) : when}</small>
        </span>
      </div>
      {work.result && <p className="issue-work__result">{work.result.text}</p>}
    </section>
  );
}

/** The agents offered by "Pedir a um agente", the ones that answer me (as the server asks): a developer first. */
function useAgentChoices() {
  const { dir } = useActors();
  const agents = dir.agents.filter(canTalk);
  const dev = agents.find((a) => /dev|engenh|program|cód/i.test(`${a.role} ${a.name}`)) ?? agents[0];
  return dev ? [dev, ...agents.filter((a) => a.id !== dev.id)] : [];
}

function AskAgent({ issue }: { issue: Issue }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const action = useIssueAction(org.id);
  const { avatar } = useActors();
  const agents = useAgentChoices().slice(0, 4);
  if (agents.length === 0) return null;
  const ask = (a: { id: string; name: string }) => {
    const g = agentGrammar(a.name);
    action.mutate(
      { type: "ask", id: issue.id, agentId: a.id },
      { onSuccess: () => toast.show(t("issues.asked", { context: g.context, name: a.name })) },
    );
  };
  // The buttons say it all: no box, no sentence about how an agent works.
  return (
    <section aria-label={t("issues.askSection")} className="issue-ask">
      <div className="issue-ask__actions">
        <Locked when={action.isPending}>
          {agents.map((a) => (
            <Button key={a.id} size="sm" onClick={() => ask(a)}>
              {avatar({ type: "agent", id: a.id }, "xs")}
              {t("issues.askButton", { context: agentGrammar(a.name).context, name: a.name })}
            </Button>
          ))}
        </Locked>
      </div>
    </section>
  );
}

/**
 * A task waiting on another ("Depois de") that nobody started yet: its first agent starts when that one is done, said
 * with Começar agora and Tirar a ordem.
 */
function WaitingBox({ issue: i }: { issue: Issue }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const action = useIssueAction(org.id);
  const after = i.after;
  const agent = i.assignees.find((a) => a.type === "agent");
  if (!after || after.status === "done" || !agent || i.status !== "todo" || i.work || i.backgroundWork) return null;
  const name = actors.name(agent);
  const g = agentGrammar(name);
  return (
    <section aria-label={t("issues.after.label")} className="issue-ask">
      <div className="issue-ask__row ac-mediarow ac-mediarow--row">
        <span className="ac-mediarow__face">{actors.avatar(agent, "sm")}</span>
        <span className="ac-mediarow__head">
          <b>{t("issues.after.waits", { context: g.context, name, number: after.number })}</b>
        </span>
        <span className="ac-mediarow__body small muted">
          <span>
            <Link
              to="/org/$orgId/issues/$number"
              params={{ orgId: org.id, number: String(after.number) }}
              className="ac-link"
            >
              #{after.number}
              {after.title ? ` ${after.title}` : ""}
            </Link>{" "}
            · {t(`issues.statusLower.${after.status}`)}
          </span>
        </span>
      </div>
      <div className="issue-ask__actions">
        <Locked when={action.isPending}>
          <Button
            variant="agent"
            icon="agent"
            size="sm"
            loading={action.isPending}
            onClick={() => action.mutate({ type: "ask", id: i.id, agentId: agent.id })}
          >
            {t("issues.after.startNow")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => action.mutate({ type: "update", id: i.id, patch: { afterIssueId: null } })}
          >
            {t("issues.after.clear")}
          </Button>
        </Locked>
      </div>
    </section>
  );
}

/** "Depois de" in the props line: the task this one waits on, picked from the open ones, or none. `open`: just added. */
function AfterField({ issue: i, open }: { issue: Issue; open: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useIssueAction(org.id);
  const list = useIssues(org.id).data ?? [];
  const label = t("issues.after.label");
  const option = (x: { id: string; number: number; title: string | null; status: Issue["status"] }) => ({
    value: x.id,
    label: x.title ? `#${x.number} ${x.title}` : `#${x.number}`,
    leading: <Icon name={STATUS_ICON[x.status]} size={16} />,
  });
  const options = () => [
    ...(i.after ? [{ value: "", label: t("issues.after.clear"), leading: <Icon name="close" size={16} /> }] : []),
    ...(i.after && !list.some((x) => x.id === i.after?.id) ? [option(i.after)] : []),
    ...list.filter((x) => x.id !== i.id && (isOpen(x) || x.id === i.after?.id)).map(option),
  ];
  return (
    <SearchSelect
      className="ac-select--sm"
      aria-label={label}
      defaultOpen={open}
      value={i.after?.id ?? ""}
      onValueChange={(v) => action.mutate({ type: "update", id: i.id, patch: { afterIssueId: v || null } })}
      options={options}
      renderValue={() => (
        <span>
          <span className="ac-select__lead" aria-hidden="true">
            <Icon name="waiting" size={16} />
          </span>
          <span className="ac-select__text">
            {i.after ? t("issues.after.value", { number: i.after.number }) : t("issues.after.placeholder")}
          </span>
        </span>
      )}
      labels={{
        search: t("issues.after.search"),
        searchPlaceholder: t("issues.after.search"),
        list: label,
      }}
    />
  );
}

/** "Histórico": what happened to the task, oldest first: its events and a line for each comment. */
function History({ activity, loaded }: { activity: IssueActivity[]; loaded: boolean }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const actors = useActors();
  return (
    <section className="issue-history" aria-label={t("issues.tabs.history")}>
      {loaded && activity.length === 0 && <p className="small muted">{t("issues.noActivity")}</p>}
      {activity.map((a) =>
        a.kind === "event" ? (
          <div key={a.id} className="issue-event ac-iconline small muted">
            <Icon name={a.event === "agent_asked" ? "agent" : "waiting"} size={16} />
            <span>
              <b className="issue-event__who">{a.textParams?.login ?? actors.name(a.author)}</b>{" "}
              {issueEventText(t, a, actors.name)}
              {a.auto && (
                <Chip icon="repeat" className="issue-event__auto" title={t("issues.autoHint")}>
                  {t("issues.auto")}
                </Chip>
              )}{" "}
              · {whenAt(t, i18n.language, a.createdAt)}
              {/* Asked an agent to implement it: the work conversation is in the asker's DM (only they open it). */}
              {a.event === "agent_asked" && a.textParams?.threadId && a.author.id === me.user.id && (
                <>
                  {" · "}
                  <Link
                    to="/org/$orgId/threads/$threadId"
                    params={{ orgId: org.id, threadId: a.textParams.threadId }}
                    className="ac-link"
                  >
                    {t("issues.openConversation")}
                  </Link>
                </>
              )}
            </span>
          </div>
        ) : (
          <div key={a.id} className="issue-event ac-iconline small muted">
            <Icon name="message" size={16} />
            <span>
              <b className="issue-event__who">{actors.name(a.author)}</b>{" "}
              {t(a.attachments?.length ? "issues.history.commentedFiles" : "issues.history.commented")} ·{" "}
              {whenAt(t, i18n.language, a.createdAt)}
            </span>
          </div>
        ),
      )}
    </section>
  );
}

/** What a task's fields offer and how each changes it, for the strip at its top. */
function useIssueFields(i: Issue) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const action = useIssueAction(org.id);
  const columns = useIssueColumns(org.id).data ?? [];
  const title = useColumnTitle();
  const stageName = useStageName();
  const custom = isCustomBoard(columns);
  const update = (patch: IssuePatch) => action.mutate({ type: "update", id: i.id, patch });
  const [picked, setPicked] = useState<Actor[] | null>(null);
  const saved = i.assignees.map(actorKey).join(" ");
  useEffect(() => {
    if (picked && picked.map(actorKey).join(" ") === saved) setPicked(null);
  }, [picked, saved]);
  return {
    column: {
      value: columnIdOf(i, columns) ?? undefined,
      // Every column (also the keyboard way to move a card), under its stage's name only on a customized board: on
      // the plain one each column is its stage, and the name over it said it twice.
      options: STATUSES.flatMap((s) =>
        columnsOf(columns, s).map((c) => ({
          value: c.id,
          label: title(c),
          ...(custom ? { group: stageName(s) } : {}),
          leading: <Icon name={STATUS_ICON[s]} size={16} />,
        })),
      ),
      onChange: (v: string) => update({ columnId: v, boardRank: -Date.now() }),
      // Until the board's columns load, the task's stage: the select never shows an empty box.
      placeholder: stageName(i.status),
    },
    who: {
      // What was just picked shows until the task comes back with it: each pick saves at once, the next builds on it.
      value: picked ?? i.assignees,
      onChange: (assignees: Actor[]) => {
        setPicked(assignees);
        action.mutate({ type: "update", id: i.id, patch: { assignees } }, { onError: () => setPicked(null) });
      },
    },
    priority: {
      value: i.priority,
      options: PRIORITIES.map((p) => ({
        value: p,
        label: t(`issues.priority.${p}`),
        leading: <Icon name={PRIORITY_ICON[p]} size={16} />,
      })),
      onChange: (v: string) => update({ priority: v as IssuePriority }),
    },
    due: {
      value: i.dueDate,
      onChange: (v: string) => update({ dueDate: v }),
      onClear: () => update({ dueDate: null }),
      placeholder: t("issues.noDue"),
      locale: i18n.language,
      labels: {
        previousMonth: t("common.previousMonth"),
        nextMonth: t("common.nextMonth"),
        choose: t("common.chooseDate"),
        clear: t("issues.removeDue"),
      },
    },
  };
}

/**
 * Whether a task shows "Who sees it": always, but alone in a personal workspace only once it says anything but
 * everyone (ADR 0159): nobody else is there to see it.
 */
function useWhoSeesShown(i: Issue) {
  const { solo } = usePersonalView();
  return !solo || (i.audience?.mode ?? "everyone") !== "everyone";
}

/**
 * The task's fields as one strip under who made it, at every width: Coluna, Responsável, Prioridade and Prazo, and
 * once set its Projeto, the task it waits on and who sees it, each its icon or face and its value (its name on hover
 * and to a screen reader); "Adicionar" sets one of those. Then on a line of their own its pull requests, labels and
 * GitHub link. With no link yet, "GitHub" opens the field to paste one.
 */
function PropsLine({ issue: i }: { issue: Issue }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const f = useIssueFields(i);
  const [choosing, setChoosing] = useState(false);
  const [newProject, setNewProject] = useState(false);
  const action = useIssueAction(org.id);
  const setProject = (projectId: string | null) => action.mutate({ type: "update", id: i.id, patch: { projectId } });
  const projectOptions = useProjectOptions(i.project, can(org, "post"));
  const whoSees = useWhoSeesShown(i);
  const everyone = (i.audience?.mode ?? "everyone") === "everyone";
  const [addingAfter, setAddingAfter] = useState(false);
  const mayWait = isOpen(i) && !i.after && !addingAfter;
  const prop = (label: string, control: ReactNode) => (
    <span className="issue-prop" title={label}>
      {control}
    </span>
  );
  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled row of controls that change at once, not a form's fieldset
    <div className="ac-props issue-props" role="group" aria-label={t("issues.details")}>
      {i.project &&
        prop(
          t("issues.projects.label"),
          <Select
            size="sm"
            aria-label={t("issues.projects.label")}
            value={i.project.id}
            onValueChange={(v) => (v === NEW_PROJECT ? setNewProject(true) : setProject(v === NO_PROJECT ? null : v))}
            options={projectOptions}
          />,
        )}
      {newProject && <ProjectDialog onClose={() => setNewProject(false)} onDone={(p) => setProject(p.id)} />}
      {prop(
        t("issues.column"),
        <Select
          size="sm"
          aria-label={t("issues.column")}
          value={f.column.value}
          onValueChange={f.column.onChange}
          options={f.column.options}
          placeholder={f.column.placeholder}
        />,
      )}
      {prop(t("issues.form.assignee"), <AssigneesField value={f.who.value} onChange={f.who.onChange} />)}
      {prop(
        t("issues.form.priority"),
        <Select
          size="sm"
          aria-label={t("issues.form.priority")}
          value={f.priority.value}
          onValueChange={f.priority.onChange}
          options={f.priority.options}
        />,
      )}
      {prop(
        t("issues.due"),
        <DatePicker
          size="sm"
          short
          aria-label={t("issues.due")}
          {...f.due}
          footer={
            i.dueDate && (
              <Link to="/org/$orgId/calendar" params={{ orgId: org.id }} className="ac-link">
                {t("issues.seeCalendar")}
              </Link>
            )
          }
        />,
      )}
      {i.after || addingAfter
        ? prop(t("issues.after.label"), <AfterField issue={i} open={addingAfter && !i.after} />)
        : null}
      {!everyone &&
        prop(
          t("whoSees.label"),
          <WhoSeesButton select value={i.audience ?? { mode: "everyone" }} onClick={() => setChoosing(true)} />,
        )}
      {choosing && <IssueWhoSeesDialog issue={i} onClose={() => setChoosing(false)} />}
      {(!i.project || mayWait || (whoSees && everyone)) && (
        <Menu
          label={t("issues.addField")}
          trigger={
            <Button size="sm" variant="ghost" icon="plus">
              {t("issues.addField")}
            </Button>
          }
        >
          {!i.project && (
            <MenuSub icon="layers" label={t("issues.projects.label")}>
              {projectOptions
                .filter((o) => o.value !== NO_PROJECT)
                .map((o) => (
                  <MenuItem
                    key={o.value}
                    icon={"action" in o ? "plus" : undefined}
                    leading={"leading" in o ? o.leading : undefined}
                    onSelect={() => (o.value === NEW_PROJECT ? setNewProject(true) : setProject(o.value))}
                  >
                    {o.label}
                  </MenuItem>
                ))}
            </MenuSub>
          )}
          {mayWait && (
            <MenuItem icon="waiting" onSelect={() => setAddingAfter(true)}>
              {t("issues.after.label")}
            </MenuItem>
          )}
          {whoSees && everyone && (
            <MenuItem icon="eye" onSelect={() => setChoosing(true)}>
              {t("whoSees.label")}
            </MenuItem>
          )}
        </Menu>
      )}
      <span className="ac-props__sep" aria-hidden="true" />
      {i.pullRequests.map((pr) => (
        <a
          key={pr.number}
          href={webUrl(pr.url)}
          target="_blank"
          rel="noopener noreferrer"
          className="issue-link"
          title={pr.openedBy ? t("issues.prBy", { number: pr.number, name: actors.name(pr.openedBy) }) : undefined}
        >
          <GitHubMark />
          {t("issues.pr", { number: pr.number })}
        </a>
      ))}
      {i.labels.map((l) => (
        <span key={l} className="ac-chip issue-label">
          {l}
        </span>
      ))}
      <GithubLink issue={i} />
    </div>
  );
}

/** The GitHub issue or pull request the task is about: a chip that opens it and its ×, or "GitHub" to paste one. */
function GithubLink({ issue: i }: { issue: Issue }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const action = useIssueAction(org.id);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  const save = (githubUrl: string | null) =>
    action.mutate(
      { type: "update", id: i.id, patch: { githubUrl } },
      {
        onSuccess: () => {
          setText("");
          setOpen(false);
        },
      },
    );
  const submit = () => {
    const url = text.trim();
    if (action.isPending) return;
    if (!url) return setInvalid(false);
    setInvalid(!isGithubLink(url));
    if (isGithubLink(url)) save(url);
  };
  if (i.githubUrl) {
    return (
      <span className="issue-github">
        <a href={webUrl(i.githubUrl)} target="_blank" rel="noopener noreferrer" className="ac-chip issue-github__chip">
          <GitHubMark />
          <span className="ac-chip__text">{githubLinkLabel(i.githubUrl)}</span>
        </a>
        <CloseButton label={t("issues.github.remove")} disabled={action.isPending} onClick={() => save(null)} />
      </span>
    );
  }
  return (
    <Popover
      label={t("issues.github.add")}
      side="bottom"
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setInvalid(false);
      }}
      className="issue-github__pop"
      trigger={
        <Button
          size="sm"
          variant="ghost"
          icon="plus"
          aria-label={t("issues.github.add")}
          title={t("issues.github.add")}
        >
          GitHub
        </Button>
      }
    >
      <Locked when={action.isPending}>
        <Field
          className="issue-github__field"
          label={t("issues.github.label")}
          id={`is-github-${i.id}`}
          error={invalid ? t("issues.github.invalid") : undefined}
        >
          <Input
            type="url"
            inputMode="url"
            spellCheck={false}
            value={text}
            placeholder={t("issues.github.placeholder")}
            onChange={(e) => {
              setText(e.target.value);
              setInvalid(false);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              submit();
            }}
          />
        </Field>
        <span className="issue-github__acts">
          <Button size="sm" variant="primary" loading={action.isPending} onClick={submit}>
            {t("common.save")}
          </Button>
        </span>
      </Locked>
    </Popover>
  );
}
