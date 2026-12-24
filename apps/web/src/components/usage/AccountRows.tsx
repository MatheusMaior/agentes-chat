import { formatTokensShort } from "@agenteschat/client/lib/format";
import {
  limitSegments,
  limitState,
  type OverviewSource,
  sourceLine,
  sourceState,
  sourceSubline,
} from "@agenteschat/client/lib/usage-overview";
import {
  Button,
  Dialog,
  DialogBody,
  GroupHeading,
  Icon,
  LimitBar,
  ProviderLogo,
  SettingRow,
  SettingRows,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { softBreaks } from "@/lib/soft-breaks";

export function SourceLogo({ source: s, size = "xs" }: { source: OverviewSource; size?: "xs" | "chip" }) {
  if (s.type === "api")
    return size === "xs" ? (
      <Icon name="key" size={16} />
    ) : (
      <span className="ac-brand ac-brand--chip ac-brand--mono" aria-hidden="true">
        <Icon name="key" />
      </span>
    );
  return (
    <ProviderLogo
      id={s.account?.provider ?? s.account?.kind ?? s.kind ?? "claude_code"}
      size={size}
      off={s.removed || s.account?.signedOut}
    />
  );
}

/**
 * Every account with each of its limits: the period's by their share, then the ones it didn't use, under their own
 * heading. Each opens its own view.
 */
export function AllAccounts({
  sources,
  total,
  onPick,
}: {
  sources: OverviewSource[];
  total: number;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const title = t("usageOverview.byAccount");
  return (
    <>
      <Button
        variant="link"
        aria-haspopup="dialog"
        aria-label={`${t("channel.long.more")} · ${title}`}
        onClick={() => setOpen(true)}
      >
        {t("channel.long.more")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title={title}>
        <DialogBody>
          <AccountRows
            sources={sources}
            total={total}
            onPick={(key) => {
              setOpen(false);
              onPick(key);
            }}
          />
        </DialogBody>
      </Dialog>
    </>
  );
}

export function AccountRows({
  sources,
  total,
  onPick,
}: {
  sources: OverviewSource[];
  total: number;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const used = sources.filter((s) => s.tokens > 0);
  const idle = sources.filter((s) => s.tokens === 0);
  return (
    <SettingRows>
      {used.map((s) => (
        <AccountRow key={s.key} source={s} total={total} onPick={onPick} />
      ))}
      {idle.length > 0 && used.length > 0 && (
        <GroupHeading title={t("usageOverview.notUsed")} count={idle.length} level={3} />
      )}
      {idle.map((s) => (
        <AccountRow key={s.key} source={s} total={total} onPick={onPick} />
      ))}
    </SettingRows>
  );
}

function AccountRow({
  source: s,
  total,
  onPick,
}: {
  source: OverviewSource;
  total: number;
  onPick: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  // Its limits as bars, what they can't say in words beside them; with none known, where it stands in words.
  const segments = limitSegments(t, locale, s);
  const state = segments.length > 0 ? limitState(t, locale, s) : sourceState(t, locale, s);
  const line = s.tokens > 0 ? sourceLine(t, locale, s, total) : null;
  return (
    <SettingRow
      lead={
        <span className="uso-acc__lead">
          <SourceLogo source={s} />
        </span>
      }
      title={softBreaks(s.name, "@")}
      sub={sourceSubline(t, s) || undefined}
      status={
        state ? (
          <span className="uso-acc__state" data-level={state.level}>
            {state.text}
          </span>
        ) : undefined
      }
      value={s.tokens > 0 ? <b className="tabular">{formatTokensShort(t, locale, s.tokens)}</b> : undefined}
      under={
        segments.length > 0 || line ? (
          <span className="uso-acc__use">
            {segments.length > 0 && (
              <LimitBar segments={segments} label={t("usageOverview.bar.label", { name: s.name })} />
            )}
            {line && <small className="tabular">{line}</small>}
          </span>
        ) : undefined
      }
      onOpen={() => onPick(s.key)}
    />
  );
}
