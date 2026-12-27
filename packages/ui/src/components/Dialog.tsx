import { Dialog as RDialog } from "radix-ui";
import {
  Children,
  type CSSProperties,
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { cx } from "../cx";
import { focusHeld, lastTabbable } from "../device";
import { useCentreCurrent } from "../hooks/useCentreCurrent";
import { useScrollEdges } from "../hooks/useScrollEdges";
import { BusyRow, BusyRowContext, Button } from "./Button";
import { CloseButton } from "./CloseButton";
import { useKitWords } from "./KitWords";
import { ScrollArea, type ScrollAreaProps } from "./ScrollArea";
import { SearchField } from "./Toolbar";

/** What a form inside a dialog says of its unsaved writing (`useUnsavedInDialog`), by the form. */
export const UnsavedContext = createContext<((form: object, unsaved: boolean) => void) | null>(null);

/**
 * The forms inside a dialog that hold unsaved writing (`useUnsavedInDialog`): read when a press outside or Esc comes,
 * so a keystroke redraws nothing.
 */
export function useUnsavedForms() {
  const forms = useRef(new Set<object>());
  const report = useCallback((form: object, unsaved: boolean) => {
    if (unsaved) forms.current.add(form);
    else forms.current.delete(form);
  }, []);
  return { report, held: () => forms.current.size > 0 };
}

/**
 * A form inside a `Dialog` or `DetailsDialog` (a step of a flow, an editor in the details) holds unsaved writing: the
 * dialog stays open on a press outside or Esc, as with its own `unsaved`.
 */
export function useUnsavedInDialog(unsaved: boolean) {
  const report = useContext(UnsavedContext);
  const [form] = useState(() => ({}));
  useEffect(() => {
    report?.(form, unsaved);
    return () => report?.(form, false);
  }, [report, form, unsaved]);
}

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** Optional sentence under the title (also the accessible description). */
  description?: ReactNode;
  /**
   * At the end of the description's line but outside it (an ⓘ): the dialog stays described by the sentence alone,
   * without the ⓘ's name.
   */
  descriptionAside?: ReactNode;
  /** Accessible name of the close button; "Close" in the person's language by default (`KitWords`). */
  closeLabel?: string;
  /**
   * False: no × in the head, and its actions end on the head's edge (a dialog with nothing under it to go back to).
   * Esc and a press outside still call `onOpenChange`, which decides.
   */
  closable?: boolean;
  /** The × in its place but off, while a save is on its way: closing then would look like undoing it. */
  closeDisabled?: boolean;
  /**
   * One width per kind: `sm` 440 (a confirm, a short form), `md` 600 (a form or a list, the default), `lg` 960 (an
   * editor, a dialog with `DialogSections`), `xl` 1200 (a store of many things beside its sections, the app store),
   * `full` the window less a margin.
   */
  size?: DialogSize;
  children: ReactNode;
  className?: string;
  /** A class for the scrim behind it, for a dialog whose backdrop is its own (the welcome tour's sky). */
  scrimClassName?: string;
  /**
   * Low behind the dialog, on the page's own ground in place of the dark scrim (a `CalmHorizon`): for a dialog that is a
   * place of its own, a computer's settings.
   */
  backdrop?: ReactNode;
  /** Esc pressed: call `preventDefault()` to keep the dialog open (e.g. close an inner pane first). */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** As a press outside comes: `true` keeps the dialog open with nothing asked. */
  ignoreOutside?: () => boolean;
  /** Before the title (an avatar). */
  leading?: ReactNode;
  /** A live line under the title (`aria-live`): what the dialog shows now. */
  subtitle?: ReactNode;
  /** With `DialogSections`, keep the dialog's name above the navigation and the current page's heading above its content. */
  sectionTitle?: string;
  /** The head's own actions, before the close button. */
  actions?: ReactNode;
  /** Art over the head, edge to edge (a service's brand in the connectors store); the close sits on it. */
  cover?: ReactNode;
  /**
   * The field the dialog starts on. Unlike `autoFocus`, it holds when the dialog opens over another one: React gives
   * an autoFocus field the focus before this dialog's trap is up, and the trap of the dialog under it takes it back.
   */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * The content is a screen of its own with its own way out (a flow's ×): no head, the title and the description for
   * screen readers only, `closeLabel` unused.
   */
  bare?: boolean;
  /**
   * It holds what the person wrote and hasn't saved: a press outside or Esc asks "Discard changes?" in the dialog
   * instead of closing it, and its own buttons and × close it as ever.
   */
  unsaved?: boolean;
}

export type DialogSize = "sm" | "md" | "lg" | "xl" | "full";

export interface DialogShellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The content box's own class (`ac-dialog`, `ac-details`) and its modifiers. */
  className: string;
  style?: CSSProperties;
  scrimClassName?: string;
  /** Low behind the dialog, on the page's own ground (`Dialog`'s `backdrop`). */
  backdrop?: ReactNode;
  unsaved: boolean;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** Before a press outside is taken as one: `true` keeps the dialog open with nothing asked (a double click's half). */
  ignoreOutside?: () => boolean;
  /** The field it starts on; without it, the dialog itself (`Dialog`'s `initialFocus`). */
  initialFocus?: RefObject<HTMLElement | null>;
  describedBy?: boolean;
  scrimProps?: { onDoubleClick?: () => void };
  contentProps?: Omit<HTMLAttributes<HTMLDivElement>, "className" | "style" | "onKeyDown">;
  children: ReactNode;
}

/**
 * The one dialog frame under `Dialog` and `DetailsDialog`: the scrim, focus given back to what opened it, a press on a
 * toast that isn't a press outside, and dismissal. A press outside or Esc closes a clean dialog; on one holding unsaved
 * writing (its `unsaved`, or a form's `useUnsavedInDialog`) it asks once, in the dialog, "Discard changes?".
 */
export function DialogShell({
  open,
  onOpenChange,
  className,
  style,
  scrimClassName,
  backdrop,
  unsaved,
  onEscapeKeyDown,
  ignoreOutside,
  initialFocus,
  describedBy = true,
  scrimProps,
  contentProps,
  children,
}: DialogShellProps) {
  // Controlled dialogs have no Radix Trigger to return focus to, so remember
  // what had focus when it opened and give focus back on close.
  const wasOpen = useRef(false);
  const returnTo = useRef<HTMLElement | null>(null);
  if (open && !wasOpen.current && typeof document !== "undefined") {
    returnTo.current = document.activeElement as HTMLElement | null;
  }
  wasOpen.current = open;
  // Toasts and the shell's right-click menu float over the dialog from outside its React tree: pressing one isn't
  // pressing outside it, which would close it. Read as the press starts, since a toast's own button can remove the
  // toast before Radix looks, at the click.
  const onFloating = useRef(false);
  useEffect(() => {
    if (!open) return;
    const pressed = (e: PointerEvent) => {
      onFloating.current = e.target instanceof Element && e.target.closest(".ac-toasts, .ac-menu--at") !== null;
    };
    document.addEventListener("pointerdown", pressed, true);
    return () => document.removeEventListener("pointerdown", pressed, true);
  }, [open]);
  const forms = useUnsavedForms();
  const keep = () => unsaved || forms.held();
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!open || !unsaved) setAsking(false);
  }, [open, unsaved]);
  const words = useKitWords();
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay
          className={cx("ac-dialog__scrim", backdrop != null && "ac-dialog__scrim--ground", scrimClassName)}
          {...scrimProps}
        >
          {backdrop != null && (
            <div className="ac-dialog__backdrop" aria-hidden="true">
              {backdrop}
            </div>
          )}
        </RDialog.Overlay>
        <RDialog.Content
          className={className}
          style={style}
          onEscapeKeyDown={(e) => {
            onEscapeKeyDown?.(e);
            if (e.defaultPrevented) return;
            if (!keep()) setAsking(false);
            else {
              // Asked already, Esc is the way back to the writing.
              e.preventDefault();
              setAsking(!asking);
            }
          }}
          // Focus starts on `initialFocus` or the dialog itself (the event's target), never on its first control (its
          // ×, an item's own page): opened from a link or by itself, a ring would sit there with nothing pressed. Tab
          // reaches it first; a field that takes the focus on its own (autoFocus) keeps it, since Radix asks only when
          // nothing inside has it.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (initialFocus?.current ?? (e.target as HTMLElement)).focus();
          }}
          // From there, Shift+Tab goes round to the last control, as Tab from the last goes to the first (Radix wraps
          // only from its first and last controls).
          onKeyDown={(e) => {
            if (e.key !== "Tab" || !e.shiftKey || e.target !== e.currentTarget) return;
            const last = lastTabbable(e.currentTarget);
            if (!last) return;
            e.preventDefault();
            last.focus();
          }}
          onPointerDownOutside={(e) => {
            if (onFloating.current || ignoreOutside?.()) e.preventDefault();
            else if (keep()) {
              e.preventDefault();
              setAsking(true);
            }
          }}
          // React passes a portal's events up the component tree: a form sent in a dialog opened from another
          // dialog's form would send that form too.
          onSubmit={(e) => e.stopPropagation()}
          onCloseAutoFocus={(e) => {
            const target = returnTo.current;
            if (focusHeld()) e.preventDefault();
            else if (target?.isConnected) {
              e.preventDefault();
              target.focus();
            }
          }}
          // Without a description, tell Radix there is none (it warns otherwise).
          {...(describedBy ? {} : { "aria-describedby": undefined })}
          {...contentProps}
        >
          <BusyRowContext.Provider value={null}>
            <UnsavedContext.Provider value={forms.report}>{children}</UnsavedContext.Provider>
          </BusyRowContext.Provider>
          {asking && (
            <div className="ac-discard" role="alert">
              <span className="ac-discard__words">{words.discardChanges}</span>
              <span className="ac-discard__acts">
                <Button autoFocus onClick={() => setAsking(false)}>
                  {words.keepEditing}
                </Button>
                <Button
                  variant="danger"
                  onClick={() => {
                    setAsking(false);
                    onOpenChange(false);
                  }}
                >
                  {words.discard}
                </Button>
              </span>
            </div>
          )}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/**
 * Modal dialog (Radix Dialog: focus trap, Esc, focus returns to the trigger, portal, `aria-modal`) on `DialogShell`:
 * the head (a face, the title, its actions, the close), a description, then the parts (`DialogBody`, `DialogFooter`,
 * `DialogSearchList`, `DialogSections`), each `--form-gap` from the next and `--dialog-pad` from every edge.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  descriptionAside,
  closeLabel,
  closable = true,
  closeDisabled,
  size = "md",
  children,
  className,
  scrimClassName,
  backdrop,
  onEscapeKeyDown,
  ignoreOutside,
  leading,
  subtitle,
  sectionTitle,
  actions,
  cover,
  initialFocus,
  bare = false,
  unsaved = false,
}: DialogProps) {
  return (
    <DialogShell
      open={open}
      onOpenChange={onOpenChange}
      className={cx(
        "ac-dialog",
        size !== "md" && `ac-dialog--${size}`,
        sectionTitle && "ac-dialog--sectioned",
        className,
      )}
      scrimClassName={scrimClassName}
      backdrop={backdrop}
      unsaved={unsaved}
      onEscapeKeyDown={onEscapeKeyDown}
      ignoreOutside={ignoreOutside}
      describedBy={!!description}
      initialFocus={initialFocus}
    >
      {cover && !bare && <div className="ac-dialog__cover">{cover}</div>}
      {bare ? (
        <RDialog.Title className="ac-visually-hidden">{title}</RDialog.Title>
      ) : (
        <div className="ac-dialog__head">
          {leading && <span className="ac-dialog__lead">{leading}</span>}
          {/* Actions that don't fit beside the title go under it, the × stays on the title's line. */}
          <div className="ac-actline">
            {sectionTitle ? (
              <div className="ac-dialog__section-titles">
                <RDialog.Title className="ac-dialog__title">{title}</RDialog.Title>
                <h3 className="ac-dialog__page-title" aria-live="polite">
                  {sectionTitle}
                </h3>
              </div>
            ) : subtitle === undefined ? (
              <RDialog.Title className="ac-dialog__title">{title}</RDialog.Title>
            ) : (
              <span className="ac-dialog__titles">
                <RDialog.Title className="ac-dialog__title">{title}</RDialog.Title>
                <span className="ac-dialog__sub" aria-live="polite">
                  {subtitle}
                </span>
              </span>
            )}
            {actions && <span className="ac-dialog__acts ac-acts">{actions}</span>}
          </div>
          {closable && (
            <span className="ac-dialog__close ac-acts">
              <RDialog.Close asChild>
                <CloseButton label={closeLabel} disabled={closeDisabled} />
              </RDialog.Close>
            </span>
          )}
        </div>
      )}
      {description &&
        (descriptionAside ? (
          <p className="ac-dialog__desc">
            <RDialog.Description asChild>
              <span>{description}</span>
            </RDialog.Description>{" "}
            {descriptionAside}
          </p>
        ) : (
          <RDialog.Description className={bare ? "ac-visually-hidden" : "ac-dialog__desc"}>
            {description}
          </RDialog.Description>
        ))}
      {children}
    </DialogShell>
  );
}

/** The dialog's content under its head: it scrolls on its own and fades under the head and over the footer. */
export function DialogBody({ className, ...rest }: Omit<ScrollAreaProps, "as">) {
  return <ScrollArea className={cx("ac-dialog__body", className)} {...rest} />;
}

/** The dialog's actions, a `BusyRow`: while one of them runs, the others are off (the × stays, the way out). */
export function DialogFooter({
  note,
  busyNote,
  bar,
  className,
  children,
}: {
  note?: ReactNode;
  /**
   * While something runs (a connection being tested): its words in the note's place, laid over the note so the footer
   * keeps the note's size and its buttons stay where they are.
   */
  busyNote?: ReactNode;
  /** Footer separated by a line (lists). */
  bar?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  // An empty footer would only stack its padding under the content: the body or list above keeps the edge instead.
  if (note == null && Children.toArray(children).length === 0) return null;
  // Beside a note the buttons are one group, so a row too narrow for both never splits them one over the other.
  return (
    <BusyRow busy={busyNote != null}>
      <div className={cx("ac-dialog__foot", bar && "ac-dialog__foot--bar", className)}>
        {note !== undefined ? (
          <>
            <span className="ac-dialog__foot-note">
              {busyNote == null ? (
                note
              ) : (
                <span className="ac-dialog__foot-swap">
                  <span className="ac-dialog__foot-swap-off" aria-hidden="true">
                    {note}
                  </span>
                  <span role="status">{busyNote}</span>
                </span>
              )}
            </span>
            <div className="ac-dialog__foot-acts">{children}</div>
          </>
        ) : (
          children
        )}
      </div>
    </BusyRow>
  );
}

export interface DialogSearchListProps {
  query: string;
  onQueryChange: (query: string) => void;
  searchLabel: string;
  searchPlaceholder?: string;
  /** Shown instead of the list when nothing matches. */
  emptyText: ReactNode;
  isEmpty: boolean;
  children: ReactNode;
  listLabel?: string;
  /** Let the keyboard scroll a list whose rows have no focusable controls of their own. */
  focusableList?: boolean;
  /** False hides the search field (a short list doesn't need one). */
  search?: boolean;
}

/** The searchable-list variant: search box on top, scrolling list, empty message. */
export function DialogSearchList({
  query,
  onQueryChange,
  searchLabel,
  searchPlaceholder,
  emptyText,
  isEmpty,
  children,
  listLabel,
  focusableList,
  search = true,
}: DialogSearchListProps) {
  return (
    <>
      {search && (
        <div className="ac-dialog__tools">
          <SearchField
            size="sm"
            aria-label={searchLabel}
            placeholder={searchPlaceholder}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </div>
      )}
      {/* With a search the list keeps a floor, so a search that narrows it never shrinks the dialog under the field. */}
      <ScrollArea
        className={cx("ac-dialog__list", search && "ac-dialog__list--search")}
        role="region"
        aria-label={listLabel}
        tabIndex={focusableList && !isEmpty ? 0 : undefined}
      >
        {isEmpty ? <p className="ac-dialog__empty">{emptyText}</p> : children}
      </ScrollArea>
    </>
  );
}

export interface DialogSection<V extends string> {
  value: V;
  label: ReactNode;
  /** A mark before the label (an `Icon`). */
  icon?: ReactNode;
}

/**
 * A dialog of several pages (an app's settings): their list beside the chosen one's body, which scrolls under the
 * dialog's fixed head. On a phone the list is a row over the body. Use it in a `size="lg"` (or `"xl"`) `Dialog`.
 * `search` goes over the list, as wide, and stays while the list scrolls (the app store's); on a phone over the row.
 */
export function DialogSections<V extends string>({
  label,
  sections,
  value,
  onValueChange,
  search,
  children,
}: {
  /** The list's name ("Settings"). */
  label: string;
  sections: DialogSection<V>[];
  /** No section is current (a search's results show): pass a value none has. */
  value: V;
  onValueChange: (value: V) => void;
  /** A search over every page, on top of the list (a `SearchField` or `SearchSuggest` at its default size). */
  search?: ReactNode;
  /** The chosen page. */
  children: ReactNode;
}) {
  // On a phone the row slides as tabs do: the chosen page in its middle, a fade at the side with more.
  const nav = useRef<HTMLElement>(null);
  useScrollEdges(nav, [sections.length], "x");
  useCentreCurrent(nav, value);
  return (
    <div className="ac-dialog__sections">
      {search && <div className="ac-dialog__navsearch">{search}</div>}
      <nav ref={nav} className="ac-dialog__nav" aria-label={label}>
        {sections.map((s) => (
          <button
            key={s.value}
            type="button"
            className="ac-dialog__navitem"
            aria-current={s.value === value ? "page" : undefined}
            onClick={() => onValueChange(s.value)}
          >
            {s.icon}
            <span>{s.label}</span>
          </button>
        ))}
      </nav>
      <ScrollArea className="ac-dialog__body ac-dialog__page">{children}</ScrollArea>
    </div>
  );
}
