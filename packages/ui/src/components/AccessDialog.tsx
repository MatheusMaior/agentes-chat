import type { ReactNode } from "react";
import { Button } from "./Button";
import { CloseButton } from "./CloseButton";
import { Dialog, DialogBody, DialogFooter } from "./Dialog";
import { Locked } from "./Field";
import { SearchSelect } from "./SearchSelect";
import { Select, type SelectOption } from "./Select";

export interface AccessLevel<L extends string = string> {
  value: L;
  label: string;
}

/** Someone who can get access: a person, a role, an agent. */
export interface AccessSubject {
  id: string;
  name: string;
  /** The line under the name ("Cargo · 4 pessoas", an email). */
  detail?: string;
  /** Their face or mark. */
  lead: ReactNode;
  /** The heading they go under when adding ("Pessoas", "Agentes"). */
  group?: string;
}

/** A row that is always there and can't be taken out ("Todos do workspace"). */
export interface AccessBase<L extends string = string> extends AccessSubject {
  level: L;
  levels: AccessLevel<L>[];
  onChange: (level: L) => void;
}

export interface AccessDialogLabels {
  /** The search that adds someone: its accessible name and the words shown before anyone is picked. */
  add: string;
  /** Accessible name of the list of who can be added. */
  addList: string;
  addSearch: string;
  /** Accessible name of the button that takes someone out ("Remover Ana"). */
  removeOf: (name: string) => string;
  /** Accessible name of a row's level ("O que Ana pode fazer"). */
  levelOf: (name: string) => string;
  close: string;
  cancel: string;
  save: string;
}

export interface AccessDialogProps<L extends string = string> {
  title: string;
  description?: string;
  /** A line above the list: what limits this one ("Dentro de Financeiro…"). */
  note?: ReactNode;
  base: AccessBase<L>[];
  /** Everyone who may be on the list. */
  subjects: AccessSubject[];
  /** A subject's level; undefined = not on the list. */
  levelOf: (subject: AccessSubject) => L | undefined;
  /** The levels a subject may get; none = they can't be added, and aren't shown. */
  levelsFor: (subject: AccessSubject) => AccessLevel<L>[];
  /** A subject's new level; null = taken out. */
  onLevelChange: (subject: AccessSubject, level: L | null) => void;
  labels: AccessDialogLabels;
  /** Before the buttons: another way to go ("Definir para a pasta…"). */
  footerStart?: ReactNode;
  /** Other ways to share with their own controls, just below the list. */
  afterList?: ReactNode;
  /** Who may only look: the list as it is, no way to add or change anyone, and Fechar alone. */
  readOnly?: boolean;
  saving?: boolean;
  onSave: () => void;
  onClose: () => void;
}

function AccessRow({
  subject,
  value,
  options,
  label,
  onChange,
  onRemove,
  removeLabel,
  readOnly,
  slot,
}: {
  subject: AccessSubject;
  value: string;
  options: SelectOption[];
  label: string;
  onChange: (value: string) => void;
  onRemove?: () => void;
  removeLabel?: string;
  /** Only to look at: the level as words, with no select and no slot to take anyone out. */
  readOnly?: boolean;
  /** Some row can be taken out: every row keeps the × 's place, so the levels line up. */
  slot?: boolean;
}) {
  return (
    <div className="ac-access__row ac-mediarow ac-mediarow--row">
      <span className="ac-mediarow__face">{subject.lead}</span>
      <span className="ac-mediarow__head">
        <b className="ac-access__name">{subject.name}</b>
        {subject.detail && <span className="ac-mediarow__meta">{subject.detail}</span>}
      </span>
      {readOnly ? (
        <span className="ac-mediarow__end ac-access__level">{options.find((o) => o.value === value)?.label}</span>
      ) : (
        <span className="ac-mediarow__end">
          <Select
            size="sm"
            aria-label={label}
            value={value}
            onValueChange={onChange}
            options={options}
            disabled={options.length < 2}
          />
          {onRemove ? (
            <CloseButton label={removeLabel} onClick={onRemove} />
          ) : (
            slot && <span className="ac-access__slot" />
          )}
        </span>
      )}
    </div>
  );
}

/**
 * Who has access to something, as one list: a level for the rows that are always there ("everyone") and one for each
 * person, role or agent added. It knows nothing of what it guards: the caller says who may be added, at which levels,
 * and saves what comes out.
 */
export function AccessDialog<L extends string = string>({
  title,
  description,
  note,
  base,
  subjects,
  levelOf,
  levelsFor,
  onLevelChange,
  labels,
  footerStart,
  afterList,
  readOnly,
  saving,
  onSave,
  onClose,
}: AccessDialogProps<L>) {
  const open = subjects.filter((s) => levelsFor(s).length > 0);
  const listed = open.filter((s) => levelOf(s) !== undefined);
  const addable = open.filter((s) => levelOf(s) === undefined);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !saving && onClose()}
      title={title}
      description={description}
      closeLabel={labels.close}
      closeDisabled={saving}
    >
      <Locked when={Boolean(saving)}>
        <DialogBody className="ac-access">
          {note && <p className="ac-access__note">{note}</p>}
          {!readOnly && (
            <SearchSelect
              value={undefined}
              placeholder={labels.add}
              aria-label={labels.add}
              labels={{
                search: labels.addSearch,
                searchPlaceholder: labels.addSearch,
                list: labels.addList,
              }}
              options={() =>
                addable.map((s) => ({
                  value: s.id,
                  label: s.name,
                  description: s.detail,
                  leading: s.lead,
                  group: s.group,
                }))
              }
              onValueChange={(id) => {
                const subject = addable.find((s) => s.id === id);
                const level = subject && levelsFor(subject).at(-1);
                if (subject && level) onLevelChange(subject, level.value);
              }}
            />
          )}
          <div className="ac-access__list">
            {base.map((b) => (
              <AccessRow
                key={b.id}
                subject={b}
                value={b.level}
                options={b.levels}
                label={labels.levelOf(b.name)}
                onChange={(v) => b.onChange(v as L)}
                readOnly={readOnly}
                slot={listed.length > 0}
              />
            ))}
            {listed.map((s) => (
              <AccessRow
                key={s.id}
                subject={s}
                value={levelOf(s) as string}
                options={levelsFor(s)}
                label={labels.levelOf(s.name)}
                onChange={(v) => onLevelChange(s, v as L)}
                onRemove={() => onLevelChange(s, null)}
                removeLabel={labels.removeOf(s.name)}
                readOnly={readOnly}
              />
            ))}
          </div>
          {afterList}
        </DialogBody>
      </Locked>
      {/* Another way to go is the footer's note: Cancelar and Salvar stay one group, never split by it. */}
      <DialogFooter note={footerStart || undefined}>
        {readOnly ? (
          <Button variant="primary" onClick={onClose}>
            {labels.close}
          </Button>
        ) : (
          <>
            <Button disabled={saving} onClick={onClose}>
              {labels.cancel}
            </Button>
            <Button variant="primary" loading={saving} disabled={saving} onClick={onSave}>
              {labels.save}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
