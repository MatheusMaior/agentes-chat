/**
 * Settings › This computer › Overview (ADR 0265 §6): this computer's picture and name (renamed here for every
 * workspace) and whether something needs the person (the workspaces are listed below, the version in App settings); then
 * "Always ready", what keeps agents working here without anyone looking, and workspace access.
 */
import {
  Button,
  ComputerPortrait,
  EmptyState,
  Icon,
  Input,
  Section,
  SkeletonList,
  useUnsavedInDialog,
} from "@agenteschat/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost, useStore } from "../../app";
import { macStateOf } from "../../control/tray";
import { useLocalServer } from "../../hooks";
import { useThisComputerShape } from "../../ui/bits";
import { hintFor } from "../../ui/settings";
import { useToast } from "../../ui/Toast";
import { AlwaysOn } from "./AlwaysOn";
import type { SettingsContext } from "./Settings";
import { WhoUses } from "./ThisMac";

export function Overview({ ctx }: { ctx: SettingsContext }) {
  const { t } = useTranslation();
  const store = useStore();
  const host = useHost();
  const shape = useThisComputerShape();
  const toast = useToast();
  const { homes, essentials, offers } = ctx;
  const local = useLocalServer();
  const empty = offers !== null && !homes.length && !offers.length;
  const current = homes.find((h) => h.status?.machine)?.status?.machine?.name ?? "";
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(current);
  // A name typed and not saved: a press outside asks before the dialog closes.
  useUnsavedInDialog(renaming && name.trim() !== current);
  const [saving, setSaving] = useState(false);
  // The name arrives with the first status.
  useEffect(() => {
    if (current && !renaming) setName(current);
  }, [current, renaming]);
  // When the form closes, the name may wrap to a different height. Return focus and keep the whole name in view.
  const head = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (!renaming && !wasEditing.current) return;
    wasEditing.current = renaming;
    head.current?.querySelector<HTMLElement>(renaming ? "#machine-name" : "#rename")?.focus({ preventScroll: true });
    head.current?.scrollIntoView?.({ block: "nearest" });
  }, [renaming]);

  const saveName = async () => {
    const clean = name.trim();
    if (!clean || clean === current) {
      setRenaming(false);
      return;
    }
    setSaving(true);
    try {
      await store.requestAll({ type: "config.set", patch: { name: clean } });
      await Promise.all(homes.map((h) => store.refresh(h.homeId)));
      toast(t("desktop.prefs.general.saved"));
      setRenaming(false);
    } catch {
      toast(t("desktop.common.error"), "alert");
    } finally {
      setSaving(false);
    }
  };

  const needs = essentials.needs;
  // With no workspace here, or the open one out of reach, "All set" would deny what the page says beside it.
  const settled = ctx.siteThere && !empty;
  const access = t("desktop.settings.overview.who");
  const cancelRename = () => {
    setName(current);
    setRenaming(false);
  };

  return (
    <>
      <div className="dk-sx__head" ref={head}>
        <ComputerPortrait className="dk-sx__portrait" kind={shape} state={macStateOf(homes)} size={96} />
        <div className="dk-sx__headtext">
          {renaming ? (
            <form
              className="dk-sx__rename"
              // Esc ends the renaming, not the dialog.
              data-own-escape
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                if (!saving) cancelRename();
              }}
              onSubmit={(e) => {
                e.preventDefault();
                void saveName();
              }}
            >
              <Input
                id="machine-name"
                className="dk-sx__name"
                size="sm"
                disabled={saving}
                value={name}
                maxLength={64}
                aria-label={t("desktop.prefs.general.nameLabel")}
                onChange={(e) => setName(e.target.value)}
              />
              <span className="ac-acts">
                <Button size="sm" disabled={saving} onClick={cancelRename}>
                  {t("desktop.common.cancel")}
                </Button>
                <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!name.trim()}>
                  {t("desktop.prefs.general.save")}
                </Button>
              </span>
            </form>
          ) : (
            <h2>
              <span>{current || t("desktop.settings.nav.thisDevice")}</span>
              {current && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  id="rename"
                  icon="edit"
                  aria-label={t("desktop.settings.overview.rename")}
                  onClick={() => setRenaming(true)}
                />
              )}
            </h2>
          )}
          {essentials.read && offers !== null && (needs > 0 || settled) && (
            <p className={needs > 0 ? "dk-sx__warn" : "dk-sx__ok"} aria-live="polite">
              <Icon name={needs > 0 ? "alert" : "check"} tone={needs > 0 ? "warn" : "muted"} size={16} />
              {needs > 0 ? t("desktop.settings.nav.needs", { count: needs }) : t("desktop.settings.overview.allSet")}
            </p>
          )}
        </div>
      </div>

      {essentials.list.some((e) => e.state !== "na") && (
        <div className="dk-group" data-focus="essentials">
          <Section title={t("desktop.settings.overview.always")}>
            <AlwaysOn essentials={essentials} chooseReach={() => ctx.show("server", "reach")} />
          </Section>
        </div>
      )}

      <div className="dk-group" data-focus="workspaces">
        <Section
          title={access}
          info={homes.length ? hintFor(t, access, t("desktop.prefs.thisMac.letAgentsDesc")) : undefined}
          action={
            <Button
              size="sm"
              icon="plus"
              variant={empty && !needs ? "primary" : "default"}
              onClick={() => void host.showLayer({ screen: "firstRun", mode: "add" }).catch(() => {})}
            >
              {t("desktop.prefs.thisMac.addWorkspace")}
            </Button>
          }
        >
          {offers === null && !homes.length ? (
            <SkeletonList count={2} label={t("common.loading")} />
          ) : empty ? (
            <EmptyState
              size="inline"
              title={t(local.oldProcessor ? "desktop.oldProcessor.title" : "desktop.settings.overview.empty")}
            >
              {local.oldProcessor && t("desktop.oldProcessor.agents")}
            </EmptyState>
          ) : (
            <WhoUses homes={homes} offers={offers ?? []} primary={needs === 0} />
          )}
        </Section>
      </div>
    </>
  );
}
