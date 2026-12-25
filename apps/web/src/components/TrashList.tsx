import { BulkBar, Button, Checkbox, Chip, Icon, type IconName, useSelection } from "@agenteschat/ui";
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { workArea } from "@/lib/work-area";
import "./trash-list.css";

/** Few days left: the row says so. */
const SOON_DAYS = 3;

export interface TrashItem {
  id: string;
  title: string;
  icon: IconName;
  /** Where it was, who deleted it and when, and the day it goes for good. */
  meta: ReactNode;
  /** Whole days until it goes for good: said only when few are left (the page's line says how long things stay). */
  daysLeft?: number;
}

/**
 * The one list of a trash (the Drive's, the wiki's): each thing with Restore and Delete forever, and the same for many
 * at once in the kit's bulk bar. The caller asks before anything goes for good. Read-only without `onRestore`.
 */
export function TrashList({
  items,
  busy = false,
  onRestore,
  onPurge,
}: {
  items: TrashItem[];
  busy?: boolean;
  onRestore?: (ids: string[]) => void;
  onPurge?: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const picks = useSelection(useMemo(() => items.map((i) => i.id), [items]));
  const picked = [...picks.picked];
  return (
    <>
      <ul className="ac-list trash-list ac-bulkbar-room">
        {items.map((item) => (
          <li key={item.id} className="ac-list__row trash-list__row">
            {onRestore && (
              <span className="trash-list__pick">
                <Checkbox
                  checked={picks.has(item.id)}
                  disabled={busy}
                  aria-label={t("drive.select", { title: item.title })}
                  onCheckedChange={(on) => picks.toggle(item.id, on)}
                />
              </span>
            )}
            <div className="trash-list__item ac-mediarow">
              <span className="ac-mediarow__face">
                <span className="trash-list__icon">
                  <Icon name={item.icon} />
                </span>
              </span>
              <span className="ac-mediarow__head">
                <b className="trash-list__title">{item.title}</b>
              </span>
              <small className="ac-mediarow__body trash-list__meta ac-iconline">{item.meta}</small>
              <span className="ac-mediarow__end ac-mediarow__end--wrap">
                {item.daysLeft !== undefined && item.daysLeft <= SOON_DAYS && (
                  <Chip icon="clock" tone="waiting">
                    {t("drive.goneIn", { count: item.daysLeft })}
                  </Chip>
                )}
                {onRestore && (
                  <Button size="sm" icon="undo" disabled={busy} onClick={() => onRestore([item.id])}>
                    {t("artifacts.restore")}
                  </Button>
                )}
                {onPurge && (
                  <Button
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="trash"
                    disabled={busy}
                    aria-label={t("drive.purgeLabel", { title: item.title })}
                    title={t("drive.purge")}
                    onClick={() => onPurge([item.id])}
                  />
                )}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {picks.count > 0 && (
        <BulkBar
          label={t("drive.selection")}
          count={t("drive.selected", { count: picks.count })}
          selectAll={{
            label: t("drive.selectAll", { count: items.length }),
            checked: picks.all,
            onToggle: picks.toggleAll,
          }}
          clear={{ label: t("drive.clearSelection"), onClear: picks.clear }}
          container={workArea()}
        >
          {onRestore && (
            <Button size="sm" variant="ghost" icon="undo" disabled={busy} onClick={() => onRestore(picked)}>
              {t("artifacts.restore")}
            </Button>
          )}
          {onPurge && (
            <Button
              size="sm"
              variant="ghost"
              icon="trash"
              className="ac-btn--danger"
              disabled={busy}
              onClick={() => onPurge(picked)}
            >
              {t("drive.purge")}
            </Button>
          )}
        </BulkBar>
      )}
    </>
  );
}
