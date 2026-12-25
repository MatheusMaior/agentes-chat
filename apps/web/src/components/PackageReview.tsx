import type { PackageCard, PackageDetails } from "@agenteschat/client";
import {
  type AgentAs,
  type AgentEdit,
  agentsAs,
  type PackageChoice,
  packageRenames,
  renameMentions,
  routineWhen,
  skillText,
} from "@agenteschat/client/lib/package-choices";
import { Button, Checkbox, Field, GroupHeading, Input, Textarea } from "@agenteschat/ui";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";

const toggled = (out: number[], index: number, on: boolean) => (on ? out.filter((i) => i !== index) : [...out, index]);

/**
 * Everything in a package, a section per kind and a line per item, each with its box: what the sender leaves out
 * stays out of the install (ADR 0301, addendum of 2026-12-17). Each item's whole text opens in place, as it will be
 * written (a renamed agent's @ moved), and each agent is edited where it stands (its name, role and instructions).
 * Taking an agent out takes its routines with it, and its tasks come with no one on them.
 */
export function PackageReview({
  card,
  details,
  choice,
  onChoice,
  taken,
}: {
  card: PackageCard;
  details: PackageDetails;
  choice: PackageChoice;
  onChoice: (choice: PackageChoice) => void;
  taken: Set<string>;
}) {
  const { t, i18n } = useTranslation();
  const as = agentsAs(card.agents, choice, taken);
  const renames = packageRenames(as, choice);
  const written = (text: string) => renameMentions(text, renames);
  const set = (patch: Partial<PackageChoice>) => onChoice({ ...choice, ...patch });
  const out = (handle: string) => choice.skip.includes(handle);
  const coming = details.agents.filter((a) => !out(a.handle));
  const nameOf = (handle: string) => as.get(handle)?.name ?? handle;
  const skillsIn = new Set(details.skills.flatMap((skill, i) => (choice.skills.includes(i) ? [] : [skill.name])));
  const board = details.board;
  return (
    <div className="agent-package__review">
      <Part title={t("agentPackage.agents")} count={details.agents.length}>
        {details.agents.map((agent) => (
          <AgentItem
            key={agent.handle}
            agent={agent}
            as={as.get(agent.handle) ?? agent}
            instructions={written(agent.instructions)}
            skills={agent.skills.filter((name) => skillsIn.has(name))}
            edit={choice.edits[agent.handle] ?? {}}
            off={out(agent.handle)}
            last={coming.length === 1 && coming[0]?.handle === agent.handle}
            onToggle={(on) =>
              set({ skip: on ? choice.skip.filter((h) => h !== agent.handle) : [...choice.skip, agent.handle] })
            }
            onEdit={(edit) => set({ edits: { ...choice.edits, [agent.handle]: edit } })}
          />
        ))}
      </Part>
      {details.skills.length > 0 && (
        <Part title={t("skills.title")} count={details.skills.length}>
          {details.skills.map((skill, i) => (
            <Row
              key={skill.name}
              title={skill.name}
              line={written(skill.description)}
              text={skillText(i18n.language, skill, written(skill.body))}
              on={!choice.skills.includes(i)}
              onToggle={(on) => set({ skills: toggled(choice.skills, i, on) })}
            />
          ))}
        </Part>
      )}
      {details.wiki.length > 0 && (
        <Part title={t("wiki.title")} count={details.wiki.length}>
          {details.wiki.map((page, i) => (
            <Row
              // biome-ignore lint/suspicious/noArrayIndexKey: a package's pages are fixed by its digest, and their titles may repeat
              key={i}
              title={page.title}
              line={page.folder}
              text={written(page.body)}
              on={!choice.pages.includes(i)}
              onToggle={(on) => set({ pages: toggled(choice.pages, i, on) })}
            />
          ))}
        </Part>
      )}
      {board && (
        <Part title={t("issues.board")}>
          <Row
            title={board.name}
            line={board.columns.map((c) => c.name).join(", ")}
            on={!choice.noBoard}
            onToggle={(on) => set({ noBoard: !on })}
          />
        </Part>
      )}
      {board && board.tasks.length > 0 && (
        <Part title={t("issues.title")} count={board.tasks.length}>
          {board.tasks.map((task, i) => (
            <Row
              // biome-ignore lint/suspicious/noArrayIndexKey: a package's tasks are fixed by its digest, and their titles may repeat
              key={i}
              title={written(task.title)}
              line={
                choice.noBoard
                  ? t("agentPackage.withBoard")
                  : `${task.column} · ${
                      task.agent && !out(task.agent) ? `@${as.get(task.agent)?.handle}` : t("agentPackage.nobody")
                    }`
              }
              text={written(task.description)}
              on={!choice.noBoard && !choice.tasks.includes(i)}
              disabled={choice.noBoard}
              onToggle={(on) => set({ tasks: toggled(choice.tasks, i, on) })}
            />
          ))}
        </Part>
      )}
      {details.routines.length > 0 && (
        <Part title={t("routines.title")} count={details.routines.length}>
          {details.routines.map((routine, i) => {
            const away = out(routine.agent);
            return (
              <Row
                // biome-ignore lint/suspicious/noArrayIndexKey: a package's routines are fixed by its digest
                key={i}
                title={routine.name}
                line={
                  away
                    ? t("agentPackage.onlyWith", { name: nameOf(routine.agent) })
                    : `@${as.get(routine.agent)?.handle} · ${routineWhen(t, i18n.language, routine)}`
                }
                text={written(routine.prompt)}
                on={!away && !choice.routines.includes(i)}
                disabled={away}
                onToggle={(on) => set({ routines: toggled(choice.routines, i, on) })}
              />
            );
          })}
        </Part>
      )}
    </div>
  );
}

function Part({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="agent-package__part">
      <GroupHeading title={title} count={count} level={3} />
      <ul className="agent-package__items">{children}</ul>
    </section>
  );
}

/**
 * An item of the package: its box, its name with a quiet line after it, what ends its line (Editar, the arrow that opens
 * its whole text), and under them its text opened in place or what an agent's edit holds.
 */
function Row({
  title,
  line,
  lead,
  on,
  disabled,
  onToggle,
  text,
  end,
  children,
}: {
  title: string;
  line?: ReactNode;
  lead?: ReactNode;
  on: boolean;
  disabled?: boolean;
  onToggle: (on: boolean) => void;
  /** The item's whole text (instructions, a page, what a routine asks), opened under it by the arrow. */
  text?: string;
  end?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <li className="agent-package__item" data-off={!on || undefined}>
      <span className="agent-package__box">
        <Checkbox
          id={id}
          checked={on}
          disabled={disabled}
          onCheckedChange={onToggle}
          aria-label={t("agentPackage.bring", { name: title })}
        />
      </span>
      <div className="agent-package__body">
        <div className="agent-package__head">
          {lead && (
            <span className="agent-package__lead" aria-hidden="true">
              {lead}
            </span>
          )}
          <label htmlFor={id} className="agent-package__text">
            <span className="agent-package__row-title">
              <bdi>{title}</bdi>
            </span>
            {line && <span className="agent-package__row-line"> {line}</span>}
          </label>
          {end}
          {text && !children && (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={open ? "chevronUp" : "chevronDown"}
              className="agent-package__open"
              aria-expanded={open}
              aria-controls={`${id}-text`}
              aria-label={t("agentPackage.showText", { name: title })}
              onClick={() => setOpen(!open)}
            />
          )}
        </div>
        {children ??
          (text && open && (
            <p id={`${id}-text`} className="agent-package__full">
              {text}
            </p>
          ))}
      </div>
    </li>
  );
}

/**
 * One of the package's agents: Editar opens its name, role and instructions as fields where it stands. A field emptied
 * shows what the package says, which is what the agent gets.
 */
function AgentItem({
  agent,
  as,
  instructions: packaged,
  skills,
  edit,
  off,
  last,
  onToggle,
  onEdit,
}: {
  agent: PackageDetails["agents"][number];
  as: AgentAs;
  /** Its instructions as the package wrote them, a renamed agent's @ moved. */
  instructions: string;
  /** The skills it gets: the ones left out aren't among them. */
  skills: string[];
  edit: AgentEdit;
  off: boolean;
  last: boolean;
  onToggle: (on: boolean) => void;
  onEdit: (edit: AgentEdit) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const instructions = edit.instructions?.trim() ? edit.instructions : packaged;
  return (
    <Row
      title={as.name}
      line={
        <>
          {as.role && (
            <>
              <bdi>{as.role}</bdi> ·{" "}
            </>
          )}
          <bdi>@{as.handle}</bdi>
          {skills.length > 0 && <> · {t("agentPackage.skillsOf", { names: skills.join(", ") })}</>}
          {last && <> · {t("agentPackage.lastAgent")}</>}
        </>
      }
      lead={<AgentAvatar agent={agent} name={as.name} size="sm" />}
      on={!off}
      disabled={last}
      onToggle={onToggle}
      text={instructions}
      end={
        !editing &&
        !off && (
          <Button
            size="sm"
            variant="ghost"
            icon="edit"
            className="agent-package__open"
            onClick={() => setEditing(true)}
          >
            {t("agentPackage.edit")}
          </Button>
        )
      }
    >
      {editing && !off ? (
        <div className="agent-package__form">
          <Field label={t("agentPackage.name")} example={`@${as.handle}`}>
            <Input
              value={edit.name ?? agent.name}
              placeholder={agent.name}
              maxLength={80}
              onChange={(e) => onEdit({ ...edit, name: e.target.value })}
            />
          </Field>
          <Field label={t("agentPackage.role")}>
            <Input
              value={edit.role ?? agent.role}
              placeholder={agent.role}
              maxLength={200}
              onChange={(e) => onEdit({ ...edit, role: e.target.value })}
            />
          </Field>
          <Field label={t("agentPackage.instructions")}>
            <Textarea
              autoGrow
              rows={5}
              value={edit.instructions ?? packaged}
              placeholder={packaged}
              maxLength={50_000}
              onChange={(e) => onEdit({ ...edit, instructions: e.target.value })}
            />
          </Field>
          <div>
            <Button size="sm" onClick={() => setEditing(false)}>
              {t("agentPackage.done")}
            </Button>
          </div>
        </div>
      ) : undefined}
    </Row>
  );
}
