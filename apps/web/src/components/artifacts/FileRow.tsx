import "./file-rows.css";
import type { ArtifactRef } from "@agenteschat/client";
import { fileIcon } from "@agenteschat/client/lib/files";
import { Button, Icon, type IconName, MoreMenu } from "@agenteschat/ui";
import { headParts, nameShape } from "@agenteschat/ui/file-name";
import { Fragment, type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { MenuEntries } from "@/components/DesktopMenus";
import { HereFaces } from "@/components/live/LiveCover";
import { contextMenuHandler, type MenuEntry } from "@/lib/context-menu";

/** A name whole, breaking after a space, a "-", a "_" or a "." and never before its extension. */
function WholeName({ name }: { name: string }) {
  const shape = nameShape(name);
  return (
    <>
      {headParts(shape.head).map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one name, in order, never reordered
        <Fragment key={i}>{part === null ? <wbr /> : part}</Fragment>
      ))}
      {shape.tail}
    </>
  );
}

/** The icon, the name and what stands at the row's end: the same boxes while loading, so nothing moves after. */
function RowBody({
  icon,
  name,
  children,
  quiet,
  read = quiet,
}: {
  icon: IconName;
  name: string;
  children?: ReactNode;
  quiet?: boolean;
  /** No button over the row says its name. */
  read?: boolean;
}) {
  return (
    <span className="artifact-item__body ac-iconline" data-quiet={quiet || undefined}>
      <Icon name={icon} size={20} />
      <span className="artifact-item__words">
        <span className="artifact-item__name" aria-hidden={read ? undefined : true}>
          <WholeName name={name} />
        </span>
        {children !== undefined && <span className="artifact-item__end">{children}</span>}
      </span>
    </span>
  );
}

/**
 * A file on a message as one line of a list: its kind's icon, its name whole and, at the end, its kind and size. The
 * whole row opens it. Under the pointer or the keyboard's focus Download and More take the end's place; the right
 * click has the same actions. Rows that follow each other are one card (`file-rows.css`), whatever drew them, so a
 * file whose details arrive late joins the list with nothing moving. Without `onOpen` it only says what the file is.
 */
export function FileRow({
  title,
  icon,
  meta,
  liveId,
  actions,
  onOpen,
}: {
  title: string;
  icon: IconName;
  meta: string;
  /** A live file: who is in it now shows beside its kind. */
  liveId?: string | undefined;
  actions?: () => MenuEntry[];
  onOpen?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const metaId = useId();
  const save = actions?.().find((e) => e.kind === "item" && e.id === "download");
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right click only; the open button inside is the accessible way
    <div
      className="artifact-item"
      onContextMenu={actions && contextMenuHandler(() => [{ kind: "header", label: title }, ...actions()])}
    >
      {onOpen && (
        <Button
          variant="bare"
          className="artifact-item__open"
          aria-label={t("artifacts.open", { title })}
          aria-describedby={metaId}
          onClick={onOpen}
        />
      )}
      <RowBody icon={icon} name={title} read={!onOpen}>
        {liveId && <HereFaces fileId={liveId} className="lf-here--inline" />}
        <span id={metaId} className="tabular" aria-hidden={onOpen ? "true" : undefined}>
          {meta}
        </span>
      </RowBody>
      {actions && (
        <span className="artifact-item__acts">
          {save?.kind === "item" && (
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={save.icon}
              className="artifact-item__save"
              aria-label={save.label}
              title={save.label}
              onClick={save.run}
            />
          )}
          <MoreMenu label={t("artifacts.more", { title })} title={t("artifacts.moreShort")}>
            <MenuEntries entries={actions()} />
          </MoreMenu>
        </span>
      )}
    </div>
  );
}

/** A row before its file's details arrive, with the name its message already knows. */
export function LoadingFileRow({ artifact: ref }: { artifact: ArtifactRef }) {
  const title = ref.title || ref.name || "\u00a0";
  return (
    <div className="artifact-item" aria-busy="true">
      <RowBody icon={fileIcon(title, ref.contentType)} name={title}>
        {"\u00a0"}
      </RowBody>
    </div>
  );
}

/** A file that is no longer there, said quietly in its place in the list. */
export function GoneFileRow({ icon, children }: { icon: IconName; children: string }) {
  return (
    <div className="artifact-item" role="note">
      <RowBody icon={icon} name={children} quiet />
    </div>
  );
}

/** The list's last row: how many files it holds back, which it shows in a list of all of them. */
export function MoreFilesRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="artifact-item">
      <Button variant="bare" className="artifact-item__open" aria-label={label} onClick={onClick} />
      <RowBody icon="list" name={label} />
    </div>
  );
}
