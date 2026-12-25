import { DropdownMenu } from "radix-ui";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cx } from "../cx";
import { EDGE_ROOM } from "../floating";
import { PHONE_QUERY, useMatchMedia, useSideWithRoom } from "../hooks/useMatchMedia";
import { useOpenFrom } from "../hooks/useOpenFrom";
import { usePullToFit } from "../hooks/usePullToFit";
import { Icon, type IconName } from "../icons/Icon";
import { pointIn } from "../rect";
import { Button } from "./Button";
import { useKitWords } from "./KitWords";
import { ScrollArea } from "./ScrollArea";

/** The room Radix leaves a dropdown on its side: `.ac-menu--dropdown`'s height cap. */
const ROOM = "--radix-dropdown-menu-content-available-height";

/** How long after a finger lifts its click may still come. */
const CLICK_WAIT_MS = 350;

/**
 * Behind an open menu or select, over the page and any dialog it opened from: the press that closes it reaches nothing.
 * No React portal: a press on one goes up to whatever holds the menu, where a row would open and a bar that stops
 * presses would keep the menu from closing. An insertion effect runs before the list is put in the body: on one layer,
 * what comes later is on top.
 *
 * A finger's press closes the list as it goes down, and its click comes once it lifts: the sheet stays until then, or
 * the click would land on what is under it.
 */
export function MenuScrim() {
  useInsertionEffect(() => {
    const sheet = document.createElement("div");
    sheet.className = "ac-menu__scrim";
    let held = false;
    let closed = false;
    const release = () => {
      held = false;
      if (closed) sheet.remove();
    };
    sheet.addEventListener("pointerdown", (event) => {
      held = event.pointerType === "touch";
    });
    sheet.addEventListener("click", release);
    sheet.addEventListener("pointercancel", release);
    // A long press lifts with no click.
    sheet.addEventListener("pointerup", () => setTimeout(release, CLICK_WAIT_MS));
    document.body.append(sheet);
    return () => {
      closed = true;
      if (!held) sheet.remove();
    };
  }, []);
  return null;
}

/** Dropdown menu (Radix DropdownMenu: arrow keys, typeahead, Esc, focus return). */
export function Menu({
  trigger,
  children,
  align = "start",
  side = "bottom",
  label,
  className,
  onClosed,
  grow,
  head,
  onCard,
}: {
  /** A focusable element (usually a `Button`). */
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  label?: string;
  className?: string;
  /** Once it has closed, just before focus goes back to the trigger. */
  onClosed?: () => void;
  /**
   * It grows out of its trigger: it starts on the trigger's own box (on the trigger itself with `head`, else on its
   * edge nearest the trigger) and opens to its size from there, as if the trigger opened into it. For a menu that
   * stands for a place or a person (the workspace's, your account's). Other menus pop.
   */
  grow?: boolean;
  /**
   * The trigger's own look (its mark and its words, as the trigger lays them out): the menu opens over its trigger
   * with this row exactly on it, so the trigger seems to open into the menu instead of a copy of it showing under it.
   * Its first row on a menu that opens down, its last on one that opens up, set apart from the items by a group's room
   * (no separator under it). It keeps its side and takes no focus, and a click on it closes the menu, as one on the
   * trigger does. Only the items scroll, so the same click still closes a long menu.
   */
  head?: ReactNode;
  /**
   * With `head`: the trigger is a row of a card shaped as a menu is (the menu's padding around its rows and its corner),
   * the trigger's parent. The menu lies on the card, as wide as it, its head row inside its padding as a row is, so its
   * edge lies on the card's and what the row shows keeps the card's room; a line sets the rows apart from it. With
   * `grow` it grows from the card's box: the card opens into the menu (the account card at the sidebar's foot).
   */
  onCard?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const placed = useSideWithRoom(side);
  // Taller than the room on its side: on the other side if that holds it, else over its trigger, whole, as far as the
  // window holds it (it scrolls only past that). One laid on its trigger stays there: never flipped nor shifted, by
  // this or by Radix (its head row goes on the side it opens from), it scrolls past its room.
  const fit = usePullToFit(ROOM);
  const at = head ? side : (fit.side ?? placed);
  const card = Boolean(head) && Boolean(onCard);
  const from = useOpenFrom<HTMLButtonElement>({ grow, cover: Boolean(head), card });
  const fitRef = fit.ref;
  const fromRef = from.content;
  const content = useCallback(
    (el: HTMLDivElement | null) => {
      fitRef(el);
      fromRef(el);
    },
    [fitRef, fromRef],
  );
  const headRow = head && (
    // Like the trigger, react to the press. On touch, the click from the opening tap can land on this new row.
    <div
      className="ac-menu__head"
      data-menu-head=""
      aria-hidden="true"
      onPointerDown={(event) => {
        if (event.button !== 0 || event.ctrlKey) return;
        event.preventDefault();
        setOpen(false);
      }}
    >
      {head}
    </div>
  );
  // On a card, a line between the rows and the card's own row.
  const line = card && <DropdownMenu.Separator className="ac-menu__separator" />;
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild ref={from.trigger}>
        {trigger}
      </DropdownMenu.Trigger>
      {open && <MenuScrim />}
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          ref={head ? fromRef : content}
          className={cx("ac-menu ac-menu--dropdown", className)}
          data-grow={grow || undefined}
          data-head={head ? (card ? "card" : "") : undefined}
          align={align}
          side={at}
          sideOffset={head ? 0 : 4 - fit.pull}
          avoidCollisions={!head}
          collisionPadding={EDGE_ROOM}
          aria-label={label}
          onCloseAutoFocus={(e) => {
            onClosed?.();
            // An item that opened something which took focus (the emoji picker) keeps it there.
            if (document.activeElement && document.activeElement !== document.body) e.preventDefault();
          }}
        >
          {at !== "top" && headRow}
          {at !== "top" && line}
          {head ? (
            <ScrollArea className="ac-menu__body" data-menu-body="">
              {children}
            </ScrollArea>
          ) : (
            children
          )}
          {at === "top" && line}
          {at === "top" && headRow}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * The ⋯ of a row, a card or a head: a 32 ghost icon trigger at the end of its line, its menu aligned to the trigger's
 * end (`align="start"` for a trigger at the start of its line, so the menu opens over what it acts on). Long lists of
 * choices inside go in a `MenuSub` ("Department ▸").
 */
export function MoreMenu({
  label,
  children,
  disabled,
  loading,
  plain,
  tabIndex,
  title,
  className,
  side,
  align = "end",
  onClosed,
}: {
  /** The trigger's and the menu's name ("Actions for Ada"); "More options" in the person's language by default. */
  label?: string;
  /** The trigger's hover words when shorter than its name ("More actions" for "More actions: Fix the link"). */
  title?: string;
  children: ReactNode;
  disabled?: boolean;
  /** What one of its entries started is still running (the trigger keeps its size). */
  loading?: boolean;
  /** A bordered trigger at the size of the plain buttons beside it (a details pane's actions). */
  plain?: boolean;
  /** -1 in a list whose rows take the keys (a slide rail): the row reaches it, Tab skips it. */
  tabIndex?: number;
  /** On the trigger (a row's place for it). */
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "end";
  onClosed?: () => void;
}) {
  const words = useKitWords();
  const name = label ?? words.more;
  return (
    <Menu
      align={align}
      side={side}
      label={name}
      onClosed={onClosed}
      trigger={
        <Button
          variant={plain ? undefined : "ghost"}
          size={plain ? undefined : "sm"}
          iconOnly
          icon="more"
          className={cx("ac-more", className)}
          disabled={disabled}
          loading={loading}
          tabIndex={tabIndex}
          aria-label={name}
          title={title ?? name}
        />
      }
    >
      {children}
    </Menu>
  );
}

/** The chosen one's mark at a row's end (a radio's, a select's, the place you're in). */
function MenuCheck() {
  return (
    <svg className="ac-menu__check" viewBox="0 0 20 20" aria-hidden="true">
      <path d="m5.5 10.5 3 3 6-7" />
    </svg>
  );
}

export function MenuItem({
  onSelect,
  icon,
  leading,
  mark,
  danger,
  disabled,
  current,
  children,
  description,
  hint,
}: {
  onSelect?: () => void;
  icon?: IconName;
  /** In place of the icon: whose item it is (an agent's face, a person's avatar). */
  leading?: ReactNode;
  /**
   * In place of the icon and as small: a picture that names a place (a workspace's logo, your own face), in the icons'
   * column on the name's first line. A face here, unlike `leading`'s, keeps the menu's rows: names wrap, a description
   * goes under its name.
   */
  mark?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /**
   * The place you're in, in a list of places to go (your workspaces): the chosen option's check at its end and its
   * weight, and `aria-current` for a screen reader. Choosing it again goes nowhere.
   */
  current?: boolean;
  children: ReactNode;
  description?: ReactNode;
  /** Quiet text on the right: the current value of what it opens ("Só o que é arriscado"). */
  hint?: ReactNode;
}) {
  return (
    <DropdownMenu.Item
      className={cx("ac-menu__item", danger && "ac-menu__item--danger")}
      // Typeahead starts at the name, even when a picture before it contains initials.
      textValue={typeof children === "string" ? children : undefined}
      aria-current={current || undefined}
      onSelect={onSelect}
      disabled={disabled}
    >
      {leading ? (
        <span className="ac-menu__leading" aria-hidden="true">
          {leading}
        </span>
      ) : mark ? (
        <span className="ac-menu__mark" aria-hidden="true">
          {mark}
        </span>
      ) : (
        icon && <Icon name={icon} />
      )}
      <span className="ac-menu__label">
        {/* The name as an element: a list with faces lays name and description on one line, and a bare text node
            there would give way to the description word by word. */}
        {description ? <span>{children}</span> : children}
        {description && <span className="ac-menu__desc">{description}</span>}
      </span>
      {hint && <span className="ac-menu__hint">{hint}</span>}
      {current && <MenuCheck />}
    </DropdownMenu.Item>
  );
}

/**
 * Items that belong together under their heading (Your workspaces): the heading names the group for a screen reader,
 * and the items keep the list's rhythm.
 */
export function MenuGroup({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <DropdownMenu.Group aria-labelledby={id}>
      <DropdownMenu.Label id={id} className="ac-menu__heading">
        {heading}
      </DropdownMenu.Label>
      {children}
    </DropdownMenu.Group>
  );
}

/**
 * A face at a menu's head that changes it (the account menu's own photo): an item, since a menu takes no Tab, so the
 * arrow keys and Enter reach it. Hover and focus lay the photo glyph over it; a touch screen, with no hover, keeps a
 * small photo badge on its corner instead. `label` names it and is its tooltip.
 */
export function MenuFace({ label, onSelect, children }: { label: string; onSelect: () => void; children: ReactNode }) {
  return (
    <DropdownMenu.Item className="ac-face-edit" aria-label={label} title={label} textValue={label} onSelect={onSelect}>
      {children}
      <span className="ac-face-edit__glyph" aria-hidden="true">
        <Icon name="image" size={16} />
      </span>
      <span className="ac-face-edit__badge" aria-hidden="true">
        <Icon name="image" size={14} />
      </span>
    </DropdownMenu.Item>
  );
}

export function MenuRadioGroup({
  label,
  value,
  onValueChange,
  options,
}: {
  label: ReactNode;
  value: string;
  onValueChange: (value: string) => void;
  /** `leading`: a mark after the check (a presence badge). */
  options: { value: string; label: ReactNode; leading?: ReactNode }[];
}) {
  return (
    <DropdownMenu.Group>
      <DropdownMenu.Label className="ac-menu__heading">{label}</DropdownMenu.Label>
      <DropdownMenu.RadioGroup value={value} onValueChange={onValueChange}>
        {options.map((o) => (
          <DropdownMenu.RadioItem key={o.value} value={o.value} className="ac-menu__item">
            {o.leading && (
              <span className="ac-menu__leading" aria-hidden="true">
                {o.leading}
              </span>
            )}
            <span className="ac-menu__label">{o.label}</span>
            <MenuCheck />
          </DropdownMenu.RadioItem>
        ))}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.Group>
  );
}

interface MenuSubProps {
  icon?: IconName;
  label: ReactNode;
  children: ReactNode;
}

/** Same-column choices on a phone. Keep the trigger in view along with the options it reveals. */
function InlineMenuSub({ icon, label, children }: MenuSubProps) {
  const [open, setOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLDivElement>(null);
  const id = useId();
  const choices = `${id}-choices`;
  useLayoutEffect(() => {
    if (open) group.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  return (
    <DropdownMenu.Group
      ref={group}
      onKeyDown={(e) => {
        if (open && e.key === "ArrowLeft") {
          e.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <DropdownMenu.Item
        ref={trigger}
        id={id}
        className="ac-menu__item"
        aria-controls={open ? choices : undefined}
        aria-expanded={open}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight") return;
          e.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => {
            group.current
              ?.querySelector<HTMLElement>('.ac-menu__branch [role^="menuitem"]:not([data-disabled])')
              ?.focus();
          });
        }}
        onSelect={(e) => {
          e.preventDefault();
          setOpen(!open);
        }}
      >
        {icon && <Icon name={icon} />}
        <span className="ac-menu__label">{label}</span>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={16} className="ac-menu__chevron" />
      </DropdownMenu.Item>
      {open && (
        <DropdownMenu.Group id={choices} aria-labelledby={id} className="ac-menu__branch">
          {children}
        </DropdownMenu.Group>
      )}
    </DropdownMenu.Group>
  );
}

/**
 * An item that opens a menu of its own beside it (→, Enter or the pointer). ← goes back to the item. A phone has no
 * room beside a menu: there the item unfolds its choices under it, in the same menu.
 */
export function MenuSub(props: MenuSubProps) {
  const phone = useMatchMedia(PHONE_QUERY);
  if (phone) return <InlineMenuSub {...props} />;
  const { icon, label, children } = props;
  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className="ac-menu__item">
        {icon && <Icon name={icon} />}
        <span className="ac-menu__label">{label}</span>
        <Icon name="chevronRight" size={16} className="ac-menu__chevron" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent
          className="ac-menu ac-menu--dropdown"
          sideOffset={12}
          alignOffset={-6}
          collisionPadding={EDGE_ROOM}
        >
          {children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

/**
 * An on/off item ("Mostrar canceladas", a person's cargos): the kit's checkbox at its end, ticked or not, and the menu
 * stays open, so several are picked in one visit. `closes`: a choice that settles the menu (one of a list, beside
 * checkable ones) shows the select's check instead.
 */
export function MenuCheckboxItem({
  checked,
  onCheckedChange,
  icon,
  leading,
  children,
  description,
  hint,
  disabled,
  closes = false,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Lines its name up with the icon items around it. */
  icon?: IconName;
  /** In place of the icon: whose item it is (an agent's face, a person's avatar), as in `MenuItem`. */
  leading?: ReactNode;
  children: ReactNode;
  /** A second line under its name (why it can't be picked). */
  description?: ReactNode;
  /** Quiet text on the right (how many it shows). */
  hint?: ReactNode;
  disabled?: boolean;
  /** Picking it closes the menu. */
  closes?: boolean;
}) {
  return (
    <DropdownMenu.CheckboxItem
      className="ac-menu__item"
      checked={checked}
      disabled={disabled}
      onCheckedChange={(v) => onCheckedChange(v === true)}
      onSelect={closes ? undefined : (e) => e.preventDefault()}
    >
      {leading ? (
        <span className="ac-menu__leading" aria-hidden="true">
          {leading}
        </span>
      ) : (
        icon && <Icon name={icon} />
      )}
      <span className="ac-menu__label">
        {description ? <span>{children}</span> : children}
        {description && <span className="ac-menu__desc">{description}</span>}
      </span>
      {hint && <span className="ac-menu__hint">{hint}</span>}
      {closes ? (
        <MenuCheck />
      ) : (
        <span className="ac-check ac-menu__box" data-state={checked ? "checked" : "unchecked"} aria-hidden="true">
          {checked && (
            <span className="ac-check__mark">
              <svg viewBox="0 0 12 12" fill="none" aria-hidden="true" className="ac-check__svg">
                <path className="ac-check__tick" d="m2.5 6.2 2.3 2.3 4.7-5" />
              </svg>
            </span>
          )}
        </span>
      )}
    </DropdownMenu.CheckboxItem>
  );
}

/** A quiet line of explanation inside a menu ("Tarefas novas entram aqui."); not focusable. */
export function MenuNote({ children }: { children: ReactNode }) {
  return <p className="ac-menu__note">{children}</p>;
}

/**
 * A small uppercase heading over a group of items ("Lembrar de novo"). `plain`: a group's own name under a section's
 * heading (a server's, an account's address), in its own case and led by its `icon`, on one line: `title` holds its
 * whole text for when an ellipsis cuts it.
 */
export function MenuHeading({
  children,
  plain,
  icon,
  title,
}: {
  children: ReactNode;
  plain?: boolean;
  icon?: IconName;
  title?: string;
}) {
  return (
    <DropdownMenu.Label
      className={cx("ac-menu__heading", plain && "ac-menu__heading--plain", icon && "ac-iconline")}
      title={title}
    >
      {icon && <Icon name={icon} size={14} />}
      {children}
    </DropdownMenu.Label>
  );
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className="ac-menu__separator" />;
}

/** The `::highlight()` name that keeps a right-clicked selection painted (components.css). */
const KEPT_SELECTION = "ac-kept-selection";

/**
 * The page's text selection when a menu at a point opens. WebKit (the Mac app) drops the selection's
 * paint once the menu takes focus: it stays painted through the CSS Custom Highlight API while the menu
 * is open, and comes back as the real selection when it closes (Esc, an item), so ⌘C still copies it.
 */
function selectedRanges() {
  const selection = typeof window === "undefined" ? null : window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  return Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange());
}

/** Paints `ranges` until the returned cleanup, which also puts them back as the selection if it was emptied. */
function keepSelection(ranges: Range[]) {
  const g = globalThis as {
    CSS?: { highlights?: Map<string, unknown> };
    Highlight?: new (...ranges: Range[]) => unknown;
  };
  const highlights = g.CSS?.highlights;
  if (highlights && g.Highlight) highlights.set(KEPT_SELECTION, new g.Highlight(...ranges));
  return () => {
    highlights?.delete(KEPT_SELECTION);
    // A click elsewhere that closed the menu sets its own selection right after: only an emptied one comes back.
    const now = window.getSelection();
    if (!now?.isCollapsed) return;
    now.removeAllRanges();
    for (const range of ranges) now.addRange(range);
  };
}

/**
 * A menu at a point: the right click of the desktop app. The same items as `Menu`, open at once under the
 * pointer (no grow-in), flipped at the window's edges, closed by Esc, a click outside, scrolling the page or
 * leaving the window. Give it a new `key` for each opening so it is placed again. Given a box (`width`, `height`),
 * it opens beside the box instead, under it or over it, never on it. `follows`: the owner keeps `at` on what the menu
 * belongs to as it moves, so scrolling or resizing doesn't close it.
 */
export function MenuAt({
  at,
  onClose,
  follows,
  label,
  align = "start",
  children,
}: {
  at: { x: number; y: number; width?: number; height?: number };
  onClose: () => void;
  follows?: boolean;
  label?: string;
  align?: "start" | "end";
  children: ReactNode;
}) {
  // Read before the menu takes focus (the first render), put back when it goes.
  const [kept] = useState(selectedRanges);
  // Taller than the room beside the point: above it if that holds it, else over it, whole, as the system's menus open.
  const fit = usePullToFit(ROOM);
  useEffect(() => (kept ? keepSelection(kept) : undefined), [kept]);
  useEffect(() => {
    const close = () => onClose();
    const onScroll = (e: Event) => {
      // Scrolling a long menu itself keeps it open, and so does a box scrolling elsewhere (a call's captions or a chat
      // following its newest line): only what moves the point it was opened at takes it away.
      if (
        e.target instanceof Element &&
        (e.target.closest(".ac-menu--at") || !pointIn(e.target.getBoundingClientRect(), at.x, at.y))
      )
        return;
      onClose();
    };
    window.addEventListener("blur", close);
    if (!follows) {
      window.addEventListener("resize", close);
      window.addEventListener("scroll", onScroll, true);
    }
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose, follows, at]);
  return (
    <DropdownMenu.Root open onOpenChange={(open) => !open && onClose()} modal={false}>
      <DropdownMenu.Trigger asChild>
        <span
          aria-hidden="true"
          style={{
            position: "fixed",
            left: at.x,
            top: at.y,
            width: at.width ?? 0,
            height: at.height ?? 0,
            pointerEvents: "none",
          }}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          ref={fit.ref}
          className="ac-menu ac-menu--dropdown ac-menu--at"
          align={align}
          side={fit.side ?? "bottom"}
          sideOffset={2 - fit.pull}
          collisionPadding={EDGE_ROOM}
          // Following, placed again each frame: Radix can't see a point (0 by 0) move.
          updatePositionStrategy={follows ? "always" : "optimized"}
          aria-label={label}
          // Radix names the menu after its trigger, here a hidden point with no text: the label names it instead.
          {...(label ? { "aria-labelledby": undefined } : {})}
          // The page keeps its focus (the composer, the selection), as with the system's menus.
          onCloseAutoFocus={(e) => e.preventDefault()}
          // Opened over another open menu (a right click on its row): that menu's rows take focus as the pointer
          // crosses them, which isn't leaving this one. A press outside still closes it.
          onFocusOutside={(e) => {
            if (e.target instanceof Element && e.target.closest(".ac-menu")) e.preventDefault();
          }}
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** A row of quick reactions at the top of a menu (a message's right click). */
export function MenuReactions({
  emojis,
  onPick,
  label,
  more,
}: {
  emojis: readonly string[];
  onPick: (emoji: string) => void;
  label: string;
  /** A last cell that opens every emoji, drawn as the add-reaction pill under a message (`.ac-react--add`). */
  more?: { label: string; onSelect: () => void };
}) {
  return (
    <DropdownMenu.Group className="ac-menu__reactions" aria-label={label}>
      {emojis.map((emoji) => (
        <DropdownMenu.Item key={emoji} className="ac-menu__reaction" onSelect={() => onPick(emoji)}>
          {emoji}
        </DropdownMenu.Item>
      ))}
      {more && (
        <DropdownMenu.Item
          className="ac-menu__reaction ac-menu__reaction--more"
          aria-label={more.label}
          onSelect={more.onSelect}
        >
          <Icon name="smile" size={14} />
          <Icon name="plus" size={14} />
        </DropdownMenu.Item>
      )}
    </DropdownMenu.Group>
  );
}
