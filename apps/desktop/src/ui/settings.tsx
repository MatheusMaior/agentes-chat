import { CountChip, Icon, type IconName, InfoHint } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { createContext, type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";

/** An ⓘ's accessible name ("About Show the agents in the notch") and the plain sentences it holds. */
export type Hint = { name: string; text: ReactNode };

/** The ⓘ for `label`, named after it in the reader's language and holding `text`. */
export const hintFor = (t: TFunction, label: string, text: ReactNode): Hint => ({
  name: t("common.about", { label }),
  text,
});

/** A disclosure's label names what's inside, including how many rows it holds. */
export function SettingsSummary({ icon, label, count }: { icon: IconName; label: string; count: number }) {
  return (
    <span className="dk-sx__summary">
      <Icon name={icon} size={16} tone="muted" />
      <span>{label}</span> <CountChip>{count}</CountChip>
    </span>
  );
}

/** The This Mac dialog's head line, where the open section puts its actions (beside ×). */
export const HeadActions = createContext<HTMLElement | null>(null);

/**
 * The top of a section's page in the This Mac dialog: its state line, when it has one, and its actions, which go up to
 * the dialog's head beside × (`HeadActions`). The dialog's nav already names the section.
 */
export function PageHead({ lead, action }: { lead?: ReactNode; action?: ReactNode }) {
  const head = useContext(HeadActions);
  return (
    <>
      {lead && <p className="dk-pagelead">{lead}</p>}
      {action && head && createPortal(action, head)}
    </>
  );
}

/** The small uppercase title over a card; what the card is for behind an ⓘ after it, never inside the heading. */
export function CardTitle({ children, hint }: { children: ReactNode; hint?: Hint }) {
  if (!hint) return <h3 className="dk-ctitle">{children}</h3>;
  return (
    <div className="dk-ctitle ac-hintline">
      <h3>{children}</h3>
      <InfoHint name={hint.name}>{hint.text}</InfoHint>
    </div>
  );
}

/**
 * One row: optional lead, a title with its ⓘ and one line under it, the control at the end. The line under the
 * title is for a state ("Turn on reach first."); what a setting does goes in the ⓘ. The end is a line of actions
 * (`ac-acts`): a ghost or icon button there reaches out to the same edge as a switch or a button.
 */
export function PrefRow({
  lead,
  title,
  hint,
  chip,
  desc,
  end,
  htmlFor,
  top,
  under,
  nested,
}: {
  lead?: ReactNode;
  /** Omitted: a row of one small line, or of a button alone. */
  title?: ReactNode;
  /** What the setting does, behind an ⓘ right after the title; with `htmlFor`, its id is `<htmlFor>-hint`. */
  hint?: Hint;
  /** On the title's line, after the ⓘ (a tool's state, "Soon"). */
  chip?: ReactNode;
  desc?: ReactNode;
  end?: ReactNode;
  /** The control's id: the title becomes its label. */
  htmlFor?: string;
  top?: boolean;
  /** A full-width line under the row (a warning). */
  under?: ReactNode;
  /** A setting that only applies while the row above is on: its words under that row's, no hairline between. */
  nested?: boolean;
}) {
  const label =
    title == null ? null : htmlFor ? (
      <label htmlFor={htmlFor} className="dk-crow__title">
        {title}
      </label>
    ) : (
      <b className="dk-crow__title">{title}</b>
    );
  return (
    <div className="dk-crow" data-top={top || undefined} data-nested={nested || undefined}>
      {lead != null && lead !== false && lead}
      <span className="dk-crow__text">
        {/* The ⓘ sits outside the label: the label stays the control's name, and a press on the ⓘ never
            reaches the control. */}
        {hint || chip ? (
          <span className="ac-hintline">
            {label}
            {hint && (
              <InfoHint name={hint.name} id={htmlFor && `${htmlFor}-hint`}>
                {hint.text}
              </InfoHint>
            )}
            {chip}
          </span>
        ) : (
          label
        )}
        {desc && <small>{desc}</small>}
      </span>
      {end && <span className="dk-crow__end ac-acts">{end}</span>}
      {under && <div className="dk-crow__under">{under}</div>}
    </div>
  );
}
