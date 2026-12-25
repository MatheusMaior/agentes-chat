import type { Actor, Issue, IssueColumn, IssuePriority } from "@agenteschat/client";
import { useIssueAction, useIssueProjects, useMaxFileBytes, useStartAgentOnTask } from "@agenteschat/client";
import { approvalsLevelOf, asksLine } from "@agenteschat/client/lib/approvals-level";
import { errorText } from "@agenteschat/client/lib/errors";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { formatBytes } from "@agenteschat/client/lib/files";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { NO_PROJECT, pickableProjects } from "@agenteschat/client/lib/issue-projects";
import { type AudienceChoice, EVERYONE } from "@agenteschat/client/lib/who-sees";
import {
  Button,
  CloseButton,
  ColorDot,
  ComposerFiles,
  cx,
  DatePicker,
  DetailsSection,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  LimitLine,
  Locked,
  limitShown,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  modKey,
  overLimit,
  pastedFiles,
  Spinner,
  Switch,
  useAutoGrow,
} from "@agenteschat/ui";
import { type ClipboardEvent, type KeyboardEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { PendingTile } from "@/components/IssueFiles";
import { useOrg } from "@/components/org-context";
import { WhoSeesButton, WhoSeesDialog } from "@/components/WhoSees";
import { useComposerFiles } from "@/hooks/useComposerFiles";
import { useEdited } from "@/hooks/useEdited";
import { useFileDrop } from "@/hooks/useFileDrop";
import { usePersonalView } from "@/hooks/usePersonalView";
import { useTextLimit } from "@/hooks/useTextLimit";
import { columnIdOf, columnsOf, PRIORITIES, splitCriteria, useColumnTitle } from "@/lib/issues";
import { useToast } from "@/lib/toast";
import { AssigneesField } from "./IssueAssignees";
import { ProjectDialog } from "./IssueProjects";

/** Description + criteria back into the quick box's text ("-" lines are criteria there). */
const joinCriteria = (description: string, criteria: string[]) =>
  [description.trim(), criteria.map((c) => `- ${c}`).join("\n")].filter(Boolean).join("\n\n");

/**
 * "Nova tarefa". Quick by default: one box (title, text, files) with the project, who, priority, due date and column as
 * small buttons; "Abrir o formulário completo" grows it into the task's own layout (the same buttons under the title,
 * description, criteria as a list, the attachments grid), keeping what was typed. A print pastes (⌘V) anywhere in
 * it, files drop anywhere on it; they go to the Drive at once and are linked to the task when it's created.
 */
export function NewIssueDialog({
  open,
  columnId,
  projectId = null,
  columns,
  onClose,
}: {
  open: boolean;
  /** The project whose board it was asked from: the task starts in it. */
  projectId?: string | null;
  /** The column of A fazer it was asked from (the "+" in its head); else the first. */
  columnId: string | null;
  columns: IssueColumn[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const maxFileBytes = useMaxFileBytes();
  const toast = useToast();
  const columnTitle = useColumnTitle();
  const todoColumns = columnsOf(columns, "todo");
  const [column, setColumn] = useState<string | null>(null);
  const [openedWith, setOpenedWith] = useState<string | null | undefined>(undefined);
  const [project, setProject] = useState<string | null>(null);
  const [newProject, setNewProject] = useState(false);
  if (open && openedWith !== columnId) {
    setOpenedWith(columnId);
    setColumn(columnId);
    setProject(projectId);
  }
  if (!open && openedWith !== undefined) setOpenedWith(undefined);
  const chosenColumn = todoColumns.find((c) => c.id === column) ?? todoColumns[0];
  const projects = pickableProjects(useIssueProjects(org.id).data?.projects ?? []);
  const chosenProject = projects.find((p) => p.id === project) ?? null;
  const actors = useActors();
  const action = useIssueAction(org.id);
  const start = useStartAgentOnTask(org.id);
  const [wide, setWide] = useState(false);
  const [title, setTitle] = useState("");
  // The quick box's text; the full form keeps the description and the criteria apart.
  const [text, setText] = useState("");
  const [description, setDescription] = useState("");
  const [criteria, setCriteria] = useState<string[]>([]);
  const [draftCriterion, setDraftCriterion] = useState("");
  const [assignees, setAssignees] = useState<Actor[]>([]);
  const [priority, setPriority] = useState<IssuePriority>("normal");
  const [due, setDue] = useState<string | null>(null);
  const [another, setAnother] = useState(false);
  const [audience, setAudience] = useState<AudienceChoice>(EVERYONE);
  // Alone in a personal workspace there is nobody else to see it: "Who sees it" leaves the form while it says
  // everyone, the default (ADR 0159). Anything else always shows.
  const { solo } = usePersonalView();
  const whoSeesShown = !solo || audience.mode !== "everyone";
  const [choosing, setChoosing] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLInputElement>(null);
  // The org's Drive: the task has no channel yet.
  const files = useComposerFiles(null, () => textRef.current?.focus());
  const drop = useFileDrop(files.onFiles, open);
  // The first agent picked starts on the task once it exists; the others it is given to only have it.
  const starter = assignees.find((a) => a.type === "agent");
  const agent = starter ? actors.dir.agentById.get(starter.id) : undefined;
  const quickCriteria = wide ? [] : splitCriteria(text).criteria;
  // The text box as tall as its text, also where the engine can't size it from CSS (`field-sizing`, which the Mac
  // app's WebKit lacks); measured again when the form swaps the quick box for the full one (another textarea).
  useAutoGrow(textRef, wide ? `w${description}` : `q${text}`, open);
  const mod = modKey();

  const expand = () => {
    const split = splitCriteria(text);
    setDescription(split.description);
    setCriteria(split.criteria);
    setWide(true);
  };
  const collapse = () => {
    setText(joinCriteria(description, [...criteria, draftCriterion.trim()].filter(Boolean)));
    setDraftCriterion("");
    setWide(false);
  };
  const reset = (keepChoices: boolean) => {
    setTitle("");
    setText("");
    setDescription("");
    setCriteria([]);
    setDraftCriterion("");
    setDue(null);
    files.clear();
    if (!keepChoices) {
      setAssignees([]);
      setPriority("normal");
      setAudience(EVERYONE);
      setWide(false);
    }
  };
  const close = () => {
    reset(false);
    setAnother(false);
    onClose();
  };
  const limit = useTextLimit(FIELD_LIMITS.issueDescription);
  const shown = wide ? description : text;
  const tooLong = overLimit(shown, limit);
  const ready = title.trim() !== "" && !tooLong && !files.uploading && !action.isPending;
  const unsaved = useEdited(open, [title, text, description, criteria, draftCriterion, due, files.items.length]);
  /** "Pedir" right after creating: when it can't start, the toast says why, with Pedir de novo. */
  const startAgent = (issue: Issue, picked: { id: string; name: string }, again = false) => {
    const g = agentGrammar(picked.name);
    start.mutateAsync({ issueId: issue.id, agentId: picked.id, assignees: issue.assignees }).then(
      () => again && toast.show(t("issues.asked", g)),
      (error: unknown) =>
        toast.show(
          t("issues.form.notStarted", { number: issue.number, ...g }),
          "error",
          { label: t("issues.form.askAgain"), run: () => startAgent(issue, picked, true) },
          errorText(t, error, i18n.language),
        ),
    );
  };
  const submit = () => {
    if (!ready) return;
    const body = wide
      ? { description: description.trim(), criteria: [...criteria, draftCriterion.trim()].filter(Boolean) }
      : splitCriteria(text);
    action.mutate(
      {
        type: "create",
        input: {
          title: title.trim(),
          description: body.description,
          criteria: body.criteria,
          assignees: assignees.filter((a) => a !== starter),
          priority,
          dueDate: due,
          ...(chosenProject ? { projectId: chosenProject.id } : {}),
          audience,
          ...(files.attached.length ? { attachmentIds: files.attached.map((f) => f.id) } : {}),
        },
      },
      {
        onSuccess: (created) => {
          const issue = created as Issue;
          // New tasks land in the first column of A fazer; another one was chosen.
          if (chosenColumn && chosenColumn.id !== columnIdOf(issue, columns) && !starter)
            action.mutate({ type: "update", id: issue.id, patch: { columnId: chosenColumn.id } });
          toast.show(t("issues.form.created", { number: issue.number }));
          // An agent picked here starts right away ("Pedir"): assigned, its run linked, in progress.
          if (starter) startAgent(issue, { id: starter.id, name: agent?.name ?? "" });
          if (another) {
            reset(true);
            // After the form unlocks: a disabled field takes no focus.
            requestAnimationFrame(() => titleRef.current?.focus());
          } else close();
        },
      },
    );
  };
  // A print pasted anywhere in the form (title, text, criteria) becomes an attachment.
  const onPaste = (e: ClipboardEvent) => {
    const pasted = pastedFiles(e.clipboardData);
    if (pasted.length === 0) return;
    e.preventDefault();
    files.onFiles(pasted);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  };
  const pick = () => picker.current?.click();
  const agentNote = agent && (
    <p className="issue-agent-note ac-iconline">
      <Icon name="shield" size={14} />
      <span>
        {t("common.joinSentences", {
          a: t(
            files.items.length > 0 || wide ? "issues.form.agentStartsAll" : "issues.form.agentStarts",
            agentGrammar(agent.name),
          ),
          b: asksLine(t, t("issues.form.asks"), approvalsLevelOf(agent), agent),
        })}
      </span>
    </p>
  );
  const priorityLabel = (p: IssuePriority) => t(`issues.priority.${p}`);
  // The project, who, priority, who sees it, the due date and the column: one strip in both forms, under the title in
  // the full one.
  const props = (
    <div className="ac-props issue-new__props">
      <Menu
        label={t("issues.projects.label")}
        trigger={
          <Button
            size="sm"
            icon={chosenProject ? undefined : "layers"}
            aria-label={
              chosenProject ? `${t("issues.projects.label")}: ${chosenProject.name}` : t("issues.projects.label")
            }
          >
            {chosenProject && <ColorDot color={chosenProject.color} />}
            {chosenProject ? chosenProject.name : t("issues.projects.label")}
          </Button>
        }
      >
        {[...projects, null].map((p) => (
          <MenuCheckboxItem
            key={p?.id ?? NO_PROJECT}
            closes
            checked={(p?.id ?? null) === (chosenProject?.id ?? null)}
            onCheckedChange={() => setProject(p?.id ?? null)}
            leading={<ColorDot color={p?.color} />}
          >
            {p?.name ?? t("issues.projects.none")}
          </MenuCheckboxItem>
        ))}
        <MenuSeparator />
        <MenuItem icon="plus" onSelect={() => setNewProject(true)}>
          {t("issues.projects.new")}
        </MenuItem>
      </Menu>
      <AssigneesField value={assignees} onChange={setAssignees} />
      <Menu
        label={t("issues.form.priority")}
        trigger={
          <Button size="sm" icon="flag" aria-label={`${t("issues.form.priority")}: ${priorityLabel(priority)}`}>
            {priorityLabel(priority)}
          </Button>
        }
      >
        {PRIORITIES.map((p) => (
          <MenuItem key={p} icon="flag" onSelect={() => setPriority(p)}>
            {priorityLabel(p)}
          </MenuItem>
        ))}
      </Menu>
      {whoSeesShown && <WhoSeesButton value={audience} onClick={() => setChoosing(true)} />}
      <DueDate value={due} onChange={setDue} />
      {todoColumns.length > 1 && chosenColumn && (
        <Menu
          label={t("issues.column")}
          trigger={
            <Button size="sm" icon="stageTodo" aria-label={`${t("issues.column")}: ${columnTitle(chosenColumn)}`}>
              {columnTitle(chosenColumn)}
            </Button>
          }
        >
          {todoColumns.map((c) => (
            <MenuItem key={c.id} icon="stageTodo" onSelect={() => setColumn(c.id)}>
              {columnTitle(c)}
            </MenuItem>
          ))}
        </Menu>
      )}
    </div>
  );
  const createButton = (
    <Button type="submit" variant="primary" kbd={[mod, "↵"]} disabled={!ready} loading={action.isPending}>
      {t("issues.form.create")}
    </Button>
  );
  const fileInput = (
    <input
      ref={picker}
      type="file"
      multiple
      hidden
      tabIndex={-1}
      aria-label={t("channel.attach")}
      onChange={(e) => {
        const list = Array.from(e.target.files ?? []);
        e.target.value = "";
        if (list.length > 0) files.onFiles(list);
      }}
    />
  );
  const dropLayer = drop.over && (
    <div className="issue-new__drop" aria-hidden="true">
      <span className="issue-new__drop-in">
        <Icon name="upload" />
        <b>{t("issues.form.drop")}</b>
        <span>{t("issues.form.dropText", { max: formatBytes(i18n.language, maxFileBytes) })}</span>
      </span>
    </div>
  );
  const pasteHint = t("issues.form.pasteHint", { keys: mod === "⌘" ? "⌘V" : "Ctrl+V" });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
      }}
      title={t("issues.new")}
      subtitle={wide && chosenColumn ? t("issues.newIn", { column: columnTitle(chosenColumn) }) : undefined}
      closeLabel={t("common.close")}
      unsaved={unsaved}
      size={wide ? "lg" : "md"}
      className={cx("issue-new", wide && "issue-new--wide")}
      actions={
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={wide ? "shrink" : "expand"}
          aria-label={t(wide ? "issues.form.collapse" : "issues.form.expand")}
          title={t(wide ? "issues.form.collapse" : "issues.form.expand")}
          onClick={wide ? collapse : expand}
        />
      }
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        {...drop.props}
      >
        {dropLayer}
        {fileInput}
        <Locked when={action.isPending}>
          {wide ? (
            <DialogBody className="issue-new__wide">
              <div className="issue-new__main">
                <input
                  ref={titleRef}
                  className="issue-new__title issue-new__title--lg"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("issues.form.titleShort")}
                  aria-label={t("issues.form.title")}
                  autoFocus
                />
                {props}
                {agentNote}
                <DetailsSection title={t("issues.description")}>
                  <div className="issue-new__editor">
                    <textarea
                      ref={textRef}
                      className="issue-new__text"
                      rows={4}
                      value={description}
                      aria-invalid={tooLong || undefined}
                      aria-describedby={limitShown(description, limit) ? "ni-text-limit" : undefined}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder={t("issues.form.descriptionPlaceholder")}
                      aria-label={t("issues.description")}
                    />
                    <LimitLine id="ni-text-limit" value={description} limit={limit} />
                    {files.items.some((f) => f.preview) && (
                      <div className="issue-new__images">
                        {files.items
                          .filter((f) => f.preview)
                          .map((f) => (
                            <span key={f.key} className="issue-new__image" data-status={f.status}>
                              <img src={f.preview} alt={f.name} />
                              {f.status === "uploading" && <Spinner size={24} className="issue-new__image-state" />}
                              <span className="issue-new__image-name small">{f.name}</span>
                            </span>
                          ))}
                      </div>
                    )}
                  </div>
                  <p className="issue-new__hint small muted">
                    <Icon name="image" size={14} />
                    {pasteHint}
                  </p>
                </DetailsSection>
                <DetailsSection title={t("issues.criteria")} count={criteria.length || undefined}>
                  <ul className="issue-new__criteria">
                    {criteria.map((c, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the list is edited in place, by position
                      <li key={i} className="issue-new__criterion">
                        <span className="issue-new__box" aria-hidden="true" />
                        <input
                          value={c}
                          onChange={(e) => setCriteria((all) => all.map((x, j) => (j === i ? e.target.value : x)))}
                          // Enter goes to the new-criterion line; only ⌘↵ or the button creates the task.
                          onKeyDown={(e) => {
                            if (e.key !== "Enter" || e.metaKey || e.ctrlKey) return;
                            e.preventDefault();
                            addRef.current?.focus();
                          }}
                          aria-label={t("issues.criteria")}
                        />
                        <CloseButton
                          label={t("issues.form.removeCriterion")}
                          onClick={() => setCriteria((all) => all.filter((_, j) => j !== i))}
                        />
                      </li>
                    ))}
                    <li className="issue-new__criterion issue-new__criterion--add">
                      <Icon name="plus" size={16} />
                      <input
                        value={draftCriterion}
                        onChange={(e) => setDraftCriterion(e.target.value)}
                        ref={addRef}
                        onKeyDown={(e) => {
                          if (e.key !== "Enter" || e.metaKey || e.ctrlKey) return;
                          e.preventDefault();
                          if (!draftCriterion.trim()) return;
                          setCriteria((all) => [...all, draftCriterion.trim()]);
                          setDraftCriterion("");
                        }}
                        placeholder={t("issues.form.addCriterion")}
                        aria-label={t("issues.form.addCriterion")}
                      />
                    </li>
                  </ul>
                </DetailsSection>
                <DetailsSection title={t("issues.files.title")} count={files.items.length || undefined}>
                  <div className="issue-files__grid">
                    {files.items.map((f) => (
                      <PendingTile key={f.key} file={f} onRemove={() => files.remove(f.key)} />
                    ))}
                    <button type="button" className="issue-files__add" onClick={pick}>
                      <Icon name="upload" />
                      <b>{t("issues.files.add")}</b>
                      <span>{t("issues.files.addHint")}</span>
                    </button>
                  </div>
                </DetailsSection>
              </div>
            </DialogBody>
          ) : (
            <DialogBody className="issue-new__quick">
              <input
                ref={titleRef}
                className="issue-new__title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("issues.form.titleShort")}
                aria-label={t("issues.form.title")}
                autoFocus
              />
              <textarea
                ref={textRef}
                className="issue-new__text"
                rows={5}
                value={text}
                aria-invalid={tooLong || undefined}
                aria-describedby={limitShown(text, limit) ? "ni-text-limit" : undefined}
                onChange={(e) => setText(e.target.value)}
                placeholder={t("issues.form.quickPlaceholder")}
                aria-label={t("issues.form.description")}
              />
              <LimitLine id="ni-text-limit" value={text} limit={limit} />
              {files.attachments && <ComposerFiles>{files.attachments}</ComposerFiles>}
              {quickCriteria.length > 0 && (
                <p className="issue-new__hint small muted" aria-live="polite">
                  <Icon name="checks" size={14} />
                  {t("issues.form.criteriaFound", { count: quickCriteria.length })}
                </p>
              )}
              {props}
              {agentNote}
            </DialogBody>
          )}
        </Locked>
        <DialogFooter className="issue-new__foot">
          {wide ? (
            <span className="issue-new__grow small muted">{t("issues.form.createHint", { keys: `${mod}↵` })}</span>
          ) : (
            <span className="issue-new__again">
              <Locked when={action.isPending}>
                <Switch id="ni-again" checked={another} onCheckedChange={setAnother} />
              </Locked>
              <label htmlFor="ni-again">{t("issues.form.another")}</label>
            </span>
          )}
          {!wide && <span className="issue-new__grow" />}
          {wide ? (
            <Button type="button" onClick={close}>
              {t("issues.form.cancel")}
            </Button>
          ) : (
            <Locked when={action.isPending}>
              <Button
                type="button"
                variant="ghost"
                iconOnly
                icon="attach"
                aria-label={t("channel.attach")}
                onClick={pick}
              />
            </Locked>
          )}
          {createButton}
        </DialogFooter>
      </form>
      {newProject && <ProjectDialog onClose={() => setNewProject(false)} onDone={(p) => setProject(p.id)} />}
      {choosing && (
        <WhoSeesDialog
          title={t("whoSees.taskTitle")}
          value={audience}
          onClose={() => setChoosing(false)}
          onSave={(next) => {
            setAudience(next);
            setChoosing(false);
          }}
        />
      )}
    </Dialog>
  );
}

/** The due date as the app picks dates everywhere (34px, like the small buttons beside it). */
function DueDate({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <DatePicker
      size="sm"
      value={value}
      onChange={onChange}
      onClear={() => onChange(null)}
      placeholder={t("issues.due")}
      aria-label={t("issues.due")}
      locale={i18n.language}
      labels={{
        previousMonth: t("common.previousMonth"),
        nextMonth: t("common.nextMonth"),
        choose: t("common.chooseDate"),
        clear: t("issues.removeDue"),
      }}
    />
  );
}
